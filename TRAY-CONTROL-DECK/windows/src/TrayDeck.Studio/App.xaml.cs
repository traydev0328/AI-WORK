using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;

namespace TrayDeck.Studio;

public partial class App : Application
{
    private Mutex? _mutex;
    public static EngineClient Engine { get; } = new();
    public static string? StartPage { get; private set; }

    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);

    protected override void OnStartup(StartupEventArgs e)
    {
        _mutex = new Mutex(true, @"Local\TrayControlDeck.Studio", out bool first);
        if (!first)
        {
            // Studio already open → bring it to front instead of a second editor (edit conflict prevention)
            foreach (var p in Process.GetProcessesByName("TrayControlDeck.Studio"))
                if (p.Id != Environment.ProcessId && p.MainWindowHandle != IntPtr.Zero) { ShowWindow(p.MainWindowHandle, 9); SetForegroundWindow(p.MainWindowHandle); }
            Shutdown();
            return;
        }
        StartPage = e.Args.FirstOrDefault(a => a.StartsWith("--page="))?[7..];
        DispatcherUnhandledException += (_, ex) =>
        {
            MessageBox.Show("예기치 않은 오류: " + ex.Exception.Message, "TRAY Control Deck Studio", MessageBoxButton.OK, MessageBoxImage.Error);
            ex.Handled = true;
        };
        base.OnStartup(e);
        // v1.1: HTML Studio on WebView2 (preinstalled on Windows 11). Classic WPF Studio stays as a working fallback
        // when the WebView2 runtime is missing or when started with --classic.
        bool classic = e.Args.Contains("--classic") || !WebStudioWindow.RuntimeAvailable();
        Window w = classic ? new TrayDeck.Studio.MainWindow() : new WebStudioWindow();
        MainWindow = w;
        w.Show();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        // Closing Studio never stops the Engine (spec §10.4)
        Engine.DisposeAsync().AsTask().Wait(1000);
        base.OnExit(e);
    }
}
