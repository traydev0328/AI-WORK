using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Management;
using System.Runtime.InteropServices;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;
using static TrayDeck.Platform.Windows.Native;

namespace TrayDeck.Platform.Windows;

/// <summary>Monitors: DDC/CI (external) and WMI (internal panel) brightness with readback; power-off broadcast; screenshots.</summary>
public sealed class WinDisplay : IDisplayController
{
    private sealed record Mon(IntPtr HMon, string Device, RECT Rect, bool Primary);

    private static List<Mon> Enumerate()
    {
        var list = new List<Mon>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr h, IntPtr _, ref RECT r, IntPtr _) =>
        {
            var mi = new MONITORINFOEX { cbSize = Marshal.SizeOf<MONITORINFOEX>() };
            GetMonitorInfo(h, ref mi);
            list.Add(new Mon(h, mi.szDevice, mi.rcMonitor, (mi.dwFlags & 1) != 0));
            return true;
        }, IntPtr.Zero);
        return list;
    }

    private static T WithPhysical<T>(IntPtr hmon, Func<PHYSICAL_MONITOR[], T> f, T fallback)
    {
        if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, out var n) || n == 0) return fallback;
        var arr = new PHYSICAL_MONITOR[n];
        if (!GetPhysicalMonitorsFromHMONITOR(hmon, n, arr)) return fallback;
        try { return f(arr); } finally { DestroyPhysicalMonitors(n, arr); }
    }

    private static int? DdcBrightness(IntPtr hmon) => WithPhysical<int?>(hmon, arr =>
        GetMonitorBrightness(arr[0].hPhysicalMonitor, out var min, out var cur, out var max) && max > min ? (int)Math.Round((cur - min) * 100.0 / (max - min)) : null, null);

    private static int? WmiBrightness()
    {
        try
        {
            using var s = new ManagementObjectSearcher(@"root\wmi", "SELECT CurrentBrightness FROM WmiMonitorBrightness");
            foreach (ManagementObject o in s.Get()) return Convert.ToInt32(o["CurrentBrightness"]);
        }
        catch { }
        return null;
    }

    public IReadOnlyList<MonitorInfo> Monitors()
    {
        var wmi = WmiBrightness();
        return Enumerate().Select((m, i) =>
        {
            var b = DdcBrightness(m.HMon);
            var name = WithPhysical(m.HMon, a => a[0].szPhysicalMonitorDescription, m.Device);
            if (b is null && wmi is not null && m.Primary) b = wmi; // laptop panel
            return new MonitorInfo(i.ToString(), $"{name} ({m.Device})", m.Primary, m.Rect.Left, m.Rect.Top, m.Rect.Right - m.Rect.Left, m.Rect.Bottom - m.Rect.Top, b is not null, b);
        }).ToList();
    }

    public OpResult SetBrightness(string monitor, int? value, int? delta)
    {
        var mons = Enumerate();
        var targets = monitor == "all" ? mons : mons.Where((_, i) => i.ToString() == monitor).ToList();
        if (targets.Count == 0) return OpResult.Fail(ErrorCodes.TargetNotFound, "모니터를 찾을 수 없습니다");
        int ok = 0; var unsupported = new List<string>();
        foreach (var m in targets)
        {
            bool done = WithPhysical(m.HMon, arr =>
            {
                var h = arr[0].hPhysicalMonitor;
                if (!GetMonitorBrightness(h, out var min, out var cur, out var max) || max <= min) return false;
                int curPct = (int)Math.Round((cur - min) * 100.0 / (max - min));
                int target = Math.Clamp(value ?? curPct + (delta ?? 0), 0, 100);
                return SetMonitorBrightness(h, (uint)(min + target * (max - min) / 100));
            }, false);
            if (!done && m.Primary && WmiBrightness() is { } wb)
                try
                {
                    int target = Math.Clamp(value ?? wb + (delta ?? 0), 0, 100);
                    using var s = new ManagementObjectSearcher(@"root\wmi", "SELECT * FROM WmiMonitorBrightnessMethods");
                    foreach (ManagementObject o in s.Get()) { o.InvokeMethod("WmiSetBrightness", [1u, (byte)target]); done = true; break; }
                }
                catch { }
            if (done) ok++; else unsupported.Add(m.Device);
        }
        if (ok == 0) return OpResult.Unsupported("이 모니터는 DDC/CI 밝기 제어를 지원하지 않거나 모니터 OSD에서 DDC/CI가 꺼져 있습니다");
        return unsupported.Count == 0 ? OpResult.Success : new OpResult(true, null, $"일부 모니터 미지원: {string.Join(", ", unsupported)}");
    }

    /// <summary>All monitors off (SC_MONITORPOWER). Any mouse/key input turns them back on.</summary>
    public OpResult MonitorsOff()
    {
        PostMessage((IntPtr)0xFFFF /*HWND_BROADCAST*/, 0x0112 /*WM_SYSCOMMAND*/, (IntPtr)0xF170 /*SC_MONITORPOWER*/, (IntPtr)2);
        return OpResult.Success;
    }

    public OpResult Screenshot(string folder, out string? path)
    {
        path = null;
        try
        {
            Directory.CreateDirectory(folder);
            var v = System.Windows.Forms.SystemInformation.VirtualScreen;
            using var bmp = new Bitmap(v.Width, v.Height, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(v.Left, v.Top, 0, 0, v.Size);
            path = Path.Combine(folder, $"TRAY_{DateTime.Now:yyyyMMdd_HHmmss}.png");
            bmp.Save(path, ImageFormat.Png);
            return OpResult.Success;
        }
        catch (Exception ex) { return OpResult.Fail(ErrorCodes.ActionFailed, "화면 캡처 실패: " + ex.Message); }
    }
}

