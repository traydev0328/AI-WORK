using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using TrayDeck.Core.Telemetry;

namespace TrayDeck.Platform.Windows.Sensors;

/// <summary>NVIDIA NVML (nvml.dll from the driver). Per-call failures mark only that metric UNSUPPORTED (GeForce limits vary).</summary>
public sealed class NvmlSensorProvider : ISensorProvider
{
    public string Name => "nvml";
    public int IntervalMs => 1000;
    private readonly List<(IntPtr h, string name)> _devs = [];
    private readonly List<SensorInfo> _cat = [];
    private string? _err;
    private bool _init;

    [DllImport("nvml.dll")] private static extern int nvmlInit_v2();
    [DllImport("nvml.dll")] private static extern int nvmlShutdown();
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetCount_v2(out uint count);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetHandleByIndex_v2(uint i, out IntPtr h);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetName(IntPtr h, byte[] name, uint len);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetUtilizationRates(IntPtr h, out Util u);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetTemperature(IntPtr h, int sensor, out uint t);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetMemoryInfo(IntPtr h, out Mem m);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetPowerUsage(IntPtr h, out uint mw);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetEnforcedPowerLimit(IntPtr h, out uint mw);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetClockInfo(IntPtr h, int type, out uint mhz);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetFanSpeed(IntPtr h, out uint pct);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetEncoderUtilization(IntPtr h, out uint util, out uint period);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetDecoderUtilization(IntPtr h, out uint util, out uint period);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetCurrPcieLinkGeneration(IntPtr h, out uint g);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetCurrPcieLinkWidth(IntPtr h, out uint w);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetPcieThroughput(IntPtr h, int counter, out uint kbps);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetPerformanceState(IntPtr h, out int p);
    [DllImport("nvml.dll")] private static extern int nvmlDeviceGetCurrentClocksThrottleReasons(IntPtr h, out ulong reasons);
    [StructLayout(LayoutKind.Sequential)] private struct Util { public uint gpu, memory; }
    [StructLayout(LayoutKind.Sequential)] private struct Mem { public ulong total, free, used; }

