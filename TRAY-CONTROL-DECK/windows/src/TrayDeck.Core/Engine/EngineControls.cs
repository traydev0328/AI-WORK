using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using TrayDeck.Core.Model;
using TrayDeck.Core.Network;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Telemetry;

namespace TrayDeck.Core.Engine;

/// <summary>Continuous controls (spec §05.3, §12.2): latest-value coalescing, out-of-order drop, release watchdog.</summary>
public sealed partial class EngineHost
{
    private readonly ConcurrentDictionary<string, long> _controlSeq = new();
    private readonly ConcurrentDictionary<string, Coalescer> _coalescers = new();
    private readonly ConcurrentDictionary<string, JoyState> _joy = new();
    private DateTime _lastLockedNotice;
    public static readonly TimeSpan ControlWatchdog = TimeSpan.FromMilliseconds(1000);

    private sealed class JoyState
    {
        public double X, Y;
        public long LastTick = Environment.TickCount64;
        public readonly HashSet<string> HeldKeys = [];
        public bool DragHeld;
        public string Target = "arrows";
        public double Speed = 1;
        public Task? MouseLoop;
        public readonly object Lock = new();
    }

    private sealed class Coalescer(Func<double, Task> apply)
    {
        private double _latest;
        private int _pending;
        private int _running;
        public void Push(double v)
        {
            Volatile.Write(ref _latest, v);
            Interlocked.Exchange(ref _pending, 1);
            if (Interlocked.CompareExchange(ref _running, 1, 0) == 0) _ = Task.Run(Drain);
        }
        private async Task Drain()
        {
            try
            {
                while (Interlocked.Exchange(ref _pending, 0) == 1) await apply(Volatile.Read(ref _latest));
            }
            finally
            {
                Interlocked.Exchange(ref _running, 0);
                if (Volatile.Read(ref _pending) == 1 && Interlocked.CompareExchange(ref _running, 1, 0) == 0) _ = Task.Run(Drain);
            }
        }
    }

