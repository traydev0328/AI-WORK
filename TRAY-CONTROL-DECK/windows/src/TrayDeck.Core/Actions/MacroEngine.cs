using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Core.Actions;

public static class MacroState
{
    public const string Queued = "QUEUED", Validating = "VALIDATING", WaitingConfirmation = "WAITING_CONFIRMATION", Running = "RUNNING",
        Waiting = "WAITING", Success = "SUCCESS", Partial = "PARTIAL", Failed = "FAILED", Cancelling = "CANCELLING", Cancelled = "CANCELLED",
        Timeout = "TIMEOUT", UnknownOutcome = "UNKNOWN_OUTCOME";
}

public static class ConditionEval
{
    /// <summary>Typed operators only — no code evaluation.</summary>
    public static bool Evaluate(Condition c, Func<string, JsonNode?> resolve)
    {
        var actual = resolve(c.Field);
        if (c.Op == "exists") return actual is not null;
        if (actual is null) return c.Op == "ne" && c.Value is not null;
        var expected = c.Value;
        double? an = Num(actual), en = Num(expected);
        switch (c.Op)
        {
            case "eq": return an is not null && en is not null ? Math.Abs(an.Value - en.Value) < 1e-9 : Str(actual) == Str(expected);
            case "ne": return an is not null && en is not null ? Math.Abs(an.Value - en.Value) >= 1e-9 : Str(actual) != Str(expected);
            case "gt": return an > en;
            case "ge": return an >= en;
            case "lt": return an < en;
            case "le": return an <= en;
            case "contains": return Str(actual).Contains(Str(expected), StringComparison.OrdinalIgnoreCase);
            default: return false;
        }
    }
    private static double? Num(JsonNode? n) => n is JsonValue v && v.GetValueKind() == JsonValueKind.Number ? n.AsDouble()
        : n is JsonValue s && s.GetValueKind() == JsonValueKind.String && double.TryParse(s.GetValue<string>(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : null;
    private static string Str(JsonNode? n) => n is JsonValue v && v.GetValueKind() == JsonValueKind.String ? v.GetValue<string>() : n?.ToJsonString() ?? "";
}

public sealed class MacroRun
{
    public required string ExecutionId { get; init; }
    public required string MacroId { get; init; }
    public required string Name { get; init; }
    public string State { get; set; } = MacroState.Queued;
    public int TotalSteps { get; init; }
    public int CompletedSteps { get; set; }
    public string? CurrentStep { get; set; }
    public CancellationTokenSource Cts { get; } = new();
    public DateTime StartedUtc { get; } = DateTime.UtcNow;
    public List<string> IrreversibleDone { get; } = [];
    public bool UserCancelled { get; set; }
}

public interface IMacroHost
{
    Task<ActionOutcome> ExecuteActionAsync(ActionDef a, ActionContext ctx);
    JsonNode? ResolveField(string field);
    bool IsProcessRunning(string name);
    string? MediaStatus();
    void SelectPage(string pageId, string? deviceId);
    Task<bool> RequestConfirmationAsync(string? deviceId, string message, TimeSpan timeout, CancellationToken ct);
    void OnRunChanged(MacroRun run);
}

/// <summary>Spec §07.2 macro engine.</summary>
public sealed class MacroEngine(IMacroHost host, CommandLedger ledger, Diagnostics.Logger log)
{
    public const int MaxSteps = 100, MaxLoop = 100, DefaultStepTimeoutMs = 30_000;
    private readonly ConcurrentDictionary<string, MacroRun> _runs = new();
    private readonly SemaphoreSlim _inputLock = new(1, 1); // serialize input-emitting steps across macros
    private static readonly HashSet<string> InputTypes = ["keyboard.hotkey", "keyboard.text", "mouse.move", "mouse.click", "mouse.scroll", "discord.mute", "discord.deafen"];

    public IReadOnlyCollection<MacroRun> Active => _runs.Values.ToList();

    public ActionOutcome Cancel(string? macroId)
    {
        var targets = _runs.Values.Where(r => macroId is null || r.MacroId == macroId).ToList();
        if (targets.Count == 0) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "실행 중인 매크로가 없습니다");
        foreach (var r in targets) { r.UserCancelled = true; r.State = MacroState.Cancelling; host.OnRunChanged(r); r.Cts.Cancel(); }
        return ActionOutcome.Success($"{targets.Count}개 매크로 취소 요청");
    }

    public void CancelAll() { foreach (var r in _runs.Values) r.Cts.Cancel(); }

    public static int CountSteps(IEnumerable<MacroStep>? steps) => steps?.Sum(s => 1 + CountSteps(s.Then) + CountSteps(s.Else) + CountSteps(s.Body)) ?? 0;

    public async Task<ActionOutcome> RunAsync(Profile profile, string macroId, ActionContext ctx)
    {
        var macro = profile.Macros.FirstOrDefault(m => m.MacroId == macroId);
        if (macro is null) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "매크로가 없습니다");
        var run = new MacroRun { ExecutionId = Guid.NewGuid().ToString("N")[..16], MacroId = macroId, Name = macro.Name, TotalSteps = macro.Steps.Count };
        run.State = MacroState.Validating;
        if (CountSteps(macro.Steps) > MaxSteps) return ActionOutcome.Fail(ErrorCodes.InvalidMessage, $"단계 수 상한 {MaxSteps} 초과");
        if (MacroGraph.FindCycle(profile, macroId) is { } cyc) return ActionOutcome.Fail(ErrorCodes.InvalidMessage, "순환 참조: " + string.Join("→", cyc));
        _runs[run.ExecutionId] = run;
        int total = macro.AllowLongRunning ? Math.Max(macro.TimeoutSec, 1) : Math.Clamp(macro.TimeoutSec, 1, 300);
        run.Cts.CancelAfter(TimeSpan.FromSeconds(total));
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(run.Cts.Token, ctx.Cancel);
        var sctx = new ActionContext { Profile = profile, DeviceId = ctx.DeviceId, CorrelationId = run.ExecutionId, Confirmed = ctx.Confirmed, FromAutomation = ctx.FromAutomation, Cancel = linked.Token, Progress = ctx.Progress, Depth = ctx.Depth + 1 };
        Set(run, MacroState.Running);
        ledger.Step(run.ExecutionId, "start", MacroState.Running, macro.Name);
        string final;
        int failures = 0;
        try
        {
            foreach (var step in macro.Steps)
            {
                var r = await RunStep(profile, run, step, sctx);
                if (r == StepResult.Stop) break;
                if (r == StepResult.FailedContinue) failures++;
                if (r == StepResult.FailedStop) { failures++; throw new StepFailed(); }
                run.CompletedSteps++;
                ReportProgress(run, ctx);
            }
            final = failures == 0 ? MacroState.Success : MacroState.Partial;
        }
        catch (StepFailed) { final = run.CompletedSteps > 0 ? MacroState.Partial : MacroState.Failed; }
        catch (OperationCanceledException)
        {
            final = run.UserCancelled || ctx.Cancel.IsCancellationRequested ? MacroState.Cancelled : MacroState.Timeout;
        }
        catch (Exception ex) { log.Error("macro", "MACRO_EXCEPTION", ex.Message, run.ExecutionId); final = MacroState.Failed; }
        Set(run, final);
        ledger.Step(run.ExecutionId, "end", final, run.IrreversibleDone.Count > 0 ? "이미 실행된 비가역 단계: " + string.Join(", ", run.IrreversibleDone) : null);
        _runs.TryRemove(run.ExecutionId, out _);
        var data = new JsonObject { ["executionId"] = run.ExecutionId, ["state"] = final, ["completed"] = run.CompletedSteps, ["total"] = run.TotalSteps, ["irreversibleDone"] = new JsonArray(run.IrreversibleDone.Select(x => (JsonNode)x).ToArray()) };
        return final switch
        {
            MacroState.Success => ActionOutcome.Success($"매크로 완료 ({run.CompletedSteps}/{run.TotalSteps})", data),
            MacroState.Partial => new ActionOutcome(OutcomeStatus.Partial, ErrorCodes.ActionFailed, $"일부 단계 실패 ({run.CompletedSteps}/{run.TotalSteps})", data),
            MacroState.Cancelled => new ActionOutcome(OutcomeStatus.Cancelled, ErrorCodes.UserCancelled, "매크로 취소됨", data),
            MacroState.Timeout => new ActionOutcome(OutcomeStatus.Timeout, ErrorCodes.ActionTimeout, "매크로 시간 초과", data),
            _ => new ActionOutcome(OutcomeStatus.Failed, ErrorCodes.ActionFailed, "매크로 실패", data),
        };
    }

