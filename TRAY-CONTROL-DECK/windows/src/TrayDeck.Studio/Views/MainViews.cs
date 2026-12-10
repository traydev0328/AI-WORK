using System.Globalization;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Microsoft.Win32;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using static TrayDeck.Studio.Ui;
using Page = TrayDeck.Core.Model.Page;
using Condition = TrayDeck.Core.Model.Condition;

namespace TrayDeck.Studio.Views;

/// <summary>Base for views that refresh live data while visible.</summary>
public abstract class LiveView : UserControl
{
    private readonly DispatcherTimer _t;
    protected LiveView(int periodMs)
    {
        _t = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(periodMs) };
        _t.Tick += async (_, _) => { try { await Tick(); } catch { } };
        Loaded += async (_, _) => { try { await Build(); await Tick(); } catch (Exception ex) { Content = Scroll(Stack(H1("오류"), Txt(ex.Message))); } _t.Start(); };
        Unloaded += (_, _) => _t.Stop();
    }
    protected abstract Task Build();
    protected virtual Task Tick() => Task.CompletedTask;
}

public sealed class HomeView : LiveView
{
    private readonly StackPanel _sp = new();
    private readonly TextBlock _engine = Txt(""), _devices = Txt(""), _profile = Txt(""), _sensors = Dim(""), _recent = Dim("");
    public HomeView() : base(2000) { }

    protected override Task Build()
    {
        _sp.Children.Add(H1("TRAY Control Deck"));
        _sp.Children.Add(Dim("Windows PC ↔ 태블릿 직접 무선 연결 (외부 서버 없음). 이 창을 닫아도 엔진은 트레이에서 계속 실행됩니다."));
        var grid = new UniformGrid2(3);
        grid.Add(Card(H2("엔진"), _engine));
        grid.Add(Card(H2("연결된 태블릿"), _devices, Row(Btn("새 기기 연결 (QR)", () => ((MainWindow)Window.GetWindow(this)).Navigate("connect"), "Primary"))));
        grid.Add(Card(H2("활성 프로필"), _profile, Row(Btn("조작대 편집", () => ((MainWindow)Window.GetWindow(this)).Navigate("editor")))));
        _sp.Children.Add(grid.Panel);
        _sp.Children.Add(Card(H2("센서 공급자 상태"), _sensors));
        _sp.Children.Add(Card(H2("최근 작업 · 이벤트"), _recent));
        Content = Scroll(_sp);
        return Task.CompletedTask;
    }

    protected override async Task Tick()
    {
        var st = await App.Engine.Call("status.get");
        if (st is null) return;
        _engine.Text = $"버전 {st["version"]} · 프로토콜 v{st["protocol"]}\n호스트 {st["hostName"]} · 포트 {st["port"]}{(st["serverError"] is { } se ? "\n⚠ " + se : "")}\nLAN 주소: {string.Join(", ", st["addresses"]!.AsArray())}\n원격 조작: {(st["remotePaused"]!.GetValue<bool>() ? "일시정지" : "활성")} · 자동화: {(st["automationPaused"]!.GetValue<bool>() ? "일시정지" : "활성")}";
        var ses = st["sessions"]!.AsArray();
        _devices.Text = ses.Count == 0 ? "연결된 태블릿 없음" : string.Join("\n\n", ses.Select(s =>
            $"● {s!["name"]} ({s["address"]})\nRTT median {Fmt(s["rttMedian"])} ms · p95 {Fmt(s["rttP95"])} ms\n적용 확인 revision r{s["ackRevision"]} · 페이지 {s["page"]}\n배터리 {s["deviceState"]?["battery"]}% {(s["deviceState"]?["charging"]?.GetValue<bool>() == true ? "충전 중" : "")}"));
        _profile.Text = $"{st["activeName"]} ({st["activeProfile"]})\n적용 revision r{st["revision"]} · 현재 페이지 {st["currentPage"]}\n수동 고정: {(st["manualPinned"]!.GetValue<bool>() ? "예" : "아니오")}";
        var health = await App.Engine.Call("sensors.health");
        _sensors.Text = string.Join("\n", health!.AsArray().Select(h => $"{(h!["ok"]!.GetValue<bool>() ? "✓" : "✕")} {h["provider"]}: {h["sensorCount"]}개 · {h["message"]}"));
        var audit = await App.Engine.Call("audit.recent", new JsonObject { ["n"] = 12 });
        _recent.Text = string.Join("\n", audit!.AsArray().Select(a => $"{DateTime.Parse(a!["ts"]!.ToString()).ToLocalTime():HH:mm:ss}  [{a["category"]}] {a["code"]} {a["details"]}"));
    }