/// <summary>App library (spec §11.1): Start Menu shortcuts + Get-StartApps (UWP/AUMID). No full-disk scanning.</summary>
public sealed class WinAppCatalog : IAppCatalogProvider
{
    public IReadOnlyList<AppEntry> Scan()
    {
        var result = new Dictionary<string, AppEntry>(StringComparer.OrdinalIgnoreCase);
        foreach (var root in new[] { Environment.GetFolderPath(Environment.SpecialFolder.CommonStartMenu), Environment.GetFolderPath(Environment.SpecialFolder.StartMenu) })
        {
            if (!Directory.Exists(root)) continue;
            foreach (var lnk in SafeEnum(root, "*.lnk"))
            {
                var name = Path.GetFileNameWithoutExtension(lnk);
                if (name.Contains("uninstall", StringComparison.OrdinalIgnoreCase) || name.Contains("제거")) continue;
                var target = ShellLink.Resolve(lnk);
                if (target is null || !target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) continue;
                var id = "exe:" + target.ToLowerInvariant();
                if (result.ContainsKey(id)) continue;
                result[id] = new AppEntry(id, name, "exe", target, "startmenu", File.Exists(target), IconPng(target));
            }
        }
        foreach (var (name, aumid) in StartApps())
        {
            if (aumid.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || aumid.Contains('\\')) continue; // desktop apps already covered via shortcuts
            if (result.Values.Any(a => a.Name.Equals(name, StringComparison.OrdinalIgnoreCase))) continue;
            result["aumid:" + aumid] = new AppEntry("aumid:" + aumid, name, "aumid", aumid, "startapps", true, null);
        }
        return result.Values.OrderBy(a => a.Name).ToList();
    }

    private static IEnumerable<string> SafeEnum(string root, string pattern)
    {
        var stack = new Stack<string>([root]);
        while (stack.Count > 0)
        {
            var d = stack.Pop();
            string[] files = [], dirs = [];
            try { files = Directory.GetFiles(d, pattern); dirs = Directory.GetDirectories(d); } catch { }
            foreach (var f in files) yield return f;
            foreach (var x in dirs) stack.Push(x);
        }
    }

    private static byte[]? IconPng(string exe)
    {
        try
        {
            using var ico = Icon.ExtractAssociatedIcon(exe);
            if (ico is null) return null;
            using var bmp = ico.ToBitmap();
            using var ms = new MemoryStream();
            bmp.Save(ms, ImageFormat.Png);
            return ms.ToArray();
        }
        catch { return null; }
    }

    private static IEnumerable<(string name, string aumid)> StartApps()
    {
        var list = new List<(string, string)>();
        try
        {
            var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -NonInteractive -Command \"[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ForEach-Object { $_.Name + \\\"`t\\\" + $_.AppID }\"")
            { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true, StandardOutputEncoding = System.Text.Encoding.UTF8 };
            using var p = Process.Start(psi)!;
            var output = p.StandardOutput.ReadToEnd();
            p.WaitForExit(15000);
            foreach (var line in output.Split('\n'))
            {
                var parts = line.TrimEnd('\r').Split('\t');
                if (parts.Length == 2 && parts[1].Length > 0) list.Add((parts[0], parts[1]));
            }
        }
        catch { }
        return list;
    }
}

/// <summary>Resolves .lnk targets via the Shell's IShellLinkW COM object.</summary>
internal static class ShellLink
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")] private class CShellLink;

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    private interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl); void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszName, int cch); void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszDir, int cch); void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszArgs, int cch); void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey); void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd); void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszIconPath, int cch, out int piIcon); void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags); void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
    private interface IPersistFile
    {
        void GetClassID(out Guid pClassID); [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, bool fRemember); void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    public static string? Resolve(string lnk)
    {
        try
        {
            var link = (IShellLinkW)new CShellLink();
            ((IPersistFile)link).Load(lnk, 0);
            var sb = new System.Text.StringBuilder(1024);
            link.GetPath(sb, sb.Capacity, IntPtr.Zero, 0);
            Marshal.FinalReleaseComObject(link);
            var p = Environment.ExpandEnvironmentVariables(sb.ToString());
            return p.Length > 0 ? p : null;
        }
        catch { return null; }
    }
}
