using System.Globalization;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using Microsoft.Win32;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using static TrayDeck.Studio.Ui;
using Page = TrayDeck.Core.Model.Page;
using Condition = TrayDeck.Core.Model.Condition;

namespace TrayDeck.Studio.Views;

/// <summary>Shared lookups for editors (sensor catalog, assets, data root).</summary>
public static class StudioCache
{
    public static List<(string id, string name, string unit, string status)> Sensors = [];
    public static List<(string hash, string mime, string name)> Assets = [];
    public static string DataRoot = "";
    public static readonly string[] Icons = ["globe", "folder", "activity", "settings", "terminal", "volume", "mute", "mic", "play", "next", "prev", "copy", "paste", "chip", "rewind", "clock",
        "youtube", "music", "code", "hammer", "check", "gamepad", "record", "video", "camera", "lock", "moon", "refresh", "power", "x", "zap", "monitor", "sun", "sun-dim", "home", "open", "keyboard", "mouse", "star", "app"];

    public static async Task Refresh()
    {
        var st = await App.Engine.Call("status.get");
        DataRoot = st?["dataRoot"]?.ToString() ?? "";
        var cat = await App.Engine.Call("sensors.catalog");
        Sensors = cat?["sensors"]?.AsArray().Select(s => (s!["id"]!.ToString(), s["name"]?.ToString() ?? "", s["unit"]?.ToString() ?? "", s["status"]?.ToString() ?? "")).OrderBy(s => s.Item1).ToList() ?? [];
        var a = await App.Engine.Call("assets.list");
        Assets = a?.AsArray().Select(x => (x!["hash"]!.ToString(), x["mime"]!.ToString(), x["originalName"]?.ToString() ?? "")).ToList() ?? [];
    }

    public static string AssetPath(string hash) => System.IO.Path.Combine(DataRoot, "assets", "sha256", hash[..2], hash);
}

public sealed class EditorView : UserControl
{
    private readonly ListBox _pages = new() { BorderThickness = new Thickness(0), Background = Brushes.Transparent };
    private readonly Canvas _canvas = new() { ClipToBounds = true };
    private readonly Border _tablet = new() { CornerRadius = new CornerRadius(26), BorderThickness = new Thickness(10), BorderBrush = new SolidColorBrush(Color.FromRgb(0x1B, 0x1F, 0x2A)) };
    private readonly ScrollViewer _props = new() { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(14) };
    private readonly HashSet<string> _sel = [];
    private string? _primary;
    private (double w, double h) _ratio = (2000, 1200);
    private bool _swapOnCollision = true;
    private string? _clipboard;
    private Rectangle? _ghost;
    private bool _suppressPageSel;

    private Profile P => ProfileDoc.I.P!;
    private Page? Page => ProfileDoc.I.CurrentPage;

