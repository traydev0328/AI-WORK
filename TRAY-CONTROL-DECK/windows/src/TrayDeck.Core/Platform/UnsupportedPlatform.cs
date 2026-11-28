using TrayDeck.Core.Telemetry;

namespace TrayDeck.Core.Platform;

/// <summary>
/// Honest headless platform: every OS operation reports CAPABILITY_UNSUPPORTED. Used by the Linux dev/test host so that
/// protocol/sync/pairing can be exercised without pretending to control an OS. Never shipped in the Windows release.
/// </summary>
public class UnsupportedPlatform : IPlatform, IInputController, IAudioController, IMediaController, IPowerController, IDisplayController,
    IShellController, IProcessMonitor, IAppCatalogProvider, ISessionState, INetworkInfo
{
    private const string Msg = "이 플랫폼(개발용 헤드리스)에서는 지원하지 않습니다";
    public virtual string Name => "headless";
    public virtual string HostName => Environment.MachineName;
    public virtual string OsDescription => System.Runtime.InteropServices.RuntimeInformation.OSDescription;
    public IInputController Input => this;
    public IAudioController Audio => this;
    public IMediaController Media => this;
    public IPowerController Power => this;
    public IDisplayController Display => this;
    public IShellController Shell => this;
    public IProcessMonitor Processes => this;
    public IAppCatalogProvider Apps => this;
    public virtual ISecretProtector Secrets { get; set; } = null!;
    public ISessionState Session => this;
    public INetworkInfo Network => this;
    public virtual IAudioSpectrumSource? Spectrum => null;
    public virtual IReadOnlyList<ISensorProvider> SensorProviders { get; set; } = [];

    public virtual OpResult Hotkey(IReadOnlyList<string> keys) => OpResult.Unsupported(Msg);
    public virtual OpResult KeyDown(string key) => OpResult.Unsupported(Msg);
    public virtual OpResult KeyUp(string key) => OpResult.Unsupported(Msg);
    public virtual OpResult Text(string text) => OpResult.Unsupported(Msg);
    public virtual OpResult MouseMove(int dx, int dy) => OpResult.Unsupported(Msg);
    public virtual OpResult MouseButton(string button, bool down) => OpResult.Unsupported(Msg);
    public virtual OpResult MouseClick(string button, bool doubleClick) => OpResult.Unsupported(Msg);
    public virtual OpResult Scroll(int delta, bool horizontal) => OpResult.Unsupported(Msg);
    public virtual void ReleaseAll() { }
    public virtual (double volume, bool muted)? GetMaster() => null;
    public virtual OpResult SetMaster(double volume01) => OpResult.Unsupported(Msg);
    public virtual OpResult SetMasterMute(bool? mute) => OpResult.Unsupported(Msg);
    public virtual (double volume, bool muted)? GetMic() => null;
    public virtual OpResult SetMicMute(bool? mute) => OpResult.Unsupported(Msg);
    public virtual IReadOnlyList<AudioSessionInfo> Sessions() => [];
    public virtual OpResult SetAppVolume(string process, double volume01) => OpResult.Unsupported(Msg);
    public virtual OpResult SetAppMute(string process, bool? mute) => OpResult.Unsupported(Msg);
    public virtual IReadOnlyList<AudioDeviceInfo> Devices() => [];
    public virtual OpResult OpenDeviceSettings() => OpResult.Unsupported(Msg);
    public virtual Task<MediaSessionState?> GetCurrentAsync() => Task.FromResult<MediaSessionState?>(null);
    public virtual Task<IReadOnlyList<MediaSessionState>> GetSessionsAsync() => Task.FromResult<IReadOnlyList<MediaSessionState>>([]);
    public virtual Task<OpResult> CommandAsync(string command, double? arg = null) => Task.FromResult(OpResult.Unsupported(Msg));
    public virtual OpResult Lock() => OpResult.Unsupported(Msg);
    public virtual OpResult Sleep(bool hibernate) => OpResult.Unsupported(Msg);
    public virtual OpResult Shutdown(bool restart, int countdownSec) => OpResult.Unsupported(Msg);
    public virtual OpResult Abort() => OpResult.Unsupported(Msg);
    public virtual bool CanHibernate => false;
    public virtual bool CanSleep => false;
    public virtual IReadOnlyList<MonitorInfo> Monitors() => [];
    public virtual OpResult SetBrightness(string monitor, int? value, int? delta) => OpResult.Unsupported(Msg);
    public virtual OpResult MonitorsOff() => OpResult.Unsupported(Msg);
    public virtual OpResult Screenshot(string folder, out string? path) { path = null; return OpResult.Unsupported(Msg); }
    public virtual OpResult Launch(LaunchSpec spec, out int? pid) { pid = null; return OpResult.Unsupported(Msg); }
    public virtual OpResult OpenUri(string uri) => OpResult.Unsupported(Msg);
    public virtual OpResult OpenPath(string path) => OpResult.Unsupported(Msg);
    public virtual OpResult Focus(string? processName, string? windowTitle) => OpResult.Unsupported(Msg);
    public virtual OpResult CloseGracefully(string processName) => OpResult.Unsupported(Msg);
    public virtual OpResult Terminate(string processName) => OpResult.Unsupported(Msg);
    public virtual string? ForegroundProcessName() => null;
    public virtual IReadOnlyCollection<string> RunningProcessNames() =>
        System.Diagnostics.Process.GetProcesses().Select(p => { try { return p.ProcessName; } catch { return ""; } }).Where(n => n.Length > 0).ToHashSet(StringComparer.OrdinalIgnoreCase);
    public virtual bool IsRunning(string processName) => RunningProcessNames().Contains(Path.GetFileNameWithoutExtension(processName));
    public virtual IReadOnlyList<ProcInfo> Top(int n) => [];
    public virtual IReadOnlyList<AppEntry> Scan() => [];
    public virtual bool IsLocked => false;
    public event Action<bool>? LockChanged { add { } remove { } }
    public virtual IReadOnlyList<NicInfo> Adapters() => [];
}
