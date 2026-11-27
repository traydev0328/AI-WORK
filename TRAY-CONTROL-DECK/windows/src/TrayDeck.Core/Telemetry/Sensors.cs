using System.Collections.Concurrent;
using System.Diagnostics;

namespace TrayDeck.Core.Telemetry;

public enum SensorStatus { OK, STALE, UNSUPPORTED, PERMISSION_REQUIRED, UNAVAILABLE, ERROR, DISCONNECTED }

public sealed record SensorInfo(
    string SensorId, string Provider, string Group, string Name, string Kind, string Unit,
    string? SourceHardwareId = null, int RecommendedIntervalMs = 1000, bool RequiresPrivilege = false, string? AccuracyNote = null)
{
    public SensorStatus Status { get; set; } = SensorStatus.OK;
    public string? StatusReason { get; set; }
}

public readonly record struct SensorReading(string SensorId, double? Value, SensorStatus Status, string? Text = null);

public sealed record SensorSample(string SensorId, long Ts, long Seq, double? Value, SensorStatus Status, string? Text);

public sealed record ProviderHealth(string Provider, bool Ok, string? Message, int SensorCount, double LastReadMs);

public interface ISensorProvider : IAsyncDisposable
{
    string Name { get; }
    int IntervalMs { get; }
    Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct);
    Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct);
    ProviderHealth Health();
}

/// <summary>Providers that are expensive (e.g. frame capture) run only while some client subscribes to their sensors.</summary>
public interface IDemandAware
{
    void SetDemand(IReadOnlyCollection<string> subscribedSensorIds);
}

public sealed class RingBuffer<T>(int capacity)
{
    private readonly T[] _buf = new T[capacity];
    private int _start, _count;
    private readonly object _lock = new();
    public void Add(T item)
    {
        lock (_lock)
        {
            if (_count < _buf.Length) _buf[(_start + _count++) % _buf.Length] = item;
            else { _buf[_start] = item; _start = (_start + 1) % _buf.Length; }
        }
    }
    public List<T> Snapshot(int max = int.MaxValue)
    {
        lock (_lock)
        {
            int n = Math.Min(max, _count);
            var r = new List<T>(n);
            for (int i = _count - n; i < _count; i++) r.Add(_buf[(_start + i) % _buf.Length]);
            return r;
        }
    }
    public int Count { get { lock (_lock) return _count; } }
}

/// <summary>Polls providers on their own intervals off the UI thread, isolates faults/timeouts, keeps 15 min ring buffers.</summary>
public sealed class SensorHub : IAsyncDisposable
{
    public const int RingSeconds = 900;
    private readonly List<ISensorProvider> _providers;
    private readonly ConcurrentDictionary<string, SensorInfo> _catalog = new();
    private readonly ConcurrentDictionary<string, SensorSample> _latest = new();
    private readonly ConcurrentDictionary<string, RingBuffer<SensorSample>> _rings = new();
    private readonly ConcurrentDictionary<string, string> _providerErrors = new();
    private readonly CancellationTokenSource _cts = new();
    private readonly List<Task> _loops = [];
    private long _seq;
    private readonly Action<string, string>? _log;

    public event Action<IReadOnlyList<SensorSample>>? Samples;

    public SensorHub(IEnumerable<ISensorProvider> providers, Action<string, string>? log = null)
    {
        _providers = providers.ToList();
        _log = log;
    }

    public IReadOnlyList<ISensorProvider> Providers => _providers;

    public async Task StartAsync()
    {
        foreach (var p in _providers)
        {
            try
            {
                using var to = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                to.CancelAfter(TimeSpan.FromSeconds(20));
                foreach (var s in await p.DiscoverAsync(to.Token)) _catalog[s.SensorId] = s;
            }
            catch (Exception ex) { _providerErrors[p.Name] = ex.Message; _log?.Invoke("SENSOR_PROVIDER_DISCOVER_FAILED", p.Name + ": " + ex.Message); }
            _loops.Add(Task.Run(() => Loop(p)));
        }
    }

    /// <summary>Allows providers that discover sensors lazily (e.g. game capture) to add catalog entries.</summary>
    public void Register(SensorInfo info) => _catalog[info.SensorId] = info;

    private async Task Loop(ISensorProvider p)
    {
        var sw = new Stopwatch();
        while (!_cts.IsCancellationRequested)
        {
            sw.Restart();
            try
            {
                using var to = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                to.CancelAfter(Math.Max(2000, p.IntervalMs * 3));
                var readings = await p.ReadBatchAsync(to.Token);
                Publish(readings);
                _providerErrors.TryRemove(p.Name, out _);
            }
            catch (OperationCanceledException) when (_cts.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                if (_providerErrors.TryAdd(p.Name, ex.Message)) _log?.Invoke("SENSOR_PROVIDER_READ_FAILED", p.Name + ": " + ex.Message);
                MarkProvider(p.Name, SensorStatus.ERROR);
            }
            var wait = p.IntervalMs - (int)sw.ElapsedMilliseconds;
            try { await Task.Delay(Math.Max(50, wait), _cts.Token); } catch (OperationCanceledException) { break; }
        }
    }

