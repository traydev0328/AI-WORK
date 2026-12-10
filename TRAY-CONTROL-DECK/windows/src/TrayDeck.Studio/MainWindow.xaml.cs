using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using TrayDeck.Studio.Views;

namespace TrayDeck.Studio;

public partial class MainWindow : Window
{
    private readonly Dictionary<string, Func<UIElement>> _views;
    private readonly Dictionary<string, UIElement> _cache = [];
    private string _current = "home";

    public MainWindow()
    {
        InitializeComponent();
        _views = new()
        {
            ["home"] = () => new HomeView(), ["editor"] = () => new EditorView(), ["library"] = () => new LibraryView(), ["sensors"] = () => new SensorsView(),
            ["media"] = () => new MediaView(), ["macros"] = () => new MacrosView(), ["automation"] = () => new AutomationView(), ["themes"] = () => new ThemesView(),
            ["ambient"] = () => new AmbientView(), ["connect"] = () => new ConnectView(), ["data"] = () => new DataView(), ["logs"] = () => new LogsView(), ["settings"] = () => new SettingsView(),
        };
        ProfileDoc.I.Changed += RefreshTop;
        ProfileDoc.I.Status += s => StatusText.Text = s;
        App.Engine.ConnectionChanged += ok => { Overlay.Visibility = ok ? Visibility.Collapsed : Visibility.Visible; EngineState.Text = ok ? "엔진 연결됨" : "엔진 연결 끊김 — 재연결 중"; };
        App.Engine.Event += OnEngineEvent;
        InputBindings.Add(new KeyBinding(new Cmd(() => ProfileDoc.I.Undo()), Key.Z, ModifierKeys.Control));
        InputBindings.Add(new KeyBinding(new Cmd(() => ProfileDoc.I.Redo()), Key.Y, ModifierKeys.Control));
        InputBindings.Add(new KeyBinding(new Cmd(() => Apply_Click(this, new RoutedEventArgs())), Key.S, ModifierKeys.Control));
        Loaded += async (_, _) => await Connect();
        Closing += async (_, e) =>
        {
            if (ProfileDoc.I.SavePending) { e.Cancel = true; await ProfileDoc.I.SaveDraft(); Close(); }
        };
    }

    private async Task Connect()
    {
        RetryBtn.Visibility = Visibility.Collapsed;
        OverlayDetail.Text = "엔진이 실행 중이 아니면 자동으로 시작합니다.";
        if (!await App.Engine.ConnectAsync())
        {
            OverlayDetail.Text = "엔진에 연결하지 못했습니다. 설치 상태를 확인하거나 다시 시도해 주세요.";
            RetryBtn.Visibility = Visibility.Visible;
            return;
        }
        Overlay.Visibility = Visibility.Collapsed;
        await ProfileDoc.I.Load();
        var st = await App.Engine.Call("status.get");
        EngineState.Text = $"엔진 v{st?["version"]} · 포트 {st?["port"]}\n{st?["hostName"]}";
        Navigate(App.StartPage ?? "home");
        foreach (var p in (await App.Engine.Call("pairing.pending"))?.AsArray() ?? []) await AskApprove((JsonObject)p!);
    }

    private async void Retry_Click(object sender, RoutedEventArgs e) => await Connect();

    public void Navigate(string key)
    {
        foreach (ListBoxItem it in Nav.Items) if ((string)it.Tag == key) { Nav.SelectedItem = it; return; }
    }

