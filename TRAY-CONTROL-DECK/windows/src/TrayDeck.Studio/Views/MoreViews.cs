using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;
using QRCoder;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using static TrayDeck.Studio.Ui;
using Page = TrayDeck.Core.Model.Page;
using Condition = TrayDeck.Core.Model.Condition;

namespace TrayDeck.Studio.Views;

public sealed class MacrosView : LiveView
{
    private readonly ListBox _macros = new() { Width = 240, Height = 520 };
    private readonly ContentControl _editor = new();
    private string? _macroId;
    private readonly Stack<(string label, Func<MacroDef, List<MacroStep>> get)> _path = new();
    private int _stepIndex = -1;
    private readonly TextBlock _runState = Dim("");
    private Profile P => ProfileDoc.I.P!;
    public MacrosView() : base(60_000) { App.Engine.Event += (t, b) => { if (t == "macro.state") _runState.Text = $"{b["name"]}: {b["state"]} ({b["completed"]}/{b["total"]})"; }; }

    protected override Task Build()
    {
        _macros.SelectionChanged += (_, _) => { if (_macros.SelectedItem is ListBoxItem i) { _macroId = (string)i.Tag; _path.Clear(); _stepIndex = -1; Render(); } };
        var left = Stack(Row(Btn("+ 새 매크로", () =>
        {
            var id = ProfileDoc.NewId("m");
            ProfileDoc.I.Mutate("매크로 추가", p => p.Macros.Add(new MacroDef { MacroId = id, Name = "새 매크로" }));
            _macroId = id; Fill();
        }, "Primary")), _macros);
        var g = new Grid(); g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); g.ColumnDefinitions.Add(new ColumnDefinition());
        g.Children.Add(left); Grid.SetColumn(_editor, 1); _editor.Margin = new Thickness(16, 0, 0, 0); g.Children.Add(_editor);
        Content = Scroll(Stack(H1("매크로"), Dim("액션·지연·조건·반복·프로세스/미디어 대기·페이지 전환·로그·사용자 확인·그룹·중단 단계를 순서대로 실행합니다. 조건은 정해진 연산자만 사용하며 임의 코드를 실행하지 않습니다. 최대 100단계, 반복 100회, 기본 전체 5분."), _runState, g));
        ProfileDoc.I.Changed += () => Dispatcher.BeginInvoke(() => { if (IsLoaded) { Fill(); } });
        Fill();
        return Task.CompletedTask;
    }

    private void Fill()
    {
        _macros.Items.Clear();
        foreach (var m in P.Macros) { var it = new ListBoxItem { Content = Stack(Txt(m.Name, 13, true), Dim($"{MacroEngineCount(m)}단계")), Tag = m.MacroId }; _macros.Items.Add(it); if (m.MacroId == _macroId) _macros.SelectedItem = it; }
        Render();
    }

    private static int MacroEngineCount(MacroDef m) => Core.Actions.MacroEngine.CountSteps(m.Steps);
    private MacroDef? M => P.Macros.FirstOrDefault(x => x.MacroId == _macroId);
    private List<MacroStep> Current(MacroDef m) => _path.Count == 0 ? m.Steps : _path.Peek().get(m);

    private void Edit(string what, Action<MacroDef, List<MacroStep>> f)
    {
        var id = _macroId; var path = _path.Reverse().ToList();
        ProfileDoc.I.Mutate(what, p => { var m = p.Macros.First(x => x.MacroId == id); var list = path.Count == 0 ? m.Steps : path[^1].get(m); f(m, list); });
    }

    private void Render()
    {
        var m = M;
        if (m is null) { _editor.Content = Dim("왼쪽에서 매크로를 선택하거나 새로 만드세요."); return; }
        var sp = new StackPanel();
        sp.Children.Add(Field("이름", Box(m.Name, v => Edit("매크로 이름", (mm, _) => mm.Name = v))));
        sp.Children.Add(Field("전체 제한(초)", Num(m.TimeoutSec, v => Edit("제한 시간", (mm, _) => mm.TimeoutSec = (int)Math.Clamp(v ?? 300, 1, 86400)))));
        sp.Children.Add(Check("장시간 실행 허용 (5분 초과)", m.AllowLongRunning, v => Edit("장시간", (mm, _) => mm.AllowLongRunning = v)));
        sp.Children.Add(Row(BtnAsync("저장 후 실제 테스트 실행", Test, "Primary"), BtnAsync("실행 중 매크로 취소", async () => await App.Engine.Try("macro.cancel", new JsonObject { ["macroId"] = _macroId })),
            Btn("버튼으로 만들기", () => ProfileDoc.I.AddTile(new Tile { TileId = ProfileDoc.NewId("t"), Label = m.Name, IconRef = "builtin:star" }, new ActionDef { ActionId = ProfileDoc.NewId("a"), Type = "macro.run", Name = m.Name, Args = new JsonObject { ["macroId"] = m.MacroId }, RiskClass = RiskClass.Medium })),
            Btn("매크로 삭제", () => { if (MessageBox.Show("삭제할까요?", "매크로", MessageBoxButton.YesNo) == MessageBoxResult.Yes) { var id = _macroId; ProfileDoc.I.Mutate("매크로 삭제", p => p.Macros.RemoveAll(x => x.MacroId == id)); _macroId = null; } }, "DangerBtn")));
        sp.Children.Add(H2("단계" + (_path.Count > 0 ? " — " + string.Join(" › ", _path.Reverse().Select(x => x.label)) : "")));
        if (_path.Count > 0) sp.Children.Add(Btn("← 상위 단계로", () => { _path.Pop(); _stepIndex = -1; Render(); }));
        var steps = Current(m);
        var list = new ListBox { Height = 240 };
        for (int i = 0; i < steps.Count; i++) list.Items.Add(new ListBoxItem { Content = $"{i + 1}. {Describe(steps[i])}", Tag = i });
        list.SelectedIndex = _stepIndex;
        list.SelectionChanged += (_, _) => { _stepIndex = list.SelectedIndex; Render(); };
        sp.Children.Add(list);
        var kinds = new[] { (StepKinds.Action, "액션 실행"), (StepKinds.Delay, "지연"), (StepKinds.Condition, "조건 분기"), (StepKinds.Loop, "반복"), (StepKinds.WaitProcess, "프로세스 대기"), (StepKinds.WaitMedia, "미디어 상태 대기"), (StepKinds.Page, "페이지 전환"), (StepKinds.Log, "로그 기록"), (StepKinds.Confirm, "사용자 확인"), (StepKinds.Group, "그룹"), (StepKinds.Macro, "다른 매크로"), (StepKinds.Stop, "중단") };
        var add = Combo(kinds.Prepend(("", "＋ 단계 추가…")), "", v =>
        {
            if (v.Length == 0) return;
            Edit("단계 추가", (_, l) => l.Add(new MacroStep { Kind = v, ActionId = v == StepKinds.Action ? P.Actions.FirstOrDefault()?.ActionId : null, DelayMs = v == StepKinds.Delay ? 1000 : 0, Then = v == StepKinds.Condition ? [] : null, Else = v == StepKinds.Condition ? [] : null, Body = v is StepKinds.Loop or StepKinds.Group ? [] : null, Count = v == StepKinds.Loop ? 2 : 1 }));
            _stepIndex = steps.Count;
        });
        sp.Children.Add(Row(add, Btn("▲", () => Move(-1)), Btn("▼", () => Move(1)), Btn("단계 삭제", () => { var i = _stepIndex; if (i >= 0) Edit("단계 삭제", (_, l) => l.RemoveAt(i)); _stepIndex = -1; }, "DangerBtn")));
        if (_stepIndex >= 0 && _stepIndex < steps.Count) StepEditor(sp, steps[_stepIndex], _stepIndex);
        _editor.Content = sp;
    }

    private void Move(int d)
    {
        int i = _stepIndex, j = i + d;
        Edit("단계 순서", (_, l) => { if (i >= 0 && j >= 0 && j < l.Count) (l[i], l[j]) = (l[j], l[i]); });
        _stepIndex = Math.Clamp(j, 0, int.MaxValue);
    }

    private string Describe(MacroStep s) => s.Kind switch
    {
        StepKinds.Action => "액션: " + (P.Actions.FirstOrDefault(a => a.ActionId == s.ActionId)?.Name ?? s.ActionId ?? "(선택 안 됨)") + $" [{s.OnFailure}]",
        StepKinds.Delay => $"지연 {s.DelayMs} ms",
        StepKinds.Condition => $"조건: {s.Condition?.Field} {s.Condition?.Op} {s.Condition?.Value?.ToJsonString()} → 참 {s.Then?.Count ?? 0} / 거짓 {s.Else?.Count ?? 0}",
        StepKinds.Loop => $"반복 {s.Count}회 ({s.Body?.Count ?? 0}단계)",
        StepKinds.WaitProcess => $"프로세스 '{s.ProcessName}' {(s.ProcessState == "exited" ? "종료" : "실행")} 대기 (최대 {s.TimeoutMs / 1000}s)",
        StepKinds.WaitMedia => $"미디어 {s.MediaStatus} 대기",
        StepKinds.Page => "페이지 → " + s.PageId,
        StepKinds.Log => "로그: " + s.Message,
        StepKinds.Confirm => "사용자 확인: " + s.Message,
        StepKinds.Group => $"그룹 ({s.Body?.Count ?? 0}단계)",
        StepKinds.Macro => "매크로 호출: " + (P.Macros.FirstOrDefault(m => m.MacroId == s.MacroId)?.Name ?? s.MacroId),
        _ => "중단"
    };

    private void StepEditor(StackPanel sp, MacroStep s, int index)
    {
        void E(string w, Action<MacroStep> f) => Edit(w, (_, l) => f(l[index]));
        sp.Children.Add(H2("선택한 단계"));
        switch (s.Kind)
        {
            case StepKinds.Action:
                sp.Children.Add(Field("액션", Combo(P.Actions.Select(a => ((string?)a.ActionId, $"{a.Name ?? a.ActionId} · {a.Type}")), s.ActionId, v => E("단계 액션", x => x.ActionId = v))));
                sp.Children.Add(Field("실패 시", Combo(new[] { (FailurePolicy.Stop, "중단 (STOP)"), (FailurePolicy.Continue, "계속 (CONTINUE)"), (FailurePolicy.RetrySafe, "안전 재시도 (멱등 동작만)") }, s.OnFailure, v => E("실패 정책", x => x.OnFailure = v))));
                sp.Children.Add(Field("재시도 횟수", Num(s.Retries, v => E("재시도", x => x.Retries = (int)Math.Clamp(v ?? 2, 0, 5)))));
                sp.Children.Add(Field("단계 제한 ms", Num(s.TimeoutMs, v => E("단계 제한", x => x.TimeoutMs = (int)Math.Clamp(v ?? 30000, 100, 3_600_000)))));
                break;
            case StepKinds.Delay: sp.Children.Add(Field("지연 ms", Num(s.DelayMs, v => E("지연", x => x.DelayMs = (int)Math.Clamp(v ?? 1000, 0, 600_000))))); break;
            case StepKinds.Condition:
                sp.Children.Add(Field("필드", Box(s.Condition?.Field, v => E("조건 필드", x => (x.Condition ??= new Condition()).Field = v))));
                sp.Children.Add(Dim("예: sensor:cpu.usage.total, process.running:chrome, media.status, audio.muted, foreground.app, time.hour, device.online"));
                sp.Children.Add(Field("연산자", Combo(new[] { "eq", "ne", "gt", "ge", "lt", "le", "contains", "exists" }.Select(o => (o, o)), s.Condition?.Op ?? "eq", v => E("연산자", x => (x.Condition ??= new Condition()).Op = v))));
                sp.Children.Add(Field("값", Box(s.Condition?.Value?.ToJsonString(), v => E("조건 값", x => (x.Condition ??= new Condition()).Value = double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? JsonValue.Create(d) : v is "true" or "false" ? JsonValue.Create(v == "true") : JsonValue.Create(v.Trim('"'))))));
                sp.Children.Add(Row(Btn("참일 때 단계 편집 →", () => Enter("참", index, x => x.Then ??= [])), Btn("거짓일 때 단계 편집 →", () => Enter("거짓", index, x => x.Else ??= []))));
                break;
            case StepKinds.Loop:
                sp.Children.Add(Field("반복 횟수", Num(s.Count, v => E("반복", x => x.Count = (int)Math.Clamp(v ?? 1, 0, 100)))));
                sp.Children.Add(Btn("반복할 단계 편집 →", () => Enter("반복", index, x => x.Body ??= [])));
                break;
            case StepKinds.Group: sp.Children.Add(Btn("그룹 단계 편집 →", () => Enter("그룹", index, x => x.Body ??= []))); break;
            case StepKinds.WaitProcess:
                sp.Children.Add(Field("프로세스 이름", Box(s.ProcessName, v => E("프로세스", x => x.ProcessName = v))));
                sp.Children.Add(Field("기다릴 상태", Combo(new[] { ("running", "실행됨"), ("exited", "종료됨") }, s.ProcessState ?? "running", v => E("상태", x => x.ProcessState = v))));
                sp.Children.Add(Field("최대 대기 ms", Num(s.TimeoutMs, v => E("대기", x => x.TimeoutMs = (int)Math.Clamp(v ?? 30000, 500, 3_600_000)))));
                break;
            case StepKinds.WaitMedia:
                sp.Children.Add(Field("미디어 상태", Combo(new[] { ("Playing", "재생 중"), ("Paused", "일시정지"), ("Stopped", "정지") }, s.MediaStatus ?? "Playing", v => E("미디어", x => x.MediaStatus = v))));
                sp.Children.Add(Field("최대 대기 ms", Num(s.TimeoutMs, v => E("대기", x => x.TimeoutMs = (int)Math.Clamp(v ?? 30000, 500, 3_600_000)))));
                break;
            case StepKinds.Page: sp.Children.Add(Field("페이지", Combo(P.Pages.Select(p => ((string?)p.PageId, p.Name)), s.PageId, v => E("페이지", x => x.PageId = v)))); break;
            case StepKinds.Log: case StepKinds.Confirm: sp.Children.Add(Field("메시지", Box(s.Message, v => E("메시지", x => x.Message = v)))); break;
            case StepKinds.Macro: sp.Children.Add(Field("매크로", Combo(P.Macros.Where(m => m.MacroId != _macroId).Select(m => ((string?)m.MacroId, m.Name)), s.MacroId, v => E("매크로", x => x.MacroId = v)))); break;
        }
    }

    private void Enter(string label, int index, Func<MacroStep, List<MacroStep>> sel)
    {
        var parentPath = _path.Reverse().ToList();
        Func<MacroDef, List<MacroStep>> get = m => sel((parentPath.Count == 0 ? m.Steps : parentPath[^1].get(m))[index]);
        Edit("하위 단계", (m, _) => get(m)); // materialise list
        _path.Push(($"{index + 1}.{label}", get)); _stepIndex = -1; Render();
    }

    private async Task Test()
    {
        if (M is not { } m) return;
        if (MessageBox.Show($"'{m.Name}' 매크로를 이 PC에서 실제로 실행합니다. 계속할까요?", "매크로 테스트", MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        await ProfileDoc.I.SaveDraft();
        var r = await App.Engine.Try("action.test", new JsonObject { ["action"] = Json.ToObject(new ActionDef { ActionId = "studio-test", Type = "macro.run", Args = new JsonObject { ["macroId"] = m.MacroId }, RiskClass = RiskClass.Medium }) }, 3_600_000);
        if (r != null) MessageBox.Show($"{r["status"]} {r["code"]}\n{r["message"]}\n{r["data"]?.ToJsonString()}", "매크로 결과");
    }
}

public sealed class AutomationView : LiveView
{
    private readonly ListBox _rules = new() { Width = 260, Height = 420 };
    private readonly ContentControl _editor = new();
    private readonly TextBlock _log = Dim("");
    private string? _ruleId;
    private Profile P => ProfileDoc.I.P!;
    public AutomationView() : base(3000) { }

    protected override async Task Build()
    {
        _rules.SelectionChanged += (_, _) => { if (_rules.SelectedItem is ListBoxItem i) { _ruleId = (string)i.Tag; Render(); } };
        var st = await App.Engine.Call("status.get");
        var g = new Grid(); g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); g.ColumnDefinitions.Add(new ColumnDefinition());
        g.Children.Add(Stack(Btn("+ 새 규칙", () =>
        {
            var id = ProfileDoc.NewId("r");
            ProfileDoc.I.Mutate("규칙 추가", p => p.Rules.Add(new RuleDef { RuleId = id, Name = "새 규칙", Enabled = false, Actions = [new RuleAction { Type = "deck.page.select", PageId = p.HomePageId }] }));
            _ruleId = id; Fill();
        }, "Primary"), _rules));
        Grid.SetColumn(_editor, 1); _editor.Margin = new Thickness(16, 0, 0, 0); g.Children.Add(_editor);
        Content = Scroll(Stack(H1("자동화"),
            Dim("실제 Windows 이벤트(전면 앱, 프로세스, 미디어, 센서, 시간, 잠금, 태블릿 연결·충전, 스크립트 종료)로 동작하는 결정론적 규칙 엔진입니다. AI/인터넷 불필요. 직접 활성화하지 않은 규칙은 PC를 변경하지 않습니다."),
            Row(Check("자동화 일시정지", st?["automationPaused"]?.GetValue<bool>() == true, async v => await App.Engine.Try("automation.setPaused", new JsonObject { ["paused"] = v })),
                Check("페이지 수동 고정 (자동 전환 금지)", st?["manualPinned"]?.GetValue<bool>() == true, async v => await App.Engine.Try("deck.setPinned", new JsonObject { ["pinned"] = v }))),
            g, Card(H2("규칙 실행 로그 (감지·결정·결과)"), _log)));
        ProfileDoc.I.Changed += () => Dispatcher.BeginInvoke(() => { if (IsLoaded) Fill(); });
        Fill();
    }

    protected override async Task Tick()
    {
        var log = await App.Engine.Call("automation.log");
        _log.Text = string.Join("\n", log?.AsArray().Take(40).Select(l => $"{DateTime.Parse(l!["utc"]!.ToString()).ToLocalTime():HH:mm:ss} {l["ruleName"]} · {l["event"]} → {l["decision"]} {l["detail"]}") ?? []);
    }

    private void Fill()
    {
        _rules.Items.Clear();
        foreach (var r in P.Rules.OrderByDescending(r => r.Priority))
        {
            var it = new ListBoxItem { Content = Stack(Txt((r.Enabled ? "● " : "○ ") + r.Name, 13, true), Dim($"{r.Trigger.Type} · 우선순위 {r.Priority}{(r.NeedsReview ? " · 검토 필요" : "")}")), Tag = r.RuleId };
            _rules.Items.Add(it); if (r.RuleId == _ruleId) _rules.SelectedItem = it;
        }
        Render();
    }

    private void E(string w, Action<RuleDef> f) { var id = _ruleId; ProfileDoc.I.Mutate(w, p => f(p.Rules.First(r => r.RuleId == id))); }

    private void Render()
    {
        var r = P.Rules.FirstOrDefault(x => x.RuleId == _ruleId);
        if (r is null) { _editor.Content = Dim("규칙을 선택하거나 새로 만드세요."); return; }
        var sp = new StackPanel();
        sp.Children.Add(Field("이름", Box(r.Name, v => E("이름", x => x.Name = v))));
        sp.Children.Add(Row(Check("활성화", r.Enabled, v => E("활성", x => { x.Enabled = v; if (v) x.NeedsReview = false; })), new TextBlock { Width = 16 },
            Check("수동 페이지 선택 존중 (기본 30초 유예)", r.RespectManualOverride, v => E("수동 존중", x => x.RespectManualOverride = v)), new TextBlock { Width = 16 },
            Check("고위험 동작 허용 (종료·스크립트 등)", r.AllowHighRisk, v => { if (!v || MessageBox.Show("이 규칙이 확인 없이 고위험 동작을 실행하도록 허용할까요?", "고위험 자동화", MessageBoxButton.YesNo, MessageBoxImage.Warning) == MessageBoxResult.Yes) E("고위험", x => x.AllowHighRisk = v); else Render(); })));
        sp.Children.Add(Field("우선순위", Num(r.Priority, v => E("우선순위", x => x.Priority = (int)(v ?? 50)))));
        sp.Children.Add(Field("디바운스 ms", Num(r.DebounceMs, v => E("디바운스", x => x.DebounceMs = (int)Math.Clamp(v ?? 1500, 0, 60000)))));
        sp.Children.Add(Field("쿨다운 ms", Num(r.CooldownMs, v => E("쿨다운", x => x.CooldownMs = (int)Math.Clamp(v ?? 10000, 0, 3_600_000)))));
        sp.Children.Add(H2("트리거"));
        var types = new[] { (TriggerTypes.ForegroundApp, "전면 앱 변경"), (TriggerTypes.ProcessStarted, "프로세스 시작"), (TriggerTypes.ProcessExited, "프로세스 종료"), (TriggerTypes.MediaPlayback, "미디어 재생 상태"), (TriggerTypes.SensorThreshold, "센서 임계값"),
            (TriggerTypes.Schedule, "시각/요일"), (TriggerTypes.SessionLock, "PC 잠김"), (TriggerTypes.SessionUnlock, "PC 잠금 해제"), (TriggerTypes.DeviceConnected, "태블릿 연결"), (TriggerTypes.DeviceDisconnected, "태블릿 연결 끊김"), (TriggerTypes.TabletCharging, "태블릿 충전 변경"), (TriggerTypes.ScriptExited, "등록 스크립트 종료") };
        sp.Children.Add(Field("종류", Combo(types, r.Trigger.Type, v => E("트리거", x => x.Trigger = new RuleTrigger { Type = v }))));
        switch (r.Trigger.Type)
        {
            case TriggerTypes.ForegroundApp: case TriggerTypes.ProcessStarted: case TriggerTypes.ProcessExited:
                sp.Children.Add(Field("프로세스 이름", Box(r.Trigger.ProcessName, v => E("프로세스", x => x.Trigger.ProcessName = v.Length == 0 ? null : v)))); sp.Children.Add(Dim("예: chrome, Code, eldenring (확장자 생략 가능)")); break;
            case TriggerTypes.MediaPlayback: sp.Children.Add(Field("상태", Combo(new[] { ("Playing", "재생 시작"), ("Paused", "일시정지"), ("Stopped", "정지") }, r.Trigger.MediaStatus ?? "Playing", v => E("미디어", x => x.Trigger.MediaStatus = v)))); break;
            case TriggerTypes.SensorThreshold:
                sp.Children.Add(Field("센서", Combo(StudioCache.Sensors.Select(s => (s.id, s.id + " — " + s.name)), r.Trigger.SensorId ?? "", v => E("센서", x => x.Trigger.SensorId = v))));
                sp.Children.Add(Field("조건", Combo(new[] { ("gt", "초과"), ("lt", "미만") }, r.Trigger.Op ?? "gt", v => E("연산", x => x.Trigger.Op = v))));
                sp.Children.Add(Field("임계값", Num(r.Trigger.Threshold, v => E("임계", x => x.Trigger.Threshold = v))));
                sp.Children.Add(Field("지속(초)", Num(r.Trigger.DurationSec, v => E("지속", x => x.Trigger.DurationSec = (int)Math.Clamp(v ?? 0, 0, 3600))))); break;
            case TriggerTypes.Schedule:
                sp.Children.Add(Field("시각 HH:mm", Box(r.Trigger.Time, v => E("시각", x => x.Trigger.Time = v))));
                sp.Children.Add(Field("요일 (0=일,쉼표)", Box(r.Trigger.Days is null ? "" : string.Join(",", r.Trigger.Days), v => E("요일", x => x.Trigger.Days = v.Split(',', StringSplitOptions.RemoveEmptyEntries).Select(d => int.TryParse(d.Trim(), out var n) ? n : -1).Where(n => n is >= 0 and <= 6).ToList()))));
                sp.Children.Add(Dim("PC 절전 중 지나간 시각은 실행하지 않습니다 (현지 시간 기준, DST 반영).")); break;
            case TriggerTypes.ScriptExited:
                sp.Children.Add(Field("스크립트 동작", Combo(P.Actions.Where(a => a.Type == "script.run").Select(a => ((string?)a.ActionId, a.Name ?? a.ActionId)), r.Trigger.ActionId, v => E("스크립트", x => x.Trigger.ActionId = v))));
                sp.Children.Add(Field("종료 코드 (비우면 모두)", Num(r.Trigger.ExitCode, v => E("종료 코드", x => x.Trigger.ExitCode = v is null ? null : (int)v)))); break;
        }
        sp.Children.Add(H2("추가 조건 (모두 AND / 하나라도 OR)"));
        sp.Children.Add(Field("결합", Combo(new[] { ("AND", "AND"), ("OR", "OR") }, r.ConditionMode, v => E("결합", x => x.ConditionMode = v))));
        sp.Children.Add(Field("조건 (줄 단위)", Box(string.Join("\n", r.Conditions.Select(c => $"{c.Field} {c.Op} {c.Value?.ToJsonString()}")), v => E("조건", x => x.Conditions = v.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(ParseCond).Where(c => c != null).Cast<Condition>().ToList()), true)));
        sp.Children.Add(Dim("형식: 필드 연산자 값 — 예: device.online eq true / sensor:gpu.nv.0.load gt 50 / time.hour ge 22"));
        sp.Children.Add(H2("실행할 작업"));
        for (int i = 0; i < r.Actions.Count; i++)
        {
            int idx = i; var a = r.Actions[i];
            var row = new WrapPanel();
            row.Children.Add(Combo(new[] { ("deck.page.select", "태블릿 페이지 전환"), ("action.run", "동작 실행"), ("macro.run", "매크로 실행"), ("notify", "알림 표시") }, a.Type, v => E("작업 종류", x => x.Actions[idx] = new RuleAction { Type = v, PageId = v == "deck.page.select" ? P.HomePageId : null })));
            if (a.Type == "deck.page.select") row.Children.Add(Combo(P.Pages.Select(p => ((string?)p.PageId, p.Name)), a.PageId, v => E("페이지", x => x.Actions[idx].PageId = v)));
            if (a.Type == "action.run") row.Children.Add(Combo(P.Actions.Select(x => ((string?)x.ActionId, $"{x.Name ?? x.ActionId} · {x.Type}")), a.ActionId, v => E("동작", x => x.Actions[idx].ActionId = v)));
            if (a.Type == "macro.run") row.Children.Add(Combo(P.Macros.Select(x => ((string?)x.MacroId, x.Name)), a.MacroId, v => E("매크로", x => x.Actions[idx].MacroId = v)));
            if (a.Type == "notify") row.Children.Add(Box(a.Message, v => E("메시지", x => x.Actions[idx].Message = v)));
            row.Children.Add(Btn("✕", () => E("작업 삭제", x => x.Actions.RemoveAt(idx)), "DangerBtn"));
            sp.Children.Add(row);
        }
        sp.Children.Add(Row(Btn("+ 작업 추가", () => E("작업 추가", x => x.Actions.Add(new RuleAction { Type = "notify", Message = r.Name }))),
            BtnAsync("테스트 이벤트 (실행 없이 매칭만)", async () =>
            {
                var res = await App.Engine.Try("automation.testEvent", new JsonObject { ["type"] = r.Trigger.Type, ["processName"] = r.Trigger.ProcessName, ["mediaStatus"] = r.Trigger.MediaStatus });
                MessageBox.Show("이 이벤트와 일치하는 적용 중 규칙: " + string.Join(", ", res?.AsArray().Select(x => x!["name"]) ?? []) + "\n(적용 전 초안 변경 사항은 '태블릿에 적용' 후 반영됩니다)");
            }),
            Btn("규칙 삭제", () => { var id = _ruleId; ProfileDoc.I.Mutate("규칙 삭제", p => p.Rules.RemoveAll(x => x.RuleId == id)); _ruleId = null; }, "DangerBtn")));
        _editor.Content = sp;
    }

    private static Condition? ParseCond(string line)
    {
        var m = Regex.Match(line.Trim(), @"^(\S+)\s+(eq|ne|gt|ge|lt|le|contains|exists)\s*(.*)$");
        if (!m.Success) return null;
        var v = m.Groups[3].Value.Trim();
        JsonNode? val = v.Length == 0 ? null : double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? JsonValue.Create(d) : v is "true" or "false" ? JsonValue.Create(v == "true") : JsonValue.Create(v.Trim('"'));
        return new Condition { Field = m.Groups[1].Value, Op = m.Groups[2].Value, Value = val };
    }
}

