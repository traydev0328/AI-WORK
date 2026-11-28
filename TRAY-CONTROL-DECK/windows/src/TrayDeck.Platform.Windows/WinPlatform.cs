using System.ComponentModel;
using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Telemetry;
using TrayDeck.Platform.Windows.Sensors;

namespace TrayDeck.Platform.Windows;

/// <summary>Real Windows 10/11 implementation. Runs in the interactive user session (never Session 0) so input/audio work.</summary>
public sealed class WinPlatform : IPlatform, IShellController, IProcessMonitor, IPowerController, ISessionState, INetworkInfo, IDisposable
{
    public string Name => "windows";
    public string HostName => Environment.MachineName;
    public string OsDescription => $"{RuntimeInformation.OSDescription} ({RuntimeInformation.OSArchitecture})";
    public IInputController Input { get; } = new WinInput();
    public IAudioController Audio { get; } = new WinAudio();
    public IMediaController Media { get; } = new WinMedia();
    public IPowerController Power => this;
    public IDisplayController Display { get; } = new WinDisplay();
    public IShellController Shell => this;
    public IProcessMonitor Processes => this;
    public IAppCatalogProvider Apps { get; } = new WinAppCatalog();
    public ISecretProtector Secrets { get; } = new DpapiProtector();
    public ISessionState Session => this;
    public INetworkInfo Network => this;
    public IAudioSpectrumSource? Spectrum { get; } = new WasapiSpectrum();
    public IReadOnlyList<ISensorProvider> SensorProviders { get; }
    private readonly ProcessTracker _procs = new();

    public WinPlatform(string toolsDir)
    {
        SystemEvents.SessionSwitch += OnSessionSwitch;
        SensorProviders =
        [
            new PdhSensorProvider(),
            new NetworkSensorProvider(),
            new NvmlSensorProvider(),
            new LhmSensorProvider(),
            new ProcessSensorProvider(_procs),
            new PresentMonSensorProvider(toolsDir, () => ForegroundPid()),
        ];
    }

