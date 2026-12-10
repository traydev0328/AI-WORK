using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using TrayDeck.Core.Model;
using TrayDeck.Core.Telemetry;

namespace TrayDeck.Core.Automation;

public sealed record DeckEvent(string Type, string? ProcessName = null, string? SensorId = null, double? Value = null,
    string? MediaStatus = null, string? ActionId = null, int? ExitCode = null, string? DeviceId = null, bool? Flag = null)
{
    public string ChainId { get; init; } = Guid.NewGuid().ToString("N")[..10];
    public DateTime Utc { get; init; } = DateTime.UtcNow;
}

public sealed record RuleLogEntry(DateTime Utc, string RuleId, string RuleName, string Event, string Decision, string? Detail);

public interface IRuleHost
{
    Profile ActiveProfile { get; }
    JsonNode? ResolveField(string field);
    string? ForegroundProcess();
    Task<string> RunRuleActionAsync(RuleDef rule, RuleAction action, DeckEvent ev); // returns result text
    DateTime? LastManualPageSelectUtc { get; }
    bool ManualPinned { get; }
}

/// <summary>Deterministic rule engine (spec §14): debounce, cooldown, priority, manual override, chain dedup, rate cap.</summary>
public sealed class RuleEngine(IRuleHost host)
{
    public TimeSpan ManualGrace { get; set; } = TimeSpan.FromSeconds(30);
    public int MaxAutoTransitionsPerMinute { get; set; } = 6;
    public bool Paused { get; set; }
    private readonly ConcurrentDictionary<string, DateTime> _lastFired = new();
    private readonly ConcurrentDictionary<string, (DeckEvent ev, DateTime due)> _pending = new();
    private readonly ConcurrentDictionary<string, DateTime> _thresholdSince = new();
    private readonly ConcurrentDictionary<string, bool> _thresholdLatched = new();
    private readonly Queue<DateTime> _transitions = new();
    private readonly LinkedList<RuleLogEntry> _log = new();
    private readonly HashSet<string> _activeChains = [];
    private string? _lastScheduleMinute;
    private readonly object _lock = new();

    public event Action<RuleLogEntry>? Logged;

    public IReadOnlyList<RuleLogEntry> Log() { lock (_log) return _log.Reverse().ToList(); }

    private void Write(RuleDef r, DeckEvent ev, string decision, string? detail = null)
    {
        var e = new RuleLogEntry(DateTime.UtcNow, r.RuleId, r.Name, ev.Type, decision, detail);
        lock (_log) { _log.AddLast(e); while (_log.Count > 300) _log.RemoveFirst(); }
        Logged?.Invoke(e);
    }

    public static bool TriggerMatches(RuleTrigger t, DeckEvent ev)
    {
        if (t.Type != ev.Type) return false;
        return t.Type switch
        {
            TriggerTypes.ForegroundApp or TriggerTypes.ProcessStarted or TriggerTypes.ProcessExited =>
                t.ProcessName is null || string.Equals(Norm(t.ProcessName), Norm(ev.ProcessName), StringComparison.OrdinalIgnoreCase),
            TriggerTypes.MediaPlayback => t.MediaStatus is null || string.Equals(t.MediaStatus, ev.MediaStatus, StringComparison.OrdinalIgnoreCase),
            TriggerTypes.ScriptExited => (t.ActionId is null || t.ActionId == ev.ActionId) && (t.ExitCode is null || t.ExitCode == ev.ExitCode),
            TriggerTypes.TabletCharging => true,
            _ => true,
        };
    }

    private static string Norm(string? p) => Path.GetFileNameWithoutExtension(p ?? "");

