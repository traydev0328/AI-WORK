using System.Diagnostics;
using System.Text.Json.Nodes;
using Microsoft.Win32;
using TrayDeck.Core.Engine;
using TrayDeck.Core.Ipc;
using TrayDeck.Platform.Windows;

namespace TrayDeck.Engine;

/// <summary>
/// TRAY Control Deck Engine: resident in the user's logon session (tray). Keeps running when Studio closes (spec §10.4).
/// </summary>
internal static class Program
{
    public const string MutexName = @"Local\TrayControlDeck.Engine";

    [STAThread]
    private static int Main(string[] args)
    {
        using var mutex = new Mutex(true, MutexName, out bool first);
        if (!first) return 0; // single instance
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var baseDir = AppContext.BaseDirectory;
        var dataRoot = Paths.DataRoot();
        // OS-managed crash restart (WER restarts only if the process ran ≥ 60 s → natural backoff, no restart loops)
        try { Native_RegisterRestart(); } catch { }

        WinPlatform platform;
        EngineHost engine;
        try
        {
            platform = new WinPlatform(Path.Combine(baseDir, "tools"));
            engine = new EngineHost(platform, new EngineOptions { DataRoot = dataRoot, Advertiser = new CompositeAdvertiser() });
            engine.StartAsync().GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            MessageBox.Show("TRAY Control Deck 엔진을 시작하지 못했습니다.\n\n" + ex.Message, "TRAY Control Deck", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        var ipc = new IpcServer(EngineIpc.PipeName(SecurePipe.UserKey()), SecurePipe.Create, (c, d) => engine.Log.Warn("ipc", c, d));
        EngineIpc.Register(ipc, engine);
        RegisterWindowsMethods(ipc, engine, baseDir);
        ipc.Start();

        var ctx = new TrayContext(engine, ipc, baseDir, args.Contains("--background") || args.Contains("--restarted"));
        SystemEvents.PowerModeChanged += (_, e) => engine.Log.Info("power", "POWER_" + e.Mode.ToString().ToUpperInvariant());
        SystemEvents.SessionEnding += (_, _) => ctx.ExitEngine();
        Application.Run(ctx);

        ipc.DisposeAsync().AsTask().Wait(2000);
        engine.DisposeAsync().AsTask().Wait(5000);
        platform.Dispose();
        return 0;
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern int RegisterApplicationRestart(string cmd, int flags);
    private static void Native_RegisterRestart() => RegisterApplicationRestart("--restarted", 8 /*RESTART_NO_REBOOT*/);

    private static void RegisterWindowsMethods(IpcServer ipc, EngineHost engine, string baseDir)
    {
        var engineExe = Path.Combine(baseDir, "TrayControlDeck.Engine.exe");
        ipc.Register("autostart.get", _ => JsonValue.Create(Autostart.IsEnabled()));
        ipc.Register("autostart.set", p => { Autostart.Set(p["enabled"]?.GetValue<bool>() == true, engineExe); return JsonValue.Create(Autostart.IsEnabled()); });
        ipc.Register("engine.shutdown", _ => { TrayContext.Current?.ExitEngine(); return JsonValue.Create(true); });
        ipc.Register("engine.paths", _ => new JsonObject { ["base"] = baseDir, ["data"] = engine.Options.DataRoot, ["logs"] = Path.Combine(engine.Options.DataRoot, "logs"), ["tools"] = Path.Combine(baseDir, "tools") });
        ipc.Register("firewall.check", _ => new JsonObject { ["rule"] = Run("netsh", "advfirewall firewall show rule name=\"TRAY Control Deck\""), ["profiles"] = Run("powershell", "-NoProfile -Command \"Get-NetConnectionProfile | ForEach-Object { $_.Name + ' : ' + $_.NetworkCategory }\"") });
        ipc.Register("helper.status", _ => new JsonObject
        {
            ["installed"] = Run("schtasks", "/Query /TN \"TRAY Control Deck Sensor Helper\"").Contains("TRAY"),
            ["running"] = Process.GetProcessesByName("TrayControlDeck.SensorHelper").Length > 0,
            ["exists"] = File.Exists(Path.Combine(baseDir, "TrayControlDeck.SensorHelper.exe")),
            ["elevatedEngine"] = false
        });
        ipc.Register("helper.install", p =>
        {
            // one-time UAC prompt: register a logon task with highest privileges for the read-only sensor helper
            var helper = Path.Combine(baseDir, "TrayControlDeck.SensorHelper.exe");
            var sid = SecurePipe.UserKey();
            bool remove = p["remove"]?.GetValue<bool>() == true;
            var cmd = remove
                ? "/c schtasks /Delete /TN \"TRAY Control Deck Sensor Helper\" /F & taskkill /IM TrayControlDeck.SensorHelper.exe /F"
                : $"/c schtasks /Create /TN \"TRAY Control Deck Sensor Helper\" /TR \"\\\"{helper}\\\" --owner {sid}\" /SC ONLOGON /RL HIGHEST /F & schtasks /Run /TN \"TRAY Control Deck Sensor Helper\"";
            try { using var pr = Process.Start(new ProcessStartInfo("cmd.exe", cmd) { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden }); pr?.WaitForExit(20000); return JsonValue.Create(pr?.ExitCode == 0); }
            catch (System.ComponentModel.Win32Exception) { return JsonValue.Create(false); } // UAC declined
        });
    }

    private static string Run(string exe, string args)
    {
        try
        {
            using var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true, StandardOutputEncoding = System.Text.Encoding.UTF8 })!;
            var o = p.StandardOutput.ReadToEnd(); p.WaitForExit(10000); return o.Trim();
        }
        catch (Exception ex) { return ex.Message; }
    }
}

internal static class Paths
{
    /// <summary>%LOCALAPPDATA%\TRAY\ControlDeck (or a user-chosen location recorded in location.txt).</summary>
    public static string DataRoot()
    {
        var def = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TRAY", "ControlDeck");
        Directory.CreateDirectory(def);
        var pointer = Path.Combine(def, "location.txt");
        if (File.Exists(pointer))
        {
            var alt = File.ReadAllText(pointer).Trim();
            if (alt.Length > 0 && Directory.Exists(alt)) return alt;
        }
        return def;
    }
}