    private static readonly (string id, string name, string group, string kind, string unit)[] Metrics =
    [
        ("load", "GPU 사용률", "GPU 부하", "percent", "%"), ("memLoad", "메모리 컨트롤러 사용률", "GPU 부하", "percent", "%"),
        ("encoder", "비디오 인코더", "GPU 부하", "percent", "%"), ("decoder", "비디오 디코더", "GPU 부하", "percent", "%"),
        ("pstate", "성능 상태 (P-state)", "GPU 부하", "enum", "level"), ("temp", "GPU 온도", "GPU 물리", "temperature", "°C"),
        ("clockGfx", "그래픽 클럭", "GPU 물리", "frequency", "MHz"), ("clockMem", "메모리 클럭", "GPU 물리", "frequency", "MHz"), ("clockVideo", "비디오 클럭", "GPU 물리", "frequency", "MHz"),
        ("power", "GPU 전력", "GPU 물리", "power", "W"), ("powerLimit", "전력 제한", "GPU 물리", "power", "W"), ("fan", "팬 속도", "GPU 물리", "percent", "%"),
        ("throttle", "스로틀 사유 비트마스크", "GPU 물리", "bitmask", "count"), ("memTotal", "VRAM 전체", "GPU 메모리", "bytes", "B"),
        ("memUsed", "VRAM 사용", "GPU 메모리", "bytes", "B"), ("memFree", "VRAM 여유", "GPU 메모리", "bytes", "B"), ("memUsedPct", "VRAM 사용률", "GPU 메모리", "percent", "%"),
        ("pcieGen", "PCIe 세대", "GPU 메모리", "count", "count"), ("pcieWidth", "PCIe 레인", "GPU 메모리", "count", "count"),
        ("pcieRx", "PCIe RX", "GPU 메모리", "throughput", "B/s"), ("pcieTx", "PCIe TX", "GPU 메모리", "throughput", "B/s"),
    ];

    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct)
    {
        try
        {
            if (nvmlInit_v2() != 0) throw new InvalidOperationException("nvmlInit 실패");
            _init = true;
            nvmlDeviceGetCount_v2(out var n);
            for (uint i = 0; i < n; i++)
            {
                if (nvmlDeviceGetHandleByIndex_v2(i, out var h) != 0) continue;
                var buf = new byte[96]; nvmlDeviceGetName(h, buf, (uint)buf.Length);
                var name = Encoding.ASCII.GetString(buf).TrimEnd('\0');
                _devs.Add((h, name));
                foreach (var m in Metrics) _cat.Add(new SensorInfo($"gpu.nv.{i}.{m.id}", Name, m.group, $"{name} {m.name}", m.kind, m.unit, SourceHardwareId: name, AccuracyNote: m.id == "temp" ? "GPU 코어 온도 (hotspot 아님)" : null));
            }
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException or InvalidOperationException)
        {
            _err = "NVIDIA 드라이버(NVML)를 찾을 수 없습니다";
            foreach (var m in Metrics) _cat.Add(new SensorInfo($"gpu.nv.0.{m.id}", Name, m.group, "NVIDIA " + m.name, m.kind, m.unit) { Status = SensorStatus.UNSUPPORTED, StatusReason = _err });
        }
        return Task.FromResult<IReadOnlyList<SensorInfo>>(_cat);
    }

    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var r = new List<SensorReading>();
        if (_devs.Count == 0) { foreach (var c in _cat) r.Add(new(c.SensorId, null, SensorStatus.UNSUPPORTED)); return Task.FromResult<IReadOnlyList<SensorReading>>(r); }
        for (int i = 0; i < _devs.Count; i++)
        {
            var h = _devs[i].h; var p = $"gpu.nv.{i}.";
            void Add(string id, int rc, double v) => r.Add(new(p + id, rc == 0 ? v : null, rc == 0 ? SensorStatus.OK : SensorStatus.UNSUPPORTED));
            var rc = nvmlDeviceGetUtilizationRates(h, out var u); Add("load", rc, u.gpu); Add("memLoad", rc, u.memory);
            rc = nvmlDeviceGetEncoderUtilization(h, out var enc, out _); Add("encoder", rc, enc);
            rc = nvmlDeviceGetDecoderUtilization(h, out var dec, out _); Add("decoder", rc, dec);
            rc = nvmlDeviceGetPerformanceState(h, out var ps); Add("pstate", rc, ps);
            rc = nvmlDeviceGetTemperature(h, 0, out var t); Add("temp", rc, t);
            rc = nvmlDeviceGetClockInfo(h, 0, out var cg); Add("clockGfx", rc, cg);
            rc = nvmlDeviceGetClockInfo(h, 2, out var cm); Add("clockMem", rc, cm);
            rc = nvmlDeviceGetClockInfo(h, 3, out var cv); Add("clockVideo", rc, cv);
            rc = nvmlDeviceGetPowerUsage(h, out var pw); Add("power", rc, pw / 1000.0);
            rc = nvmlDeviceGetEnforcedPowerLimit(h, out var pl); Add("powerLimit", rc, pl / 1000.0);
            rc = nvmlDeviceGetFanSpeed(h, out var fan); Add("fan", rc, fan);
            rc = nvmlDeviceGetCurrentClocksThrottleReasons(h, out var thr); Add("throttle", rc, thr);
            rc = nvmlDeviceGetMemoryInfo(h, out var mem); Add("memTotal", rc, mem.total); Add("memUsed", rc, mem.used); Add("memFree", rc, mem.free);
            Add("memUsedPct", rc, mem.total > 0 ? 100.0 * mem.used / mem.total : 0);
            rc = nvmlDeviceGetCurrPcieLinkGeneration(h, out var gen); Add("pcieGen", rc, gen);
            rc = nvmlDeviceGetCurrPcieLinkWidth(h, out var wid); Add("pcieWidth", rc, wid);
            rc = nvmlDeviceGetPcieThroughput(h, 1, out var rx); Add("pcieRx", rc, rx * 1024.0);
            rc = nvmlDeviceGetPcieThroughput(h, 0, out var tx); Add("pcieTx", rc, tx * 1024.0);
        }
        return Task.FromResult<IReadOnlyList<SensorReading>>(r);
    }

    public ProviderHealth Health() => new(Name, _err is null, _err ?? string.Join(", ", _devs.Select(d => d.name)), _cat.Count, 0);
    public ValueTask DisposeAsync() { if (_init) try { nvmlShutdown(); } catch { } return ValueTask.CompletedTask; }
}