public sealed class ThemesView : LiveView
{
    private Profile P => ProfileDoc.I.P!;
    public ThemesView() : base(60_000) { }
    protected override Task Build() { Render(); ProfileDoc.I.Changed += () => Dispatcher.BeginInvoke(() => { if (IsLoaded) Render(); }); return Task.CompletedTask; }

    private void Render()
    {
        var sp = new StackPanel();
        sp.Children.Add(H1("테마"));
        sp.Children.Add(Dim("페이지마다 다른 테마를 적용할 수 있습니다. 우선순위: 타일 스타일 > 페이지 테마 > 기본 테마. 색상만으로 상태를 표현하지 않도록 태블릿은 아이콘·텍스트도 함께 표시합니다."));
        var all = BuiltinThemes.All().ToDictionary(t => t.ThemeId);
        foreach (var t in P.Themes) all[t.ThemeId] = t;
        foreach (var t in all.Values)
        {
            bool builtin = BuiltinThemes.Ids.Contains(t.ThemeId) && P.Themes.All(x => x.ThemeId != t.ThemeId || Json.Serialize(x) == Json.Serialize(BuiltinThemes.All().First(b => b.ThemeId == x.ThemeId)));
            var sw = new WrapPanel();
            foreach (var c in new[] { t.Tokens.Background, t.Tokens.Surface, t.Tokens.Accent, t.Tokens.Text, t.Tokens.Success, t.Tokens.Warning, t.Tokens.Danger })
                sw.Children.Add(new Border { Width = 34, Height = 24, CornerRadius = new CornerRadius(6), Margin = new Thickness(0, 0, 4, 0), Background = new SolidColorBrush(ParseColor(c, Colors.Gray)), BorderBrush = B("Line"), BorderThickness = new Thickness(1) });
            var id = t.ThemeId;
            var card = Stack(Txt(t.Name + "  (" + t.ThemeId + ")", 15, true), sw, Dim($"radius {t.Tokens.Radius} · glow {t.Tokens.Glow} · RGB {t.Tokens.Rgb} · 전환 {t.Motion.PageTransition} {t.Motion.DurationMs}ms · press {t.Motion.PressScale}"),
                Row(Btn("현재 페이지에 적용", () => { var pid = ProfileDoc.I.CurrentPageId; ProfileDoc.I.Mutate("테마 적용", p => p.Pages.First(x => x.PageId == pid).ThemeId = id); }),
                    Btn("모든 페이지에 적용", () => ProfileDoc.I.Mutate("전체 테마", p => p.Pages.ForEach(x => x.ThemeId = id))),
                    Btn("복제하여 새 테마", () => { var c = Json.Clone(t); c.ThemeId = ProfileDoc.NewId("th"); c.Name = t.Name + " 사용자"; ProfileDoc.I.Mutate("테마 복제", p => p.Themes.Add(c)); })));
            if (!BuiltinThemes.Ids.Contains(t.ThemeId))
            {
                void E(string w, Action<ThemeDef> f) => ProfileDoc.I.Mutate(w, p => f(p.Themes.First(x => x.ThemeId == id)));
                card.Children.Add(Field("이름", Box(t.Name, v => E("테마 이름", x => x.Name = v))));
                foreach (var (label, get, set) in new (string, Func<ThemeTokens, string>, Action<ThemeTokens, string>)[]
                {
                    ("배경", x => x.Background, (x, v) => x.Background = v), ("표면", x => x.Surface, (x, v) => x.Surface = v), ("표면2", x => x.SurfaceAlt, (x, v) => x.SurfaceAlt = v),
                    ("글자", x => x.Text, (x, v) => x.Text = v), ("보조 글자", x => x.TextDim, (x, v) => x.TextDim = v), ("액센트", x => x.Accent, (x, v) => x.Accent = v),
                    ("성공", x => x.Success, (x, v) => x.Success = v), ("경고", x => x.Warning, (x, v) => x.Warning = v), ("위험", x => x.Danger, (x, v) => x.Danger = v)
                })
                    card.Children.Add(Field(label, Box(get(t.Tokens), v => E("테마 색", x => set(x.Tokens, v)))));
                card.Children.Add(Field("모서리 radius", Num(t.Tokens.Radius, v => E("radius", x => x.Tokens.Radius = (int)Math.Clamp(v ?? 18, 4, 32)))));
                card.Children.Add(Field("간격", Num(t.Tokens.Spacing, v => E("간격", x => x.Tokens.Spacing = (int)Math.Clamp(v ?? 10, 4, 24)))));
                card.Children.Add(Field("글자 배율", Num(t.Tokens.FontScale, v => E("글자", x => x.Tokens.FontScale = Math.Clamp(v ?? 1, 0.7, 1.6)))));
                card.Children.Add(Row(Check("글로우", t.Tokens.Glow, v => E("글로우", x => x.Tokens.Glow = v)), Check("RGB", t.Tokens.Rgb, v => E("RGB", x => x.Tokens.Rgb = v)), Check("윤곽선", t.Tokens.Outline, v => E("윤곽", x => x.Tokens.Outline = v)), Check("밝은 테마", t.Tokens.Light, v => E("밝은", x => x.Tokens.Light = v))));
                card.Children.Add(Field("페이지 전환", Combo(new[] { ("slide", "슬라이드"), ("fade", "페이드"), ("spring", "스프링"), ("parallax", "패럴랙스"), ("flip", "3D 플립") }, t.Motion.PageTransition, v => E("전환", x => x.Motion.PageTransition = v))));
                card.Children.Add(Field("전환 시간 ms", Num(t.Motion.DurationMs, v => E("시간", x => x.Motion.DurationMs = (int)Math.Clamp(v ?? 220, 120, 400)))));
                card.Children.Add(Field("눌림 배율", Num(t.Motion.PressScale, v => E("눌림", x => x.Motion.PressScale = Math.Clamp(v ?? 0.96, 0.9, 1)))));
                card.Children.Add(Btn("테마 삭제", () => { if (P.Pages.Any(p => p.ThemeId == id)) { MessageBox.Show("사용 중인 페이지가 있습니다."); return; } ProfileDoc.I.Mutate("테마 삭제", p => p.Themes.RemoveAll(x => x.ThemeId == id)); }, "DangerBtn"));
            }
            sp.Children.Add(Card(card));
        }
        Content = Scroll(sp);
    }
}