    private void Nav_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (Nav.SelectedItem is not ListBoxItem it || !App.Engine.Connected) return;
        _current = (string)it.Tag;
        // views that show live data are rebuilt on entry; the editor keeps its state
        if (_current != "editor" || !_cache.ContainsKey("editor")) _cache[_current] = _views[_current]();
        Host.Content = _cache[_current];
    }

    private void RefreshTop()
    {
        var d = ProfileDoc.I;
        ProfileName.Text = d.P?.Name ?? "—";
        SaveState.Text = d.SavePending ? "저장 중…" : d.Dirty ? $"초안 저장됨 · 미적용 (적용 r{d.AppliedRevision})" : $"적용됨 r{d.AppliedRevision}";
        LinkState.Text = d.TabletAckRevision > 0 ? $"태블릿 수신 r{d.TabletAckRevision}" + (d.TabletAckRevision == d.AppliedRevision ? " ✓" : " (갱신 대기)") : "태블릿: 미연결/미확인";
        var errs = d.Issues.Count(i => i.Severity == "error");
        IssueState.Text = errs > 0 ? $"⚠ 검증 오류 {errs}건" : "";
        UndoBtn.IsEnabled = d.CanUndo; RedoBtn.IsEnabled = d.CanRedo;
    }

    private async void OnEngineEvent(string type, JsonObject body)
    {
        switch (type)
        {
            case "pairing.request": await AskApprove(body); break;
            case "profile.ack":
                ProfileDoc.I.TabletAckRevision = body["revision"]?.GetValue<long>() ?? 0;
                StatusText.Text = $"태블릿이 r{ProfileDoc.I.TabletAckRevision} 적용을 확인했습니다";
                RefreshTop();
                break;
            case "profile.nack":
                StatusText.Text = $"태블릿 적용 실패 r{body["revision"]}: {body["code"]} {body["reason"]} — 태블릿은 이전 화면을 유지합니다";
                break;
            case "device.connected": StatusText.Text = $"태블릿 연결됨: {body["name"]} ({body["address"]})"; break;
            case "device.disconnected": StatusText.Text = $"태블릿 연결 끊김: {body["name"]}"; ProfileDoc.I.TabletAckRevision = 0; RefreshTop(); break;
            case "action.result": StatusText.Text = $"[{body["device"]}] {body["actionType"]} → {body["status"]} {body["code"]} {body["message"]}"; break;
            case "confirm.request":
                var ok = MessageBox.Show(body["message"]?.ToString(), "매크로 확인 요청", MessageBoxButton.YesNo) == MessageBoxResult.Yes;
                await App.Engine.Try("confirm.answer", new JsonObject { ["confirmId"] = body["confirmId"]?.ToString(), ["accept"] = ok });
                break;
        }
    }

    private readonly HashSet<string> _asked = [];
    private async Task AskApprove(JsonObject req)
    {
        var id = req["claimId"]?.ToString();
        if (id is null || !_asked.Add(id)) return;
        Activate();
        var r = MessageBox.Show(this, $"새 태블릿이 연결을 요청했습니다.\n\n이름: {req["deviceName"]}\n모델: {req["model"]}\n주소: {req["address"]}\n\n방금 직접 QR을 스캔한 기기가 맞으면 '예'를 눌러 승인하세요.",
            "기기 승인 — TRAY Control Deck", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No);
        var res = await App.Engine.Try("pairing.decide", new JsonObject { ["claimId"] = id, ["approve"] = r == MessageBoxResult.Yes });
        StatusText.Text = res?.GetValue<bool>() == true ? (r == MessageBoxResult.Yes ? "기기를 승인했습니다 — 태블릿이 자동으로 연결됩니다" : "연결을 거절했습니다") : "요청이 만료되었거나 이미 처리되었습니다";
    }

    private void Undo_Click(object sender, RoutedEventArgs e) => ProfileDoc.I.Undo();
    private void Redo_Click(object sender, RoutedEventArgs e) => ProfileDoc.I.Redo();

    private async void Apply_Click(object sender, RoutedEventArgs e)
    {
        ApplyBtn.IsEnabled = false;
        try
        {
            var (ok, msg) = await ProfileDoc.I.Apply();
            StatusText.Text = msg;
            if (!ok) MessageBox.Show(this, msg, "적용 실패", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
        catch (Exception ex) { MessageBox.Show(this, ex.Message, "적용 실패"); }
        finally { ApplyBtn.IsEnabled = true; }
    }
}

public sealed class Cmd(Action a) : ICommand
{
    public event EventHandler? CanExecuteChanged { add { } remove { } }
    public bool CanExecute(object? p) => true;
    public void Execute(object? p) => a();
}