    public void Publish(IReadOnlyList<SensorReading> readings)
    {
        long ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var batch = new List<SensorSample>(readings.Count);
        foreach (var r in readings)
        {
            var v = r.Value is { } d && !double.IsFinite(d) ? null : r.Value;
            var status = r.Status == SensorStatus.OK && v is null && r.Text is null ? SensorStatus.UNAVAILABLE : r.Status;
            var s = new SensorSample(r.SensorId, ts, Interlocked.Increment(ref _seq), status == SensorStatus.OK ? v : null, status, r.Text);
            _latest[r.SensorId] = s;
            _rings.GetOrAdd(r.SensorId, _ => new RingBuffer<SensorSample>(RingSeconds)).Add(s);
            if (_catalog.TryGetValue(r.SensorId, out var info)) info.Status = status;
            batch.Add(s);
        }
        if (batch.Count > 0) Samples?.Invoke(batch);
    }

    private void MarkProvider(string provider, SensorStatus st)
    {
        var list = _catalog.Values.Where(c => c.Provider == provider)
            .Select(c => new SensorReading(c.SensorId, null, st)).ToList();
        if (list.Count > 0) Publish(list);
    }

    public IReadOnlyCollection<SensorInfo> Catalog => _catalog.Values.OrderBy(c => c.Group).ThenBy(c => c.SensorId).ToList();
    public SensorInfo? Info(string id) => _catalog.GetValueOrDefault(id);

    /// <summary>Latest sample, marked STALE if older than 3× its interval.</summary>
    public SensorSample? Latest(string id)
    {
        if (!_latest.TryGetValue(id, out var s)) return null;
        var interval = _catalog.TryGetValue(id, out var info) ? info.RecommendedIntervalMs : 1000;
        var age = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - s.Ts;
        return s.Status == SensorStatus.OK && age > Math.Max(5000, interval * 3) ? s with { Status = SensorStatus.STALE } : s;
    }

    public List<SensorSample> History(string id, int maxSamples) =>
        _rings.TryGetValue(id, out var r) ? r.Snapshot(maxSamples) : [];

    public IReadOnlyList<ProviderHealth> Health() => _providers.Select(p =>
    {
        try
        {
            var h = p.Health();
            return _providerErrors.TryGetValue(p.Name, out var e) ? h with { Ok = false, Message = e } : h;
        }
        catch (Exception ex) { return new ProviderHealth(p.Name, false, ex.Message, 0, 0); }
    }).ToList();

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        try { await Task.WhenAll(_loops).WaitAsync(TimeSpan.FromSeconds(5)); } catch { }
        foreach (var p in _providers) { try { await p.DisposeAsync(); } catch { } }
    }
}

/// <summary>Frame statistics (spec §09.3): 1% LOW = 1000 / mean of slowest 1% frame intervals. Not 1000/p99.</summary>
public static class FrameStats
{
    public sealed record Result(int Frames, double DurationSec, double? AvgFps, double? AvgFrameMs, double? P50, double? P95, double? P99, double? Low1, double? Low01);

    public static Result Compute(IReadOnlyList<double> frameMs)
    {
        var valid = frameMs.Where(f => double.IsFinite(f) && f > 0 && f < 10_000).ToArray();
        double dur = valid.Sum() / 1000.0;
        if (valid.Length < 20) return new Result(valid.Length, dur, null, null, null, null, null, null, null);
        var sorted = valid.OrderBy(x => x).ToArray();
        double Pct(double q) => sorted[Math.Clamp((int)Math.Ceiling(q * sorted.Length) - 1, 0, sorted.Length - 1)];
        double? Low(double frac)
        {
            int n = (int)Math.Floor(sorted.Length * frac);
            if (n < 1) return null; // insufficient samples → N/A
            return 1000.0 / sorted.Skip(sorted.Length - n).Average();
        }
        double avgMs = valid.Average();
        return new Result(valid.Length, dur, valid.Length / dur, avgMs, Pct(0.50), Pct(0.95), Pct(0.99), Low(0.01), Low(0.001));
    }
}

/// <summary>Rate from monotonic counter with reset/wrap detection.</summary>
public sealed class CounterRate
{
    private readonly Dictionary<string, (double value, long ticks)> _last = [];
    public double? Rate(string key, double counter)
    {
        long now = Stopwatch.GetTimestamp();
        double? rate = null;
        if (_last.TryGetValue(key, out var prev))
        {
            double dt = (now - prev.ticks) / (double)Stopwatch.Frequency;
            if (dt > 0.05 && counter >= prev.value) rate = (counter - prev.value) / dt; // counter < prev ⇒ reset/wrap → skip one sample
        }
        _last[key] = (counter, now);
        return rate;
    }
}
