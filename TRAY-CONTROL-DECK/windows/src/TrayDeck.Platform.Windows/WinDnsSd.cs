using System.Runtime.InteropServices;
using TrayDeck.Core.Network;

namespace TrayDeck.Platform.Windows;

/// <summary>
/// Registers _traydeck._tcp with the Windows built-in mDNS responder (DnsServiceRegister, Windows 10 1903+), which already owns UDP 5353.
/// TXT carries only version, hostId and feature flags.
/// </summary>
public sealed class WinDnsSdAdvertiser : IServiceAdvertiser
{
    public string Name => "windows-dnssd";
    public string? LastError { get; private set; }
    private IntPtr _instance;
    private DNS_SERVICE_REGISTER_REQUEST _req;
    private IntPtr _reqPtr;
    private readonly RegisterComplete _cb;
    private bool _registered;

    public WinDnsSdAdvertiser() { _cb = (status, ctx, inst) => { if (status != 0) LastError = "register status " + status; if (inst != IntPtr.Zero) DnsServiceFreeInstance(inst); }; }

    [UnmanagedFunctionPointer(CallingConvention.Winapi)] private delegate void RegisterComplete(uint status, IntPtr ctx, IntPtr instance);

    [StructLayout(LayoutKind.Sequential)]
    private struct DNS_SERVICE_REGISTER_REQUEST
    {
        public uint Version; public uint InterfaceIndex; public IntPtr pServiceInstance; public IntPtr pRegisterCompletionCallback;
        public IntPtr pQueryContext; public IntPtr hCredentials; [MarshalAs(UnmanagedType.Bool)] public bool unicastEnabled;
    }

    [DllImport("dnsapi.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr DnsServiceConstructInstance(string serviceName, string hostName, IntPtr ip4, IntPtr ip6, ushort port, ushort priority, ushort weight, uint propsCount, string[] keys, string[] values);
    [DllImport("dnsapi.dll")] private static extern void DnsServiceFreeInstance(IntPtr instance);
    [DllImport("dnsapi.dll")] private static extern uint DnsServiceRegister(IntPtr request, IntPtr cancel);
    [DllImport("dnsapi.dll")] private static extern uint DnsServiceDeRegister(IntPtr request, IntPtr cancel);

    public bool Start(string instance, string hostLabel, int port, IReadOnlyDictionary<string, string> txt)
    {
        try
        {
            var keys = txt.Keys.ToArray(); var vals = txt.Values.ToArray();
            _instance = DnsServiceConstructInstance($"{instance}._traydeck._tcp.local", $"{hostLabel}.local", IntPtr.Zero, IntPtr.Zero, (ushort)port, 0, 0, (uint)keys.Length, keys, vals);
            if (_instance == IntPtr.Zero) { LastError = "construct failed"; return false; }
            _req = new DNS_SERVICE_REGISTER_REQUEST { Version = 1, InterfaceIndex = 0, pServiceInstance = _instance, pRegisterCompletionCallback = Marshal.GetFunctionPointerForDelegate(_cb) };
            _reqPtr = Marshal.AllocHGlobal(Marshal.SizeOf<DNS_SERVICE_REGISTER_REQUEST>());
            Marshal.StructureToPtr(_req, _reqPtr, false);
            var rc = DnsServiceRegister(_reqPtr, IntPtr.Zero);
            _registered = rc == 9506; // DNS_REQUEST_PENDING
            if (!_registered) LastError = "DnsServiceRegister=" + rc;
            return _registered;
        }
        catch (Exception ex) when (ex is EntryPointNotFoundException or DllNotFoundException) { LastError = "이 Windows 버전은 DNS-SD API가 없습니다"; return false; }
    }

    public void Stop()
    {
        if (_registered) { try { DnsServiceDeRegister(_reqPtr, IntPtr.Zero); } catch { } _registered = false; }
        if (_reqPtr != IntPtr.Zero) { Marshal.FreeHGlobal(_reqPtr); _reqPtr = IntPtr.Zero; }
        if (_instance != IntPtr.Zero) { DnsServiceFreeInstance(_instance); _instance = IntPtr.Zero; }
    }

    public void Dispose() => Stop();
}

/// <summary>Uses the Windows DNS-SD API and falls back to the built-in responder.</summary>
public sealed class CompositeAdvertiser : IServiceAdvertiser
{
    private IServiceAdvertiser? _active;
    public string Name => _active?.Name ?? "none";
    public string? LastError { get; private set; }
    public bool Start(string instance, string hostLabel, int port, IReadOnlyDictionary<string, string> txt)
    {
        var win = new WinDnsSdAdvertiser();
        if (win.Start(instance, hostLabel, port, txt)) { _active = win; return true; }
        LastError = win.LastError;
        var builtin = new MdnsResponder();
        if (builtin.Start(instance, hostLabel, port, txt)) { _active = builtin; return true; }
        LastError += "; " + builtin.LastError;
        return false;
    }
    public void Stop() => _active?.Stop();
    public void Dispose() => _active?.Dispose();
}