public sealed class AmbientView : LiveView
{
    private Profile P => ProfileDoc.I.P!;
    public AmbientView() : base(60_000) { }
    protected override async Task Build() { await StudioCache.Refresh(); Render(); }

    private void E(string w, Action<AmbientConfig> f) { ProfileDoc.I.Mutate(w, p => f(p.Ambient)); Render(); }

    private void Render()
    {
        var a = P.Ambient;
        var sp = Stack(H1("대기 화면 (LIVING DECK)"),
            Dim("일정 시간 입력이 없으면 태블릿이 시계·센서·미디어·사진 화면으로 전환됩니다. 처음 터치는 조작대 복귀만 하며 PC 명령을 보내지 않습니다."),
            Check("대기 화면 사용", a.Enabled, v => E("대기 사용", x => x.Enabled = v)),
            Field("전환 시간", Combo(new[] { (60, "1분"), (180, "3분"), (300, "5분"), (600, "10분"), (1800, "30분") }, a.TimeoutSec, v => E("전환 시간", x => x.TimeoutSec = v))),
            Field("모드", Combo(new[] { ("clock", "시계"), ("sensor", "실시간 센서"), ("media", "음악·미디어 + 시각화"), ("slideshow", "사진 슬라이드쇼"), ("video", "영상 반복 (음소거)") }, a.Mode, v => E("모드", x => x.Mode = v))),
            Field("대기 영상", Combo(StudioCache.Assets.Where(x => x.mime.StartsWith("video/")).Select(x => ((string?)x.hash, x.name)).Prepend((null, "(없음)")), a.VideoHash, v => E("대기 영상", x => x.VideoHash = v))),
            Field("시계 스타일", Combo(new[] { ("digital", "디지털"), ("analog", "아날로그") }, a.ClockStyle, v => E("시계", x => x.ClockStyle = v))),
            Field("센서 (쉼표, 최대 4)", Box(string.Join(",", a.SensorIds), v => E("센서", x => x.SensorIds = v.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Take(4).ToList()))),
            Dim("예: cpu.usage.total, mem.load, gpu.nv.0.load, gpu.nv.0.temp"),
            Field("슬라이드 간격(초)", Num(a.SlideSec, v => E("슬라이드", x => x.SlideSec = (int)Math.Clamp(v ?? 10, 3, 600)))),
            Field("테마", Combo(BuiltinThemes.All().Concat(P.Themes).DistinctBy(t => t.ThemeId).Select(t => (t.ThemeId, t.Name)), a.ThemeId, v => E("테마", x => x.ThemeId = v))),
            Field("밝기 (0~1)", Num(a.Brightness, v => E("밝기", x => x.Brightness = Math.Clamp(v ?? 0.6, 0.02, 1)))),
            Field("야간 시작", Box(a.NightStart, v => E("야간 시작", x => x.NightStart = v))),
            Field("야간 끝", Box(a.NightEnd, v => E("야간 끝", x => x.NightEnd = v))),
            Field("야간 밝기", Num(a.NightBrightness, v => E("야간 밝기", x => x.NightBrightness = Math.Clamp(v ?? 0.15, 0.02, 1)))),
            Field("저전력 기준 %", Num(a.LowBatteryPercent, v => E("저전력", x => x.LowBatteryPercent = (int)Math.Clamp(v ?? 20, 5, 80)))),
            Check("화면 보호 이동 (잔상 방지)", a.BurnInShift, v => E("이동", x => x.BurnInShift = v)),
            Check("충전 중 항상 켜짐 (태블릿 설정과 함께 적용)", a.KeepOnWhileCharging, v => E("충전 켜짐", x => x.KeepOnWhileCharging = v)));
        sp.Children.Add(H2("사진 (슬라이드쇼)"));
        var photos = new WrapPanel();
        foreach (var img in StudioCache.Assets.Where(x => x.mime.StartsWith("image/")))
        {
            var on = a.PhotoHashes.Contains(img.hash);
            var cb = new CheckBox { IsChecked = on, Margin = new Thickness(0, 0, 10, 10), Content = new Image { Source = Thumb(StudioCache.AssetPath(img.hash), 120), Height = 70 } };
            var h = img.hash;
            cb.Click += (_, _) => E("사진", x => { if (cb.IsChecked == true) x.PhotoHashes.Add(h); else x.PhotoHashes.Remove(h); });
            photos.Children.Add(cb);
        }
        sp.Children.Add(photos);
        Content = Scroll(Card(sp));
    }
}