/// <summary>
/// LibreHardwareMonitor sensors (CPU package temp/power, board, fans, voltages, storage SMART). Reads from the optional
/// elevated "센서 도우미" over a current-user pipe when it runs; otherwise in-process (non-admin subset). Missing
/// privileged values are reported as PERMISSION_REQUIRED, never 0.
/// </summary>
public sealed class LhmSensorProvider : ISensorProvider
{
    public const string HelperPipe = "TrayControlDeck.SensorHelper";
    public string Name => "lhm";
    public int IntervalMs => 1500;
    private LhmSampler? _local;
    private readonly Dictionary<string, SensorInfo> _cat = [];
    private string? _mode, _err;
    private readonly bool _elevated = Native.SelfElevated();

    public static readonly (string alias, string name, Func<LhmSampler.Row, bool> match)[] Aliases =
    [
        ("cpu.temp.package", "CPU 패키지 온도", r => r.Hardware == "Cpu" && r.Type == "Temperature" && (r.Name.Contains("Tctl") || r.Name.Contains("Package") || r.Name == "Core (Tctl/Tdie)")),
        ("cpu.temp.ccd1", "CPU CCD1 온도", r => r.Hardware == "Cpu" && r.Type == "Temperature" && r.Name.Contains("CCD1")),
        ("cpu.power.package", "CPU 패키지 전력", r => r.Hardware == "Cpu" && r.Type == "Power" && r.Name.Contains("Package")),
        ("cpu.voltage.core", "CPU 코어 전압", r => r.Hardware == "Cpu" && r.Type == "Voltage" && (r.Name.Contains("Core") || r.Name.Contains("VID"))),
        ("gpu.hotspot", "GPU Hot Spot", r => r.Hardware.StartsWith("Gpu") && r.Type == "Temperature" && r.Name.Contains("Hot Spot")),
        ("gpu.memTemp", "GPU 메모리 온도", r => r.Hardware.StartsWith("Gpu") && r.Type == "Temperature" && r.Name.Contains("Memory")),
    ];

    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct)
    {
        var rows = ReadRows();
        Upsert(rows);
        foreach (var a in Aliases) if (!_cat.ContainsKey(a.alias)) _cat[a.alias] = new SensorInfo(a.alias, Name, "CPU 물리", a.name, "derived", "", RequiresPrivilege: true) { Status = SensorStatus.PERMISSION_REQUIRED, StatusReason = PrivReason };
        return Task.FromResult<IReadOnlyList<SensorInfo>>(_cat.Values.ToList());
    }

    private string PrivReason => _elevated ? "하드웨어/드라이버가 값을 제공하지 않습니다 (LHM 0.9.5+는 CPU 센서에 PawnIO 드라이버 필요)" : "관리자 권한 센서 도우미가 필요합니다 (Studio > 센서 > 센서 도우미)";

    private List<LhmSampler.Row> ReadRows()
    {
        // 1) elevated helper via pipe (ACL: this user only)
        try
        {
            using var c = new NamedPipeClientStream(".", HelperPipe, PipeDirection.In);
            c.Connect(150);
            using var rd = new StreamReader(c);
            var line = rd.ReadLine();
            if (line != null && JsonNode.Parse(line) is JsonArray arr)
            {
                _mode = "helper (관리자)";
                return arr.OfType<JsonObject>().Select(o => new LhmSampler.Row(o["id"]!.ToString(), o["hw"]!.ToString(), o["hwName"]!.ToString(), o["type"]!.ToString(), o["name"]!.ToString(), o["v"] is JsonValue v && v.TryGetValue<double>(out var d) ? d : null)).ToList();
            }
        }
        catch { }
        // 2) in-process (non-elevated subset)
        try
        {
            _local ??= new LhmSampler();
            _mode = _elevated ? "in-process (관리자)" : "in-process (일반 권한)";
            _err = null;
            return _local.Sample();
        }
        catch (Exception ex) { _err = ex.Message; return []; }
    }

    private void Upsert(List<LhmSampler.Row> rows)
    {
        foreach (var row in rows)
        {
            if (_cat.ContainsKey(row.Id)) continue;
            var (kind, unit) = LhmSampler.Unit(row.Type);
            var group = row.Hardware switch { "Cpu" => "CPU 물리", var h when h.StartsWith("Gpu") => "GPU 물리", "Motherboard" or "SuperIO" => "냉각·보드", "Storage" => "SSD/HDD 건강", "Memory" => "RAM", _ => "하드웨어" };
            _cat[row.Id] = new SensorInfo(row.Id, Name, group, $"{row.HardwareName} · {row.Name}", kind, unit, SourceHardwareId: row.HardwareName, RecommendedIntervalMs: row.Hardware == "Storage" ? 30_000 : 1500,
                RequiresPrivilege: row.Hardware is "Cpu" or "Motherboard" or "SuperIO");
        }
    }

    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var rows = ReadRows();
        Upsert(rows);
        var r = new List<SensorReading>(rows.Count + Aliases.Length);
        foreach (var row in rows) r.Add(new(row.Id, row.Value, row.Value is null ? (_elevated || _mode?.StartsWith("helper") == true ? SensorStatus.UNAVAILABLE : SensorStatus.PERMISSION_REQUIRED) : SensorStatus.OK));
        foreach (var a in Aliases)
        {
            var m = rows.FirstOrDefault(x => a.match(x) && x.Value is not null);
            r.Add(new(a.alias, m?.Value, m is null ? SensorStatus.PERMISSION_REQUIRED : SensorStatus.OK));
            if (m != null && _cat.TryGetValue(a.alias, out var info) && info.Unit == "") _cat[a.alias] = info with { Unit = LhmSampler.Unit(m.Type).unit, Kind = LhmSampler.Unit(m.Type).kind };
        }
        return Task.FromResult<IReadOnlyList<SensorReading>>(r);
    }

    public ProviderHealth Health() => new(Name, _err is null, $"{_mode} {_err}", _cat.Count, 0);
    public ValueTask DisposeAsync() { _local?.Dispose(); return ValueTask.CompletedTask; }
}

