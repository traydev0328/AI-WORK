using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;

namespace TrayDeck.Core.Network;

public interface IServiceAdvertiser : IDisposable
{
    string Name { get; }
    bool Start(string instance, string hostLabel, int port, IReadOnlyDictionary<string, string> txt);
    void Stop();
    string? LastError { get; }
}

/// <summary>
/// Minimal RFC 6762/6763 responder for _traydeck._tcp.local. TXT carries only version, hostId and feature flags (no secrets).
/// Discovery results are address candidates only; trust comes from the TLS SPKI pin.
/// </summary>
public sealed class MdnsResponder : IServiceAdvertiser
{
    private static readonly IPAddress Group = IPAddress.Parse("224.0.0.251");
    private UdpClient? _udp;
    private CancellationTokenSource? _cts;
    private string _service = "_traydeck._tcp.local", _instanceFqdn = "", _hostFqdn = "";
    private int _port;
    private byte[] _txt = [];
    public string Name => "builtin-mdns";
    public string? LastError { get; private set; }
    public int ResponsesSent { get; private set; }

    public bool Start(string instance, string hostLabel, int port, IReadOnlyDictionary<string, string> txt)
    {
        try
        {
            _instanceFqdn = $"{Sanitize(instance)}.{_service}";
            _hostFqdn = $"{Sanitize(hostLabel)}.local";
            _port = port;
            using var ms = new MemoryStream();
            foreach (var (k, v) in txt) { var b = Encoding.UTF8.GetBytes($"{k}={v}"); ms.WriteByte((byte)Math.Min(255, b.Length)); ms.Write(b, 0, Math.Min(255, b.Length)); }
            _txt = ms.ToArray();
            _udp = new UdpClient(AddressFamily.InterNetwork);
            _udp.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            _udp.Client.Bind(new IPEndPoint(IPAddress.Any, 5353));
            foreach (var ip in LocalIPv4())
                try { _udp.JoinMulticastGroup(Group, ip); } catch { }
            try { _udp.JoinMulticastGroup(Group); } catch { }
            _udp.MulticastLoopback = true;
            _cts = new CancellationTokenSource();
            _ = Task.Run(() => Loop(_cts.Token));
            _ = Task.Run(async () => { for (int i = 0; i < 3; i++) { Announce(); await Task.Delay(1000 * (i + 1)); } });
            return true;
        }
        catch (Exception ex) { LastError = ex.Message; Stop(); return false; }
    }

    private static string Sanitize(string s) => new string(s.Select(c => char.IsLetterOrDigit(c) || c == '-' ? c : '-').ToArray()).Trim('-') is { Length: > 0 } r ? r[..Math.Min(r.Length, 60)] : "traydeck";

    private static IEnumerable<IPAddress> LocalIPv4() =>
        NetworkInterface.GetAllNetworkInterfaces().Where(n => n.OperationalStatus == OperationalStatus.Up && n.SupportsMulticast)
            .SelectMany(n => { try { return n.GetIPProperties().UnicastAddresses.Select(u => u.Address); } catch { return []; } })
            .Where(a => a.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(a) && NetUtil.IsPrivateOrLocal(a));