    /// <summary>Feed an OS/app event. Matching rules are scheduled after their debounce.</summary>
    public void OnEvent(DeckEvent ev)
    {
        if (Paused) return;
        lock (_lock) if (_activeChains.Contains(ev.ChainId)) return; // re-entrancy guard
        foreach (var r in host.ActiveProfile.Rules.Where(r => r.Enabled && !r.NeedsReview).OrderByDescending(r => r.Priority))
        {
            if (!TriggerMatches(r.Trigger, ev)) continue;
            _pending[r.RuleId] = (ev, DateTime.UtcNow.AddMilliseconds(Math.Clamp(r.DebounceMs, 0, 60_000)));
            Write(r, ev, "SCHEDULED", $"debounce {r.DebounceMs}ms");
        }
    }

    /// <summary>Sensor samples → sensor.threshold triggers (OK values only; sustained for durationSec; edge-triggered).</summary>
    public void OnSamples(IReadOnlyList<SensorSample> samples)
    {
        if (Paused) return;
        var rules = host.ActiveProfile.Rules.Where(r => r.Enabled && !r.NeedsReview && r.Trigger.Type == TriggerTypes.SensorThreshold).ToList();
        if (rules.Count == 0) return;
        foreach (var s in samples)
            foreach (var r in rules.Where(r => r.Trigger.SensorId == s.SensorId))
            {
                if (s.Status != SensorStatus.OK || s.Value is null) continue; // sensor error is never "over threshold"
                bool over = r.Trigger.Op == "lt" ? s.Value < r.Trigger.Threshold : s.Value > r.Trigger.Threshold;
                if (!over) { _thresholdSince.TryRemove(r.RuleId, out _); _thresholdLatched.TryRemove(r.RuleId, out _); continue; }
                var since = _thresholdSince.GetOrAdd(r.RuleId, DateTime.UtcNow);
                if (DateTime.UtcNow - since >= TimeSpan.FromSeconds(r.Trigger.DurationSec) && _thresholdLatched.TryAdd(r.RuleId, true))
                    OnEvent(new DeckEvent(TriggerTypes.SensorThreshold, SensorId: s.SensorId, Value: s.Value));
            }
    }

    /// <summary>Call periodically (~250ms). Fires due rules, evaluates schedules.</summary>
    public async Task TickAsync()
    {
        var nowLocal = DateTime.Now;
        var minuteKey = nowLocal.ToString("yyyyMMddHHmm");
        if (minuteKey != _lastScheduleMinute)
        {
            _lastScheduleMinute = minuteKey;
            foreach (var r in host.ActiveProfile.Rules.Where(r => r.Enabled && r.Trigger.Type == TriggerTypes.Schedule))
                if (r.Trigger.Time == nowLocal.ToString("HH:mm") && (r.Trigger.Days is null || r.Trigger.Days.Count == 0 || r.Trigger.Days.Contains((int)nowLocal.DayOfWeek)))
                    OnEvent(new DeckEvent(TriggerTypes.Schedule));
        }
        foreach (var (ruleId, (ev, due)) in _pending.ToList())
        {
            if (DateTime.UtcNow < due) continue;
            _pending.TryRemove(ruleId, out _);
            var r = host.ActiveProfile.Rules.FirstOrDefault(x => x.RuleId == ruleId);
            if (r is null || !r.Enabled || Paused) continue;
            await Fire(r, ev);
        }
    }

