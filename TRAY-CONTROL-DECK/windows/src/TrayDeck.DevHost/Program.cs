// TRAY Control Deck — DEV/TEST HOST (not shipped). Runs the real cross-platform engine core on Linux/macOS with
// an honest headless platform (OS actions report CAPABILITY_UNSUPPORTED) and real /proc sensors, so the Android
// client and the protocol can be integration-tested without a Windows PC.
using System.Text.Json.Nodes;
using TrayDeck.Core.Engine;
using TrayDeck.Core.Ipc;
using TrayDeck.Core.Model;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Security;
using TrayDeck.Core.Telemetry;

var argsMap = args.Select(a => a.Split('=', 2)).ToDictionary(a => a[0].TrimStart('-'), a => a.Length > 1 ? a[1] : "true");
if (argsMap.TryGetValue("dump-default", out var dumpPath))
{
    File.WriteAllText(dumpPath, TrayDeck.Core.Protocol.Json.Serialize(DefaultProfileFactory.Create(), true));
    return;
}
var data = argsMap.GetValueOrDefault("data", Path.Combine(Path.GetTempPath(), "traydeck-devhost"));
int port = int.Parse(argsMap.GetValueOrDefault("port", "43728"));
bool autoApprove = argsMap.ContainsKey("auto-approve");
var qrOut = argsMap.GetValueOrDefault("qr-out");

var platform = new DevPlatform(data);
await using var engine = new EngineHost(platform, new EngineOptions { DataRoot = data, Port = port, EnableMdns = !argsMap.ContainsKey("no-mdns"), AutoApprovePairing = autoApprove ? _ => true : null });
await engine.StartAsync();
await using var ipc = new IpcServer(EngineIpc.PipeName("dev"));
EngineIpc.Register(ipc, engine);
ipc.Start();

if (argsMap.ContainsKey("add-video") && File.Exists(argsMap["add-video"]))
{
    // attach a real video asset to a tile on the MEDIA page for sync tests
    var info = engine.Assets.Import(argsMap["add-video"]);
    var draft = engine.Profiles.GetDraft(engine.ActiveProfileId)!;
    var media = draft.Pages.First(p => p.PageId == "media");
    media.Tiles.RemoveAll(t => t.TileId == "m-viz");
    media.Tiles.Add(new Tile { TileId = "m-video", Kind = TileKinds.Video, Row = 2, Col = 0, ColSpan = 2, Label = "영상", Media = new MediaTileConfig { AssetHash = info.Hash, Mode = "tileLoop" } });
    var r = engine.Apply(draft, "dev: video tile");
    Console.WriteLine($"video asset {info.Hash[..12]} applied={r.ok} rev={r.revision}");
}

var t = engine.Pairing.Start();
PairingService.TicketLifetime = TimeSpan.FromMinutes(10);
t = engine.Pairing.Start();
var qr = EngineIpc.QrPayload(engine, t).ToJsonString();
Console.WriteLine("QR_PAYLOAD " + qr);
if (qrOut != null) File.WriteAllText(qrOut, qr);
engine.Events += ev => { if (ev.Type is "pairing.request" or "device.connected" or "device.disconnected" or "profile.ack" or "profile.nack" or "action.result") Console.WriteLine($"EVENT {ev.Type} {ev.Body.ToJsonString()}"); };
Console.WriteLine($"DevHost listening on {engine.Server.Port} ({engine.Server.StartError ?? "ok"}). Ctrl+C to stop.");
var done = new TaskCompletionSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; done.TrySetResult(); };
AppDomain.CurrentDomain.ProcessExit += (_, _) => done.TrySetResult();
await done.Task;

sealed class DevPlatform : UnsupportedPlatform
{
    public DevPlatform(string data)
    {
        Secrets = new FileKeyProtector(Path.Combine(data, "security", "dev.key"));
        SensorProviders = [new ProcSensorProvider()];
    }
    public override string Name => "dev-headless-linux";
}

/// <summary>Real Linux sensors from /proc (CPU, memory, network). Reports UNSUPPORTED when /proc is absent.</summary>
sealed class ProcSensorProvider : ISensorProvider
{
    public string Name => "procfs";
    public int IntervalMs => 1000;
    private (long idle, long total)? _cpu;
    private readonly CounterRate _rates = new();
    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct) => Task.FromResult<IReadOnlyList<SensorInfo>>(
    [
        new("cpu.usage.total", Name, "CPU", "CPU 전체 사용률", "percent", "%"),
        new("mem.load", Name, "RAM", "메모리 사용률", "percent", "%"),
        new("mem.used", Name, "RAM", "사용 메모리", "bytes", "B"),
        new("mem.total", Name, "RAM", "전체 메모리", "bytes", "B"),
        new("net.total.rx", Name, "네트워크", "수신 합계", "throughput", "B/s"),
        new("net.total.tx", Name, "네트워크", "송신 합계", "throughput", "B/s"),
        new("sys.uptime", Name, "시스템", "업타임", "duration", "s"),
    ]);

    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var list = new List<SensorReading>();
        if (!File.Exists("/proc/stat")) return Task.FromResult<IReadOnlyList<SensorReading>>([new("cpu.usage.total", null, SensorStatus.UNSUPPORTED)]);
        var f = File.ReadLines("/proc/stat").First().Split(' ', StringSplitOptions.RemoveEmptyEntries).Skip(1).Select(long.Parse).ToArray();
        long idle = f[3] + f[4], total = f.Sum();
        if (_cpu is { } p && total > p.total) list.Add(new("cpu.usage.total", 100.0 * (1 - (idle - p.idle) / (double)(total - p.total)), SensorStatus.OK));
        _cpu = (idle, total);
        var mem = File.ReadLines("/proc/meminfo").Select(l => l.Split(':')).ToDictionary(a => a[0], a => long.Parse(a[1].Trim().Split(' ')[0]) * 1024);
        long mt = mem["MemTotal"], ma = mem["MemAvailable"];
        list.Add(new("mem.total", mt, SensorStatus.OK)); list.Add(new("mem.used", mt - ma, SensorStatus.OK)); list.Add(new("mem.load", 100.0 * (mt - ma) / mt, SensorStatus.OK));
        long rx = 0, tx = 0;
        foreach (var l in File.ReadLines("/proc/net/dev").Skip(2))
        {
            var parts = l.Split(':'); if (parts[0].Trim() == "lo") continue;
            var n = parts[1].Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(long.Parse).ToArray();
            rx += n[0]; tx += n[8];
        }
        if (_rates.Rate("rx", rx) is { } r1) list.Add(new("net.total.rx", r1, SensorStatus.OK));
        if (_rates.Rate("tx", tx) is { } r2) list.Add(new("net.total.tx", r2, SensorStatus.OK));
        list.Add(new("sys.uptime", double.Parse(File.ReadAllText("/proc/uptime").Split(' ')[0], System.Globalization.CultureInfo.InvariantCulture), SensorStatus.OK));
        return Task.FromResult<IReadOnlyList<SensorReading>>(list);
    }
    public ProviderHealth Health() => new(Name, File.Exists("/proc/stat"), null, 7, 0);
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}