public sealed class ConnectView : LiveView
{
    private readonly Image _qr = new() { Width = 300, Height = 300 };
    private readonly TextBlock _qrInfo = Dim(""), _countdown = Txt("", 14, true), _devices = Txt(""), _net = Dim("");
    private readonly StackPanel _devList = new();
    private DateTime _expires;
    public ConnectView() : base(1000) { }

    protected override async Task Build()
    {
        var wol = (await App.Engine.Call("wol.adapters"))?.AsArray().OfType<JsonObject>().ToList() ?? [];
        var curWol = (await App.Engine.Call("settings.get", new JsonObject { ["key"] = "wol.adapterId" }))?.ToString();
        Content = Scroll(Stack(H1("연결 · 기기"),
            Card(H2("새 태블릿 연결"), Dim("태블릿 앱에서 'QR 스캔'을 누르고 아래 코드를 비추세요. QR은 120초 동안 한 번만 사용할 수 있으며 장기 비밀은 들어 있지 않습니다. 스캔 후 이 PC에 승인 창이 뜹니다."),
                Row(BtnAsync("QR 코드 만들기 / 새로 만들기", NewQr, "Primary")), _countdown, _qr, _qrInfo),
            Card(H2("등록된 기기"), _devList),
            Card(H2("네트워크 진단"), _net, Row(BtnAsync("방화벽·네트워크 프로필 확인", CheckFirewall))),
            Card(H2("Wake-on-LAN (PC 켜기)"), Dim("태블릿이 PC를 켤 때 사용할 유선 네트워크 카드를 선택하세요. BIOS의 'Wake on LAN/PCIe' 및 Windows 장치 관리자 NIC 전원 관리 옵션을 켜야 하며, 빠른 시작/ErP 설정에 따라 동작하지 않을 수 있습니다. WOL 패킷은 암호화되지 않는 LAN 신호입니다."),
                Field("어댑터", Combo(wol.Select(n => (n["id"]!.ToString(), $"{n["name"]} · {n["mac"]} · {n["type"]} · {n["iPv4"]}")).Prepend(("", "(자동: 연결된 유선 어댑터)")), curWol ?? "", async v => await App.Engine.Try("settings.set", new JsonObject { ["key"] = "wol.adapterId", ["value"] = v.Length == 0 ? null : v })))
                )));
        await RefreshDevices();
    }