    private static string Fmt(JsonNode? n) => n?.AsDouble() is { } d ? d.ToString("F1") : "—";
}

/// <summary>Simple responsive column grid.</summary>
public sealed class UniformGrid2(int cols)
{
    public readonly System.Windows.Controls.Primitives.UniformGrid Panel = new() { Columns = cols };
    public void Add(UIElement e) { if (e is FrameworkElement f) f.Margin = new Thickness(0, 0, 12, 12); Panel.Children.Add(e); }
}

public sealed class LibraryView : LiveView
{
    private readonly ListBox _list = new() { SelectionMode = SelectionMode.Extended, Height = 520 };
    private readonly TextBox _search = new() { Width = 260 };
    private List<JsonObject> _apps = [];
    public LibraryView() : base(60_000) { }

    protected override async Task Build()
    {
        _search.TextChanged += (_, _) => Fill();
        var presets = new WrapPanel();
        foreach (var (name, type, args, icon) in new (string, string, JsonObject, string)[]
        {
            ("브라우저", "url.open", new() { ["url"] = "https://www.google.com/" }, "globe"), ("파일 탐색기", "app.launch", new() { ["path"] = "explorer.exe" }, "folder"),
            ("Windows 설정", "url.open", new() { ["url"] = "ms-settings:" }, "settings"), ("작업 관리자", "app.launch", new() { ["path"] = "taskmgr.exe" }, "activity"),
            ("터미널", "app.launch", new() { ["path"] = "wt.exe", ["fallback"] = "cmd.exe" }, "terminal"), ("YouTube", "url.open", new() { ["url"] = "https://www.youtube.com/" }, "youtube"),
            ("Spotify", "url.open", new() { ["url"] = "spotify:", ["fallbackUrl"] = "https://open.spotify.com/" }, "music"), ("계산기", "app.launch", new() { ["path"] = "calc.exe" }, "app"),
            ("화면 캡처", "system.screenshot", new(), "camera"), ("음소거", "audio.master.mute", new() { ["mode"] = "toggle" }, "mute"), ("재생/정지", "media.toggle", new(), "play"),
            ("PC 잠금", "pc.lock", new(), "lock"), ("Game Bar", "keyboard.hotkey", new() { ["keys"] = new JsonArray("WIN", "G") }, "gamepad"), ("OBS 녹화", "obs.record", new() { ["mode"] = "toggle" }, "record"),
        })
            presets.Children.Add(Btn("＋ " + name, () => AddButton(name, type, args.DeepClone().AsObject(), "builtin:" + icon, null)));
        Content = Scroll(Stack(H1("버튼 라이브러리"),
            Card(H2("기본 버튼"), Dim("선택한 페이지(조작대 편집에서 선택)의 빈 칸에 추가됩니다. 자리가 없으면 새 페이지를 만듭니다."), presets),
            Card(H2("설치된 앱"), Dim("시작 메뉴 바로가기와 등록된 앱(Get-StartApps)에서 찾습니다. 디스크 전체를 검색하지 않습니다. 여러 개를 선택해 한 번에 버튼을 만들 수 있습니다."),
                Row(BtnAsync("앱 검색 / 새로고침", Scan, "Primary"), new TextBlock { Text = "  검색 " , VerticalAlignment = VerticalAlignment.Center }, _search,
                    Btn("선택 앱으로 버튼 만들기", CreateFromSelection)), _list)));
        _apps = (await App.Engine.Call("apps.list"))?.AsArray().OfType<JsonObject>().ToList() ?? [];
        await StudioCache.Refresh();
        Fill();
    }

    private async Task Scan()
    {
        _apps = (await App.Engine.Call("apps.scan", timeoutMs: 120_000))?.AsArray().OfType<JsonObject>().ToList() ?? [];
        await StudioCache.Refresh();
        Fill();
    }

