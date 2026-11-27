using TrayDeck.Core.Telemetry;

namespace TrayDeck.Core.Platform;

/// <summary>Result from a platform operation. Never report success without the OS confirming it.</summary>
public sealed record OpResult(bool Ok, string? Code = null, string? Message = null, object? Data = null)
{
    public static readonly OpResult Success = new(true);
    public static OpResult Fail(string code, string? msg = null) => new(false, code, msg);
    public static OpResult Unsupported(string msg) => new(false, Protocol.ErrorCodes.CapabilityUnsupported, msg);
}

public interface IPlatform
{
    string Name { get; }
    string HostName { get; }
    string OsDescription { get; }
    IInputController Input { get; }
    IAudioController Audio { get; }
    IMediaController Media { get; }
    IPowerController Power { get; }
    IDisplayController Display { get; }
    IShellController Shell { get; }
    IProcessMonitor Processes { get; }
    IAppCatalogProvider Apps { get; }
    ISecretProtector Secrets { get; }
    ISessionState Session { get; }
    INetworkInfo Network { get; }
    IAudioSpectrumSource? Spectrum { get; }
    IReadOnlyList<ISensorProvider> SensorProviders { get; }
}

public interface ISecretProtector
{
    byte[] Protect(byte[] data);
    byte[] Unprotect(byte[] data);
}

public interface IInputController
{
    OpResult Hotkey(IReadOnlyList<string> keys);
    OpResult KeyDown(string key);
    OpResult KeyUp(string key);
    OpResult Text(string text);
    OpResult MouseMove(int dx, int dy);
    OpResult MouseButton(string button, bool down);
    OpResult MouseClick(string button, bool doubleClick);
    OpResult Scroll(int delta, bool horizontal);
    /// <summary>Releases every key/button this controller pressed and has not released.</summary>
    void ReleaseAll();
}

public sealed record AudioSessionInfo(string Process, int Pid, string DisplayName, double Volume, bool Muted);
public sealed record AudioDeviceInfo(string Id, string Name, bool IsDefault, string Flow);

public interface IAudioController
{
    (double volume, bool muted)? GetMaster();
    OpResult SetMaster(double volume01);
    OpResult SetMasterMute(bool? mute);
    (double volume, bool muted)? GetMic();
    OpResult SetMicMute(bool? mute);
    IReadOnlyList<AudioSessionInfo> Sessions();
    OpResult SetAppVolume(string process, double volume01);
    OpResult SetAppMute(string process, bool? mute);
    IReadOnlyList<AudioDeviceInfo> Devices();
    OpResult OpenDeviceSettings();
}

public sealed record MediaSessionState(
    string SessionKey, string AppId, string? Title, string? Artist, string? Album, string Status,
    double? PositionSec, double? DurationSec, DateTime? PositionUpdatedUtc, double? Rate,
    bool CanPlay, bool CanPause, bool CanNext, bool CanPrevious, bool CanSeek, byte[]? Thumbnail);

public interface IMediaController
{
    Task<MediaSessionState?> GetCurrentAsync();
    Task<IReadOnlyList<MediaSessionState>> GetSessionsAsync();
    Task<OpResult> CommandAsync(string command, double? arg = null); // play|pause|toggle|stop|next|previous|seekBy|seekTo|rate
}

public interface IPowerController
{
    OpResult Lock();
    OpResult Sleep(bool hibernate);
    OpResult Shutdown(bool restart, int countdownSec);
    OpResult Abort();
    bool CanHibernate { get; }
    bool CanSleep { get; }
}

public sealed record MonitorInfo(string Id, string Name, bool Primary, int X, int Y, int Width, int Height, bool BrightnessSupported, int? Brightness);

public interface IDisplayController
{
    IReadOnlyList<MonitorInfo> Monitors();
    OpResult SetBrightness(string monitor, int? value, int? delta);
    OpResult MonitorsOff();
    OpResult Screenshot(string folder, out string? path);
}

public sealed record LaunchSpec(string Path, IReadOnlyList<string> Args, string? WorkingDir, bool UseShell);

public interface IShellController
{
    OpResult Launch(LaunchSpec spec, out int? pid);
    OpResult OpenUri(string uri);
    OpResult OpenPath(string path);
    OpResult Focus(string? processName, string? windowTitle);
    OpResult CloseGracefully(string processName);
    OpResult Terminate(string processName);
    string? ForegroundProcessName();
}

public sealed record ProcInfo(int Pid, string Name, double CpuPercent, long WorkingSet, long PrivateBytes, int Threads, int Handles, DateTime? StartUtc);

public interface IProcessMonitor
{
    IReadOnlyCollection<string> RunningProcessNames();
    bool IsRunning(string processName);
    IReadOnlyList<ProcInfo> Top(int n);
}

public sealed record AppEntry(string AppId, string Name, string LaunchType, string LaunchTarget, string Source, bool Installed, byte[]? IconPng);

public interface IAppCatalogProvider
{
    IReadOnlyList<AppEntry> Scan();
}

public interface ISessionState
{
    bool IsLocked { get; }
    event Action<bool>? LockChanged;
}

public sealed record NicInfo(string Id, string Name, string Mac, string Type, string? IPv4, string? Mask, string? Broadcast, bool Up, bool IsPrivate);

public interface INetworkInfo
{
    IReadOnlyList<NicInfo> Adapters();
}

public interface IAudioSpectrumSource
{
    /// <summary>Starts WASAPI loopback analysis (user opt-in). Callback receives band levels 0..1, or null when silent.</summary>
    bool Start(int bands, Action<float[]?> onFrame);
    void Stop();
    bool Running { get; }
}
