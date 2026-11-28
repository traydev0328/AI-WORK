using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;
using QRCoder;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;

namespace TrayDeck.Studio;

/// <summary>
/// HTML Studio (v1.1): the editor UI is local HTML/CSS/JS rendered by WebView2. All real work still goes through the
/// Engine IPC (current-user named pipe) — the page only calls <see cref="WebStudioWindow.Handle"/> via postMessage.
/// The page can load nothing from the network: only the bundled ui folder (virtual host) and content-addressed assets
/// (hash-validated, read-only) are served, navigation elsewhere is cancelled and new windows are blocked.
/// </summary>
public sealed class WebStudioWindow : Window
{
    public const string UiHost = "studio.traydeck.local", AssetHost = "asset.traydeck.local";
    private readonly WebView2 _web = new() { DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 7, 10, 18) };
    private string _dataRoot = "";
    private bool _allowClose;

    public static bool RuntimeAvailable()
    {
        try { return !string.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString()); }
        catch { return false; }
    }

    public WebStudioWindow()
    {
        Title = "TRAY Control Deck Studio";
        Width = 1520; Height = 940; MinWidth = 1120; MinHeight = 700;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Color.FromRgb(7, 10, 18));
        try { Icon = new System.Windows.Media.Imaging.BitmapImage(new Uri("pack://application:,,,/traydeck-256.png")); } catch { }
        Content = _web;
        SourceInitialized += (_, _) => DarkTitleBar();
        Loaded += async (_, _) => await Init();
        Closing += async (_, e) =>
        {
            if (_allowClose || _web.CoreWebView2 is null) return;
            // let the page flush a pending draft save first (debounced autosave)
            e.Cancel = true;
            try { await _web.CoreWebView2.ExecuteScriptAsync("window.studioBeforeClose && window.studioBeforeClose()"); await Task.Delay(50); } catch { }
            for (int i = 0; i < 40 && !_flushDone; i++) await Task.Delay(50);
            _allowClose = true; Close();
        };
        App.Engine.ConnectionChanged += ok => Emit("engine.state", new JsonObject { ["connected"] = ok });
        App.Engine.Event += (t, b) => Emit("engine.event", new JsonObject { ["type"] = t, ["body"] = b.DeepClone() });
    }

    private bool _flushDone;

    private async Task Init()
    {
        var udf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TRAY Control Deck", "Studio", "WebView2");
        Directory.CreateDirectory(udf);
        var env = await CoreWebView2Environment.CreateAsync(null, udf, new CoreWebView2EnvironmentOptions("--disable-features=msSmartScreenProtection --autoplay-policy=no-user-gesture-required"));
        await _web.EnsureCoreWebView2Async(env);
        var core = _web.CoreWebView2;
        var s = core.Settings;
#if DEBUG
        s.AreDevToolsEnabled = true;
#else
        s.AreDevToolsEnabled = false;
#endif
        s.AreDefaultContextMenusEnabled = false;
        s.IsStatusBarEnabled = false;
        s.IsZoomControlEnabled = false;
        s.IsPasswordAutosaveEnabled = false;
        s.IsGeneralAutofillEnabled = false;
        s.AreBrowserAcceleratorKeysEnabled = false; // no Ctrl+P/F5/Ctrl+F reload/search surprises
        s.IsWebMessageEnabled = true;
        var ui = Path.Combine(AppContext.BaseDirectory, "ui");
        core.SetVirtualHostNameToFolderMapping(UiHost, ui, CoreWebView2HostResourceAccessKind.DenyCors);
        core.AddWebResourceRequestedFilter($"https://{AssetHost}/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += ServeAsset;
        core.NavigationStarting += (_, e) => { if (!e.Uri.StartsWith($"https://{UiHost}/", StringComparison.OrdinalIgnoreCase)) e.Cancel = true; };
        core.NewWindowRequested += (_, e) => { e.Handled = true; };
        core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        core.DownloadStarting += (_, e) => e.Cancel = true;
        core.WebMessageReceived += async (_, e) => await OnMessage(e.WebMessageAsJson);
        core.ProcessFailed += (_, e) => { if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive) core.Reload(); };
        core.Navigate($"https://{UiHost}/index.html");
    }

    // ───────────────────────── messaging ─────────────────────────
    private void Emit(string ev, JsonObject body)
    {
        if (_web.CoreWebView2 is null) return;
        try { _web.CoreWebView2.PostWebMessageAsJson(new JsonObject { ["event"] = ev, ["body"] = body }.ToJsonString()); } catch { }
    }

    private async Task OnMessage(string json)
    {
        JsonObject? m;
        try { m = JsonNode.Parse(json) as JsonObject; } catch { return; }
        if (m is null) return;
        var id = m["id"]?.GetValue<long>() ?? 0;
        var op = m["op"]?.ToString() ?? "";
        var args = m["args"] as JsonObject ?? new JsonObject();
        JsonObject reply;
        try { reply = new JsonObject { ["id"] = id, ["ok"] = true, ["result"] = await Handle(op, args) }; }
        catch (Exception ex) { reply = new JsonObject { ["id"] = id, ["ok"] = false, ["error"] = ex.Message }; }
        try { _web.CoreWebView2?.PostWebMessageAsJson(reply.ToJsonString()); } catch { }
    }

    /// <summary>Host operations available to the page. Engine methods are passed through unchanged (same IPC as classic Studio).</summary>
    private async Task<JsonNode?> Handle(string op, JsonObject a)
    {
        switch (op)
        {
            case "init":
                return new JsonObject
                {
                    ["studioVersion"] = typeof(App).Assembly.GetName().Version?.ToString(3) ?? "1.1.0", ["protocol"] = ProtocolInfo.Version, ["defaultPort"] = ProtocolInfo.DefaultPort,
                    ["startPage"] = App.StartPage, ["connected"] = App.Engine.Connected,
                    ["catalog"] = new JsonObject
                    {
                        ["actions"] = JsonSerializer.SerializeToNode(ActionCatalog.All, Json.Options), ["themes"] = JsonSerializer.SerializeToNode(BuiltinThemes.All(), Json.Options),
                        ["themeIds"] = JsonSerializer.SerializeToNode(BuiltinThemes.Ids), ["tileKinds"] = JsonSerializer.SerializeToNode(TileKinds.All), ["controls"] = JsonSerializer.SerializeToNode(TileKinds.Controls),
                    },
                };
            case "engine.connect":
                var ok = App.Engine.Connected || await App.Engine.ConnectAsync();
                if (ok) _dataRoot = (await App.Engine.Call("status.get"))?["dataRoot"]?.ToString() ?? _dataRoot;
                return ok;
            case "engine":
            {
                var method = a["method"]?.ToString() ?? throw new ArgumentException("method");
                var timeout = a["timeoutMs"]?.GetValue<int>() ?? 30_000;
                var r = await App.Engine.Call(method, a["params"]?.DeepClone() as JsonObject, timeout);
                if (method == "status.get" && r?["dataRoot"]?.ToString() is { Length: > 0 } dr) _dataRoot = dr;
                return r?.DeepClone();
            }
            case "profile.validate":
            {
                var p = JsonSerializer.Deserialize<Profile>(a["profile"]!.ToJsonString(), Json.Options)!;
                return JsonSerializer.SerializeToNode(ProfileValidator.Validate(p), Json.Options);
            }
            case "qr":
            {
                using var gen = new QRCodeGenerator();
                using var data = gen.CreateQrCode(a["text"]!.ToString(), QRCodeGenerator.ECCLevel.M);
                var png = new PngByteQRCode(data).GetGraphic(12, [10, 14, 26], [255, 255, 255], true);
                return "data:image/png;base64," + Convert.ToBase64String(png);
            }
            case "dialog.open":
            {
                if (a["folder"]?.GetValue<bool>() == true)
                {
                    var fd = new OpenFolderDialog { Title = a["title"]?.ToString() ?? "폴더 선택" };
                    return fd.ShowDialog(this) == true ? new JsonArray(fd.FolderName) : new JsonArray();
                }
                var d = new OpenFileDialog { Multiselect = a["multi"]?.GetValue<bool>() == true, Filter = a["filter"]?.ToString() ?? "모든 파일|*.*", Title = a["title"]?.ToString() ?? "파일 선택", FileName = a["fileName"]?.ToString() ?? "" };
                return d.ShowDialog(this) == true ? new JsonArray(d.FileNames.Select(f => (JsonNode)f).ToArray()) : new JsonArray();
            }
            case "dialog.save":
            {
                var d = new SaveFileDialog { FileName = Safe(a["fileName"]?.ToString() ?? "export"), Filter = a["filter"]?.ToString() ?? "모든 파일|*.*" };
                return d.ShowDialog(this) == true ? d.FileName : null;
            }
            case "diag.export": return await ExportDiagnostics(a["path"]!.ToString(), a["mask"]?.GetValue<bool>() != false);
            case "shell.reveal":
            {
                // only folders the engine reported (data root and below); never arbitrary commands
                var path = a["path"]?.ToString() ?? "";
                if (_dataRoot.Length > 0 && Path.GetFullPath(path).StartsWith(Path.GetFullPath(_dataRoot), StringComparison.OrdinalIgnoreCase) && Directory.Exists(path))
                    Process.Start(new ProcessStartInfo("explorer.exe", $"\"{path}\"") { UseShellExecute = false });
                return null;
            }
            case "flush.done": _flushDone = true; return null;
            case "window.flash": Activate(); return null;
            default: throw new InvalidOperationException("알 수 없는 요청: " + op);
        }
    }

    private static string Safe(string name) => string.Concat(name.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c));

    private async Task<string> ExportDiagnostics(string path, bool mask)
    {
        var paths = await App.Engine.Call("engine.paths");
        var logs = paths?["logs"]?.ToString();
        var status = (await App.Engine.Call("status.get"))?.ToJsonString(Json.Indented) ?? "";
        var health = (await App.Engine.Call("sensors.health"))?.ToJsonString(Json.Indented) ?? "";
        string Mask(string s) => !mask ? s : Regex.Replace(Regex.Replace(s, @"\b(\d{1,3}\.){3}\d{1,3}\b", "x.x.x.x"), @"C:\\{1,2}Users\\{1,2}[^\\""]+", @"C:\Users\***");
        if (File.Exists(path)) File.Delete(path);
        using var zip = ZipFile.Open(path, ZipArchiveMode.Create);
        void Add(string name, string text) { using var w = new StreamWriter(zip.CreateEntry(name).Open()); w.Write(Mask(text)); }
        Add("status.json", status); Add("sensors-health.json", health);
        if (logs != null && Directory.Exists(logs))
            foreach (var f in Directory.GetFiles(logs, "*.log"))
            {
                using var fs = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                using var r = new StreamReader(fs);
                Add("logs/" + Path.GetFileName(f), r.ReadToEnd());
            }
        return path;
    }

    // ───────────────────────── assets (read-only, hash-addressed) ─────────────────────────
    private static readonly Regex HashRx = new("^[0-9a-f]{64}$", RegexOptions.Compiled);

    private void ServeAsset(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var env = _web.CoreWebView2.Environment;
        try
        {
            var uri = new Uri(e.Request.Uri);
            var hash = uri.AbsolutePath.Trim('/').ToLowerInvariant();
            if (!HashRx.IsMatch(hash) || _dataRoot.Length == 0) { e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", ""); return; }
            var file = Path.Combine(_dataRoot, "assets", "sha256", hash[..2], hash);
            if (!File.Exists(file)) { e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", ""); return; }
            var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
            var mime = Sniff(fs);
            long len = fs.Length;
            var range = e.Request.Headers.Contains("Range") ? e.Request.Headers.GetHeader("Range") : null;
            var m = range is null ? null : Regex.Match(range, @"bytes=(\d*)-(\d*)");
            if (m is { Success: true } && len > 0)
            {
                long start = m.Groups[1].Value.Length > 0 ? long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) : Math.Max(0, len - long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
                long end = m.Groups[1].Value.Length > 0 && m.Groups[2].Value.Length > 0 ? long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture) : len - 1;
                end = Math.Min(end, Math.Min(len - 1, start + 4 * 1024 * 1024 - 1));
                if (start >= len || start > end) { fs.Dispose(); e.Response = env.CreateWebResourceResponse(null, 416, "Range Not Satisfiable", $"Content-Range: bytes */{len}"); return; }
                var buf = new byte[end - start + 1];
                fs.Seek(start, SeekOrigin.Begin); fs.ReadExactly(buf); fs.Dispose();
                e.Response = env.CreateWebResourceResponse(new MemoryStream(buf), 206, "Partial Content",
                    $"Content-Type: {mime}\nContent-Length: {buf.Length}\nContent-Range: bytes {start}-{end}/{len}\nAccept-Ranges: bytes\nCache-Control: max-age=31536000, immutable\nX-Content-Type-Options: nosniff");
                return;
            }
            e.Response = env.CreateWebResourceResponse(fs, 200, "OK", $"Content-Type: {mime}\nContent-Length: {len}\nAccept-Ranges: bytes\nCache-Control: max-age=31536000, immutable\nX-Content-Type-Options: nosniff");
        }
        catch { e.Response = env.CreateWebResourceResponse(null, 500, "Error", ""); }
    }

    private static string Sniff(FileStream fs)
    {
        var h = new byte[32];
        int n = fs.Read(h, 0, h.Length);
        fs.Seek(0, SeekOrigin.Begin);
        bool At(int o, params byte[] b) => n >= o + b.Length && b.Select((x, i) => h[o + i] == x).All(v => v);
        if (At(0, 0x89, 0x50, 0x4E, 0x47)) return "image/png";
        if (At(0, 0xFF, 0xD8, 0xFF)) return "image/jpeg";
        if (At(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
        if (At(0, 0x52, 0x49, 0x46, 0x46) && At(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
        if (At(0, 0x52, 0x49, 0x46, 0x46) && At(8, 0x57, 0x41, 0x56, 0x45)) return "audio/wav";
        if (At(4, 0x66, 0x74, 0x79, 0x70)) return At(8, 0x71, 0x74) ? "video/quicktime" : At(8, 0x4D, 0x34, 0x41) ? "audio/mp4" : "video/mp4";
        if (At(0, 0x1A, 0x45, 0xDF, 0xA3)) return "video/webm";
        if (At(0, 0x49, 0x44, 0x33) || At(0, 0xFF, 0xFB)) return "audio/mpeg";
        if (At(0, 0x66, 0x4C, 0x61, 0x43)) return "audio/flac";
        if (At(0, 0x4F, 0x67, 0x67, 0x53)) return "audio/ogg";
        var text = System.Text.Encoding.UTF8.GetString(h, 0, n).TrimStart('\uFEFF', ' ', '\r', '\n', '\t');
        if (text.StartsWith("<svg") || text.StartsWith("<?xml")) return "image/svg+xml";
        return "application/octet-stream";
    }

    // ───────────────────────── window chrome ─────────────────────────
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

    private void DarkTitleBar()
    {
        try
        {
            var h = new WindowInteropHelper(this).Handle;
            int on = 1; DwmSetWindowAttribute(h, 20, ref on, 4);              // DWMWA_USE_IMMERSIVE_DARK_MODE
            int caption = 0x00120A07; DwmSetWindowAttribute(h, 35, ref caption, 4); // DWMWA_CAPTION_COLOR (COLORREF 0x00BBGGRR) — Win11 only, ignored elsewhere
        }
        catch { }
    }

    /// <summary>Called by the tray "open page" path when Studio is already running.</summary>
    public void Navigate(string page) => Emit("navigate", new JsonObject { ["page"] = page });
}