    private void Fill()
    {
        _list.Items.Clear();
        var q = _search.Text.Trim();
        foreach (var a in _apps.Where(a => q.Length == 0 || a["name"]!.ToString().Contains(q, StringComparison.OrdinalIgnoreCase)))
        {
            var icon = a["iconHash"]?.ToString() is { } h ? Thumb(StudioCache.AssetPath(h), 32) : null;
            var row = new StackPanel { Orientation = Orientation.Horizontal, Tag = a };
            row.Children.Add(new Image { Source = icon, Width = 24, Height = 24, Margin = new Thickness(0, 0, 8, 0) });
            row.Children.Add(Stack(Txt(a["name"]!.ToString(), 13, true), Dim($"{a["launchType"]} · {a["launchTarget"]}{(a["installed"]!.GetValue<bool>() ? "" : " · 미설치")}")));
            _list.Items.Add(new ListBoxItem { Content = row, Tag = a });
        }
    }

    private void CreateFromSelection()
    {
        var sel = _list.SelectedItems.OfType<ListBoxItem>().Select(i => (JsonObject)i.Tag).ToList();
        if (sel.Count == 0) { MessageBox.Show("앱을 선택해 주세요."); return; }
        foreach (var a in sel)
        {
            var aumid = a["launchType"]!.ToString() == "aumid";
            var args = aumid ? new JsonObject { ["aumid"] = a["launchTarget"]!.ToString() } : new JsonObject { ["path"] = a["launchTarget"]!.ToString() };
            AddButton(a["name"]!.ToString(), "app.launch", args, a["iconHash"] is { } ih ? null : "builtin:app", a["iconHash"]?.ToString());
        }
        MessageBox.Show($"{sel.Count}개 버튼을 만들었습니다. '태블릿에 적용'을 눌러 반영하세요.");
    }

    private static void AddButton(string name, string type, JsonObject args, string? icon, string? imageHash)
    {
        var info = ActionCatalog.Get(type)!;
        var act = new ActionDef { ActionId = ProfileDoc.NewId("a"), Type = type, Name = name, Args = args, RiskClass = info.Risk, Confirm = info.Risk != RiskClass.Low };
        var t = new Tile { TileId = ProfileDoc.NewId("t"), Kind = TileKinds.Action, Label = name, IconRef = icon, Style = new TileStyle { ImageHash = imageHash, ImageMode = "icon" } };
        ProfileDoc.I.AddTile(t, act);
    }
}

public sealed class SensorsView : LiveView
{
    private readonly ListView _list = new() { Height = 460 };
    private readonly TextBox _search = new() { Width = 240 };
    private readonly Canvas _chart = new() { Height = 160, Background = Brushes.White, ClipToBounds = true };
    private readonly TextBlock _chartTitle = Dim("센서를 선택하면 최근 1시간 기록을 표시합니다 (기록 대상 센서만).");
    private readonly TextBlock _helper = Dim("");
    private List<(string id, string name, string group, string unit, string status, string? reason)> _cat = [];
    private HashSet<string> _recorded = [];
    private readonly Dictionary<string, TextBlock> _valueCells = [];
    public SensorsView() : base(1000) { }

    protected override async Task Build()
    {
        _search.TextChanged += (_, _) => Fill();
        _list.SelectionChanged += async (_, _) => await DrawHistory();
        var cat = await App.Engine.Call("sensors.catalog");
        _cat = cat!["sensors"]!.AsArray().Select(s => (s!["id"]!.ToString(), s["name"]!.ToString(), s["group"]!.ToString(), s["unit"]!.ToString(), s["status"]!.ToString(), s["reason"]?.ToString())).ToList();
        _recorded = (await App.Engine.Call<HashSet<string>>("sensors.recorded.get")) ?? [];
        Content = Scroll(Stack(H1("센서"),
            Dim($"실제 하드웨어에서 읽은 값만 표시합니다. 지원되지 않거나 권한이 필요한 값은 0이 아니라 '미지원/권한 필요'로 표시됩니다. 현재 {_cat.Count}개 지표."),
            Card(Row(new TextBlock { Text = "검색 ", VerticalAlignment = VerticalAlignment.Center }, _search, Btn("선택 → 센서 타일 만들기", MakeTile, "Primary"), BtnAsync("선택 → 기록 켜기/끄기", ToggleRecord), BtnAsync("선택 → CSV 내보내기 (24시간)", ExportCsv)), _list),
            Card(H2("기록"), _chartTitle, _chart),
            Card(H2("관리자 권한 센서 도우미 (선택)"), Dim("CPU 패키지 온도·전력, 보드 팬/전압 등은 관리자 권한이 필요합니다. 엔진 전체를 관리자로 실행하지 않고, 읽기 전용 센서 도우미만 로그인 시 관리자 권한으로 실행되도록 등록합니다 (UAC 1회). LHM 0.9.5+는 CPU 센서에 별도 PawnIO 드라이버가 필요할 수 있습니다."),
                _helper, Row(BtnAsync("도우미 설치/시작 (UAC)", () => Helper(false), "Primary"), BtnAsync("도우미 제거", () => Helper(true), "DangerBtn")))));
        Fill();
        var hs = await App.Engine.Call("helper.status");
        _helper.Text = hs is null ? "" : $"설치: {hs["installed"]} · 실행 중: {hs["running"]}";
    }