/// <summary>Shared LHM sampler (used in-process and by the elevated SensorHelper).</summary>
public sealed class LhmSampler : IDisposable
{
    public sealed record Row(string Id, string Hardware, string HardwareName, string Type, string Name, double? Value);
    private readonly LibreHardwareMonitor.Hardware.Computer _pc;

    public LhmSampler()
    {
        _pc = new LibreHardwareMonitor.Hardware.Computer { IsCpuEnabled = true, IsGpuEnabled = true, IsMotherboardEnabled = true, IsStorageEnabled = true, IsMemoryEnabled = true, IsControllerEnabled = true };
        _pc.Open();
    }

    public List<Row> Sample()
    {
        var rows = new List<Row>();
        void Visit(LibreHardwareMonitor.Hardware.IHardware hw)
        {
            try { hw.Update(); } catch { }
            foreach (var s in hw.Sensors)
            {
                double? v = s.Value is { } f && float.IsFinite(f) ? f : null;
                rows.Add(new Row("lhm" + s.Identifier.ToString().Replace('/', '.'), hw.HardwareType.ToString(), hw.Name, s.SensorType.ToString(), s.Name, v));
            }
            foreach (var sub in hw.SubHardware) Visit(sub);
        }
        foreach (var hw in _pc.Hardware) Visit(hw);
        return rows;
    }