    private async Task Loop(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && _udp != null)
        {
            try
            {
                var r = await _udp.ReceiveAsync(ct);
                if (ParseQuestions(r.Buffer, out var qs, out var isResponse) && !isResponse)
                {
                    bool relevant = qs.Any(q => q.name.Equals(_service, StringComparison.OrdinalIgnoreCase) || q.name.Equals(_instanceFqdn, StringComparison.OrdinalIgnoreCase)
                        || q.name.Equals(_hostFqdn, StringComparison.OrdinalIgnoreCase) || q.name.Equals("_services._dns-sd._udp.local", StringComparison.OrdinalIgnoreCase));
                    if (relevant)
                    {
                        var pkt = BuildResponse(LocalIPv4().ToList());
                        bool unicast = qs.Any(q => (q.qclass & 0x8000) != 0) || r.RemoteEndPoint.Port != 5353;
                        await _udp.SendAsync(pkt, unicast ? r.RemoteEndPoint : new IPEndPoint(Group, 5353));
                        ResponsesSent++;
                    }
                }
            }
            catch (OperationCanceledException) { break; }
            catch (ObjectDisposedException) { break; }
            catch (Exception ex) { LastError = ex.Message; await Task.Delay(200, CancellationToken.None); }
        }
    }

    private void Announce()
    {
        try { _udp?.Send(BuildResponse(LocalIPv4().ToList()), new IPEndPoint(Group, 5353)); } catch (Exception ex) { LastError = ex.Message; }
    }

    internal static bool ParseQuestions(byte[] b, out List<(string name, int type, int qclass)> qs, out bool isResponse)
    {
        qs = []; isResponse = false;
        if (b.Length < 12) return false;
        isResponse = (b[2] & 0x80) != 0;
        int qd = b[4] << 8 | b[5];
        int off = 12;
        for (int i = 0; i < qd && i < 32; i++)
        {
            var name = ReadName(b, ref off, 0);
            if (name is null || off + 4 > b.Length) return false;
            qs.Add((name, b[off] << 8 | b[off + 1], b[off + 2] << 8 | b[off + 3]));
            off += 4;
        }
        return true;
    }

    private static string? ReadName(byte[] b, ref int off, int depth)
    {
        if (depth > 8) return null;
        var parts = new List<string>();
        while (off < b.Length)
        {
            int len = b[off];
            if (len == 0) { off++; return string.Join('.', parts); }
            if ((len & 0xC0) == 0xC0)
            {
                if (off + 1 >= b.Length) return null;
                int ptr = (len & 0x3F) << 8 | b[off + 1];
                off += 2;
                int p2 = ptr;
                var rest = ReadName(b, ref p2, depth + 1);
                if (rest is null) return null;
                if (rest.Length > 0) parts.Add(rest);
                return string.Join('.', parts);
            }
            if (off + 1 + len > b.Length) return null;
            parts.Add(Encoding.UTF8.GetString(b, off + 1, len));
            off += 1 + len;
        }
        return null;
    }

    internal byte[] BuildResponse(List<IPAddress> addrs)
    {
        var ms = new MemoryStream();
        void U16(int v) { ms.WriteByte((byte)(v >> 8)); ms.WriteByte((byte)v); }
        void U32(uint v) { U16((int)(v >> 16)); U16((int)(v & 0xFFFF)); }
        void Name(string n) { foreach (var l in n.Split('.')) { var lb = Encoding.UTF8.GetBytes(l); ms.WriteByte((byte)lb.Length); ms.Write(lb); } ms.WriteByte(0); }
        void Rr(string name, int type, bool flush, uint ttl, byte[] rdata) { Name(name); U16(type); U16(flush ? 0x8001 : 0x0001); U32(ttl); U16(rdata.Length); ms.Write(rdata); }
        byte[] NameBytes(string n) { var t = new MemoryStream(); foreach (var l in n.Split('.')) { var lb = Encoding.UTF8.GetBytes(l); t.WriteByte((byte)lb.Length); t.Write(lb); } t.WriteByte(0); return t.ToArray(); }
        U16(0); U16(0x8400); U16(0); U16(3 + addrs.Count); U16(0); U16(0);
        Rr(_service, 12, false, 4500, NameBytes(_instanceFqdn));
        var srv = new MemoryStream(); srv.Write([0, 0, 0, 0, (byte)(_port >> 8), (byte)_port]); srv.Write(NameBytes(_hostFqdn));
        Rr(_instanceFqdn, 33, true, 120, srv.ToArray());
        Rr(_instanceFqdn, 16, true, 4500, _txt.Length > 0 ? _txt : [0]);
        foreach (var a in addrs) Rr(_hostFqdn, 1, true, 120, a.GetAddressBytes());
        return ms.ToArray();
    }

    public void Stop()
    {
        _cts?.Cancel();
        try { _udp?.Dispose(); } catch { }
        _udp = null;
    }

    public void Dispose() => Stop();
}