    private async Task NewQr()
    {
        var r = await App.Engine.Call("pairing.start");
        if (r is null) return;
        var qr = r["qr"]!.ToString();
        using var gen = new QRCodeGenerator();
        using var data = gen.CreateQrCode(qr, QRCodeGenerator.ECCLevel.M);
        var png = new PngByteQRCode(data).GetGraphic(10);
        var bi = new BitmapImage(); bi.BeginInit(); bi.StreamSource = new MemoryStream(png); bi.CacheOption = BitmapCacheOption.OnLoad; bi.EndInit();
        _qr.Source = bi;
        _expires = DateTime.Parse(r["expiresAt"]!.ToString()).ToUniversalTime();
        _qrInfo.Text = $"카메라를 쓸 수 없으면 태블릿 '수동 연결'에 입력:\n  PC 주소: {string.Join(" 또는 ", r["addresses"]!.AsArray())}   포트: {r["port"]}\n  보안 지문: {r["fingerprint"]}\n  일회용 코드: {r["shortCode"]}  (QR과 같은 120초·1회용)";
    }

    protected override async Task Tick()
    {
        if (_expires != default)
        {
            var left = _expires - DateTime.UtcNow;
            _countdown.Text = left.TotalSeconds > 0 ? $"남은 시간 {left.TotalSeconds:F0}초" : "만료됨 — 새로 만들어 주세요";
            if (left.TotalSeconds <= 0) _qr.Opacity = 0.15; else _qr.Opacity = 1;
        }
        if (DateTime.Now.Second % 3 == 0) await RefreshDevices();
    }