    public EditorView()
    {
        var root = new Grid();
        root.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(230) });
        root.ColumnDefinitions.Add(new ColumnDefinition());
        root.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(380) });

        // ── left: pages
        var left = new DockPanel { Background = B("Surface") };
        var lhead = Stack(H2("페이지"), Row(
            Btn("+ 추가", AddPage, "Primary"), Btn("복제", DupPage), Btn("삭제", DelPage, "DangerBtn")),
            Row(Btn("▲", () => MovePage(-1), tip: "앞으로"), Btn("▼", () => MovePage(1), tip: "뒤로"), Btn("⌂ 홈", SetHome, tip: "홈 페이지로 지정")));
        lhead.Margin = new Thickness(12, 4, 8, 0);
        DockPanel.SetDock(lhead, Dock.Top);
        left.Children.Add(lhead);
        _pages.Margin = new Thickness(6, 4, 6, 6);
        _pages.SelectionChanged += (_, _) =>
        {
            if (_suppressPageSel || _pages.SelectedItem is not ListBoxItem it) return;
            ProfileDoc.I.CurrentPageId = (string)it.Tag; _sel.Clear(); _primary = null; Redraw();
        };
        left.Children.Add(_pages);
        root.Children.Add(left);

        // ── center: toolbar + tablet canvas
        var center = new DockPanel { Margin = new Thickness(16) };
        var tb = new WrapPanel();
        tb.Children.Add(Combo(new[] { ((2000.0, 1200.0), "갤럭시 탭 S6 Lite 가로 (2000×1200)"), ((2560.0, 1600.0), "2560×1600 가로"), ((1920.0, 1200.0), "1920×1200 가로"),
            ((1280.0, 800.0), "1280×800 가로"), ((1200.0, 2000.0), "S6 Lite 세로 (1200×2000)") }, _ratio, v => { _ratio = v; Redraw(); }));
        tb.Children.Add(new TextBlock { Text = "  " });
        var addMenu = new ComboBox { Width = 170 };
        addMenu.Items.Add("＋ 타일 추가…");
        foreach (var k in new[] { ("action", "버튼"), ("sensor", "센서"), ("slider", "슬라이더"), ("dial", "다이얼"), ("joystick", "조이스틱"), ("touchpad", "터치패드"), ("video", "영상"), ("image", "이미지/GIF"), ("clock", "시계"), ("nowPlaying", "현재 재생"), ("visualizer", "음악 시각화"), ("label", "라벨") })
            addMenu.Items.Add(new ComboBoxItem { Content = k.Item2, Tag = k.Item1 });
        addMenu.SelectedIndex = 0;
        addMenu.SelectionChanged += (_, _) => { if (addMenu.SelectedItem is ComboBoxItem ci) { AddTile((string)ci.Tag); addMenu.SelectedIndex = 0; } };
        tb.Children.Add(addMenu);
        tb.Children.Add(Btn("복사", Copy, tip: "Ctrl+C")); tb.Children.Add(Btn("붙여넣기", Paste, tip: "Ctrl+V")); tb.Children.Add(Btn("복제", () => { Copy(); Paste(); }, tip: "Ctrl+D"));
        tb.Children.Add(Btn("삭제", DeleteSel, "DangerBtn", "Delete"));
        tb.Children.Add(BtnAsync("▶ 실행 테스트", TestSelected, tip: "선택한 버튼의 탭 동작을 PC에서 실제로 실행 (확인 후)"));
        tb.Children.Add(Check("충돌 시 자리 교체", _swapOnCollision, v => _swapOnCollision = v));
        DockPanel.SetDock(tb, Dock.Top);
        center.Children.Add(tb);
        var hint = Dim("드래그로 이동, 오른쪽 아래 핸들로 크기 조절. 미리보기는 시각 확인용이며 실제 PC 동작은 '실행 테스트'로만 실행됩니다.");
        DockPanel.SetDock(hint, Dock.Bottom);
        center.Children.Add(hint);
        _tablet.Child = _canvas;
        var viewbox = new Viewbox { Child = _tablet, Stretch = Stretch.Uniform, Margin = new Thickness(0, 10, 0, 10) };
        center.Children.Add(viewbox);
        Grid.SetColumn(center, 1);
        root.Children.Add(center);

        var right = new Border { Background = B("Surface"), BorderBrush = B("Line"), BorderThickness = new Thickness(1, 0, 0, 0), Child = _props };
        Grid.SetColumn(right, 2);
        root.Children.Add(right);
        Content = root;
        Focusable = true;
        PreviewKeyDown += OnKey;
        ProfileDoc.I.Changed += () => Dispatcher.BeginInvoke(Redraw);
        Loaded += async (_, _) => { await StudioCache.Refresh(); Redraw(); };
    }

    private void OnKey(object s, KeyEventArgs e)
    {
        if (e.OriginalSource is TextBox) return;
        if (e.Key == Key.Delete) { DeleteSel(); e.Handled = true; }
        else if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.C) { Copy(); e.Handled = true; }
        else if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.V) { Paste(); e.Handled = true; }
        else if (Keyboard.Modifiers == ModifierKeys.Control && e.Key == Key.D) { Copy(); Paste(); e.Handled = true; }
    }

    // ───────────────────────── pages ─────────────────────────
    private void AddPage()
    {
        var id = ProfileDoc.NewId("pg");
        ProfileDoc.I.Mutate("페이지 추가", p => p.Pages.Add(new Page { PageId = id, Name = "PAGE " + (p.Pages.Count + 1), Order = p.Pages.Count == 0 ? 0 : p.Pages.Max(x => x.Order) + 1, ThemeId = Page?.ThemeId ?? "classic" }));
        ProfileDoc.I.CurrentPageId = id; Redraw();
    }

    private void DupPage()
    {
        if (Page is null) return;
        var src = Page; var id = ProfileDoc.NewId("pg");
        ProfileDoc.I.Mutate("페이지 복제", p =>
        {
            var c = Json.Clone(src); c.PageId = id; c.Name = src.Name + " 복사"; c.Order = src.Order + 1;
            foreach (var pg in p.Pages.Where(x => x.Order > src.Order)) pg.Order++;
            foreach (var t in c.Tiles) t.TileId = ProfileDoc.NewId("t"); // tile ids are unique profile-wide
            p.Pages.Add(c);
        });
        ProfileDoc.I.CurrentPageId = id; Redraw();
    }

    private void DelPage()
    {
        if (Page is null) return;
        if (P.Pages.Count <= 1) { MessageBox.Show("마지막 페이지는 삭제할 수 없습니다."); return; }
        var pg = Page;
        var refs = P.Actions.Count(a => a.Type == "deck.page" && a.Args["pageId"]?.ToString() == pg.PageId) + P.Rules.Count(r => r.Actions.Any(a => a.PageId == pg.PageId));
        if (MessageBox.Show($"'{pg.Name}' 페이지를 삭제할까요?\n\n포함된 타일: {pg.Tiles.Count}개\n이 페이지를 참조하는 동작/규칙: {refs}개 (홈으로 이동하도록 바뀝니다)", "페이지 삭제", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;
        ProfileDoc.I.Mutate("페이지 삭제", p =>
        {
            p.Pages.Remove(p.Pages.First(x => x.PageId == pg.PageId));
            if (p.HomePageId == pg.PageId) p.HomePageId = p.Pages.OrderBy(x => x.Order).First().PageId;
            foreach (var a in p.Actions.Where(a => a.Type == "deck.page" && a.Args["pageId"]?.ToString() == pg.PageId)) a.Args["pageId"] = "home";
            foreach (var r in p.Rules) r.Actions.RemoveAll(a => a.PageId == pg.PageId);
            int i = 0; foreach (var x in p.Pages.OrderBy(x => x.Order)) x.Order = i++;
        });
        ProfileDoc.I.CurrentPageId = P.Pages.OrderBy(x => x.Order).First().PageId; Redraw();
    }

    private void MovePage(int d)
    {
        if (Page is null) return;
        var id = Page.PageId;
        ProfileDoc.I.Mutate("페이지 순서 변경", p =>
        {
            var list = p.Pages.OrderBy(x => x.Order).ToList();
            int i = list.FindIndex(x => x.PageId == id), j = i + d;
            if (j < 0 || j >= list.Count) return;
            (list[i], list[j]) = (list[j], list[i]);
            for (int k = 0; k < list.Count; k++) list[k].Order = k;
        });
    }

    private void SetHome() { if (Page is { } pg) ProfileDoc.I.Mutate("홈 페이지 지정", p => p.HomePageId = pg.PageId); }

    // ───────────────────────── tiles ─────────────────────────
    private void AddTile(string kind)
    {
        if (Page is null) return;
        var t = new Tile { TileId = ProfileDoc.NewId("t"), Kind = kind, Label = kind switch { "action" => "새 버튼", "sensor" => "CPU", "slider" => "볼륨", "dial" => "다이얼", "joystick" => "방향키", "touchpad" => "터치패드", "video" => "영상", "image" => "이미지", "clock" => "시계", "nowPlaying" => "현재 재생", "visualizer" => "PC 오디오", _ => "라벨" } };
        if (TileKinds.Controls.Contains(kind)) t.Control = new ControlConfig { Target = kind is "joystick" ? "arrows" : kind is "touchpad" ? "mouse" : "audio.master", Vertical = kind == "slider" };
        if (kind == "slider" || kind == "dial") t.StateKey = "audio.master.volume";
        if (kind == "sensor") t.Sensor = new SensorTileConfig { SensorIds = ["cpu.usage.total"], Display = "gauge", Min = 0, Max = 100 };
        if (kind == "video") t.Media = new MediaTileConfig { AssetHash = StudioCache.Assets.FirstOrDefault(a => a.mime.StartsWith("video/")).hash };
        if (kind == "video" && t.Media!.AssetHash is null) { MessageBox.Show("먼저 '미디어' 화면에서 영상 파일을 가져와 주세요."); return; }
        ActionDef? act = kind == "action" ? new ActionDef { ActionId = ProfileDoc.NewId("a"), Type = "url.open", Name = "새 동작", Args = new JsonObject { ["url"] = "https://www.google.com/" } } : null;
        var id = ProfileDoc.I.AddTile(t, act);
        _sel.Clear(); _sel.Add(id); _primary = id; Redraw();
    }

    private Tile? Sel => Page?.Tiles.FirstOrDefault(t => t.TileId == _primary);

    private void DeleteSel()
    {
        if (Page is null || _sel.Count == 0) return;
        var ids = _sel.ToList();
        ProfileDoc.I.Mutate($"타일 {ids.Count}개 삭제", p => p.Pages.First(x => x.PageId == Page!.PageId).Tiles.RemoveAll(t => ids.Contains(t.TileId)));
        _sel.Clear(); _primary = null;
    }

    private void Copy()
    {
        var tiles = Page?.Tiles.Where(t => _sel.Contains(t.TileId)).ToList();
        if (tiles is { Count: > 0 }) _clipboard = Json.Serialize(tiles);
    }

    private void Paste()
    {
        if (_clipboard is null || Page is null) return;
        var tiles = Json.Deserialize<List<Tile>>(_clipboard)!;
        var pid = Page.PageId;
        var added = new List<string>();
        ProfileDoc.I.Mutate("붙여넣기", p =>
        {
            var pg = p.Pages.First(x => x.PageId == pid);
            foreach (var t in tiles)
            {
                t.TileId = ProfileDoc.NewId("t");
                var cell = ProfileDoc.FreeCell(pg);
                if (cell is null) break; // never overwrite or delete existing tiles automatically
                t.Row = cell.Value.r; t.Col = cell.Value.c; t.RowSpan = 1; t.ColSpan = 1;
                pg.Tiles.Add(t); added.Add(t.TileId);
            }
        });
        if (added.Count < tiles.Count) MessageBox.Show("빈 칸이 부족해 일부만 붙여넣었습니다. 격자를 키우거나 새 페이지를 만들어 주세요.");
        _sel.Clear(); foreach (var a in added) _sel.Add(a); _primary = added.FirstOrDefault();
    }

    private async Task TestSelected()
    {
        var t = Sel;
        if (t is null || !t.Bindings.TryGetValue("tap", out var b)) { MessageBox.Show("탭 동작이 연결된 버튼을 선택해 주세요."); return; }
        var a = P.Actions.FirstOrDefault(x => x.ActionId == b.ActionId);
        if (a is null) return;
        if (MessageBox.Show($"'{a.Name ?? a.Type}' ({a.Type})을(를) 이 PC에서 실제로 실행합니다. 계속할까요?", "실행 테스트", MessageBoxButton.YesNo, a.RiskClass == RiskClass.High ? MessageBoxImage.Warning : MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        await ProfileDoc.I.SaveDraft();
        var r = await App.Engine.Try("action.test", new JsonObject { ["action"] = Json.ToObject(a) }, 600_000);
        if (r != null) MessageBox.Show($"결과: {r["status"]}\n{r["code"]}\n{r["message"]}", "실행 테스트 결과");
    }

    // ───────────────────────── canvas ─────────────────────────
    private (double cw, double ch, double gap) Metrics()
    {
        var pg = Page!; double W = _ratio.w / 2, H = _ratio.h / 2, gap = 10;
        return ((W - gap * (pg.Grid.Columns + 1)) / pg.Grid.Columns, (H - gap * (pg.Grid.Rows + 1)) / pg.Grid.Rows, gap);
    }

    private void Redraw()
    {
        if (ProfileDoc.I.P is null) return;
        _suppressPageSel = true;
        _pages.Items.Clear();
        foreach (var pg in P.Pages.OrderBy(x => x.Order))
        {
            var it = new ListBoxItem { Tag = pg.PageId, Padding = new Thickness(10, 8, 10, 8), Content = Stack(Txt((pg.PageId == P.HomePageId ? "⌂ " : "") + pg.Name, 14, true), Dim($"{pg.Grid.Columns}×{pg.Grid.Rows} · 타일 {pg.Tiles.Count} · {pg.ThemeId}")) };
            _pages.Items.Add(it);
            if (pg.PageId == ProfileDoc.I.CurrentPageId) _pages.SelectedItem = it;
        }
        _suppressPageSel = false;
        _canvas.Children.Clear();
        var page = Page;
        if (page is null) return;
        var theme = P.Themes.FirstOrDefault(t => t.ThemeId == page.ThemeId) ?? BuiltinThemes.All().First(t => t.ThemeId == (BuiltinThemes.Ids.Contains(page.ThemeId) ? page.ThemeId : "classic"));
        var tk = theme.Tokens;
        _canvas.Width = _ratio.w / 2; _canvas.Height = _ratio.h / 2;
        _canvas.Background = new SolidColorBrush(ParseColor(tk.Background, Colors.Black));
        if (page.Background?.AssetHash is { } bh && Thumb(StudioCache.AssetPath(bh), 800) is { } bgImg)
            _canvas.Children.Add(new Image { Source = bgImg, Width = _canvas.Width, Height = _canvas.Height, Stretch = Stretch.UniformToFill, Opacity = 1 - page.Background.Dim });
        var (cw, ch, gap) = Metrics();
        // grid overlay
        for (int r = 0; r < page.Grid.Rows; r++)
            for (int c = 0; c < page.Grid.Columns; c++)
            {
                var cell = new Rectangle { Width = cw, Height = ch, RadiusX = 8, RadiusY = 8, Stroke = new SolidColorBrush(Color.FromArgb(40, 255, 255, 255)), StrokeDashArray = [3, 3] };
                Canvas.SetLeft(cell, gap + c * (cw + gap)); Canvas.SetTop(cell, gap + r * (ch + gap));
                _canvas.Children.Add(cell);
            }
        foreach (var t in page.Tiles) _canvas.Children.Add(TileVisual(t, tk, cw, ch, gap));
        BuildProps();
    }

    private FrameworkElement TileVisual(Tile t, ThemeTokens tk, double cw, double ch, double gap)
    {
        var accent = ParseColor(t.Style.Accent, ParseColor(tk.Accent, Colors.CornflowerBlue));
        bool selected = _sel.Contains(t.TileId);
        var b = new Border
        {
            Width = t.ColSpan * cw + (t.ColSpan - 1) * gap, Height = t.RowSpan * ch + (t.RowSpan - 1) * gap,
            CornerRadius = new CornerRadius(Math.Min(tk.Radius, 22)), Background = new SolidColorBrush(ParseColor(t.Style.Background, ParseColor(tk.Surface, Colors.DimGray))),
            BorderBrush = selected ? Brushes.Gold : new SolidColorBrush(Color.FromArgb((byte)(tk.Glow || tk.Outline ? 140 : 0), accent.R, accent.G, accent.B)),
            BorderThickness = new Thickness(selected ? 3 : 1.5), Cursor = Cursors.SizeAll, Tag = t.TileId, ToolTip = $"{t.Label} ({t.Kind}) r{t.Row} c{t.Col} {t.RowSpan}×{t.ColSpan}"
        };
        var g = new Grid();
        string? img = t.Style.ImageHash is { } ih ? StudioCache.AssetPath(ih) : null;
        if (img != null && Thumb(img, 256) is { } src) g.Children.Add(new Image { Source = src, Stretch = t.Style.ImageMode == "fit" ? Stretch.Uniform : Stretch.UniformToFill, Opacity = t.Style.ImageOpacity });
        var fg = new SolidColorBrush(ParseColor(t.Style.Foreground, ParseColor(tk.Text, Colors.White)));
        var sub = t.Kind switch
        {
            "action" => t.Bindings.TryGetValue("tap", out var bd) ? (P.Actions.FirstOrDefault(a => a.ActionId == bd.ActionId) is { } a ? $"{a.Type}{(a.Enabled ? "" : " (비활성)")}" : "⚠ 동작 없음") : "⚠ 동작 없음",
            "sensor" => string.Join(", ", t.Sensor?.SensorIds ?? []) + " · " + t.Sensor?.Display,
            "slider" or "dial" or "joystick" or "touchpad" => t.Control?.Target ?? "",
            "video" => "영상 " + (t.Media?.Mode ?? ""),
            _ => t.Kind
        };
        g.Children.Add(new StackPanel
        {
            VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(6),
            Children =
            {
                new TextBlock { Text = KindGlyph(t.Kind), FontSize = 22, Foreground = new SolidColorBrush(accent), HorizontalAlignment = HorizontalAlignment.Center },
                new TextBlock { Text = t.Label, Foreground = fg, FontWeight = FontWeights.SemiBold, FontSize = 13 * t.Style.FontScale, TextAlignment = TextAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis },
                new TextBlock { Text = sub, Foreground = new SolidColorBrush(ParseColor(tk.TextDim, Colors.Gray)), FontSize = 9.5, TextAlignment = TextAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis, MaxHeight = 26 }
            }
        });
        var handle = new Thumb { Width = 14, Height = 14, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Cursor = Cursors.SizeNWSE, Visibility = selected ? Visibility.Visible : Visibility.Collapsed, Background = Brushes.Gold };
        handle.DragDelta += (_, e) => ResizeDrag(t, b, e, cw, ch, gap);
        handle.DragCompleted += (_, _) => ResizeCommit(t, b, cw, ch, gap);
        g.Children.Add(handle);
        b.Child = g;
        Canvas.SetLeft(b, gap + t.Col * (cw + gap)); Canvas.SetTop(b, gap + t.Row * (ch + gap));
        Point start = default; bool dragging = false; double ox = 0, oy = 0;
        b.MouseLeftButtonDown += (_, e) =>
        {
            if (e.OriginalSource is Thumb) return;
            Focus();
            if (Keyboard.Modifiers.HasFlag(ModifierKeys.Control)) { if (!_sel.Add(t.TileId)) _sel.Remove(t.TileId); }
            else if (!_sel.Contains(t.TileId)) { _sel.Clear(); _sel.Add(t.TileId); }
            _primary = t.TileId;
            start = e.GetPosition(_canvas); ox = Canvas.GetLeft(b); oy = Canvas.GetTop(b); dragging = true;
            b.CaptureMouse(); e.Handled = true;
            foreach (Border el in _canvas.Children.OfType<Border>()) if (_sel.Contains(el.Tag as string ?? "")) el.BorderBrush = Brushes.Gold;
            BuildProps();
        };
        b.MouseMove += (_, e) =>
        {
            if (!dragging) return;
            var p = e.GetPosition(_canvas);
            Canvas.SetLeft(b, ox + p.X - start.X); Canvas.SetTop(b, oy + p.Y - start.Y);
            var (r, c) = CellAt(Canvas.GetLeft(b) + cw / 2, Canvas.GetTop(b) + ch / 2, cw, ch, gap);
            ShowGhost(t, r, c, cw, ch, gap);
        };
        b.MouseLeftButtonUp += (_, e) =>
        {
            if (!dragging) return;
            dragging = false; b.ReleaseMouseCapture();
            RemoveGhost();
            var (r, c) = CellAt(Canvas.GetLeft(b) + cw / 2, Canvas.GetTop(b) + ch / 2, cw, ch, gap);
            if (r == t.Row && c == t.Col) { Canvas.SetLeft(b, ox); Canvas.SetTop(b, oy); return; }
            MoveTile(t.TileId, r, c);
        };
        return b;
    }

    private static string KindGlyph(string k) => k switch
    {
        "action" => "●", "sensor" => "◔", "slider" => "┃", "dial" => "◎", "joystick" => "✥", "touchpad" => "▭", "video" => "▶", "image" => "▣", "clock" => "◷", "nowPlaying" => "♪", "visualizer" => "▁▃▅", _ => "T"
    };

    private (int r, int c) CellAt(double x, double y, double cw, double ch, double gap) =>
        (Math.Clamp((int)((y - gap) / (ch + gap)), 0, Page!.Grid.Rows - 1), Math.Clamp((int)((x - gap) / (cw + gap)), 0, Page!.Grid.Columns - 1));

    private List<Tile> Overlaps(Tile t, int r, int c, int rs, int cs) =>
        Page!.Tiles.Where(o => o.TileId != t.TileId && r < o.Row + o.RowSpan && o.Row < r + rs && c < o.Col + o.ColSpan && o.Col < c + cs).ToList();

    private void ShowGhost(Tile t, int r, int c, double cw, double ch, double gap)
    {
        RemoveGhost();
        bool fits = r + t.RowSpan <= Page!.Grid.Rows && c + t.ColSpan <= Page.Grid.Columns;
        var hits = fits ? Overlaps(t, r, c, t.RowSpan, t.ColSpan) : [];
        var color = !fits ? Colors.Red : hits.Count == 0 ? Colors.LimeGreen : _swapOnCollision && hits.Count == 1 ? Colors.Orange : Colors.Red;
        _ghost = new Rectangle { Width = t.ColSpan * cw + (t.ColSpan - 1) * gap, Height = t.RowSpan * ch + (t.RowSpan - 1) * gap, RadiusX = 12, RadiusY = 12, Stroke = new SolidColorBrush(color), StrokeThickness = 3, Fill = new SolidColorBrush(Color.FromArgb(40, color.R, color.G, color.B)), IsHitTestVisible = false };
        Canvas.SetLeft(_ghost, gap + c * (cw + gap)); Canvas.SetTop(_ghost, gap + r * (ch + gap));
        _canvas.Children.Add(_ghost);
    }

    private void RemoveGhost() { if (_ghost != null) { _canvas.Children.Remove(_ghost); _ghost = null; } }

    private void MoveTile(string tileId, int r, int c)
    {
        var t = Page!.Tiles.First(x => x.TileId == tileId);
        if (r + t.RowSpan > Page.Grid.Rows || c + t.ColSpan > Page.Grid.Columns) { Redraw(); return; }
        var hits = Overlaps(t, r, c, t.RowSpan, t.ColSpan);
        if (hits.Count > 1 || (hits.Count == 1 && !_swapOnCollision)) { Redraw(); return; } // rejected: nothing is deleted or overwritten
        var pid = Page.PageId;
        ProfileDoc.I.Mutate(hits.Count == 1 ? "타일 자리 교체" : "타일 이동", p =>
        {
            var pg = p.Pages.First(x => x.PageId == pid);
            var a = pg.Tiles.First(x => x.TileId == tileId);
            if (hits.Count == 1)
            {
                var o = pg.Tiles.First(x => x.TileId == hits[0].TileId);
                (o.Row, o.Col) = (a.Row, a.Col);
                if (o.Row + o.RowSpan > pg.Grid.Rows || o.Col + o.ColSpan > pg.Grid.Columns) { o.RowSpan = 1; o.ColSpan = 1; }
            }
            a.Row = r; a.Col = c;
        });
    }

    private void ResizeDrag(Tile t, Border b, DragDeltaEventArgs e, double cw, double ch, double gap)
    {
        b.Width = Math.Max(cw * 0.6, b.Width + e.HorizontalChange); b.Height = Math.Max(ch * 0.6, b.Height + e.VerticalChange);
        int cs = Math.Clamp((int)Math.Round((b.Width + gap) / (cw + gap)), 1, Page!.Grid.Columns - t.Col), rs = Math.Clamp((int)Math.Round((b.Height + gap) / (ch + gap)), 1, Page.Grid.Rows - t.Row);
        b.BorderBrush = Overlaps(t, t.Row, t.Col, rs, cs).Count > 0 ? Brushes.Red : Brushes.Gold;
    }

    private void ResizeCommit(Tile t, Border b, double cw, double ch, double gap)
    {
        int cs = Math.Clamp((int)Math.Round((b.Width + gap) / (cw + gap)), 1, Page!.Grid.Columns - t.Col), rs = Math.Clamp((int)Math.Round((b.Height + gap) / (ch + gap)), 1, Page.Grid.Rows - t.Row);
        if (Overlaps(t, t.Row, t.Col, rs, cs).Count > 0) { MessageBox.Show("다른 타일과 겹쳐 크기를 바꿀 수 없습니다. 먼저 자리를 비워 주세요."); Redraw(); return; }
        if (cs == t.ColSpan && rs == t.RowSpan) { Redraw(); return; }
        var id = t.TileId; var pid = Page.PageId;
        ProfileDoc.I.Mutate("타일 크기 변경", p => { var x = p.Pages.First(q => q.PageId == pid).Tiles.First(q => q.TileId == id); x.ColSpan = cs; x.RowSpan = rs; });
    }

    // ───────────────────────── properties ─────────────────────────
    private void EditTile(string what, Action<Tile> f)
    {
        var id = _primary; var pid = Page?.PageId;
        if (id is null || pid is null) return;
        ProfileDoc.I.Mutate(what, p => f(p.Pages.First(x => x.PageId == pid).Tiles.First(x => x.TileId == id)));
    }

    private void EditAction(string actionId, string what, Action<ActionDef> f) =>
        ProfileDoc.I.Mutate(what, p => { if (p.Actions.FirstOrDefault(a => a.ActionId == actionId) is { } a) f(a); });

    private void BuildProps()
    {
        var sp = new StackPanel();
        var t = Sel;
        if (t is null) { PageProps(sp); _props.Content = sp; return; }
        sp.Children.Add(H1(t.Label.Length > 0 ? t.Label : "(이름 없음)"));
        sp.Children.Add(Dim($"{t.Kind} · 행 {t.Row + 1}, 열 {t.Col + 1} · {t.ColSpan}×{t.RowSpan} · id {t.TileId}"));
        foreach (var i in ProfileDoc.I.Issues.Where(i => i.Path.Contains(t.TileId))) sp.Children.Add(new TextBlock { Text = "⚠ " + i.Message, Foreground = B("Danger") });

        sp.Children.Add(H2("기본"));
        sp.Children.Add(Field("라벨", Box(t.Label, v => EditTile("라벨", x => x.Label = v.Length > 80 ? v[..80] : v))));
        sp.Children.Add(Field("접근성 설명", Box(t.A11yLabel, v => EditTile("접근성 라벨", x => x.A11yLabel = v.Length == 0 ? null : v))));
        sp.Children.Add(Field("아이콘", Combo(StudioCache.Icons.Select(i => ((string?)("builtin:" + i), i)).Prepend((null, "(없음)")), t.IconRef, v => EditTile("아이콘", x => x.IconRef = v))));
        sp.Children.Add(Field("상태 연동", Combo(new (string?, string)[] { (null, "(없음)"), ("audio.master.mute", "마스터 음소거"), ("audio.mic.mute", "마이크 음소거"), ("audio.master.volume", "마스터 볼륨 값"), ("media.position", "재생 위치") }, t.StateKey, v => EditTile("상태 연동", x => x.StateKey = v))));

        if (t.Kind == "action") ActionProps(sp, t);
        if (t.Kind == "sensor") SensorProps(sp, t);
        if (TileKinds.Controls.Contains(t.Kind)) ControlProps(sp, t);
        if (t.Kind == "video") MediaProps(sp, t);

        sp.Children.Add(H2("모양"));
        sp.Children.Add(Field("액센트 색", ColorBox(t.Style.Accent, v => EditTile("액센트", x => x.Style.Accent = v))));
        sp.Children.Add(Field("배경 색", ColorBox(t.Style.Background, v => EditTile("배경", x => x.Style.Background = v))));
        sp.Children.Add(Field("글자 색", ColorBox(t.Style.Foreground, v => EditTile("글자색", x => x.Style.Foreground = v))));
        var images = StudioCache.Assets.Where(a => a.mime.StartsWith("image/")).Select(a => ((string?)a.hash, $"{a.name} ({a.mime[6..]})")).Prepend((null, "(없음)"));
        sp.Children.Add(Field("이미지/GIF", Combo(images, t.Style.ImageHash, v => EditTile("이미지", x => x.Style.ImageHash = v))));
        sp.Children.Add(Field("이미지 방식", Combo(new[] { ("icon", "아이콘 크기"), ("fill", "꽉 채우기"), ("fit", "맞추기") }, t.Style.ImageMode, v => EditTile("이미지 방식", x => x.Style.ImageMode = v))));
        sp.Children.Add(Field("이미지 투명도", Num(t.Style.ImageOpacity, v => EditTile("투명도", x => x.Style.ImageOpacity = Math.Clamp(v ?? 1, 0.05, 1)))));
        sp.Children.Add(Field("글자 크기 배율", Num(t.Style.FontScale, v => EditTile("글자 크기", x => x.Style.FontScale = Math.Clamp(v ?? 1, 0.6, 2.5)))));
        sp.Children.Add(Check("라벨 표시", t.Style.ShowLabel, v => EditTile("라벨 표시", x => x.Style.ShowLabel = v)));
        sp.Children.Add(Field("터치 디바운스 ms", Num(t.DebounceMs, v => EditTile("디바운스", x => x.DebounceMs = (int)Math.Clamp(v ?? 250, 0, 5000)))));
        _props.Content = sp;
    }

    private static TextBox ColorBox(string? value, Action<string?> commit)
    {
        var tb = Box(value, v => commit(v.Trim().Length == 0 ? null : v.Trim()));
        tb.ToolTip = "#RRGGBB (비우면 테마 색)";
        void Paint() { try { tb.BorderBrush = new SolidColorBrush(ParseColor(tb.Text, Colors.Transparent)); tb.BorderThickness = new Thickness(0, 0, 8, 0); } catch { } }
        Paint(); tb.TextChanged += (_, _) => Paint();
        return tb;
    }

    private void ActionProps(StackPanel sp, Tile t)
    {
        sp.Children.Add(H2("동작 (탭 / 길게 누르기 / 두 번 탭)"));
        foreach (var (g, label) in new[] { ("tap", "탭"), ("longPress", "길게 누르기"), ("doubleTap", "두 번 탭") })
        {
            var cur = t.Bindings.TryGetValue(g, out var b) ? b.ActionId : null;
            var items = P.Actions.Select(a => ((string?)a.ActionId, $"{a.Name ?? a.ActionId} · {a.Type}{(a.Enabled ? "" : " (비활성)")}")).Prepend((null, "(없음)")).Append(("__new__", "＋ 새 동작 만들기"));
            sp.Children.Add(Field(label, Combo(items, cur, v =>
            {
                if (v == "__new__")
                {
                    var na = new ActionDef { ActionId = ProfileDoc.NewId("a"), Type = "url.open", Name = t.Label + " " + label, Args = new JsonObject { ["url"] = "https://" } };
                    ProfileDoc.I.Mutate("동작 생성", p => { p.Actions.Add(na); p.Pages.SelectMany(x => x.Tiles).First(x => x.TileId == t.TileId).Bindings[g] = new Binding { ActionId = na.ActionId }; });
                }
                else EditTile("동작 연결", x => { if (v is null) x.Bindings.Remove(g); else x.Bindings[g] = new Binding { ActionId = v }; });
            })));
        }
        if (t.Bindings.TryGetValue("tap", out var tap) && P.Actions.FirstOrDefault(a => a.ActionId == tap.ActionId) is { } act) ActionEditor(sp, act);
        if (t.Bindings.TryGetValue("longPress", out var lp) && P.Actions.FirstOrDefault(a => a.ActionId == lp.ActionId) is { } lact) { sp.Children.Add(H2("길게 누르기 동작")); ActionEditor(sp, lact); }
        if (t.Bindings.TryGetValue("doubleTap", out var dt) && P.Actions.FirstOrDefault(a => a.ActionId == dt.ActionId) is { } dact) { sp.Children.Add(H2("두 번 탭 동작")); ActionEditor(sp, dact); }
    }

    /// <summary>Action editor: typed fields for common types + raw JSON args for everything (schema-validated on apply).</summary>
    public void ActionEditor(StackPanel sp, ActionDef a)
    {
        var id = a.ActionId;
        var info = ActionCatalog.Get(a.Type);
        var card = new StackPanel { Margin = new Thickness(0, 4, 0, 8) };
        card.Children.Add(Field("동작 이름", Box(a.Name, v => EditAction(id, "동작 이름", x => x.Name = v))));
        card.Children.Add(Field("종류", Combo(ActionCatalog.All.Select(c => (c.Type, $"[{c.Category}] {c.NameKo} — {c.Type}")), a.Type, v => EditAction(id, "동작 종류", x =>
        {
            x.Type = v; var ci = ActionCatalog.Get(v)!; x.RiskClass = ci.Risk; x.Confirm = ci.Risk == RiskClass.High; x.Args = new JsonObject();
        }))));
        if (info != null) card.Children.Add(Dim($"위험도: {info.Risk} · {(info.Idempotent ? "재시도 안전" : "재실행 주의")} · 인수: {info.ArgsHint}"));
        string S(string k) => a.Args[k]?.ToString() ?? "";
        void SetArg(string k, JsonNode? v) => EditAction(id, "인수 " + k, x => { if (v is null) x.Args.Remove(k); else x.Args[k] = v; });
        TextBox Path(string k, bool folder = false)
        {
            var tb = Box(S(k), v => SetArg(k, v));
            tb.MouseDoubleClick += (_, _) =>
            {
                if (folder) { var d = new OpenFolderDialog(); if (d.ShowDialog() == true) SetArg(k, d.FolderName); }
                else { var d = new OpenFileDialog(); if (d.ShowDialog() == true) SetArg(k, d.FileName); }
            };
            tb.ToolTip = "더블클릭하여 찾아보기";
            return tb;
        }
        switch (a.Type)
        {
            case "app.launch": card.Children.Add(Field("실행 파일", Path("path"))); card.Children.Add(Field("인수 (줄 단위)", Box(string.Join("\n", (a.Args["args"] as JsonArray)?.Select(x => x?.ToString()) ?? []), v => SetArg("args", new JsonArray(v.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(s => (JsonNode)s.TrimEnd('\r')).ToArray())), true))); card.Children.Add(Field("작업 폴더", Path("workingDir", true))); break;
            case "url.open": card.Children.Add(Field("URL", Box(S("url"), v => SetArg("url", v)))); card.Children.Add(Dim("http/https 및 허용된 앱 URI(ms-settings:, spotify: 등)만 열립니다.")); break;
            case "file.open": card.Children.Add(Field("파일", Path("path"))); break;
            case "folder.open": card.Children.Add(Field("폴더", Path("path", true))); break;
            case "keyboard.hotkey": case "discord.mute": case "discord.deafen":
                card.Children.Add(Field("키 조합", Box(string.Join("+", (a.Args["keys"] as JsonArray)?.Select(x => x?.ToString()) ?? []), v => SetArg("keys", new JsonArray(v.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(s => (JsonNode)s.ToUpperInvariant()).ToArray())))));
                card.Children.Add(Dim("예: CTRL+SHIFT+ESC, WIN+G, ALT+TAB, F13. 누른 순서대로 누르고 역순으로 뗍니다.")); break;
            case "keyboard.text": card.Children.Add(Field("입력할 텍스트", Box(S("text"), v => SetArg("text", v), true))); card.Children.Add(Dim("본문은 로그에 기록되지 않습니다.")); break;
            case "script.run":
                card.Children.Add(Field("실행 파일", Path("exe"))); card.Children.Add(Field("argv (줄 단위)", Box(string.Join("\n", (a.Args["argv"] as JsonArray)?.Select(x => x?.ToString()) ?? []), v => SetArg("argv", new JsonArray(v.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(s => (JsonNode)s.TrimEnd('\r')).ToArray())), true)));
                card.Children.Add(Field("작업 폴더", Path("workingDir", true))); card.Children.Add(Field("제한 시간(초)", Num(a.Args["timeoutSec"].AsDouble() ?? 300, v => SetArg("timeoutSec", v ?? 300))));
                card.Children.Add(Dim("셸 문자열이 아니라 실행 파일 + 인수 목록으로 실행됩니다. 종료 코드 0만 성공으로 표시합니다.")); break;
            case "media.open":
                card.Children.Add(Field("파일 또는 URL", Path("path"))); card.Children.Add(Field("플레이어", Combo(new[] { ("default", "기본 프로그램"), ("vlc", "VLC (전체화면/속도/모니터 지원)") }, S("player") is { Length: > 0 } pl ? pl : "default", v => SetArg("player", v))));
                card.Children.Add(Check("전체화면 (VLC)", a.Args["fullscreen"]?.GetValue<bool>() == true, v => SetArg("fullscreen", v)));
                card.Children.Add(Field("모니터 번호 (VLC)", Box(S("monitor"), v => SetArg("monitor", v.Length == 0 ? null : v)))); break;
            case "obs.scene": card.Children.Add(Field("OBS 장면 이름", Box(S("scene"), v => SetArg("scene", v)))); break;
            case "audio.app.set": case "audio.app.mute":
                card.Children.Add(Field("프로세스 이름", Box(S("process"), v => SetArg("process", v)))); if (a.Type == "audio.app.set") card.Children.Add(Field("볼륨 %", Num(a.Args["value"].AsDouble(), v => SetArg("value", v)))); break;
            case "audio.master.set": card.Children.Add(Field("볼륨 %", Num(a.Args["value"].AsDouble(), v => SetArg("value", v)))); break;
            case "audio.master.step": card.Children.Add(Field("증감 %", Num(a.Args["delta"].AsDouble(), v => SetArg("delta", v)))); break;
            case "display.brightness": card.Children.Add(Field("모니터", Box(S("monitor") is { Length: > 0 } m ? m : "all", v => SetArg("monitor", v)))); card.Children.Add(Field("값 % (또는 비움)", Num(a.Args["value"].AsDouble(), v => SetArg("value", v)))); card.Children.Add(Field("증감", Num(a.Args["delta"].AsDouble(), v => SetArg("delta", v)))); break;
            case "deck.page": card.Children.Add(Field("이동할 페이지", Combo(P.Pages.OrderBy(x => x.Order).Select(x => (x.PageId, x.Name)).Prepend(("next", "다음 페이지")).Prepend(("prev", "이전 페이지")).Prepend(("home", "홈")), S("pageId") is { Length: > 0 } pg ? pg : "home", v => SetArg("pageId", v)))); break;
            case "macro.run": case "macro.cancel": card.Children.Add(Field("매크로", Combo(P.Macros.Select(m => (m.MacroId, m.Name)), S("macroId"), v => SetArg("macroId", v)))); break;
            case "pc.shutdown": case "pc.restart": card.Children.Add(Field("카운트다운(초)", Num(a.Args["countdownSec"].AsDouble() ?? 10, v => EditAction(id, "카운트다운", x => { x.Args["countdownSec"] = Math.Clamp(v ?? 10, 5, 3600); x.CountdownSec = (int)Math.Clamp(v ?? 10, 5, 3600); })))); break;
            case "pc.schedule": card.Children.Add(Field("시각 HH:mm", Box(S("at"), v => SetArg("at", v)))); card.Children.Add(Field("종류", Combo(new[] { ("shutdown", "종료"), ("restart", "재부팅") }, S("kind") is { Length: > 0 } k ? k : "shutdown", v => SetArg("kind", v)))); break;
        }
        card.Children.Add(Expander("고급: 인수 JSON", Box(a.Args.ToJsonString(Json.Indented), v =>
        {
            try { var o = JsonNode.Parse(v) as JsonObject ?? throw new FormatException(); EditAction(id, "인수 JSON", x => x.Args = o); }
            catch { MessageBox.Show("올바른 JSON 객체가 아닙니다."); }
        }, true)));
        card.Children.Add(Row(Check("활성", a.Enabled, v => EditAction(id, "활성", x => x.Enabled = v)), new TextBlock { Width = 12 },
            Check("실행 전 확인", a.Confirm, v => EditAction(id, "확인", x => x.Confirm = v))));
        sp.Children.Add(new Border { Background = B("SurfaceAlt"), CornerRadius = new CornerRadius(10), Padding = new Thickness(10), Child = card });
    }

    private static Expander Expander(string header, UIElement content) => new() { Header = header, Content = content, Margin = new Thickness(0, 4, 0, 4) };

    private void SensorProps(StackPanel sp, Tile t)
    {
        var s = t.Sensor ??= new SensorTileConfig();
        sp.Children.Add(H2("센서"));
        var opts = StudioCache.Sensors.Select(x => (x.id, $"{x.id} — {x.name} [{x.unit}] {(x.status == "OK" ? "" : x.status)}")).ToList();
        if (opts.Count == 0) sp.Children.Add(Dim("센서 카탈로그를 불러오지 못했습니다."));
        sp.Children.Add(Field("센서 1", Combo(opts, s.SensorIds.ElementAtOrDefault(0) ?? "", v => EditTile("센서", x => { x.Sensor!.SensorIds = [v, .. x.Sensor.SensorIds.Skip(1)]; }))));
        sp.Children.Add(Field("센서 2 (선택)", Combo(opts.Prepend(("", "(없음)")), s.SensorIds.ElementAtOrDefault(1) ?? "", v => EditTile("센서 2", x => { var a = x.Sensor!.SensorIds.Take(1).ToList(); if (v.Length > 0) a.Add(v); x.Sensor.SensorIds = a; }))));
        sp.Children.Add(Field("표시 방식", Combo(new[] { ("number", "숫자"), ("line", "선 그래프"), ("area", "영역 그래프"), ("gauge", "원형 게이지"), ("semigauge", "반원 게이지"), ("bar", "가로 막대"), ("vbar", "세로 막대"), ("netdual", "RX/TX 이중"), ("fps", "FPS + 1% LOW"), ("topProcesses", "Top 프로세스") }, s.Display, v => EditTile("표시 방식", x => x.Sensor!.Display = v))));
        sp.Children.Add(Field("최소", Num(s.Min, v => EditTile("최소", x => x.Sensor!.Min = v))));
        sp.Children.Add(Field("최대", Num(s.Max, v => EditTile("최대", x => x.Sensor!.Max = v))));
        sp.Children.Add(Field("경고 임계", Num(s.Warn, v => EditTile("경고", x => x.Sensor!.Warn = v))));
        sp.Children.Add(Field("소수 자릿수", Num(s.Decimals, v => EditTile("소수", x => x.Sensor!.Decimals = (int)Math.Clamp(v ?? 0, 0, 4)))));
        sp.Children.Add(Field("그래프 구간(초)", Num(s.WindowSec, v => EditTile("구간", x => x.Sensor!.WindowSec = (int)Math.Clamp(v ?? 60, 10, 900)))));
        sp.Children.Add(Field("단위 덮어쓰기", Box(s.Unit, v => EditTile("단위", x => x.Sensor!.Unit = v.Length == 0 ? null : v))));
    }

    private void ControlProps(StackPanel sp, Tile t)
    {
        var c = t.Control ??= new ControlConfig();
        sp.Children.Add(H2("컨트롤"));
        var targets = t.Kind switch
        {
            "joystick" => new[] { ("arrows", "방향키 (누르고 있음)"), ("mouse", "마우스 이동") },
            "touchpad" => [("mouse", "마우스 (이동/탭/2손가락 스크롤)")],
            _ => [("audio.master", "마스터 볼륨"), ("audio.app", "앱별 볼륨"), ("display.brightness", "모니터 밝기"), ("media.seek", "재생 위치")]
        };
        sp.Children.Add(Field("대상", Combo(targets, c.Target, v => EditTile("대상", x => x.Control!.Target = v))));
        if (c.Target is "audio.app" or "display.brightness") sp.Children.Add(Field(c.Target == "audio.app" ? "프로세스 이름" : "모니터 번호/all", Box(c.TargetArg, v => EditTile("대상 인수", x => x.Control!.TargetArg = v))));
        if (t.Kind is "slider" or "dial")
        {
            sp.Children.Add(Field("최소", Num(c.Min, v => EditTile("최소", x => x.Control!.Min = v ?? 0))));
            sp.Children.Add(Field("최대", Num(c.Max, v => EditTile("최대", x => x.Control!.Max = v ?? 100))));
            sp.Children.Add(Field("단계", Num(c.Step, v => EditTile("단계", x => x.Control!.Step = Math.Max(0, v ?? 1)))));
            if (t.Kind == "slider") sp.Children.Add(Check("세로 방향", c.Vertical, v => EditTile("방향", x => x.Control!.Vertical = v)));
        }
        else
        {
            sp.Children.Add(Field("감도", Num(c.Sensitivity, v => EditTile("감도", x => x.Control!.Sensitivity = Math.Clamp(v ?? 1, 0.1, 10)))));
            if (t.Kind == "joystick") sp.Children.Add(Field("데드존 (0~0.9)", Num(c.DeadZone, v => EditTile("데드존", x => x.Control!.DeadZone = Math.Clamp(v ?? 0.15, 0, 0.9)))));
        }
    }

    private void MediaProps(StackPanel sp, Tile t)
    {
        var m = t.Media ??= new MediaTileConfig();
        sp.Children.Add(H2("태블릿 영상 재생"));
        sp.Children.Add(Field("영상 파일", Combo(StudioCache.Assets.Where(a => a.mime.StartsWith("video/")).Select(a => ((string?)a.hash, a.name)), m.AssetHash, v => EditTile("영상", x => x.Media!.AssetHash = v))));
        sp.Children.Add(Field("포스터 이미지", Combo(StudioCache.Assets.Where(a => a.mime.StartsWith("image/")).Select(a => ((string?)a.hash, a.name)).Prepend((null, "(없음)")), m.PosterHash, v => EditTile("포스터", x => x.Media!.PosterHash = v))));
        sp.Children.Add(Field("재생 방식", Combo(new[] { ("tileLoop", "타일에서 반복 재생"), ("tapPlay", "터치 시 한 번 재생"), ("player", "터치 시 전체화면 플레이어") }, m.Mode, v => EditTile("재생 방식", x => x.Media!.Mode = v))));
        sp.Children.Add(Check("음소거", m.Muted, v => EditTile("음소거", x => x.Media!.Muted = v)));
        sp.Children.Add(Check("반복", m.Loop, v => EditTile("반복", x => x.Media!.Loop = v)));
        sp.Children.Add(Dim("영상은 PC에서 태블릿으로 해시 검증 후 전송되어 오프라인에서도 재생됩니다. H.264/AAC MP4 권장."));
    }

    private void PageProps(StackPanel sp)
    {
        var pg = Page;
        if (pg is null) return;
        var id = pg.PageId;
        void EditPage(string w, Action<Page> f) => ProfileDoc.I.Mutate(w, p => f(p.Pages.First(x => x.PageId == id)));
        sp.Children.Add(H1("페이지: " + pg.Name));
        sp.Children.Add(Dim("타일을 클릭하면 타일 속성이 표시됩니다."));
        sp.Children.Add(Field("이름", Box(pg.Name, v => EditPage("페이지 이름", x => x.Name = v))));
        sp.Children.Add(Field("열 (가로)", Combo(Enumerable.Range(1, 12).Select(i => (i, i.ToString())), pg.Grid.Columns, v => ChangeGrid(v, pg.Grid.Rows))));
        sp.Children.Add(Field("행 (세로)", Combo(Enumerable.Range(1, 12).Select(i => (i, i.ToString())), pg.Grid.Rows, v => ChangeGrid(pg.Grid.Columns, v))));
        var themes = BuiltinThemes.All().Concat(P.Themes.Where(t => !BuiltinThemes.Ids.Contains(t.ThemeId))).Select(t => (t.ThemeId, t.Name)).DistinctBy(t => t.ThemeId);
        sp.Children.Add(Field("테마", Combo(themes, pg.ThemeId, v => EditPage("페이지 테마", x => x.ThemeId = v))));
        sp.Children.Add(H2("배경"));
        var bg = pg.Background;
        sp.Children.Add(Field("배경 색", ColorBox(bg?.Color, v => EditPage("배경 색", x => { x.Background ??= new PageBackground(); x.Background.Color = v; x.Background.Kind = x.Background.AssetHash is null ? "color" : x.Background.Kind; }))));
        sp.Children.Add(Field("배경 이미지/GIF/영상", Combo(StudioCache.Assets.Where(a => a.mime.StartsWith("image/") || a.mime.StartsWith("video/")).Select(a => ((string?)a.hash, a.name)).Prepend((null, "(없음)")), bg?.AssetHash, v => EditPage("배경 자산", x =>
        {
            x.Background ??= new PageBackground(); x.Background.AssetHash = v;
            var mime = StudioCache.Assets.FirstOrDefault(a => a.hash == v).mime ?? "";
            x.Background.Kind = v is null ? "color" : mime.StartsWith("video/") ? "video" : mime == "image/gif" ? "gif" : "image";
        }))));
        sp.Children.Add(Field("어둡게 (0~0.9)", Num(bg?.Dim ?? 0.35, v => EditPage("배경 어둡게", x => { x.Background ??= new PageBackground(); x.Background.Dim = Math.Clamp(v ?? 0.35, 0, 0.9); }))));
        sp.Children.Add(H2("프로필 공통"));
        sp.Children.Add(Field("프로필 이름", Box(P.Name, v => ProfileDoc.I.Mutate("프로필 이름", p => p.Name = v))));
        sp.Children.Add(Check("마지막 페이지에서 첫 페이지로 순환", P.LoopPages, v => ProfileDoc.I.Mutate("순환", p => p.LoopPages = v)));
        sp.Children.Add(Field("길게 누르기 ms", Num(P.Settings.LongPressMs, v => ProfileDoc.I.Mutate("길게 누르기", p => p.Settings.LongPressMs = (int)Math.Clamp(v ?? 500, 250, 2000)))));
        sp.Children.Add(Field("두 번 탭 ms", Num(P.Settings.DoubleTapMs, v => ProfileDoc.I.Mutate("두 번 탭", p => p.Settings.DoubleTapMs = (int)Math.Clamp(v ?? 280, 150, 600)))));
        sp.Children.Add(Field("애니메이션", Combo(new[] { ("none", "없음"), ("light", "가벼움"), ("standard", "표준"), ("advanced", "고급") }, P.Settings.AnimationLevel, v => ProfileDoc.I.Mutate("애니메이션", p => p.Settings.AnimationLevel = v))));
        sp.Children.Add(Check("상태 표시줄", P.Settings.ShowStatusBar, v => ProfileDoc.I.Mutate("상태 표시줄", p => p.Settings.ShowStatusBar = v)));
        sp.Children.Add(Check("RTT 표시", P.Settings.ShowRtt, v => ProfileDoc.I.Mutate("RTT 표시", p => p.Settings.ShowRtt = v)));
        sp.Children.Add(Check("햅틱", P.Settings.Haptics, v => ProfileDoc.I.Mutate("햅틱", p => p.Settings.Haptics = v)));
        if (ProfileDoc.I.Issues.Count > 0)
        {
            sp.Children.Add(H2("검증 결과"));
            foreach (var i in ProfileDoc.I.Issues.Take(30)) sp.Children.Add(new TextBlock { Text = $"{(i.Severity == "error" ? "⚠" : "ⓘ")} {i.Path}: {i.Message}", Foreground = i.Severity == "error" ? B("Danger") : B("TextDim"), FontSize = 11 });
        }
    }

    private void ChangeGrid(int cols, int rows)
    {
        var pg = Page!;
        var outside = pg.Tiles.Where(t => t.Row + t.RowSpan > rows || t.Col + t.ColSpan > cols).ToList();
        if (outside.Count > 0 && MessageBox.Show($"격자를 줄이면 타일 {outside.Count}개가 범위를 벗어납니다.\n벗어나는 타일을 빈 칸으로 옮기고, 자리가 없으면 새 페이지로 이동합니다 (삭제하지 않음). 계속할까요?", "격자 변경", MessageBoxButton.YesNo) != MessageBoxResult.Yes) { Redraw(); return; }
        var id = pg.PageId;
        ProfileDoc.I.Mutate("격자 변경", p =>
        {
            var page = p.Pages.First(x => x.PageId == id);
            page.Grid = new GridSpec { Columns = cols, Rows = rows };
            var moved = page.Tiles.Where(t => t.Row + t.RowSpan > rows || t.Col + t.ColSpan > cols).ToList();
            foreach (var t in moved) page.Tiles.Remove(t);
            Page? overflow = null;
            foreach (var t in moved)
            {
                t.RowSpan = Math.Min(t.RowSpan, rows); t.ColSpan = Math.Min(t.ColSpan, cols);
                var cell = ProfileDoc.FreeCell(page);
                if (cell != null) { t.Row = cell.Value.r; t.Col = cell.Value.c; t.RowSpan = 1; t.ColSpan = 1; page.Tiles.Add(t); continue; }
                overflow ??= new Page { PageId = ProfileDoc.NewId("pg"), Name = page.Name + " (넘침)", Order = page.Order + 1, Grid = new GridSpec { Columns = cols, Rows = rows }, ThemeId = page.ThemeId };
                if (!p.Pages.Contains(overflow)) { foreach (var x in p.Pages.Where(x => x.Order > page.Order)) x.Order++; p.Pages.Add(overflow); }
                var c2 = ProfileDoc.FreeCell(overflow) ?? (0, 0);
                t.Row = c2.r; t.Col = c2.c; t.RowSpan = 1; t.ColSpan = 1; overflow.Tiles.Add(t);
            }
        });
    }
}