    // ── session lock (spec §10.4: block input while locked) ──
    private volatile bool _locked;
    public bool IsLocked => _locked || IsInputDesktopSecure();
    public event Action<bool>? LockChanged;
    private void OnSessionSwitch(object? s, SessionSwitchEventArgs e)
    {
        if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.ConsoleDisconnect or SessionSwitchReason.RemoteDisconnect) { _locked = true; LockChanged?.Invoke(true); }
        else if (e.Reason is SessionSwitchReason.SessionUnlock or SessionSwitchReason.ConsoleConnect) { _locked = false; LockChanged?.Invoke(false); }
    }
    /// <summary>When UAC/secure desktop or lock screen is active the input desktop is not "Default".</summary>
    private static bool IsInputDesktopSecure()
    {
        var h = Native.OpenInputDesktop(0, false, 0x0001 /*DESKTOP_READOBJECTS*/);
        if (h == IntPtr.Zero) return true; // cannot open → secure desktop (Winlogon/UAC)
        try
        {
            var buf = new char[256];
            if (!Native.GetUserObjectInformation(h, 2 /*UOI_NAME*/, buf, buf.Length * 2, out _)) return false;
            var name = new string(buf).TrimEnd('\0');
            return !name.Equals("Default", StringComparison.OrdinalIgnoreCase);
        }
        finally { Native.CloseDesktop(h); }
    }

    // ── shell ──
    public OpResult Launch(LaunchSpec spec, out int? pid)
    {
        pid = null;
        try
        {
            bool rooted = Path.IsPathRooted(spec.Path);
            if (rooted && !File.Exists(spec.Path)) return OpResult.Fail(ErrorCodes.TargetNotFound, "실행 파일이 없습니다: " + Path.GetFileName(spec.Path));
            var psi = new ProcessStartInfo(spec.Path) { UseShellExecute = spec.UseShell || !rooted || !spec.Path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) };
            if (psi.UseShellExecute) psi.Arguments = string.Join(' ', spec.Args.Select(QuoteArg));
            else foreach (var a in spec.Args) psi.ArgumentList.Add(a);
            if (spec.WorkingDir is { Length: > 0 } wd) psi.WorkingDirectory = wd;
            using var p = Process.Start(psi);
            pid = p?.Id;
            return OpResult.Success;
        }
        catch (Win32Exception ex) when (ex.NativeErrorCode is 2 or 3) { return OpResult.Fail(ErrorCodes.TargetNotFound, "프로그램을 찾을 수 없습니다 (설치 여부 확인): " + spec.Path); }
        catch (Win32Exception ex) when (ex.NativeErrorCode == 1223) { return OpResult.Fail(ErrorCodes.UserCancelled, "UAC 확인이 취소되었습니다"); }
        catch (Win32Exception ex) when (ex.NativeErrorCode == 740) { return OpResult.Fail(ErrorCodes.PermissionRequired, "관리자 권한이 필요한 프로그램입니다 (UAC는 우회하지 않습니다)"); }
        catch (Exception ex) { return OpResult.Fail(ErrorCodes.ActionFailed, ex.Message); }
    }

    /// <summary>Windows command-line quoting (CommandLineToArgvW rules) for ShellExecute arguments.</summary>
    public static string QuoteArg(string a)
    {
        if (a.Length > 0 && a.IndexOfAny([' ', '\t', '"']) < 0) return a;
        var sb = new System.Text.StringBuilder("\"");
        int bs = 0;
        foreach (var c in a)
        {
            if (c == '\\') { bs++; continue; }
            if (c == '"') { sb.Append('\\', bs * 2 + 1).Append('"'); bs = 0; continue; }
            sb.Append('\\', bs).Append(c); bs = 0;
        }
        sb.Append('\\', bs * 2).Append('"');
        return sb.ToString();
    }

    public OpResult OpenUri(string uri)
    {
        try { using var _ = Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); return OpResult.Success; }
        catch (Win32Exception ex) when (ex.NativeErrorCode == 1155) { return OpResult.Fail(ErrorCodes.TargetNotFound, "이 주소를 열 수 있는 앱이 설치되어 있지 않습니다"); }
        catch (Exception ex) { return OpResult.Fail(ErrorCodes.ActionFailed, ex.Message); }
    }

    public OpResult OpenPath(string path) => OpenUri(path);

    public OpResult Focus(string? processName, string? windowTitle)
    {
        var hwnd = FindWindow(processName, windowTitle);
        if (hwnd == IntPtr.Zero) return OpResult.Fail(ErrorCodes.TargetNotFound, "대상 창을 찾을 수 없습니다");
        if (Native.IsIconic(hwnd)) Native.ShowWindow(hwnd, 9 /*SW_RESTORE*/);
        // No focus-stealing hacks: Windows may refuse (foreground lock) and we report that honestly.
        return Native.SetForegroundWindow(hwnd) && Native.GetForegroundWindow() == hwnd ? OpResult.Success : OpResult.Fail(ErrorCodes.FocusRejected);
    }

    private static IntPtr FindWindow(string? processName, string? title)
    {
        foreach (var p in Process.GetProcesses())
        {
            try
            {
                if (p.MainWindowHandle == IntPtr.Zero) continue;
                if (processName != null && !p.ProcessName.Equals(Path.GetFileNameWithoutExtension(processName), StringComparison.OrdinalIgnoreCase)) continue;
                if (title != null && !p.MainWindowTitle.Contains(title, StringComparison.OrdinalIgnoreCase)) continue;
                return p.MainWindowHandle;
            }
            catch { }
            finally { p.Dispose(); }
        }
        return IntPtr.Zero;
    }

    public OpResult CloseGracefully(string processName)
    {
        var ps = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(processName));
        if (ps.Length == 0) return OpResult.Fail(ErrorCodes.TargetNotFound, "실행 중이 아닙니다");
        int sent = 0;
        foreach (var p in ps) { try { if (p.CloseMainWindow()) sent++; } catch { } finally { p.Dispose(); } }
        return sent > 0 ? OpResult.Success : OpResult.Fail(ErrorCodes.TargetNotFound, "닫을 창이 없습니다");
    }

    public OpResult Terminate(string processName)
    {
        var ps = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(processName));
        if (ps.Length == 0) return OpResult.Fail(ErrorCodes.TargetNotFound, "실행 중이 아닙니다");
        int killed = 0; string? err = null;
        foreach (var p in ps)
        {
            try { if (p.SessionId != Process.GetCurrentProcess().SessionId) continue; p.Kill(true); p.WaitForExit(3000); killed++; }
            catch (Exception ex) { err = ex.Message; }
            finally { p.Dispose(); }
        }
        return killed > 0 ? OpResult.Success : OpResult.Fail(ErrorCodes.PermissionRequired, err ?? "종료 권한이 없습니다");
    }

    public string? ForegroundProcessName()
    {
        var pid = ForegroundPid();
        if (pid is null) return null;
        try { using var p = Process.GetProcessById(pid.Value); return p.ProcessName; } catch { return null; }
    }

    public static int? ForegroundPid()
    {
        var h = Native.GetForegroundWindow();
        if (h == IntPtr.Zero) return null;
        Native.GetWindowThreadProcessId(h, out var pid);
        return pid == 0 ? null : (int)pid;
    }

    // ── processes ──
    public IReadOnlyCollection<string> RunningProcessNames()
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in Process.GetProcesses()) { try { set.Add(p.ProcessName); } catch { } finally { p.Dispose(); } }
        return set;
    }
    public bool IsRunning(string processName) { var ps = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(processName)); foreach (var p in ps) p.Dispose(); return ps.Length > 0; }
    public IReadOnlyList<ProcInfo> Top(int n) => _procs.Top(n);

    // ── power (spec §17.1) ──
    public OpResult Lock() => Native.LockWorkStation() ? OpResult.Success : OpResult.Fail(ErrorCodes.ActionFailed, "잠금 실패 Win32=" + Marshal.GetLastWin32Error());
    public bool CanSleep { get { var c = PowerCaps(); return c.SystemS3 || c.AoAc; } }
    public bool CanHibernate { get { var c = PowerCaps(); return c.SystemS4 && c.HiberFilePresent; } }
    private static Native.SYSTEM_POWER_CAPABILITIES PowerCaps() { Native.GetPwrCapabilities(out var c); return c; }
    public OpResult Sleep(bool hibernate)
    {
        // run on a delay so the result can be sent to the tablet before the system suspends
        _ = Task.Run(async () => { await Task.Delay(1200); Native.SetSuspendState(hibernate, false, false); });
        return OpResult.Success;
    }
    public OpResult Shutdown(bool restart, int countdownSec) =>
        RunShutdownExe($"{(restart ? "/r" : "/s")} /t {countdownSec} /c \"TRAY Control Deck: {(restart ? "재부팅" : "종료")} 요청 ({countdownSec}초)\" /d p:0:0");
    public OpResult Abort() => RunShutdownExe("/a");
    private static OpResult RunShutdownExe(string args)
    {
        try
        {
            var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "shutdown.exe"), args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true };
            using var p = Process.Start(psi)!;
            var err = p.StandardError.ReadToEnd();
            p.WaitForExit(5000);
            return p.ExitCode switch
            {
                0 => OpResult.Success,
                1116 => OpResult.Fail(ErrorCodes.TargetNotFound, "취소할 예약 종료가 없습니다"),
                1190 => OpResult.Fail(ErrorCodes.ActionFailed, "이미 종료가 예약되어 있습니다 ('종료 취소' 후 다시 시도)"),
                _ => OpResult.Fail(ErrorCodes.ActionFailed, $"shutdown.exe 오류 {p.ExitCode}: {err.Trim()}")
            };
        }
        catch (Exception ex) { return OpResult.Fail(ErrorCodes.ActionFailed, ex.Message); }
    }

    // ── network ──
    public IReadOnlyList<NicInfo> Adapters()
    {
        var list = new List<NicInfo>();
        foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (ni.NetworkInterfaceType is NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel) continue;
            var mac = ni.GetPhysicalAddress().GetAddressBytes();
            if (mac.Length != 6) continue;
            string? ip = null, mask = null, bcast = null;
            try
            {
                var ua = ni.GetIPProperties().UnicastAddresses.FirstOrDefault(u => u.Address.AddressFamily == AddressFamily.InterNetwork);
                if (ua != null)
                {
                    ip = ua.Address.ToString(); mask = ua.IPv4Mask.ToString();
                    var a = ua.Address.GetAddressBytes(); var m = ua.IPv4Mask.GetAddressBytes();
                    bcast = string.Join('.', a.Select((b, i) => (byte)(b | ~m[i])));
                }
            }
            catch { }
            var type = ni.NetworkInterfaceType switch { NetworkInterfaceType.Ethernet or NetworkInterfaceType.GigabitEthernet => "Ethernet", NetworkInterfaceType.Wireless80211 => "Wi-Fi", var t => t.ToString() };
            var desc = ni.Description.ToLowerInvariant();
            if (desc.Contains("virtual") || desc.Contains("hyper-v") || desc.Contains("vmware") || desc.Contains("wan miniport")) type = "Virtual";
            list.Add(new NicInfo(ni.Id, $"{ni.Name} ({ni.Description})", string.Join(':', mac.Select(b => b.ToString("X2"))), type, ip, mask, bcast, ni.OperationalStatus == OperationalStatus.Up, ip != null && Core.Network.NetUtil.IsPrivateOrLocal(System.Net.IPAddress.Parse(ip))));
        }
        return list;
    }

    public void Dispose()
    {
        SystemEvents.SessionSwitch -= OnSessionSwitch;
        Spectrum?.Stop();
        (Media as IDisposable)?.Dispose();
    }
}

