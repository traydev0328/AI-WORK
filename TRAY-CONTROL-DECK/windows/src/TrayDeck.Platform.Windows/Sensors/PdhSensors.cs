using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Telemetry;

namespace TrayDeck.Platform.Windows.Sensors;

/// <summary>
/// Windows performance counters read in bulk per category (ReadCategory) and calculated from consecutive raw samples,
/// so rates are true deltas over measured time. Missing categories → UNSUPPORTED (never 0).
/// </summary>
public sealed class PdhSensorProvider : ISensorProvider
{
    public string Name => "pdh";
    public int IntervalMs => 1000;
    private readonly Dictionary<string, CounterSample> _prev = [];
    private readonly List<SensorInfo> _catalog = [];
    private readonly HashSet<string> _available = [];
    private double _lastReadMs;
    private string? _lastError;
    private int _logicalCpus;

    private sealed record Spec(string Category, string Counter, string? Instance, string SensorId, string Group, string Name, string Kind, string Unit, double Scale = 1);

    private static readonly Spec[] Singles =
    [
        new("Processor Information", "% Processor Utility", "_Total", "cpu.usage.total", "CPU", "CPU 전체 사용률 (작업 관리자 기준)", "percent", "%"),
        new("Processor Information", "% User Time", "_Total", "cpu.usage.user", "CPU", "사용자 시간", "percent", "%"),
        new("Processor Information", "% Privileged Time", "_Total", "cpu.usage.kernel", "CPU", "커널 시간", "percent", "%"),
        new("Processor Information", "% Idle Time", "_Total", "cpu.usage.idle", "CPU", "Idle", "percent", "%"),
        new("Processor Information", "% Interrupt Time", "_Total", "cpu.interrupt.pct", "CPU", "인터럽트 시간", "percent", "%"),
        new("Processor Information", "% DPC Time", "_Total", "cpu.dpc.pct", "CPU", "DPC 시간", "percent", "%"),
        new("Processor Information", "Interrupts/sec", "_Total", "cpu.interrupts", "CPU", "인터럽트율", "rate", "count/s"),
        new("Processor Information", "% Processor Performance", "_Total", "cpu.perf.pct", "CPU", "성능 비율 (기본 클럭 대비)", "percent", "%"),
        new("Processor Information", "Processor Frequency", "_Total", "cpu.clock.base", "CPU", "기본 클럭", "frequency", "MHz"),
        new("System", "Processor Queue Length", null, "cpu.queue", "CPU", "프로세서 큐", "count", "count"),
        new("System", "Context Switches/sec", null, "cpu.ctxswitch", "CPU", "컨텍스트 전환", "rate", "count/s"),
        new("System", "Processes", null, "sys.processes", "시스템", "프로세스 수", "count", "count"),
        new("System", "Threads", null, "sys.threads", "시스템", "스레드 수", "count", "count"),
        new("System", "System Up Time", null, "sys.uptime", "시스템", "업타임", "duration", "s"),
        new("Memory", "Committed Bytes", null, "mem.committed", "RAM", "커밋", "bytes", "B"),
        new("Memory", "Commit Limit", null, "mem.commitLimit", "RAM", "커밋 한도", "bytes", "B"),
        new("Memory", "Cache Bytes", null, "mem.cached", "RAM", "캐시", "bytes", "B"),
        new("Memory", "Pool Paged Bytes", null, "mem.pagedPool", "RAM", "페이지 풀", "bytes", "B"),
        new("Memory", "Pool Nonpaged Bytes", null, "mem.nonpagedPool", "RAM", "비페이지 풀", "bytes", "B"),
        new("Memory", "Page Faults/sec", null, "mem.pageFaults", "RAM", "페이지 폴트", "rate", "count/s"),
        new("Memory", "Page Reads/sec", null, "mem.pageReads", "RAM", "페이지 읽기", "rate", "count/s"),
        new("Memory", "Page Writes/sec", null, "mem.pageWrites", "RAM", "페이지 쓰기", "rate", "count/s"),
    ];