    private async Task Helper(bool remove)
    {
        var r = await App.Engine.Try("helper.install", new JsonObject { ["remove"] = remove }, 60_000);
        MessageBox.Show(r?.GetValue<bool>() == true ? "완료했습니다. 센서 목록은 몇 초 후 갱신됩니다." : "취소되었거나 실패했습니다 (UAC 거부 등).");
    }

    private void Fill()
    {
        _list.Items.Clear(); _valueCells.Clear();
        var q = _search.Text.Trim();
        foreach (var g in _cat.Where(c => q.Length == 0 || c.id.Contains(q, StringComparison.OrdinalIgnoreCase) || c.name.Contains(q, StringComparison.OrdinalIgnoreCase)).GroupBy(c => c.group).OrderBy(g => g.Key))
        {
            _list.Items.Add(new ListViewItem { Content = Txt(g.Key, 13, true), IsEnabled = false });
            foreach (var c in g.OrderBy(c => c.id).Take(400))
            {
                var val = new TextBlock { Width = 140, FontWeight = FontWeights.SemiBold, Text = "…" };
                _valueCells[c.id] = val;
                var row = new StackPanel { Orientation = Orientation.Horizontal };
                row.Children.Add(val);
                row.Children.Add(new TextBlock { Text = (_recorded.Contains(c.id) ? "● " : "   ") + c.name, Width = 380 });
                row.Children.Add(new TextBlock { Text = c.id + (c.reason != null ? " · " + c.reason : ""), Foreground = B("TextDim"), FontSize = 11 });
                _list.Items.Add(new ListViewItem { Content = row, Tag = c.id });
            }
        }
    }

    protected override async Task Tick()
    {
        if (_valueCells.Count == 0) return;
        var snap = await App.Engine.Call("sensors.snapshot", new JsonObject { ["ids"] = new JsonArray(_valueCells.Keys.Take(600).Select(k => (JsonNode)k).ToArray()) });
        foreach (var s in snap?["sensors"]?.AsArray() ?? [])
        {
            var id = s!["id"]!.ToString();
            if (!_valueCells.TryGetValue(id, out var cell)) continue;
            var unit = _cat.FirstOrDefault(c => c.id == id).unit;
            var st = s["status"]!.ToString();
            cell.Text = st == "OK" ? FormatValue(s["v"].AsDouble(), unit) + (s["text"] is { } t && unit == "" ? "" : "") : st switch { "UNSUPPORTED" => "미지원", "PERMISSION_REQUIRED" => "권한 필요", "STALE" => "지연", "UNAVAILABLE" => "N/A", _ => st };
            cell.Foreground = st == "OK" ? B("Text") : B("TextDim");
        }
    }

    public static string FormatValue(double? v, string unit) => v is not { } d ? "N/A" : unit switch
    {
        "B" => Bytes(d), "B/s" => d >= 1e6 ? $"{d / 1e6:F1} MB/s" : $"{d / 1e3:F0} KB/s", "bps" => $"{d / 1e6:F0} Mbps", "%" => $"{d:F1}%", "s" => TimeSpan.FromSeconds(d).ToString(@"d\.hh\:mm\:ss"),
        _ => $"{d:0.##} {unit}"
    };

    private string? SelectedId => (_list.SelectedItem as ListViewItem)?.Tag as string;

    private void MakeTile()
    {
        if (SelectedId is not { } id) { MessageBox.Show("센서를 선택해 주세요."); return; }
        var c = _cat.First(x => x.id == id);
        ProfileDoc.I.AddTile(new Tile { TileId = ProfileDoc.NewId("t"), Kind = TileKinds.Sensor, Label = c.name.Length > 24 ? c.name[..24] : c.name, IconRef = "builtin:chip",
            Sensor = new SensorTileConfig { SensorIds = [id], Display = c.unit == "%" ? "gauge" : "line", Min = c.unit == "%" ? 0 : null, Max = c.unit == "%" ? 100 : null, Decimals = c.unit is "°C" or "W" ? 0 : 1 } });
        MessageBox.Show("센서 타일을 현재 페이지에 추가했습니다.");
    }