/// <summary>DPAPI CurrentUser scope + app entropy: only this Windows user can decrypt.</summary>
public sealed class DpapiProtector : ISecretProtector
{
    private static readonly byte[] Entropy = "TRAY.ControlDeck.v1"u8.ToArray();
    public byte[] Protect(byte[] data) => ProtectedData.Protect(data, Entropy, DataProtectionScope.CurrentUser);
    public byte[] Unprotect(byte[] data) => ProtectedData.Unprotect(data, Entropy, DataProtectionScope.CurrentUser);
}

public static class Autostart
{
    private const string Key = @"Software\Microsoft\Windows\CurrentVersion\Run", Name = "TRAY Control Deck";
    public static bool IsEnabled() { using var k = Registry.CurrentUser.OpenSubKey(Key); return k?.GetValue(Name) is string s && s.Length > 0; }
    public static void Set(bool enabled, string exePath)
    {
        using var k = Registry.CurrentUser.CreateSubKey(Key);
        if (enabled) k.SetValue(Name, $"\"{exePath}\" --background"); else k.DeleteValue(Name, false);
    }
}

/// <summary>Named pipe limited to the current user's SID (spec §04.1 ACL-protected local IPC).</summary>
public static class SecurePipe
{
    public static System.IO.Pipes.NamedPipeServerStream Create(string name)
    {
        var sec = new System.IO.Pipes.PipeSecurity();
        var me = System.Security.Principal.WindowsIdentity.GetCurrent().User!;
        sec.AddAccessRule(new System.IO.Pipes.PipeAccessRule(me, System.IO.Pipes.PipeAccessRights.FullControl, System.Security.AccessControl.AccessControlType.Allow));
        return System.IO.Pipes.NamedPipeServerStreamAcl.Create(name, System.IO.Pipes.PipeDirection.InOut, 8, System.IO.Pipes.PipeTransmissionMode.Byte,
            System.IO.Pipes.PipeOptions.Asynchronous, 65536, 65536, sec);
    }
    public static string UserKey() => System.Security.Principal.WindowsIdentity.GetCurrent().User!.Value;
}