    private static readonly (string counter, string suffix, string name, string kind, string unit, double scale)[] DiskCounters =
    [
        ("Disk Read Bytes/sec", "read", "읽기 속도", "throughput", "B/s", 1), ("Disk Write Bytes/sec", "write", "쓰기 속도", "throughput", "B/s", 1),
        ("Disk Reads/sec", "readIops", "읽기 IOPS", "rate", "count/s", 1), ("Disk Writes/sec", "writeIops", "쓰기 IOPS", "rate", "count/s", 1),
        ("% Idle Time", "idlePct", "유휴 시간", "percent", "%", 1), ("Avg. Disk sec/Read", "readLatency", "평균 읽기 지연", "latency", "ms", 1000),
        ("Avg. Disk sec/Write", "writeLatency", "평균 쓰기 지연", "latency", "ms", 1000), ("Current Disk Queue Length", "queue", "큐 깊이", "count", "count", 1),
    ];

    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct)
    {
        _catalog.Clear(); _available.Clear();
        foreach (var s in Singles)
        {
            bool ok = Exists(s.Category, s.Counter);
            if (ok) _available.Add(s.SensorId);
            _catalog.Add(new SensorInfo(s.SensorId, Name, s.Group, s.Name, s.Kind, s.Unit) { Status = ok ? SensorStatus.OK : SensorStatus.UNSUPPORTED });
        }
        _catalog.Add(new SensorInfo("cpu.clock.effective", Name, "CPU", "유효 클럭 (기본×성능 비율)", "frequency", "MHz", AccuracyNote: "Processor Frequency × % Processor Performance"));
        _logicalCpus = Environment.ProcessorCount;
        for (int i = 0; i < _logicalCpus; i++) _catalog.Add(new SensorInfo($"cpu.usage.core.{i}", Name, "CPU 코어", $"논리 코어 {i}", "percent", "%"));
        foreach (var id in new[] { ("mem.total", "전체 메모리", "bytes", "B"), ("mem.used", "사용 메모리", "bytes", "B"), ("mem.available", "사용 가능", "bytes", "B"), ("mem.load", "메모리 사용률", "percent", "%") })
            _catalog.Add(new SensorInfo(id.Item1, Name, "RAM", id.Item2, id.Item3, id.Item4));
        foreach (var d in DriveInfo.GetDrives().Where(d => d.IsReady && d.DriveType is DriveType.Fixed or DriveType.Removable))
        {
            var k = d.Name[..1].ToUpperInvariant();
            foreach (var (s, n, u) in new[] { ("total", "전체", "B"), ("used", "사용", "B"), ("free", "여유", "B"), ("usedPct", "사용률", "%") })
                _catalog.Add(new SensorInfo($"drive.{k}.{s}", Name, "드라이브", $"{k}: {n} ({d.DriveFormat}, {d.DriveType})", s == "usedPct" ? "percent" : "bytes", u, RecommendedIntervalMs: 10_000));
        }
        foreach (var inst in Instances("PhysicalDisk").Where(i => i != "_Total"))
        {
            var key = DiskKey(inst);
            foreach (var c in DiskCounters) _catalog.Add(new SensorInfo($"disk.{key}.{c.suffix}", Name, "디스크 성능", $"디스크 {inst} {c.name}", c.kind, c.unit, SourceHardwareId: inst));
            _catalog.Add(new SensorInfo($"disk.{key}.activePct", Name, "디스크 성능", $"디스크 {inst} 활성 시간", "percent", "%", SourceHardwareId: inst));
        }
        foreach (var t in new[] { ("read", "읽기 합계"), ("write", "쓰기 합계") }) _catalog.Add(new SensorInfo($"disk.total.{t.Item1}", Name, "디스크 성능", "전체 디스크 " + t.Item2, "throughput", "B/s"));
        bool gpuEng = PerformanceCounterCategory.Exists("GPU Engine");
        foreach (var e in new[] { ("3d", "3D"), ("copy", "Copy"), ("videoDecode", "Video Decode"), ("videoEncode", "Video Encode"), ("compute", "Compute") })
            _catalog.Add(new SensorInfo($"gpu.pdh.{e.Item1}", Name, "GPU 부하", $"GPU {e.Item2} 엔진 (WDDM, 모든 GPU 합산 최대)", "percent", "%", AccuracyNote: "Windows GPU Engine 카운터 — 작업 관리자와 동일 출처") { Status = gpuEng ? SensorStatus.OK : SensorStatus.UNSUPPORTED });
        bool gpuMem = PerformanceCounterCategory.Exists("GPU Adapter Memory");
        _catalog.Add(new SensorInfo("gpu.pdh.dedicatedUsed", Name, "GPU 메모리", "GPU 전용 메모리 사용", "bytes", "B") { Status = gpuMem ? SensorStatus.OK : SensorStatus.UNSUPPORTED });
        _catalog.Add(new SensorInfo("gpu.pdh.sharedUsed", Name, "GPU 메모리", "GPU 공유 메모리 사용", "bytes", "B") { Status = gpuMem ? SensorStatus.OK : SensorStatus.UNSUPPORTED });
        _catalog.Add(new SensorInfo("sys.battery", Name, "시스템", "배터리", "percent", "%"));
        _catalog.Add(new SensorInfo("sys.acPower", Name, "시스템", "AC 전원 연결", "bool", "bool"));
        return Task.FromResult<IReadOnlyList<SensorInfo>>(_catalog);
    }

    private static string DiskKey(string inst) => inst.Split(' ')[0]; // "0 C:" → "0"
    private static bool Exists(string cat, string counter) { try { return PerformanceCounterCategory.Exists(cat) && PerformanceCounterCategory.CounterExists(counter, cat); } catch { return false; } }
    private static string[] Instances(string cat) { try { return new PerformanceCounterCategory(cat).GetInstanceNames(); } catch { return []; } }

    private double? Calc(string key, CounterSample cur)
    {
        double? v = null;
        if (_prev.TryGetValue(key, out var prev))
        {
            try { v = CounterSample.Calculate(prev, cur); } catch { }
        }
        else if (cur.CounterType is PerformanceCounterType.NumberOfItems32 or PerformanceCounterType.NumberOfItems64 or PerformanceCounterType.NumberOfItemsHEX32 or PerformanceCounterType.NumberOfItemsHEX64)
            v = cur.RawValue;
        _prev[key] = cur;
        return v is { } d && double.IsFinite(d) ? d : null;
    }

    private Dictionary<string, InstanceDataCollection>? Read(string cat)
    {
        try
        {
            var data = new PerformanceCounterCategory(cat).ReadCategory();
            var d = new Dictionary<string, InstanceDataCollection>(StringComparer.OrdinalIgnoreCase);
            foreach (System.Collections.DictionaryEntry e in data) d[(string)e.Key] = (InstanceDataCollection)e.Value!;
            return d;
        }
        catch { return null; }
    }

    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var r = new List<SensorReading>(256);
        var cats = new Dictionary<string, Dictionary<string, InstanceDataCollection>?>();
        Dictionary<string, InstanceDataCollection>? Cat(string c) => cats.TryGetValue(c, out var v) ? v : cats[c] = Read(c);

        foreach (var s in Singles)
        {
            if (!_available.Contains(s.SensorId)) { r.Add(new(s.SensorId, null, SensorStatus.UNSUPPORTED)); continue; }
            var cat = Cat(s.Category);
            if (cat is null || !cat.TryGetValue(s.Counter, out var idc)) { r.Add(new(s.SensorId, null, SensorStatus.UNAVAILABLE)); continue; }
            var inst = s.Instance ?? "systemdiagnosticsperfcounterlibsingleinstance";
            var sample = idc.Contains(inst) ? idc[inst]?.Sample : idc.Values.Cast<InstanceData>().FirstOrDefault()?.Sample;
            if (sample is null) { r.Add(new(s.SensorId, null, SensorStatus.UNAVAILABLE)); continue; }
            var v = Calc(s.SensorId, sample.Value);
            if (v is { } d && s.Unit == "%") v = Math.Clamp(d, 0, 100);
            r.Add(new(s.SensorId, v * s.Scale, v is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
        }
        var baseClk = r.FirstOrDefault(x => x.SensorId == "cpu.clock.base").Value;
        var perf = r.FirstOrDefault(x => x.SensorId == "cpu.perf.pct").Value;
        r.Add(new("cpu.clock.effective", baseClk is { } b && perf is { } p ? b * p / 100.0 : null, baseClk is null || perf is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));

        // per-core utility: instances "0,0".."0,N"
        if (Cat("Processor Information") is { } pi && pi.TryGetValue("% Processor Utility", out var util))
        {
            int idx = 0;
            foreach (var inst in util.Keys.Cast<string>().Where(k => !k.Contains("_Total")).OrderBy(k => k.Split(',')[0].PadLeft(3, '0') + k.Split(',').Last().PadLeft(4, '0')))
            {
                if (idx >= _logicalCpus) break;
                var v = Calc("core." + inst, util[inst].Sample);
                r.Add(new($"cpu.usage.core.{idx}", v is { } d ? Math.Clamp(d, 0, 100) : null, v is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
                idx++;
            }
        }

        // memory via GlobalMemoryStatusEx
        var ms = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<MEMORYSTATUSEX>() };
        if (GlobalMemoryStatusEx(ref ms))
        {
            r.Add(new("mem.total", ms.ullTotalPhys, SensorStatus.OK)); r.Add(new("mem.available", ms.ullAvailPhys, SensorStatus.OK));
            r.Add(new("mem.used", ms.ullTotalPhys - ms.ullAvailPhys, SensorStatus.OK)); r.Add(new("mem.load", 100.0 * (ms.ullTotalPhys - ms.ullAvailPhys) / ms.ullTotalPhys, SensorStatus.OK));
        }

        foreach (var d in DriveInfo.GetDrives())
        {
            try
            {
                if (!d.IsReady || d.DriveType is not (DriveType.Fixed or DriveType.Removable)) continue;
                var k = d.Name[..1].ToUpperInvariant();
                r.Add(new($"drive.{k}.total", d.TotalSize, SensorStatus.OK)); r.Add(new($"drive.{k}.free", d.AvailableFreeSpace, SensorStatus.OK));
                r.Add(new($"drive.{k}.used", d.TotalSize - d.TotalFreeSpace, SensorStatus.OK)); r.Add(new($"drive.{k}.usedPct", 100.0 * (d.TotalSize - d.TotalFreeSpace) / d.TotalSize, SensorStatus.OK));
            }
            catch { }
        }

        if (Cat("PhysicalDisk") is { } pd)
        {
            double totR = 0, totW = 0; bool any = false;
            foreach (var c in DiskCounters)
            {
                if (!pd.TryGetValue(c.counter, out var idc)) continue;
                foreach (string inst in idc.Keys)
                {
                    if (inst == "_Total") continue;
                    var key = DiskKey(inst);
                    var v = Calc($"disk.{inst}.{c.counter}", idc[inst].Sample);
                    if (v is { } dv && c.suffix == "idlePct") { dv = Math.Clamp(dv, 0, 100); r.Add(new($"disk.{key}.activePct", 100 - dv, SensorStatus.OK)); v = dv; }
                    r.Add(new($"disk.{key}.{c.suffix}", v * c.scale, v is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
                    if (v is { } x) { any = true; if (c.suffix == "read") totR += x; if (c.suffix == "write") totW += x; }
                }
            }
            r.Add(new("disk.total.read", any ? totR : null, any ? SensorStatus.OK : SensorStatus.UNAVAILABLE));
            r.Add(new("disk.total.write", any ? totW : null, any ? SensorStatus.OK : SensorStatus.UNAVAILABLE));
        }

        if (Cat("GPU Engine") is { } ge && ge.TryGetValue("Utilization Percentage", out var gu))
        {
            // per (adapter luid, engine type) sum of process utilisation, then max across adapters (same as Task Manager)
            var sums = new Dictionary<(string luid, string eng), double>();
            foreach (string inst in gu.Keys)
            {
                var v = Calc("gpu." + inst, gu[inst].Sample);
                if (v is null) continue;
                var luid = Between(inst, "luid_", "_phys"); var eng = inst[(inst.LastIndexOf("engtype_", StringComparison.Ordinal) + 8)..];
                sums[(luid, eng)] = sums.GetValueOrDefault((luid, eng)) + v.Value;
            }
            foreach (var (id, eng) in new[] { ("3d", "3D"), ("copy", "Copy"), ("videoDecode", "VideoDecode"), ("videoEncode", "VideoEncode"), ("compute", "Compute") })
            {
                var vals = sums.Where(kv => kv.Key.eng.StartsWith(eng, StringComparison.OrdinalIgnoreCase)).GroupBy(kv => kv.Key.luid).Select(g => g.Sum(x => x.Value)).ToList();
                r.Add(new($"gpu.pdh.{id}", vals.Count > 0 ? Math.Clamp(vals.Max(), 0, 100) : (sums.Count > 0 ? 0 : null), sums.Count > 0 ? SensorStatus.OK : SensorStatus.UNAVAILABLE));
            }
        }
        if (Cat("GPU Adapter Memory") is { } gm)
        {
            double? Sum(string counter) => gm.TryGetValue(counter, out var c) ? c.Values.Cast<InstanceData>().Sum(i => (double)i.RawValue) : null;
            var ded = Sum("Dedicated Usage"); var sh = Sum("Shared Usage");
            r.Add(new("gpu.pdh.dedicatedUsed", ded, ded is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
            r.Add(new("gpu.pdh.sharedUsed", sh, sh is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
        }

        var ps = System.Windows.Forms.SystemInformation.PowerStatus;
        bool hasBattery = ps.BatteryChargeStatus != System.Windows.Forms.BatteryChargeStatus.NoSystemBattery && ps.BatteryChargeStatus != System.Windows.Forms.BatteryChargeStatus.Unknown;
        r.Add(new("sys.battery", hasBattery ? ps.BatteryLifePercent * 100 : null, hasBattery ? SensorStatus.OK : SensorStatus.UNSUPPORTED));
        r.Add(new("sys.acPower", ps.PowerLineStatus == System.Windows.Forms.PowerLineStatus.Online ? 1 : ps.PowerLineStatus == System.Windows.Forms.PowerLineStatus.Offline ? 0 : null,
            ps.PowerLineStatus == System.Windows.Forms.PowerLineStatus.Unknown ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
        _lastReadMs = sw.Elapsed.TotalMilliseconds;
        return Task.FromResult<IReadOnlyList<SensorReading>>(r);
    }

    private static string Between(string s, string a, string b)
    {
        int i = s.IndexOf(a, StringComparison.Ordinal); if (i < 0) return "";
        i += a.Length; int j = s.IndexOf(b, i, StringComparison.Ordinal);
        return j < 0 ? s[i..] : s[i..j];
    }

    public ProviderHealth Health() => new(Name, _lastError is null, _lastError, _catalog.Count, _lastReadMs);
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;

    [StructLayout(LayoutKind.Sequential)]
    private struct MEMORYSTATUSEX { public uint dwLength, dwMemoryLoad; public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual; }
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);
}

/// <summary>Per-adapter RX/TX rate from cumulative counters (reset/wrap safe), link speed, errors, status.</summary>
public sealed class NetworkSensorProvider : ISensorProvider
{
    public string Name => "network";
    public int IntervalMs => 1000;
    private readonly CounterRate _rate = new();
    private List<SensorInfo> _cat = [];

    private static IEnumerable<NetworkInterface> Nics() => NetworkInterface.GetAllNetworkInterfaces()
        .Where(n => n.NetworkInterfaceType is not (NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel) && !n.Description.Contains("Filter", StringComparison.OrdinalIgnoreCase));

    private static string Key(NetworkInterface n) => new string(n.Name.Select(c => char.IsLetterOrDigit(c) ? c : '_').ToArray());

    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct)
    {
        _cat = [new("net.total.rx", Name, "네트워크", "수신 합계 (물리 어댑터)", "throughput", "B/s", AccuracyNote: "현재 송수신량이며 인터넷 회선 최대 속도가 아님"),
                new("net.total.tx", Name, "네트워크", "송신 합계 (물리 어댑터)", "throughput", "B/s")];
        foreach (var n in Nics())
        {
            var k = Key(n);
            foreach (var (s, nm, kind, unit) in new[] { ("rx", "수신", "throughput", "B/s"), ("tx", "송신", "throughput", "B/s"), ("rxPackets", "수신 패킷", "rate", "count/s"), ("txPackets", "송신 패킷", "rate", "count/s"),
                ("rxTotal", "누적 수신", "bytes", "B"), ("txTotal", "누적 송신", "bytes", "B"), ("linkSpeed", "링크 속도", "bitrate", "bps"), ("errors", "오류", "count", "count"), ("discards", "폐기", "count", "count"), ("up", "연결 상태", "bool", "bool") })
                _cat.Add(new($"net.{k}.{s}", Name, "네트워크", $"{n.Name} {nm}", kind, unit, SourceHardwareId: n.Id));
        }
        return Task.FromResult<IReadOnlyList<SensorInfo>>(_cat);
    }

    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var r = new List<SensorReading>();
        double trx = 0, ttx = 0; bool have = false;
        foreach (var n in Nics())
        {
            var k = Key(n);
            try
            {
                var st = n.GetIPStatistics();
                var rx = _rate.Rate(k + "rx", st.BytesReceived); var tx = _rate.Rate(k + "tx", st.BytesSent);
                r.Add(new($"net.{k}.rx", rx, rx is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
                r.Add(new($"net.{k}.tx", tx, tx is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
                var prx = _rate.Rate(k + "prx", st.UnicastPacketsReceived + st.NonUnicastPacketsReceived); var ptx = _rate.Rate(k + "ptx", st.UnicastPacketsSent + st.NonUnicastPacketsSent);
                r.Add(new($"net.{k}.rxPackets", prx, prx is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK)); r.Add(new($"net.{k}.txPackets", ptx, ptx is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK));
                r.Add(new($"net.{k}.rxTotal", st.BytesReceived, SensorStatus.OK)); r.Add(new($"net.{k}.txTotal", st.BytesSent, SensorStatus.OK));
                r.Add(new($"net.{k}.linkSpeed", n.Speed > 0 ? n.Speed : null, n.Speed > 0 ? SensorStatus.OK : SensorStatus.UNAVAILABLE));
                r.Add(new($"net.{k}.errors", st.IncomingPacketsWithErrors + st.OutgoingPacketsWithErrors, SensorStatus.OK));
                r.Add(new($"net.{k}.discards", st.IncomingPacketsDiscarded + st.OutgoingPacketsDiscarded, SensorStatus.OK));
                r.Add(new($"net.{k}.up", n.OperationalStatus == OperationalStatus.Up ? 1 : 0, SensorStatus.OK));
                bool physical = n.NetworkInterfaceType is NetworkInterfaceType.Ethernet or NetworkInterfaceType.Wireless80211 or NetworkInterfaceType.GigabitEthernet
                    && !n.Description.Contains("Virtual", StringComparison.OrdinalIgnoreCase) && !n.Description.Contains("Hyper-V", StringComparison.OrdinalIgnoreCase);
                if (physical && rx is not null && tx is not null) { trx += rx.Value; ttx += tx.Value; have = true; }
            }
            catch { r.Add(new($"net.{k}.rx", null, SensorStatus.ERROR)); }
        }
        r.Add(new("net.total.rx", have ? trx : null, have ? SensorStatus.OK : SensorStatus.UNAVAILABLE));
        r.Add(new("net.total.tx", have ? ttx : null, have ? SensorStatus.OK : SensorStatus.UNAVAILABLE));
        return Task.FromResult<IReadOnlyList<SensorReading>>(r);
    }

    public ProviderHealth Health() => new(Name, true, null, _cat.Count, 0);
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

/// <summary>Process sampling (CPU% normalised by logical cores, working set, private bytes, threads, handles).</summary>
public sealed class ProcessTracker
{
    private readonly Dictionary<int, (TimeSpan cpu, long ticks)> _prev = [];
    private List<ProcInfo> _last = [];
    private long _lastSample;
    private readonly object _lock = new();

    public IReadOnlyList<ProcInfo> Sample()
    {
        lock (_lock)
        {
            if (Environment.TickCount64 - _lastSample < 1500 && _last.Count > 0) return _last;
            var now = Stopwatch.GetTimestamp();
            var list = new List<ProcInfo>();
            var seen = new HashSet<int>();
            foreach (var p in Process.GetProcesses())
            {
                try
                {
                    if (p.Id == 0) continue;
                    var cpu = p.TotalProcessorTime;
                    seen.Add(p.Id);
                    double pct = 0;
                    if (_prev.TryGetValue(p.Id, out var pr))
                    {
                        var dt = (now - pr.ticks) / (double)Stopwatch.Frequency;
                        if (dt > 0) pct = (cpu - pr.cpu).TotalSeconds / dt / Environment.ProcessorCount * 100;
                    }
                    _prev[p.Id] = (cpu, now);
                    DateTime? start = null; try { start = p.StartTime.ToUniversalTime(); } catch { }
                    list.Add(new ProcInfo(p.Id, p.ProcessName, Math.Clamp(pct, 0, 100), p.WorkingSet64, p.PrivateMemorySize64, p.Threads.Count, p.HandleCount, start));
                }
                catch { /* access denied for protected processes */ }
                finally { p.Dispose(); }
            }
            foreach (var k in _prev.Keys.Where(k => !seen.Contains(k)).ToList()) _prev.Remove(k);
            _lastSample = Environment.TickCount64;
            return _last = list;
        }
    }

    public IReadOnlyList<ProcInfo> Top(int n) => Sample().OrderByDescending(p => p.CpuPercent).ThenByDescending(p => p.WorkingSet).Take(n).ToList();
}

public sealed class ProcessSensorProvider(ProcessTracker tracker) : ISensorProvider
{
    public string Name => "process";
    public int IntervalMs => 2000;
    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct) => Task.FromResult<IReadOnlyList<SensorInfo>>(
    [
        new("proc.top", Name, "프로세스", "CPU 상위 프로세스 (텍스트)", "text", "", RecommendedIntervalMs: 2000, AccuracyNote: "CPU%는 논리 코어 수로 정규화(작업 관리자 방식)"),
        new("proc.count", Name, "프로세스", "프로세스 수", "count", "count", RecommendedIntervalMs: 2000),
        new("proc.top.cpu", Name, "프로세스", "최상위 프로세스 CPU", "percent", "%", RecommendedIntervalMs: 2000),
    ]);
    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var all = tracker.Sample();
        var top = all.OrderByDescending(p => p.CpuPercent).ThenByDescending(p => p.WorkingSet).Take(6).ToList();
        var text = string.Join('\n', top.Select(p => $"{p.Name,-18} {p.CpuPercent,5:F1}%  {p.WorkingSet / 1048576.0,6:F0} MiB"));
        return Task.FromResult<IReadOnlyList<SensorReading>>(
        [
            new("proc.top", top.Count, SensorStatus.OK, text), new("proc.count", all.Count, SensorStatus.OK),
            new("proc.top.cpu", top.FirstOrDefault()?.CpuPercent, top.Count > 0 ? SensorStatus.OK : SensorStatus.UNAVAILABLE)
        ]);
    }
    public ProviderHealth Health() => new(Name, true, null, 3, 0);
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}