    private async Task Fire(RuleDef r, DeckEvent ev)
    {
        // still valid after debounce? (e.g. the app is still in foreground)
        if (r.Trigger.Type == TriggerTypes.ForegroundApp && !string.Equals(Norm(host.ForegroundProcess()), Norm(ev.ProcessName), StringComparison.OrdinalIgnoreCase))
        { Write(r, ev, "SKIPPED", "디바운스 동안 전면 앱이 바뀜"); return; }
        if (_lastFired.TryGetValue(r.RuleId, out var last) && DateTime.UtcNow - last < TimeSpan.FromMilliseconds(r.CooldownMs))
        { Write(r, ev, "SKIPPED", "cooldown"); return; }
        bool condOk = r.Conditions.Count == 0 || (r.ConditionMode == "OR"
            ? r.Conditions.Any(c => Actions.ConditionEval.Evaluate(c, host.ResolveField))
            : r.Conditions.All(c => Actions.ConditionEval.Evaluate(c, host.ResolveField)));
        if (!condOk) { Write(r, ev, "SKIPPED", "조건 불충족"); return; }
        _lastFired[r.RuleId] = DateTime.UtcNow;
        lock (_lock) _activeChains.Add(ev.ChainId);
        try
        {
            foreach (var a in r.Actions)
            {
                if (a.Type == "deck.page.select")
                {
                    if (r.RespectManualOverride && (host.ManualPinned || host.LastManualPageSelectUtc is { } m && DateTime.UtcNow - m < ManualGrace))
                    { Write(r, ev, "SKIPPED", host.ManualPinned ? "수동 고정 중" : "최근 수동 페이지 선택 (유예)"); continue; }
                    lock (_transitions)
                    {
                        while (_transitions.Count > 0 && DateTime.UtcNow - _transitions.Peek() > TimeSpan.FromMinutes(1)) _transitions.Dequeue();
                        if (_transitions.Count >= MaxAutoTransitionsPerMinute) { Write(r, ev, "SKIPPED", "분당 자동 전환 상한"); continue; }
                        _transitions.Enqueue(DateTime.UtcNow);
                    }
                }
                var res = await host.RunRuleActionAsync(r, a, ev);
                Write(r, ev, "EXECUTED", $"{a.Type}: {res}");
            }
        }
        finally { lock (_lock) _activeChains.Remove(ev.ChainId); }
    }
}

public sealed record AlertEvent(string AlertId, string SensorId, string State, double Value, string Message, string? SwitchPageId);

/// <summary>Sensor alerts with duration, hysteresis and cooldown; OK-status values only (spec §09.4).</summary>
public sealed class AlertEngine
{
    private sealed class St { public DateTime? OverSince; public DateTime? RecoverSince; public bool Active; public DateTime LastFired = DateTime.MinValue; }
    private readonly ConcurrentDictionary<string, St> _st = new();
    public event Action<AlertEvent>? Changed;

    public void Evaluate(IEnumerable<AlertRule> rules, IReadOnlyList<SensorSample> samples, DateTime? nowOverride = null)
    {
        var now = nowOverride ?? DateTime.UtcNow;
        foreach (var s in samples)
            foreach (var a in rules.Where(a => a.Enabled && a.SensorId == s.SensorId))
            {
                if (s.Status != SensorStatus.OK || s.Value is not { } v) continue;
                var st = _st.GetOrAdd(a.AlertId, _ => new St());
                bool over = a.Op == "lt" ? v < a.Threshold : v > a.Threshold;
                bool recovered = a.Op == "lt" ? v >= a.Recover : v <= a.Recover;
                if (!st.Active)
                {
                    if (over) st.OverSince ??= now; else st.OverSince = null;
                    if (st.OverSince is { } os && now - os >= TimeSpan.FromSeconds(a.DurationSec) && now - st.LastFired >= TimeSpan.FromSeconds(a.CooldownSec))
                    {
                        st.Active = true; st.LastFired = now; st.RecoverSince = null;
                        Changed?.Invoke(new AlertEvent(a.AlertId, a.SensorId, "ACTIVE", v, a.Message, a.SwitchPageId));
                    }
                }
                else
                {
                    if (recovered) st.RecoverSince ??= now; else st.RecoverSince = null;
                    if (st.RecoverSince is { } rs && now - rs >= TimeSpan.FromSeconds(a.RecoverSec))
                    {
                        st.Active = false; st.OverSince = null;
                        Changed?.Invoke(new AlertEvent(a.AlertId, a.SensorId, "RECOVERED", v, a.Message, null));
                    }
                }
            }
    }

    public IReadOnlyList<string> ActiveAlerts() => _st.Where(kv => kv.Value.Active).Select(kv => kv.Key).ToList();
}