    private void ReportProgress(MacroRun run, ActionContext ctx) =>
        ctx.Progress?.Invoke(new JsonObject { ["state"] = run.State, ["completed"] = run.CompletedSteps, ["total"] = run.TotalSteps, ["step"] = run.CurrentStep });

    private void Set(MacroRun r, string st) { r.State = st; host.OnRunChanged(r); }

    private sealed class StepFailed : Exception;
    private enum StepResult { Ok, FailedContinue, FailedStop, Stop }

    private async Task<StepResult> RunSeq(Profile p, MacroRun run, List<MacroStep>? steps, ActionContext ctx)
    {
        if (steps is null) return StepResult.Ok;
        var agg = StepResult.Ok;
        foreach (var s in steps)
        {
            var r = await RunStep(p, run, s, ctx);
            if (r is StepResult.Stop or StepResult.FailedStop) return r;
            if (r == StepResult.FailedContinue) agg = r;
        }
        return agg;
    }

    private async Task<StepResult> RunStep(Profile p, MacroRun run, MacroStep s, ActionContext ctx)
    {
        ctx.Cancel.ThrowIfCancellationRequested();
        run.CurrentStep = s.StepId;
        host.OnRunChanged(run); // lets the Studio flow editor highlight the running step
        int stepTimeout = s.TimeoutMs > 0 ? s.TimeoutMs : DefaultStepTimeoutMs;
        switch (s.Kind)
        {
            case StepKinds.Action:
            {
                var a = s.Inline ?? p.Actions.FirstOrDefault(x => x.ActionId == s.ActionId);
                if (a is null) { ledger.Step(run.ExecutionId, s.StepId, MacroState.Failed, "action missing"); return Fail(s); }
                var info = ActionCatalog.Get(a.Type);
                int attempts = s.OnFailure == FailurePolicy.RetrySafe && info?.Idempotent == true ? 1 + Math.Clamp(s.Retries, 0, 5) : 1;
                ActionOutcome? res = null;
                for (int i = 0; i < attempts; i++)
                {
                    using var stepCts = CancellationTokenSource.CreateLinkedTokenSource(ctx.Cancel);
                    stepCts.CancelAfter(stepTimeout);
                    var actx = new ActionContext { Profile = p, DeviceId = ctx.DeviceId, CorrelationId = ctx.CorrelationId, Confirmed = ctx.Confirmed, FromAutomation = ctx.FromAutomation, Cancel = stepCts.Token, Progress = null, Depth = ctx.Depth };
                    bool isInput = InputTypes.Contains(a.Type);
                    if (isInput) await _inputLock.WaitAsync(ctx.Cancel);
                    try { res = await host.ExecuteActionAsync(a, actx); }
                    finally { if (isInput) _inputLock.Release(); }
                    if (res.Status == OutcomeStatus.Cancelled && stepCts.IsCancellationRequested && !ctx.Cancel.IsCancellationRequested)
                        res = new ActionOutcome(OutcomeStatus.Timeout, ErrorCodes.ActionTimeout, "단계 시간 초과");
                    ctx.Cancel.ThrowIfCancellationRequested();
                    if (res.Ok) break;
                    if (i + 1 < attempts) await Task.Delay(500 * (i + 1), ctx.Cancel);
                }
                ledger.Step(run.ExecutionId, s.StepId, res!.Status, $"{a.Type} {res.Code}");
                if (res.Ok && info is { Idempotent: false }) run.IrreversibleDone.Add(a.Name ?? a.Type);
                return res.Ok ? StepResult.Ok : Fail(s);
            }
            case StepKinds.Macro:
            {
                if (s.MacroId is null) return Fail(s);
                var r = await RunAsync(p, s.MacroId, ctx);
                ledger.Step(run.ExecutionId, s.StepId, r.Status, "macro " + s.MacroId);
                return r.Ok ? StepResult.Ok : Fail(s);
            }
            case StepKinds.Delay:
                Set(run, MacroState.Waiting);
                await Task.Delay(Math.Clamp(s.DelayMs, 0, 10 * 60_000), ctx.Cancel);
                Set(run, MacroState.Running);
                return StepResult.Ok;
            case StepKinds.Condition:
            {
                bool ok = s.Condition != null && ConditionEval.Evaluate(s.Condition, host.ResolveField);
                ledger.Step(run.ExecutionId, s.StepId, "EVAL", $"{s.Condition?.Field} {s.Condition?.Op} → {ok}");
                return await RunSeq(p, run, ok ? s.Then : s.Else, ctx);
            }
            case StepKinds.Loop:
            {
                int n = Math.Clamp(s.Count, 0, MaxLoop);
                var agg = StepResult.Ok;
                for (int i = 0; i < n; i++)
                {
                    var r = await RunSeq(p, run, s.Body, ctx);
                    if (r is StepResult.Stop or StepResult.FailedStop) return r;
                    if (r == StepResult.FailedContinue) agg = r;
                }
                return agg;
            }
            case StepKinds.Group: return await RunSeq(p, run, s.Body, ctx);
            case StepKinds.WaitProcess:
            {
                Set(run, MacroState.Waiting);
                bool wantRunning = s.ProcessState != "exited";
                bool ok = await WaitUntil(() => host.IsProcessRunning(s.ProcessName ?? "") == wantRunning, stepTimeout, ctx.Cancel);
                Set(run, MacroState.Running);
                ledger.Step(run.ExecutionId, s.StepId, ok ? "SUCCESS" : "TIMEOUT", $"process {s.ProcessName} {s.ProcessState}");
                return ok ? StepResult.Ok : Fail(s);
            }
            case StepKinds.WaitMedia:
            {
                Set(run, MacroState.Waiting);
                bool ok = await WaitUntil(() => string.Equals(host.MediaStatus(), s.MediaStatus, StringComparison.OrdinalIgnoreCase), stepTimeout, ctx.Cancel);
                Set(run, MacroState.Running);
                return ok ? StepResult.Ok : Fail(s);
            }
            case StepKinds.Page:
                if (s.PageId != null) host.SelectPage(s.PageId, ctx.DeviceId);
                return StepResult.Ok;
            case StepKinds.Log:
                ledger.Step(run.ExecutionId, s.StepId, "LOG", Diagnostics.Logger.Redact(s.Message));
                return StepResult.Ok;
            case StepKinds.Confirm:
            {
                Set(run, MacroState.WaitingConfirmation);
                bool ok = await host.RequestConfirmationAsync(ctx.DeviceId, s.Message ?? "계속할까요?", TimeSpan.FromMilliseconds(Math.Max(stepTimeout, 10_000)), ctx.Cancel);
                Set(run, MacroState.Running);
                if (!ok) throw new OperationCanceledException();
                return StepResult.Ok;
            }
            case StepKinds.Stop: return StepResult.Stop;
            default: return Fail(s);
        }
    }

    private static StepResult Fail(MacroStep s) => s.OnFailure == FailurePolicy.Continue ? StepResult.FailedContinue : StepResult.FailedStop;

    private static async Task<bool> WaitUntil(Func<bool> cond, int timeoutMs, CancellationToken ct)
    {
        var end = Environment.TickCount64 + timeoutMs;
        while (Environment.TickCount64 < end)
        {
            if (cond()) return true;
            await Task.Delay(250, ct);
        }
        return cond();
    }
}