    private void HandleControl(ClientSession s, JsonObject b, bool end)
    {
        var tileId = b.RequireString("tileId", 64);
        if (RemotePaused) { s.SendError(ErrorCodes.RemotePaused); return; }
        if ((b.GetLong("revision") ?? -1) != _active.Revision) { s.SendError(ErrorCodes.RevisionStale, tileId); return; }
        var tile = _active.Pages.SelectMany(p => p.Tiles).FirstOrDefault(t => t.TileId == tileId);
        if (tile?.Control is null || !TileKinds.Controls.Contains(tile.Kind)) { s.SendError(ErrorCodes.TileNotFound, tileId); return; }
        var key = s.ConnectionId + "/" + tileId;
        long seq = b.GetLong("seq") ?? 0;
        if (_controlSeq.TryGetValue(key, out var last) && seq <= last && !end) return; // late / reordered input dropped
        _controlSeq[key] = seq;
        var c = tile.Control;
        var phase = b.GetString("phase", 16) ?? (end ? "end" : "move");

        switch (tile.Kind)
        {
            case TileKinds.Slider:
            case TileKinds.Dial:
            {
                if (b.GetDouble("value") is not { } v || !double.IsFinite(v)) return;
                v = Math.Clamp(v, c.Min, c.Max);
                if (c.Step > 0) v = c.Min + Math.Round((v - c.Min) / c.Step) * c.Step;
                double norm = (v - c.Min) / (c.Max - c.Min);
                if (c.Target == "media.seek")
                {
                    if (!end && phase != "end") return; // seek only on release
                    _ = Task.Run(async () =>
                    {
                        var dur = _lastMedia?["durationSec"].AsDouble();
                        var r = dur is > 0 ? await Platform.Media.CommandAsync("seekTo", dur.Value * norm) : OpResult.Unsupported("재생 길이를 알 수 없습니다");
                        if (!r.Ok) s.SendError(r.Code ?? ErrorCodes.ActionFailed, r.Message);
                    });
                    return;
                }
                var co = _coalescers.GetOrAdd(key, _ => new Coalescer(async val =>
                {
                    var n = (val - c.Min) / (c.Max - c.Min);
                    OpResult r = c.Target switch
                    {
                        "audio.master" => Platform.Audio.SetMaster(n),
                        "audio.app" => Platform.Audio.SetAppVolume(c.TargetArg ?? "", n),
                        "display.brightness" => Platform.Display.SetBrightness(c.TargetArg ?? "all", (int)Math.Round(n * 100), null),
                        _ => OpResult.Unsupported("알 수 없는 제어 대상 " + c.Target)
                    };
                    if (!r.Ok) { s.SendError(r.Code ?? ErrorCodes.ActionFailed, r.Message); return; }
                    double? readback = c.Target switch
                    {
                        "audio.master" => Platform.Audio.GetMaster() is { } m ? c.Min + m.volume * (c.Max - c.Min) : null,
                        "audio.app" => Platform.Audio.Sessions().FirstOrDefault(x => string.Equals(x.Process, c.TargetArg, StringComparison.OrdinalIgnoreCase)) is { } as1 ? c.Min + as1.Volume * (c.Max - c.Min) : null,
                        _ => null
                    };
                    s.Send(MessageTypes.ControlState, new JsonObject { ["tileId"] = tileId, ["value"] = readback.HasValue ? Math.Round(readback.Value, 2) : null, ["applied"] = val, ["readback"] = readback.HasValue });
                    await Task.Delay(15);
                }));
                co.Push(v);
                if (end) PublishAppState();
                return;
            }
            case TileKinds.Joystick:
            case TileKinds.Touchpad:
            {
                if (Platform.Session.IsLocked)
                {
                    Platform.Input.ReleaseAll();
                    if (DateTime.UtcNow - _lastLockedNotice > TimeSpan.FromSeconds(2)) { _lastLockedNotice = DateTime.UtcNow; s.SendError(ErrorCodes.SessionLocked); }
                    return;
                }
                if (tile.Kind == TileKinds.Joystick) Joystick(s, tile, b, end);
                else Touchpad(s, tile, b, phase, end);
                return;
            }
        }
    }

    private void Joystick(ClientSession s, Tile tile, JsonObject b, bool end)
    {
        var st = _joy.GetOrAdd(s.ConnectionId, _ => new JoyState());
        double x = end ? 0 : Math.Clamp(b.GetDouble("x") ?? 0, -1, 1), y = end ? 0 : Math.Clamp(b.GetDouble("y") ?? 0, -1, 1);
        double dz = Math.Clamp(tile.Control!.DeadZone, 0, 0.9);
        lock (st.Lock)
        {
            st.LastTick = Environment.TickCount64;
            st.Target = tile.Control.Target;
            st.Speed = tile.Control.Sensitivity;
            if (Math.Sqrt(x * x + y * y) < dz) { x = 0; y = 0; }
            st.X = x; st.Y = y;
            if (st.Target == "mouse")
            {
                if ((x != 0 || y != 0) && st.MouseLoop is null or { IsCompleted: true }) st.MouseLoop = Task.Run(() => JoyMouseLoop(s.ConnectionId, st));
                return;
            }
            var want = new HashSet<string>();
            if (x < -dz) want.Add("LEFT"); if (x > dz) want.Add("RIGHT");
            if (y < -dz) want.Add("UP"); if (y > dz) want.Add("DOWN");
            foreach (var k in st.HeldKeys.Except(want).ToList()) { Platform.Input.KeyUp(k); st.HeldKeys.Remove(k); }
            foreach (var k in want.Except(st.HeldKeys).ToList())
            {
                var r = Platform.Input.KeyDown(k);
                if (r.Ok) st.HeldKeys.Add(k); else { s.SendError(r.Code ?? ErrorCodes.ActionFailed, r.Message); break; }
            }
        }
        if (!end) EnsureWatchdog();
    }

