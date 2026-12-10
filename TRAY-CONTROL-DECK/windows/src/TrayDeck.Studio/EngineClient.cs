using System.Diagnostics;
using System.IO;
using System.Text.Json.Nodes;
using System.Windows;
using TrayDeck.Core.Engine;
using TrayDeck.Core.Ipc;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;

namespace TrayDeck.Studio;

/// <summary>Studio ↔ Engine IPC (current-user named pipe). Starts the Engine if it is not running and reconnects.</summary>
public sealed class EngineClient : IAsyncDisposable
{
    private IpcClient? _c;
    public bool Connected => _c?.Connected == true;
    public event Action<string, JsonObject>? Event;
    public event Action<bool>? ConnectionChanged;
    private static string PipeName => EngineIpc.PipeName(System.Security.Principal.WindowsIdentity.GetCurrent().User!.Value);

    public async Task<bool> ConnectAsync(bool startIfMissing = true)
    {
        for (int attempt = 0; attempt < 30; attempt++)
        {
            try
            {
                var c = new IpcClient(PipeName);
                await c.ConnectAsync(800);
                c.Event += (t, b) => Application.Current?.Dispatcher.BeginInvoke(() => Event?.Invoke(t, b));
                c.Disconnected += () => Application.Current?.Dispatcher.BeginInvoke(() => { ConnectionChanged?.Invoke(false); _ = Reconnect(); });
                _c = c;
                ConnectionChanged?.Invoke(true);
                return true;
            }
            catch
            {
                if (attempt == 0 && startIfMissing) StartEngine();
                await Task.Delay(500);
            }
        }
        return false;
    }

    private async Task Reconnect() { await Task.Delay(1500); await ConnectAsync(startIfMissing: false); }

    public static void StartEngine()
    {
        var exe = Path.Combine(AppContext.BaseDirectory, "TrayControlDeck.Engine.exe");
        if (File.Exists(exe) && Process.GetProcessesByName("TrayControlDeck.Engine").Length == 0)
            Process.Start(new ProcessStartInfo(exe, "--background") { UseShellExecute = false });
    }

    public async Task<JsonNode?> Call(string method, JsonObject? p = null, int timeoutMs = 30_000)
    {
        if (_c is null || !_c.Connected) throw new InvalidOperationException("엔진에 연결되어 있지 않습니다");
        return await _c.CallAsync(method, p, timeoutMs);
    }

    public async Task<T?> Call<T>(string method, JsonObject? p = null, int timeoutMs = 30_000) => Json.Deserialize<T>(await Call(method, p, timeoutMs));

    /// <summary>Calls and shows a Korean error dialog on failure; returns null on error.</summary>
    public async Task<JsonNode?> Try(string method, JsonObject? p = null, int timeoutMs = 30_000)
    {
        try { return await Call(method, p, timeoutMs); }
        catch (Exception ex) { MessageBox.Show(ex.Message, "TRAY Control Deck Studio", MessageBoxButton.OK, MessageBoxImage.Warning); return null; }
    }

    public async Task<Profile?> Draft() => await Call<Profile>("profile.getDraft");

    public async ValueTask DisposeAsync() { if (_c != null) await _c.DisposeAsync(); }
}