    private async Task RefreshDevices()
    {
        var devs = (await App.Engine.Call("devices.list"))?.AsArray().OfType<JsonObject>().ToList() ?? [];
        _devList.Children.Clear();
        foreach (var d in devs)
        {
            var id = d["deviceId"]!.ToString();
            bool revoked = d["revokedAt"] != null;
            _devList.Children.Add(Row(Txt($"{(d["online"]!.GetValue<bool>() ? "● 연결됨" : revoked ? "✕ 해제됨" : "○ 오프라인")}  {d["name"]} · {d["model"]}", 13, true),
                Dim($"   페어링 {d["pairedAt"]?.ToString()[..10]} · 최근 {d["lastSeen"]?.ToString()?[..Math.Min(19, d["lastSeen"]!.ToString().Length)]} · {d["lastAddress"]}   "),
                revoked ? Btn("목록에서 삭제", async () => { await App.Engine.Try("devices.forget", new JsonObject { ["deviceId"] = id }); await RefreshDevices(); }) :
                    BtnAsync("연결 해제 (인증 철회)", async () =>
                    {
                        if (MessageBox.Show($"'{d["name"]}'의 인증을 철회할까요? 현재 연결이 즉시 끊기고, 다시 쓰려면 QR 페어링이 필요합니다.", "기기 해제", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
                        await App.Engine.Try("devices.revoke", new JsonObject { ["deviceId"] = id }); await RefreshDevices();
                    }, "DangerBtn")));
        }
        if (devs.Count == 0) _devList.Children.Add(Dim("등록된 기기가 없습니다."));
        var nd = await App.Engine.Call("network.diagnostics");
        _net.Text = $"수신 포트 TCP {nd?["port"]} {(nd?["serverError"] is { } e ? "⚠ " + e : "정상")}\nLAN 주소: {string.Join(", ", nd?["addresses"]?.AsArray() ?? [])}\n서비스 검색: {nd?["mdns"]} · 활성 연결 {nd?["sessions"]}";
    }

    private async Task CheckFirewall()
    {
        var r = await App.Engine.Call("firewall.check", timeoutMs: 30_000);
        MessageBox.Show($"[방화벽 규칙]\n{r?["rule"]}\n\n[네트워크 프로필]\n{r?["profiles"]}\n\n'Public(공용)'이면 집 네트워크인 경우에만 Windows 설정 > 네트워크에서 '개인'으로 바꿔 주세요. 방화벽 전체를 끄지 마세요.", "네트워크 진단");
    }
}

public sealed class DataView : LiveView
{
    private readonly StackPanel _list = new();
    private readonly TextBlock _usage = Dim("");
    public DataView() : base(60_000) { }

    protected override async Task Build()
    {
        Content = Scroll(Stack(H1("데이터 · 백업"),
            Card(H2("저장 공간"), _usage),
            Card(H2("백업"), Dim("SQLite 일관성 스냅샷 + 사용 중 자산을 보존합니다. 기기 인증 정보·개인키·OBS 비밀번호는 백업에서 제외됩니다. 자동: 변경 시 하루 1회, 최근 7일 + 4주 보존. 복구 전 현재 상태를 자동 백업합니다."),
                Row(BtnAsync("지금 백업", async () => { await App.Engine.Call("backup.create", timeoutMs: 600_000); await Fill(); }, "Primary")), _list),
            Card(H2("프로필 내보내기 / 가져오기 (.traydeck)"), Dim("가져온 프로필의 스크립트·전원 동작·절대 경로·자동화 규칙은 검토 전까지 비활성화됩니다. 경로 순회·압축 폭탄·알 수 없는 항목은 거부합니다."),
                Row(BtnAsync("현재 프로필 내보내기…", Export), BtnAsync("프로필 가져오기…", Import)))));
        await Fill();
    }

    private async Task Fill()
    {
        var u = await App.Engine.Call("storage.usage");
        _usage.Text = $"위치: {u?["dataRoot"]}\nDB {Bytes(u?["db"]?.GetValue<long>() ?? 0)} · 자산 {Bytes(u?["assets"]?.GetValue<long>() ?? 0)} · 백업 {Bytes(u?["backups"]?.GetValue<long>() ?? 0)} · 로그 {Bytes(u?["logs"]?.GetValue<long>() ?? 0)} · 센서 기록 {u?["telemetryRows"]}행";
        _list.Children.Clear();
        foreach (var b in (await App.Engine.Call("backup.list"))?.AsArray().OfType<JsonObject>() ?? [])
        {
            var id = b["backupId"]!.ToString();
            _list.Children.Add(Row(Txt($"{DateTime.Parse(b["createdAt"]!.ToString()).ToLocalTime():yyyy-MM-dd HH:mm} · {b["kind"]} · {Bytes(b["bytes"]!.GetValue<long>())}{(b["ok"]!.GetValue<bool>() ? "" : " · 파일 없음")}"),
                BtnAsync("검증", async () => MessageBox.Show((await App.Engine.Call("backup.verify", new JsonObject { ["backupId"] = id }))?.GetValue<bool>() == true ? "무결성 확인됨 (SHA-256 일치)" : "손상되었거나 파일이 없습니다")),
                BtnAsync("복구…", async () =>
                {
                    var pv = await App.Engine.Call("backup.preview", new JsonObject { ["backupId"] = id });
                    var profiles = string.Join("\n", pv?["profiles"]?.AsArray().Select(p => $"• {p}") ?? []);
                    if (MessageBox.Show($"이 백업으로 프로필을 복구할까요?\n\n{profiles}\n자산 {pv?["assets"]}개\n\n현재 상태는 먼저 자동 백업됩니다. 기기 페어링은 유지됩니다.", "복구 미리보기", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
                    var n = await App.Engine.Try("backup.restore", new JsonObject { ["backupId"] = id }, 600_000);
                    if (n != null) { await ProfileDoc.I.Load(); MessageBox.Show($"{n}개 프로필을 복구했습니다. 확인 후 '태블릿에 적용'을 누르세요."); }
                    await Fill();
                }),
                BtnAsync("삭제", async () => { if (MessageBox.Show("백업 파일을 삭제할까요?", "백업", MessageBoxButton.YesNo) == MessageBoxResult.Yes) { await App.Engine.Call("backup.delete", new JsonObject { ["backupId"] = id }); await Fill(); } }, "DangerBtn")));
        }
    }

    private async Task Export()
    {
        var d = new SaveFileDialog { FileName = $"{ProfileDoc.I.P?.Name}_{DateTime.Now:yyyyMMdd}.traydeck", Filter = "TRAY 프로필|*.traydeck" };
        if (d.ShowDialog() != true) return;
        await ProfileDoc.I.SaveDraft();
        await App.Engine.Call("profile.export", new JsonObject { ["path"] = d.FileName }, 600_000);
        MessageBox.Show("내보냈습니다 (인증 정보·개인키 제외).");
    }

    private async Task Import()
    {
        var d = new OpenFileDialog { Filter = "TRAY 프로필|*.traydeck" };
        if (d.ShowDialog() != true) return;
        var r = await App.Engine.Try("profile.import", new JsonObject { ["path"] = d.FileName }, 600_000);
        if (r is null) return;
        MessageBox.Show($"새 프로필로 가져왔습니다 (id {r["profileId"]}).\n\n검토 전 비활성화된 항목:\n{string.Join("\n", r["disabled"]?.AsArray().Select(x => "• " + x) ?? [])}\n\n미설치 앱: {string.Join(", ", r["missingApps"]?.AsArray() ?? [])}\n\n설정 > 프로필에서 전환할 수 있습니다.", "가져오기 결과");
    }
}

public sealed class LogsView : LiveView
{
    private readonly TextBox _out = new() { IsReadOnly = true, FontFamily = new FontFamily("Cascadia Mono, Consolas"), FontSize = 11, Height = 520, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Auto, TextWrapping = TextWrapping.NoWrap };
    private string _mode = "audit", _category = "";
    private readonly TextBox _search = new() { Width = 200 };
    public LogsView() : base(3000) { }

    protected override Task Build()
    {
        Content = Scroll(Stack(H1("진단 · 로그"),
            Dim("토큰·개인키·입력 텍스트는 로그에 기록되지 않습니다. 진단 내보내기는 이 PC에 파일로만 저장되며 인터넷으로 업로드되지 않습니다."),
            Row(Combo(new[] { ("audit", "이벤트 (감사)"), ("engine", "엔진 로그 (JSON)"), ("ledger", "명령 원장"), ("sensors", "센서 공급자 상태") }, _mode, v => { _mode = v; _ = Tick(); }),
                Combo(new[] { ("", "모든 분류"), ("pairing", "페어링"), ("sync", "동기화"), ("profile", "프로필"), ("alert", "경고"), ("security", "보안"), ("network", "네트워크"), ("backup", "백업") }, "", v => { _category = v; _ = Tick(); }),
                new TextBlock { Text = " 검색 ", VerticalAlignment = VerticalAlignment.Center }, _search,
                Check("상세 로그 (1시간 후 자동 해제)", false, async v => await App.Engine.Try("logs.setVerbose", new JsonObject { ["enabled"] = v })),
                BtnAsync("진단 내보내기…", ExportDiag)), _out));
        return Task.CompletedTask;
    }

    protected override async Task Tick()
    {
        switch (_mode)
        {
            case "audit":
                var a = await App.Engine.Call("audit.recent", new JsonObject { ["n"] = 400, ["category"] = _category.Length == 0 ? null : _category, ["search"] = _search.Text.Length == 0 ? null : _search.Text });
                _out.Text = string.Join("\n", a?.AsArray().Select(x => $"{DateTime.Parse(x!["ts"]!.ToString()).ToLocalTime():MM-dd HH:mm:ss} {x["severity"],-5} [{x["category"]}] {x["code"]} {x["details"]}") ?? []); break;
            case "engine":
                var l = await App.Engine.Call("logs.tail", new JsonObject { ["lines"] = 500 });
                _out.Text = string.Join("\n", l?.AsArray().Select(x => x!.ToString()).Where(s => _search.Text.Length == 0 || s.Contains(_search.Text, StringComparison.OrdinalIgnoreCase)).Reverse() ?? []); break;
            case "ledger":
                var g = await App.Engine.Call("ledger.recent", new JsonObject { ["n"] = 200 });
                _out.Text = string.Join("\n", g?.AsArray().Select(x => $"{x!["ts"]} {x["state"],-16} {x["requestId"]} {x["resultJson"]}") ?? []); break;
            case "sensors":
                var h = await App.Engine.Call("sensors.health");
                _out.Text = string.Join("\n", h?.AsArray().Select(x => $"{x!["provider"],-12} ok={x["ok"]} sensors={x["sensorCount"]} readMs={x["lastReadMs"]} {x["message"]}") ?? []); break;
        }
    }

    private async Task ExportDiag()
    {
        var mask = MessageBox.Show("IP 주소와 사용자 경로를 가릴까요? (권장)", "진단 내보내기", MessageBoxButton.YesNoCancel);
        if (mask == MessageBoxResult.Cancel) return;
        var d = new SaveFileDialog { FileName = $"TRAY_diagnostics_{DateTime.Now:yyyyMMdd_HHmm}.zip", Filter = "ZIP|*.zip" };
        if (d.ShowDialog() != true) return;
        var paths = await App.Engine.Call("engine.paths");
        var logs = paths?["logs"]?.ToString();
        var status = (await App.Engine.Call("status.get"))?.ToJsonString(Json.Indented) ?? "";
        var health = (await App.Engine.Call("sensors.health"))?.ToJsonString(Json.Indented) ?? "";
        string Mask(string s) => mask != MessageBoxResult.Yes ? s : Regex.Replace(Regex.Replace(s, @"\b(\d{1,3}\.){3}\d{1,3}\b", "x.x.x.x"), @"C:\\Users\\[^\\""]+", @"C:\Users\***");
        using var zip = ZipFile.Open(d.FileName, ZipArchiveMode.Create);
        void Add(string name, string text) { using var w = new StreamWriter(zip.CreateEntry(name).Open()); w.Write(Mask(text)); }
        Add("status.json", status); Add("sensors-health.json", health);
        if (logs != null && Directory.Exists(logs))
            foreach (var f in Directory.GetFiles(logs, "*.log")) { using var fs = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite); using var r = new StreamReader(fs); Add("logs/" + System.IO.Path.GetFileName(f), r.ReadToEnd()); }
        MessageBox.Show("저장했습니다: " + d.FileName);
    }
}

public sealed class SettingsView : LiveView
{
    public SettingsView() : base(60_000) { }

    protected override async Task Build()
    {
        async Task<JsonNode?> Get(string k) => await App.Engine.Call("settings.get", new JsonObject { ["key"] = k });
        async Task Set(string k, JsonNode? v) => await App.Engine.Try("settings.set", new JsonObject { ["key"] = k, ["value"] = v });
        var auto = (await App.Engine.Call("autostart.get"))?.GetValue<bool>() == true;
        var obs = await Get("obs") as JsonObject ?? new JsonObject { ["host"] = "127.0.0.1", ["port"] = 4455, ["password"] = null, ["enabled"] = false };
        var vis = (await Get("visualizer.enabled"))?.GetValue<bool>() == true;
        var port = (await Get("network.port"))?.GetValue<int>() ?? ProtocolInfo.DefaultPort;
        var profiles = (await App.Engine.Call("profile.list"))?.AsArray().OfType<JsonObject>().ToList() ?? [];
        var profPanel = new StackPanel();
        foreach (var p in profiles)
        {
            var id = p["profileId"]!.ToString();
            profPanel.Children.Add(Row(Txt((p["active"]!.GetValue<bool>() ? "● " : "○ ") + p["name"] + $"  (r{p["activeRevision"]})"),
                p["active"]!.GetValue<bool>() ? Dim("  사용 중") : BtnAsync("이 프로필로 전환", async () => { await App.Engine.Try("profile.switch", new JsonObject { ["profileId"] = id }); await ProfileDoc.I.Load(); MessageBox.Show("전환했습니다. 태블릿에 즉시 반영됩니다."); }),
                p["active"]!.GetValue<bool>() ? new TextBlock() : BtnAsync("삭제", async () => { if (MessageBox.Show("프로필을 삭제할까요?", "프로필", MessageBoxButton.YesNo) == MessageBoxResult.Yes) await App.Engine.Try("profile.delete", new JsonObject { ["profileId"] = id }); }, "DangerBtn")));
        }
        Content = Scroll(Stack(H1("설정"),
            Card(H2("시작"), Check("Windows 로그인 시 엔진 자동 시작 (트레이)", auto, async v => { var r = await App.Engine.Call("autostart.set", new JsonObject { ["enabled"] = v }); MessageBox.Show(r?.GetValue<bool>() == v ? "적용했습니다." : "적용하지 못했습니다."); }),
                Dim("Studio 창을 닫아도 엔진은 트레이에서 계속 동작합니다. 트레이 아이콘 메뉴에서 엔진을 종료할 수 있습니다.")),
            Card(H2("네트워크"), Field("수신 포트 (TCP)", Box(port.ToString(), async v => { if (int.TryParse(v, out var n) && n is > 1024 and < 65536) { await Set("network.port", n); MessageBox.Show("엔진을 다시 시작하면 적용됩니다. 방화벽 규칙도 같은 포트로 맞춰야 합니다 (설치 프로그램이 43728을 등록)."); } })),
                Dim("공개 인터넷에서의 원격 조작, 자동 포트 개방(UPnP)은 지원하지 않습니다. 사설 LAN 주소에서 온 연결만 허용합니다.")),
            Card(H2("OBS Studio 연동 (선택)"), Dim("OBS > 도구 > WebSocket 서버 설정에서 서버를 켜고 비밀번호를 확인하세요. 비밀번호는 이 PC에만 저장되며 백업·내보내기에서 제외됩니다."),
                Check("사용", obs["enabled"]?.GetValue<bool>() == true, async v => { obs["enabled"] = v; await Set("obs", obs.DeepClone()); }),
                Field("호스트", Box(obs["host"]?.ToString(), async v => { obs["host"] = v; await Set("obs", obs.DeepClone()); })),
                Field("포트", Box(obs["port"]?.ToString(), async v => { obs["port"] = int.TryParse(v, out var n) ? n : 4455; await Set("obs", obs.DeepClone()); })),
                Field("비밀번호", Box(obs["password"] is null ? "" : "********", async v => { if (v != "********") { obs["password"] = v.Length == 0 ? null : v; await Set("obs", obs.DeepClone()); } }))),
            Card(H2("음악 시각화"), Check("PC 오디오 분석 허용 (WASAPI loopback)", vis, async v => await App.Engine.Try("visualizer.setConsent", new JsonObject { ["enabled"] = v })),
                Dim("동의한 경우에만, 태블릿에 시각화 타일이 보일 때만 분석합니다. 오디오는 녹음·저장하지 않고 32개 대역 레벨만 전송합니다. 무음이면 아무것도 그리지 않습니다.")),
            Card(H2("자동화 · 기록"), Field("수동 선택 후 자동 전환 유예(초)", Box((await Get("automation.manualGraceSec"))?.ToString() ?? "30", async v => { if (int.TryParse(v, out var n)) await Set("automation.manualGraceSec", Math.Clamp(n, 0, 3600)); })),
                Field("센서 상세 기록 보존(시간)", Box((await Get("history.rawHours"))?.ToString() ?? "24", async v => { if (int.TryParse(v, out var n)) await Set("history.rawHours", Math.Clamp(n, 1, 720)); })),
                Field("1분 집계 보존(일)", Box((await Get("history.aggDays"))?.ToString() ?? "30", async v => { if (int.TryParse(v, out var n)) await Set("history.aggDays", Math.Clamp(n, 1, 3650)); })),
                Field("화면 캡처 저장 폴더", Box((await Get("screenshot.dir"))?.ToString() ?? "", async v => await Set("screenshot.dir", v.Length == 0 ? null : v))),
                Dim("일부 설정은 엔진 재시작 후 적용됩니다.")),
            Card(H2("프로필"), profPanel, Row(BtnAsync("새 프로필 (기본 템플릿)", async () => { await App.Engine.Try("profile.create", new JsonObject { ["name"] = "새 프로필", ["template"] = "default" }); }), BtnAsync("새 빈 프로필", async () => { await App.Engine.Try("profile.create", new JsonObject { ["name"] = "빈 프로필", ["template"] = "empty" }); }))),
            Card(H2("정보"), Dim($"TRAY Control Deck Studio 1.0.0 · 프로토콜 v{ProtocolInfo.Version}\n서명되지 않은 개인용 빌드일 수 있습니다 — 배포 SHA256SUMS.txt로 무결성을 확인하세요.\n제3자 구성요소 라이선스: 설치 폴더의 THIRD_PARTY_NOTICES.md"))));
    }
}