    private async Task JoyMouseLoop(string conn, JoyState st)
    {
        while (_joy.ContainsKey(conn))
        {
            double x, y;
            lock (st.Lock) { x = st.X; y = st.Y; }
            if (x == 0 && y == 0) return;
            Platform.Input.MouseMove((int)Math.Round(x * 14 * st.Speed), (int)Math.Round(y * 14 * st.Speed));
            await Task.Delay(16);
        }
    }

    private void Touchpad(ClientSession s, Tile tile, JsonObject b, string phase, bool end)
    {
        var st = _joy.GetOrAdd(s.ConnectionId, _ => new JoyState());
        st.LastTick = Environment.TickCount64;
        double sens = Math.Clamp(tile.Control!.Sensitivity, 0.1, 10);
        OpResult r = OpResult.Success;
        switch (phase)
        {
            case "move":
                r = Platform.Input.MouseMove((int)Math.Round(Math.Clamp(b.GetDouble("dx") ?? 0, -500, 500) * sens), (int)Math.Round(Math.Clamp(b.GetDouble("dy") ?? 0, -500, 500) * sens));
                break;
            case "tap": r = Platform.Input.MouseClick("left", false); break;
            case "tap2": r = Platform.Input.MouseClick("right", false); break;
            case "scroll": r = Platform.Input.Scroll((int)Math.Clamp(b.GetDouble("dy") ?? 0, -2400, 2400), false); break;
            case "dragStart": r = Platform.Input.MouseButton("left", true); if (r.Ok) st.DragHeld = true; break;
            case "dragEnd":
            case "end":
                if (st.DragHeld) { r = Platform.Input.MouseButton("left", false); st.DragHeld = false; }
                break;
        }
        if (!r.Ok) s.SendError(r.Code ?? ErrorCodes.ActionFailed, r.Message);
        if (st.DragHeld) EnsureWatchdog();
    }

    private void StopJoystick(string conn)
    {
        if (!_joy.TryRemove(conn, out var st)) return;
        lock (st.Lock)
        {
            foreach (var k in st.HeldKeys) Platform.Input.KeyUp(k);
            st.HeldKeys.Clear(); st.X = st.Y = 0;
            if (st.DragHeld) { Platform.Input.MouseButton("left", false); st.DragHeld = false; }
        }
    }

    private int _watchdogRunning;
    private void EnsureWatchdog()
    {
        if (Interlocked.CompareExchange(ref _watchdogRunning, 1, 0) != 0) return;
        _ = Task.Run(async () =>
        {
            try
            {
                while (!_cts.IsCancellationRequested)
                {
                    await Task.Delay(200);
                    bool anyActive = false;
                    foreach (var (conn, st) in _joy)
                    {
                        bool active;
                        lock (st.Lock) active = st.HeldKeys.Count > 0 || st.DragHeld || st.X != 0 || st.Y != 0;
                        if (!active) continue;
                        if (Environment.TickCount64 - st.LastTick > ControlWatchdog.TotalMilliseconds)
                        {
                            Log.Warn("controls", "CONTROL_WATCHDOG_RELEASE", conn);
                            StopJoystick(conn);
                        }
                        else anyActive = true;
                    }
                    if (!anyActive) break;
                }
            }
            finally { Interlocked.Exchange(ref _watchdogRunning, 0); }
        });
    }
}

/// <summary>Engine-internal sensors: connection quality (link.*) and tablet-reported state (tablet.*). Real values only.</summary>
public sealed class EngineSensorProvider(EngineHost host) : ISensorProvider
{
    public string Name => "engine";
    public int IntervalMs => 1000;
    private readonly ConcurrentDictionary<string, double?> _tablet = new();
    private long _lastTx, _lastRx; private long _lastTick = Environment.TickCount64;
    public bool? TabletCharging { get; private set; }

