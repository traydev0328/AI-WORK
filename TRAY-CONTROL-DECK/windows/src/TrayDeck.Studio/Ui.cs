using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace TrayDeck.Studio;

/// <summary>Small builders so code-built views stay consistent with App.xaml styles.</summary>
public static class Ui
{
    public static Style S(string key) => (Style)Application.Current.Resources[key];
    public static Brush B(string key) => (Brush)Application.Current.Resources[key];

    public static TextBlock H1(string t) => new() { Text = t, Style = S("H1") };
    public static TextBlock H2(string t) => new() { Text = t, Style = S("H2") };
    public static TextBlock Dim(string t) => new() { Text = t, Style = S("Dim") };
    public static TextBlock Txt(string t, double size = 13, bool bold = false) => new() { Text = t, FontSize = size, FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal };

    public static Border Card(UIElement child) => new() { Style = S("Card"), Child = child };
    public static Border Card(params UIElement[] children) { var sp = new StackPanel(); foreach (var c in children) sp.Children.Add(c); return Card(sp); }

    public static Button Btn(string text, Action onClick, string? style = null, string? tip = null)
    {
        var b = new Button { Content = text, ToolTip = tip };
        if (style != null) b.Style = S(style);
        b.Click += (_, _) => onClick();
        return b;
    }
    public static Button BtnAsync(string text, Func<Task> onClick, string? style = null, string? tip = null)
    {
        var b = new Button { Content = text, ToolTip = tip };
        if (style != null) b.Style = S(style);
        b.Click += async (_, _) => { b.IsEnabled = false; try { await onClick(); } catch (Exception ex) { MessageBox.Show(ex.Message, "오류"); } finally { b.IsEnabled = true; } };
        return b;
    }

    public static WrapPanel Row(params UIElement[] els) { var w = new WrapPanel { Margin = new Thickness(0, 2, 0, 2) }; foreach (var e in els) w.Children.Add(e); return w; }
    public static StackPanel Stack(params UIElement[] els) { var s = new StackPanel(); foreach (var e in els) s.Children.Add(e); return s; }

    public static Grid Field(string label, UIElement editor, double labelWidth = 120)
    {
        var g = new Grid { Margin = new Thickness(0, 0, 0, 2) };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(labelWidth) });
        g.ColumnDefinitions.Add(new ColumnDefinition());
        var l = new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center, Foreground = B("TextDim"), Margin = new Thickness(0, 0, 8, 6) };
        g.Children.Add(l);
        Grid.SetColumn((FrameworkElement)editor, 1);
        g.Children.Add(editor);
        return g;
    }

    public static TextBox Box(string? value, Action<string> onCommit, bool multiline = false)
    {
        var t = new TextBox { Text = value ?? "", AcceptsReturn = multiline, TextWrapping = multiline ? TextWrapping.Wrap : TextWrapping.NoWrap, MinHeight = multiline ? 80 : 0, VerticalScrollBarVisibility = multiline ? ScrollBarVisibility.Auto : ScrollBarVisibility.Disabled };
        if (multiline) t.FontFamily = new FontFamily("Cascadia Mono, Consolas");
        string start = t.Text;
        t.LostFocus += (_, _) => { if (t.Text != start) { start = t.Text; onCommit(t.Text); } };
        t.KeyDown += (_, e) => { if (!multiline && e.Key == System.Windows.Input.Key.Enter && t.Text != start) { start = t.Text; onCommit(t.Text); } };
        return t;
    }

    public static TextBox Num(double? value, Action<double?> onCommit) =>
        Box(value?.ToString(CultureInfo.InvariantCulture), s => onCommit(double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) && double.IsFinite(d) ? d : null));

    public static ComboBox Combo<T>(IEnumerable<(T value, string label)> items, T current, Action<T> onChange)
    {
        var c = new ComboBox();
        var list = items.ToList();
        foreach (var (_, l) in list) c.Items.Add(l);
        c.SelectedIndex = list.FindIndex(x => Equals(x.value, current));
        c.SelectionChanged += (_, _) => { if (c.SelectedIndex >= 0) onChange(list[c.SelectedIndex].value); };
        return c;
    }

    public static CheckBox Check(string label, bool value, Action<bool> onChange)
    {
        var c = new CheckBox { Content = label, IsChecked = value };
        c.Click += (_, _) => onChange(c.IsChecked == true);
        return c;
    }

    public static ScrollViewer Scroll(UIElement content) => new() { Content = content, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Padding = new Thickness(24, 20, 24, 20) };

    public static Color ParseColor(string? hex, Color fallback)
    {
        try { return hex is null ? fallback : (Color)ColorConverter.ConvertFromString(hex.Length == 9 ? "#" + hex[7..9] + hex[1..7] : hex); } catch { return fallback; }
    }

    /// <summary>Decodes an image file at small size without locking it (thumbnail cache by path).</summary>
    private static readonly Dictionary<string, BitmapSource?> Thumbs = [];
    public static BitmapSource? Thumb(string? path, int px = 96)
    {
        if (path is null || !File.Exists(path)) return null;
        if (Thumbs.TryGetValue(path + px, out var cached)) return cached;
        BitmapSource? bmp = null;
        try
        {
            var bi = new BitmapImage();
            bi.BeginInit(); bi.CacheOption = BitmapCacheOption.OnLoad; bi.DecodePixelWidth = px; bi.UriSource = new Uri(path); bi.EndInit(); bi.Freeze();
            bmp = bi;
        }
        catch { }
        return Thumbs[path + px] = bmp;
    }

    public static string Bytes(double b) => b >= 1 << 30 ? $"{b / (1 << 30):F2} GiB" : b >= 1 << 20 ? $"{b / (1 << 20):F1} MiB" : $"{b / 1024:F0} KiB";
}