    public static (string kind, string unit) Unit(string type) => type switch
    {
        "Temperature" => ("temperature", "°C"), "Load" => ("percent", "%"), "Clock" => ("frequency", "MHz"), "Power" => ("power", "W"),
        "Voltage" => ("voltage", "V"), "Current" => ("current", "A"), "Fan" => ("fan", "RPM"), "Control" => ("percent", "%"), "Level" => ("percent", "%"),
        "Data" => ("bytes.gb", "GB"), "SmallData" => ("bytes.mb", "MB"), "Throughput" => ("throughput", "B/s"), "Frequency" => ("frequency", "Hz"),
        "Energy" => ("energy", "mWh"), "Noise" => ("noise", "dBA"), "TimeSpan" => ("duration", "s"), _ => ("value", "")
    };

    public void Dispose() { try { _pc.Close(); } catch { } }
}

/// <summary>
/// Game frame metrics via Intel PresentMon (MIT, bundled in tools\ when available). Runs only while a tablet subscribes to game.*
/// sensors, captures the foreground process, and computes FPS / frametime percentiles / 1% LOW from real present events.
/// </summary>
public sealed class PresentMonSensorProvider(string toolsDir, Func<int?> foregroundPid) : ISensorProvider, IDemandAware
{
    public string Name => "presentmon";
    public int IntervalMs => 1000;
    private Process? _pm;
    private int? _pid;
    private string? _procName, _err;
    private readonly Queue<(long ts, double ms, double? displayedMs, bool dropped)> _frames = new();
    private volatile bool _demand;
    private long _pidChangedAt;
    private string Exe => Path.Combine(toolsDir, "PresentMon.exe");

    private static readonly (string id, string name, string unit)[] Ids =
    [
        ("game.fps", "FPS (presented, 5초 평균)", "fps"), ("game.displayedFps", "FPS (displayed)", "fps"), ("game.frametime", "평균 프레임타임", "ms"),
        ("game.frametime.p50", "프레임타임 p50", "ms"), ("game.frametime.p95", "프레임타임 p95", "ms"), ("game.frametime.p99", "프레임타임 p99", "ms"),
        ("game.low1", "1% LOW", "fps"), ("game.low01", "0.1% LOW", "fps"), ("game.dropped", "Dropped 프레임 (5초)", "count"), ("game.captureSec", "측정 구간", "s"),
    ];