    private async Task ToggleRecord()
    {
        if (SelectedId is not { } id) return;
        if (!_recorded.Remove(id)) _recorded.Add(id);
        await App.Engine.Call("sensors.recorded.set", new JsonObject { ["ids"] = new JsonArray(_recorded.Select(x => (JsonNode)x).ToArray()) });
        Fill();
    }

    private async Task ExportCsv()
    {
        if (SelectedId is not { } id) return;
        var d = new SaveFileDialog { FileName = $"{id}_{DateTime.Now:yyyyMMdd_HHmm}.csv", Filter = "CSV|*.csv" };
        if (d.ShowDialog() != true) return;
        var n = await App.Engine.Call("sensors.exportCsv", new JsonObject { ["sensorId"] = id, ["path"] = d.FileName });
        MessageBox.Show($"{n}행을 저장했습니다. 기록이 없는 구간은 GAP으로 표시됩니다.");
    }

    private async Task DrawHistory()
    {
        _chart.Children.Clear();
        if (SelectedId is not { } id) return;
        var raw = (await App.Engine.Call("sensors.history", new JsonObject { ["sensorId"] = id }))?.AsArray();
        var pts = raw?.Select(p => (ts: p![0]!.GetValue<long>(), v: p[1].AsDouble())).ToList() ?? [];
        _chartTitle.Text = pts.Count == 0 ? $"{id}: 기록 없음 — '기록 켜기'로 저장 대상에 추가하세요" : $"{id}: 최근 1시간 {pts.Count}개 표본 (공백은 측정 안 된 구간)";
        if (pts.Count < 2) return;
        double w = Math.Max(600, _chart.ActualWidth), h = _chart.Height;
        long t0 = pts[0].ts, t1 = pts[^1].ts;
        var vals = pts.Where(p => p.v is not null).Select(p => p.v!.Value).ToList();
        if (vals.Count == 0) return;
        double lo = Math.Min(0, vals.Min()), hi = vals.Max() <= lo ? lo + 1 : vals.Max() * 1.05;
        Polyline? line = null; long prevTs = 0;
        foreach (var (ts, v) in pts)
        {
            if (v is null || ts - prevTs > 3000) { line = null; }
            prevTs = ts;
            if (v is null) continue;
            if (line is null) { line = new Polyline { Stroke = B("Accent"), StrokeThickness = 1.6 }; _chart.Children.Add(line); }
            line.Points.Add(new Point((ts - t0) / (double)Math.Max(1, t1 - t0) * w, h - (v.Value - lo) / (hi - lo) * h));
        }
        _chart.Children.Add(new TextBlock { Text = $"max {hi / 1.05:0.##}  min {lo:0.##}", Foreground = B("TextDim"), FontSize = 10 });
    }
}

public sealed class MediaView : LiveView
{
    private readonly WrapPanel _grid = new();
    public MediaView() : base(60_000) { }

    protected override async Task Build()
    {
        Content = Scroll(Stack(H1("미디어"),
            Dim("이미지(PNG/JPEG/WebP/SVG), GIF, 영상(MP4/MKV/WebM/MOV), 음원을 해시 기반 저장소로 가져옵니다. 같은 파일은 한 번만 저장됩니다. 상한: 이미지 20MiB, GIF 50MiB, 영상 1GiB."),
            Card(Row(BtnAsync("파일 가져오기…", Import, "Primary"))), _grid));
        await Fill();
    }

    private async Task Import()
    {
        var d = new OpenFileDialog { Multiselect = true, Filter = "미디어|*.png;*.jpg;*.jpeg;*.webp;*.svg;*.gif;*.mp4;*.mkv;*.webm;*.mov;*.mp3;*.flac;*.wav;*.ogg|모든 파일|*.*" };
        if (d.ShowDialog() != true) return;
        var errors = new List<string>();
        foreach (var f in d.FileNames)
            try { await App.Engine.Call("assets.import", new JsonObject { ["path"] = f }, 300_000); }
            catch (Exception ex) { errors.Add($"{System.IO.Path.GetFileName(f)}: {ex.Message}"); }
        if (errors.Count > 0) MessageBox.Show(string.Join("\n", errors), "일부 파일을 가져오지 못했습니다");
        await StudioCache.Refresh();
        await Fill();
    }

