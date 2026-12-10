using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace TrayDeck.Core.Network;

public static class NetUtil
{
    public static bool IsPrivateOrLocal(IPAddress? ip)
    {
        if (ip is null) return false;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip)) return true;
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254);
        }
        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
            return ip.IsIPv6LinkLocal || ip.IsIPv6UniqueLocal || ip.IsIPv6SiteLocal;
        return false;
    }

    /// <summary>Candidate LAN IPv4 addresses for the QR (up interfaces, private ranges, no loopback/virtual-first ordering).</summary>
    public static List<string> LanAddresses()
    {
        var list = new List<(string ip, int score)>();
        foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (ni.OperationalStatus != OperationalStatus.Up || ni.NetworkInterfaceType is NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel) continue;
            var name = (ni.Name + " " + ni.Description).ToLowerInvariant();
            int score = ni.NetworkInterfaceType switch { NetworkInterfaceType.Ethernet => 3, NetworkInterfaceType.Wireless80211 => 3, _ => 1 };
            if (name.Contains("virtual") || name.Contains("vmware") || name.Contains("hyper-v") || name.Contains("vethernet") || name.Contains("wsl") || name.Contains("docker") || name.Contains("vpn") || name.Contains("tailscale") || name.Contains("zerotier"))
                score = 0;
            IPInterfaceProperties props;
            try { props = ni.GetIPProperties(); } catch { continue; }
            if (props.GatewayAddresses.Count > 0) score += 2;
            foreach (var ua in props.UnicastAddresses)
                if (ua.Address.AddressFamily == AddressFamily.InterNetwork && IsPrivateOrLocal(ua.Address) && !IPAddress.IsLoopback(ua.Address) && !ua.Address.ToString().StartsWith("169.254."))
                    list.Add((ua.Address.ToString(), score));
        }
        return list.OrderByDescending(x => x.score).Select(x => x.ip).Distinct().Take(6).ToList();
    }
}