    public void SetDemand(IReadOnlyCollection<string> ids) => _demand = ids.Any(i => i.StartsWith("game."));

    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct) => Task.FromResult<IReadOnlyList<SensorInfo>>(Ids.Select(i =>
        new SensorInfo(i.id, Name, "게임", i.name, "frames", i.unit, RequiresPrivilege: true, AccuracyNote: "측정 대상: 전면 프로세스. 1% LOW = 가장 느린 1% 프레임 평균의 역수")
        { Status = File.Exists(Exe) ? SensorStatus.OK : SensorStatus.UNSUPPORTED, StatusReason = File.Exists(Exe) ? null : "PresentMon.exe가 설치되지 않았습니다" }).ToList());

    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        if (!File.Exists(Exe)) return Task.FromResult(All(SensorStatus.UNSUPPORTED));
        if (!_demand) { Stop(); return Task.FromResult(All(SensorStatus.UNAVAILABLE)); }
        var fg = foregroundPid();
        if (fg != _pid) { _pid = fg; _pidChangedAt = Environment.TickCount64; Stop(); lock (_frames) _frames.Clear(); }
        if (_pm is null && _pid is { } pid && Environment.TickCount64 - _pidChangedAt > 2000) Start(pid);
        if (_pm is { HasExited: true }) { _err ??= "PresentMon 종료됨 (관리자 권한 또는 'Performance Log Users' 그룹 필요)"; _pm = null; return Task.FromResult(All(SensorStatus.PERMISSION_REQUIRED)); }
        List<(long ts, double ms, double? displayedMs, bool dropped)> win;
        long cut = Stopwatch.GetTimestamp() - Stopwatch.Frequency * 5;
        lock (_frames) { while (_frames.Count > 0 && _frames.Peek().ts < cut) _frames.Dequeue(); win = [.. _frames]; }
        var st = FrameStats.Compute(win.Select(f => f.ms).ToList());
        var disp = win.Where(f => f.displayedMs is > 0).Select(f => f.displayedMs!.Value).ToList();
        SensorReading R(string id, double? v) => new(id, v, v is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK, id == "game.fps" ? _procName : null);
        return Task.FromResult<IReadOnlyList<SensorReading>>(
        [
            R("game.fps", st.AvgFps), R("game.displayedFps", disp.Count >= 20 ? 1000.0 / disp.Average() : null), R("game.frametime", st.AvgFrameMs),
            R("game.frametime.p50", st.P50), R("game.frametime.p95", st.P95), R("game.frametime.p99", st.P99), R("game.low1", st.Low1), R("game.low01", st.Low01),
            R("game.dropped", win.Count > 0 ? win.Count(f => f.dropped) : null), R("game.captureSec", win.Count > 0 ? st.DurationSec : null),
        ]);
    }

    private IReadOnlyList<SensorReading> All(SensorStatus s) => Ids.Select(i => new SensorReading(i.id, null, s)).ToList();

    private void Start(int pid)
    {
        try
        {
            using (var p = Process.GetProcessById(pid)) _procName = p.ProcessName;
            if (_procName is "explorer" or "TrayControlDeck.Studio" or "TrayControlDeck.Engine") return;
            var psi = new ProcessStartInfo(Exe) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
            foreach (var a in new[] { "--process_id", pid.ToString(), "--output_stdout", "--no_console_stats", "--stop_existing_session", "--session_name", "TrayDeckPM", "--v1_metrics", "--terminate_on_proc_exit" }) psi.ArgumentList.Add(a);
            _pm = Process.Start(psi);
            if (_pm is null) return;
            _ = Task.Run(() => ReadCsv(_pm));
            _err = null;
        }
        catch (Exception ex) { _err = ex.Message; _pm = null; }
    }

    private void ReadCsv(Process pm)
    {
        try
        {
            string? header = null; int iMs = -1, iDisp = -1, iDrop = -1;
            while (pm.StandardOutput.ReadLine() is { } line)
            {
                var cols = line.Split(',');
                if (header is null)
                {
                    if (!line.Contains("Application")) continue;
                    header = line;
                    iMs = Array.FindIndex(cols, c => c is "MsBetweenPresents" or "FrameTime");
                    iDisp = Array.FindIndex(cols, c => c is "MsBetweenDisplayChange" or "DisplayedTime");
                    iDrop = Array.FindIndex(cols, c => c is "Dropped" or "FrameType" );
                    continue;
                }
                if (iMs < 0 || cols.Length <= iMs) continue;
                if (!double.TryParse(cols[iMs], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var ms)) continue;
                double? disp = iDisp >= 0 && iDisp < cols.Length && double.TryParse(cols[iDisp], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var dd) ? dd : null;
                bool dropped = iDrop >= 0 && iDrop < cols.Length && cols[iDrop] == "1";
                lock (_frames) { _frames.Enqueue((Stopwatch.GetTimestamp(), ms, disp, dropped)); while (_frames.Count > 20_000) _frames.Dequeue(); }
            }
        }
        catch { }
    }

    private void Stop()
    {
        try { if (_pm is { HasExited: false }) _pm.Kill(true); } catch { }
        _pm?.Dispose(); _pm = null;
    }

    public ProviderHealth Health() => new(Name, _err is null && File.Exists(Exe), _err ?? (File.Exists(Exe) ? (_pm != null ? "측정 중: " + _procName : "대기 (game.* 구독 시 시작)") : "PresentMon.exe 없음"), Ids.Length, 0);
    public ValueTask DisposeAsync() { Stop(); return ValueTask.CompletedTask; }
}