    private async Task Fill()
    {
        _grid.Children.Clear();
        var list = (await App.Engine.Call("assets.list"))?.AsArray().OfType<JsonObject>().ToList() ?? [];
        foreach (var a in list)
        {
            var hash = a["hash"]!.ToString(); var mime = a["mime"]!.ToString(); var name = a["originalName"]?.ToString() ?? hash[..12];
            var preview = mime.StartsWith("image/") && mime != "image/svg+xml" ? (UIElement)new Image { Source = Thumb(StudioCache.AssetPath(hash), 220), Height = 110, Stretch = Stretch.Uniform }
                : new TextBlock { Text = mime.StartsWith("video/") ? "▶ 영상" : mime.StartsWith("audio/") ? "♪ 음원" : "SVG", FontSize = 26, Height = 110, TextAlignment = TextAlignment.Center, Padding = new Thickness(0, 34, 0, 0), Foreground = B("Accent") };
            var buttons = new WrapPanel();
            if (mime.StartsWith("video/"))
            {
                buttons.Children.Add(Btn("태블릿 영상 타일", () => ProfileDoc.I.AddTile(new Tile { TileId = ProfileDoc.NewId("t"), Kind = TileKinds.Video, Label = System.IO.Path.GetFileNameWithoutExtension(name), Media = new MediaTileConfig { AssetHash = hash, Mode = "tileLoop" } })));
                buttons.Children.Add(Btn("PC에서 재생 버튼", () => PcPlay(hash, name)));
            }
            if (mime.StartsWith("image/")) buttons.Children.Add(Btn("이미지 버튼", () => ProfileDoc.I.AddTile(new Tile { TileId = ProfileDoc.NewId("t"), Kind = TileKinds.Image, Label = "", Style = new TileStyle { ImageHash = hash, ImageMode = "fill", ShowLabel = false } })));
            buttons.Children.Add(BtnAsync("삭제", async () =>
            {
                var used = (await App.Engine.Call("assets.usage", new JsonObject { ["hash"] = hash }))?.AsArray();
                if (used is { Count: > 0 }) { MessageBox.Show("사용 중인 프로필: " + string.Join(", ", used) + "\n먼저 해당 타일에서 제거해 주세요."); return; }
                if (MessageBox.Show($"'{name}'을(를) 삭제할까요?", "자산 삭제", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
                var r = await App.Engine.Call("assets.delete", new JsonObject { ["hash"] = hash });
                if (r?["ok"]?.GetValue<bool>() != true) MessageBox.Show(r?["reason"]?.ToString());
                await StudioCache.Refresh(); await Fill();
            }, "DangerBtn"));
            _grid.Children.Add(new Border { Style = S("Card"), Width = 260, Margin = new Thickness(0, 0, 12, 12), Child = Stack(preview, Txt(name, 13, true), Dim($"{mime} · {Bytes(a["bytes"]!.GetValue<long>())} · {hash[..10]}"), buttons) });
        }
        if (list.Count == 0) _grid.Children.Add(Dim("가져온 파일이 없습니다."));
    }

    /// <summary>PC playback uses the original file path the user picks (assets are content-addressed copies without extension).</summary>
    private static void PcPlay(string hash, string name)
    {
        var d = new OpenFileDialog { Title = "PC에서 재생할 원본 파일 위치를 선택하세요", FileName = name, Filter = "영상|*.mp4;*.mkv;*.webm;*.mov;*.avi|모든 파일|*.*" };
        if (d.ShowDialog() != true) return;
        var act = new ActionDef { ActionId = ProfileDoc.NewId("a"), Type = "media.open", Name = "PC 재생: " + name, Args = new JsonObject { ["path"] = d.FileName, ["player"] = "default" } };
        ProfileDoc.I.AddTile(new Tile { TileId = ProfileDoc.NewId("t"), Kind = TileKinds.Action, Label = System.IO.Path.GetFileNameWithoutExtension(name), IconRef = "builtin:video" }, act);
        MessageBox.Show("PC 재생 버튼을 만들었습니다. 조작대 편집에서 VLC/전체화면/모니터를 설정할 수 있습니다.");
    }
}