    public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct) => Task.FromResult<IReadOnlyList<SensorInfo>>(
    [
        new("link.rtt.last", Name, "연결", "RTT (최근)", "latency", "ms", AccuracyNote: "WSS 응용 계층 ping/pong 왕복 (monotonic clock)"),
        new("link.rtt.median", Name, "연결", "RTT median", "latency", "ms"),
        new("link.rtt.p95", Name, "연결", "RTT p95", "latency", "ms"),
        new("link.heartbeat.miss", Name, "연결", "Heartbeat 누락", "count", "count", AccuracyNote: "응용 레벨 heartbeat 손실이며 무선 패킷 손실률이 아님"),
        new("link.reconnects", Name, "연결", "재연결 횟수", "count", "count"),
        new("link.tx", Name, "연결", "전송 속도", "throughput", "B/s"),
        new("link.rx", Name, "연결", "수신 속도", "throughput", "B/s"),
        new("link.devices", Name, "연결", "연결된 태블릿", "count", "count"),
        new("tablet.battery", Name, "태블릿", "태블릿 배터리", "percent", "%"),
        new("tablet.charging", Name, "태블릿", "충전 중", "bool", "bool"),
        new("tablet.batteryTemp", Name, "태블릿", "태블릿 배터리 온도", "temperature", "°C"),
        new("tablet.storageFree", Name, "태블릿", "태블릿 여유 공간", "bytes", "B"),
        new("tablet.thermal", Name, "태블릿", "태블릿 열 상태", "enum", "level"),
    ]);

    public void UpdateTablet(JsonObject b)
    {
        _tablet["tablet.battery"] = b.GetDouble("battery");
        _tablet["tablet.charging"] = b.GetBool("charging") is { } c ? (c ? 1 : 0) : null;
        TabletCharging = b.GetBool("charging");
        _tablet["tablet.batteryTemp"] = b.GetDouble("batteryTemp");
        _tablet["tablet.storageFree"] = b.GetDouble("storageFree");
        _tablet["tablet.thermal"] = b.GetDouble("thermal");
    }

    public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct)
    {
        var sessions = host.Server.Sessions.Where(s => s.Authenticated).ToList();
        var s0 = sessions.FirstOrDefault();
        var (med, p95, _) = s0?.Rtt.Get() ?? (null, null, 0);
        long tx = sessions.Sum(s => Interlocked.Read(ref s.BytesSent)), rx = sessions.Sum(s => Interlocked.Read(ref s.BytesReceived));
        long now = Environment.TickCount64; double dt = Math.Max(0.001, (now - _lastTick) / 1000.0);
        double? txr = tx >= _lastTx ? (tx - _lastTx) / dt : null, rxr = rx >= _lastRx ? (rx - _lastRx) / dt : null;
        _lastTx = tx; _lastRx = rx; _lastTick = now;
        var online = s0 != null;
        SensorStatus St(double? v) => !online ? SensorStatus.DISCONNECTED : v is null ? SensorStatus.UNAVAILABLE : SensorStatus.OK;
        var list = new List<SensorReading>
        {
            new("link.rtt.last", s0?.Rtt.Last, St(s0?.Rtt.Last)),
            new("link.rtt.median", med, St(med)),
            new("link.rtt.p95", p95, St(p95)),
            new("link.heartbeat.miss", s0?.HeartbeatMisses, St(s0?.HeartbeatMisses)),
            new("link.reconnects", host.ReconnectCount, SensorStatus.OK),
            new("link.tx", online ? txr : null, St(txr)),
            new("link.rx", online ? rxr : null, St(rxr)),
            new("link.devices", sessions.Count, SensorStatus.OK),
        };
        foreach (var k in new[] { "tablet.battery", "tablet.charging", "tablet.batteryTemp", "tablet.storageFree", "tablet.thermal" })
        {
            var v = _tablet.GetValueOrDefault(k);
            list.Add(new(k, online ? v : null, !online ? SensorStatus.DISCONNECTED : v is null ? SensorStatus.UNSUPPORTED : SensorStatus.OK));
        }
        return Task.FromResult<IReadOnlyList<SensorReading>>(list);
    }

    public ProviderHealth Health() => new(Name, true, null, 13, 0);
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}
