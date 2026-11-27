using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Core.Security;

public static class CryptoUtil
{
    public static byte[] Random(int n) => RandomNumberGenerator.GetBytes(n);
    public static string RandomB64Url(int n) => Convert.ToBase64String(Random(n)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    public static bool FixedEquals(string a, string b) =>
        CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));
    public static string SpkiPin(X509Certificate2 cert) =>
        Convert.ToBase64String(SHA256.HashData(cert.PublicKey.ExportSubjectPublicKeyInfo()));
}

/// <summary>Long-lived host identity: ECDSA P-256 self-signed TLS certificate + HMAC key, private parts protected by DPAPI (ISecretProtector).</summary>
public sealed class HostIdentity
{
    public string HostId { get; }
    public X509Certificate2 Certificate { get; }
    public string SpkiPin { get; }
    private readonly byte[] _hmacKey;

    private HostIdentity(string hostId, X509Certificate2 cert, byte[] hmacKey)
    {
        HostId = hostId; Certificate = cert; _hmacKey = hmacKey;
        SpkiPin = CryptoUtil.SpkiPin(cert);
    }

    public static HostIdentity LoadOrCreate(string dir, ISecretProtector protector, Action<string>? log = null)
    {
        Directory.CreateDirectory(dir);
        string certFile = Path.Combine(dir, "host-cert.bin"), keyFile = Path.Combine(dir, "host-hmac.bin"), idFile = Path.Combine(dir, "host-id.txt");
        string hostId;
        X509Certificate2 cert;
        byte[] hmac;
        if (File.Exists(certFile) && File.Exists(keyFile) && File.Exists(idFile))
        {
            hostId = File.ReadAllText(idFile).Trim();
            var pfx = protector.Unprotect(File.ReadAllBytes(certFile));
            cert = X509CertificateLoader.LoadPkcs12(pfx, null, X509KeyStorageFlags.UserKeySet | X509KeyStorageFlags.Exportable);
            hmac = protector.Unprotect(File.ReadAllBytes(keyFile));
        }
        else
        {
            hostId = Guid.NewGuid().ToString();
            using var ec = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var req = new CertificateRequest($"CN=TRAY Control Deck {hostId[..8]}, O=TRAY", ec, HashAlgorithmName.SHA256);
            req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
            req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
            req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([new Oid("1.3.6.1.5.5.7.3.1")], false));
            var san = new SubjectAlternativeNameBuilder();
            san.AddDnsName("traydeck.local");
            req.CertificateExtensions.Add(san.Build());
            using var created = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(10));
            var pfx = created.Export(X509ContentType.Pkcs12);
            hmac = CryptoUtil.Random(32);
            WriteAtomic(certFile, protector.Protect(pfx));
            WriteAtomic(keyFile, protector.Protect(hmac));
            WriteAtomic(idFile, Encoding.UTF8.GetBytes(hostId));
            cert = X509CertificateLoader.LoadPkcs12(pfx, null, X509KeyStorageFlags.UserKeySet | X509KeyStorageFlags.Exportable);
            log?.Invoke("HOST_IDENTITY_CREATED");
        }
        return new HostIdentity(hostId, cert, hmac);
    }

    private static void WriteAtomic(string path, byte[] data)
    {
        var tmp = path + ".tmp";
        File.WriteAllBytes(tmp, data);
        File.Move(tmp, path, true);
    }

    public string CredentialHash(string token) => Convert.ToHexStringLower(HMACSHA256.HashData(_hmacKey, Encoding.UTF8.GetBytes(token)));
}

public static class ShortCodeGen
{
    private const string Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32
    public static string New(int n) { var b = CryptoUtil.Random(n); return new string(b.Select(x => Alphabet[x & 31]).ToArray()); }
    public static string Normalize(string s) => new string(s.ToUpperInvariant().Replace('O', '0').Replace('I', '1').Replace('L', '1').Where(c => Alphabet.Contains(c)).ToArray());
    /// <summary>Human-checkable host key fingerprint: first 26 Crockford-base32 chars (130 bit) of SHA-256(SPKI).</summary>
    public static string Fingerprint(string spkiPinB64)
    {
        var bytes = Convert.FromBase64String(spkiPinB64);
        var sb = new System.Text.StringBuilder(); int buf = 0, bits = 0;
        foreach (var by in bytes) { buf = buf << 8 | by; bits += 8; while (bits >= 5 && sb.Length < 26) { sb.Append(Alphabet[(buf >> (bits - 5)) & 31]); bits -= 5; } }
        return sb.ToString();
    }
}

public sealed class RateLimiter(int permits, TimeSpan window)
{
    private readonly ConcurrentDictionary<string, Queue<long>> _hits = new();
    public bool Allow(string key)
    {
        var q = _hits.GetOrAdd(key, _ => new Queue<long>());
        long now = Environment.TickCount64, cut = now - (long)window.TotalMilliseconds;
        lock (q)
        {
            while (q.Count > 0 && q.Peek() < cut) q.Dequeue();
            if (q.Count >= permits) return false;
            q.Enqueue(now);
            return true;
        }
    }
}

public sealed record PairingTicket(string PairingId, string Nonce, DateTime ExpiresAtUtc, string ShortCode);

public sealed class PendingClaim
{
    public required string ClaimId { get; init; }
    public required string ClaimSecret { get; init; }
    public required string DeviceId { get; init; }
    public required string DeviceName { get; init; }
    public string? Model { get; init; }
    public string? Address { get; init; }
    public DateTime CreatedUtc { get; } = DateTime.UtcNow;
    public string State { get; set; } = "PENDING"; // PENDING|APPROVED|DENIED|EXPIRED|DELIVERED
    public string? IssuedToken { get; set; }
}

public sealed class PairingException(string code, string msg) : Exception(msg)
{
    public string Code { get; } = code;
}

/// <summary>Spec §04.2: CSPRNG 256-bit nonce, 120s, single use (atomic), reissue invalidates, rate-limited, PC approval required.</summary>
public sealed class PairingService(HostIdentity identity, DeviceStore devices, AuditLog audit)
{
    public static TimeSpan TicketLifetime = TimeSpan.FromSeconds(120);
    public static readonly TimeSpan ClaimLifetime = TimeSpan.FromMinutes(5);
    private readonly object _lock = new();
    private PairingTicket? _current;
    private readonly Dictionary<string, DateTime> _consumed = [];
    private readonly Dictionary<string, PendingClaim> _claims = [];
    private readonly RateLimiter _claimLimiter = new(10, TimeSpan.FromMinutes(1));
    private readonly RateLimiter _statusLimiter = new(240, TimeSpan.FromMinutes(1));

    public event Action<PendingClaim>? ClaimReceived;
    public event Action<string, string>? DevicePaired; // deviceId, name

    public PairingTicket Start()
    {
        lock (_lock)
        {
            if (_current != null) _consumed[_current.PairingId] = DateTime.UtcNow; // reissue invalidates previous QR
            _current = new PairingTicket(Guid.NewGuid().ToString(), CryptoUtil.RandomB64Url(32), DateTime.UtcNow.Add(TicketLifetime), ShortCodeGen.New(10));
            audit.Add("pairing", "PAIRING_QR_ISSUED", "info", $"expires={_current.ExpiresAtUtc:O}");
            return _current;
        }
    }

    public PairingTicket? Current { get { lock (_lock) return _current; } }

    /// <summary>Manual (camera-less) flow: one-time 10-char code (50 bit, 120 s, single use, rate limited). Host key is verified by the user-entered fingerprint on the tablet.</summary>
    public PendingClaim ClaimWithCode(string shortCode, string deviceId, string deviceName, string? model, string? address)
    {
        PairingTicket? t;
        lock (_lock) t = _current;
        var norm = ShortCodeGen.Normalize(shortCode);
        if (t is null || !CryptoUtil.FixedEquals(t.ShortCode, norm))
        {
            if (!_claimLimiter.Allow(address ?? "?")) throw new PairingException(ErrorCodes.RateLimited, "rate limited");
            audit.Add("pairing", "PAIRING_INVALID", "warn", address);
            throw new PairingException(ErrorCodes.PairingInvalid, "bad code");
        }
        return Claim(t.PairingId, t.Nonce, deviceId, deviceName, model, address);
    }

    public PendingClaim Claim(string pairingId, string nonce, string deviceId, string deviceName, string? model, string? address)
    {
        if (!_claimLimiter.Allow(address ?? "?") || !_claimLimiter.Allow("*global*")) throw new PairingException(ErrorCodes.RateLimited, "rate limited");
        if (deviceId.Length is < 8 or > 64 || deviceName.Length is 0 or > 64) throw new PairingException(ErrorCodes.InvalidMessage, "bad device info");
        lock (_lock)
        {
            Cleanup();
            if (_consumed.ContainsKey(pairingId)) { audit.Add("pairing", "PAIRING_REUSED", "warn", address); throw new PairingException(ErrorCodes.PairingReused, "QR already used"); }
            if (_current is null || _current.PairingId != pairingId || !CryptoUtil.FixedEquals(_current.Nonce, nonce))
            { audit.Add("pairing", "PAIRING_INVALID", "warn", address); throw new PairingException(ErrorCodes.PairingInvalid, "unknown pairing"); }
            if (DateTime.UtcNow > _current.ExpiresAtUtc)
            {
                _consumed[pairingId] = DateTime.UtcNow; _current = null;
                audit.Add("pairing", "PAIRING_EXPIRED", "warn", address);
                throw new PairingException(ErrorCodes.PairingExpired, "QR expired");
            }
            _consumed[pairingId] = DateTime.UtcNow; // atomic single use
            _current = null;
            var c = new PendingClaim { ClaimId = Guid.NewGuid().ToString(), ClaimSecret = CryptoUtil.RandomB64Url(32), DeviceId = deviceId, DeviceName = deviceName, Model = model, Address = address };
            _claims[c.ClaimId] = c;
            audit.Add("pairing", "PAIRING_CLAIMED", "info", $"device={deviceName}");
            ClaimReceived?.Invoke(c);
            return c;
        }
    }

    public IReadOnlyList<PendingClaim> Pending() { lock (_lock) { Cleanup(); return _claims.Values.Where(c => c.State == "PENDING").ToList(); } }

    public bool Decide(string claimId, bool approve)
    {
        lock (_lock)
        {
            if (!_claims.TryGetValue(claimId, out var c) || c.State != "PENDING") return false;
            if (!approve) { c.State = "DENIED"; audit.Add("pairing", "PAIRING_DENIED", "info", c.DeviceName); return true; }
            var token = CryptoUtil.RandomB64Url(32);
            devices.Add(c.DeviceId, c.DeviceName, c.Model, identity.CredentialHash(token));
            c.IssuedToken = token;
            c.State = "APPROVED";
            audit.Add("pairing", "DEVICE_PAIRED", "info", c.DeviceName);
        }
        DevicePaired?.Invoke(claimId, claimId);
        return true;
    }

    /// <summary>Claimer polls with its claimSecret; token is delivered exactly once then forgotten.</summary>
    public (string state, string? deviceId, string? token) Status(string claimId, string claimSecret, string? address)
    {
        if (!_statusLimiter.Allow(address ?? "?")) throw new PairingException(ErrorCodes.RateLimited, "rate limited");
        lock (_lock)
        {
            Cleanup();
            if (!_claims.TryGetValue(claimId, out var c) || !CryptoUtil.FixedEquals(c.ClaimSecret, claimSecret)) return ("UNKNOWN", null, null);
            if (c.State == "APPROVED")
            {
                var t = c.IssuedToken;
                c.IssuedToken = null; c.State = "DELIVERED";
                _claims.Remove(claimId);
                return ("APPROVED", c.DeviceId, t);
            }
            if (c.State == "DENIED") { _claims.Remove(claimId); return ("DENIED", null, null); }
            return (c.State, null, null);
        }
    }

    private void Cleanup()
    {
        var now = DateTime.UtcNow;
        foreach (var k in _consumed.Where(kv => now - kv.Value > TimeSpan.FromHours(2)).Select(kv => kv.Key).ToList()) _consumed.Remove(k);
        foreach (var c in _claims.Values.Where(c => now - c.CreatedUtc > ClaimLifetime).ToList())
        {
            if (c.State == "APPROVED") devices.Revoke(c.DeviceId); // token never delivered → invalidate
            _claims.Remove(c.ClaimId);
        }
    }
}

public sealed record SessionInfo(string SessionId, string DeviceId, string HttpToken, DateTime ExpiresUtc);

/// <summary>Device credential verification and short-lived session tokens (memory only, never logged).</summary>
public sealed class DeviceAuthenticator(HostIdentity identity, DeviceStore devices)
{
    private readonly ConcurrentDictionary<string, SessionInfo> _byHttpToken = new();
    private readonly RateLimiter _limiter = new(20, TimeSpan.FromMinutes(1));

    public DeviceRecord Verify(string deviceId, string token, string? address)
    {
        if (!_limiter.Allow(address ?? "?")) throw new PairingException(ErrorCodes.RateLimited, "rate limited");
        var d = devices.Get(deviceId);
        if (d is null) throw new PairingException(ErrorCodes.AuthRequired, "unknown device");
        if (d.RevokedAt != null || string.IsNullOrEmpty(d.CredentialHash)) throw new PairingException(ErrorCodes.DeviceRevoked, "device revoked");
        if (!CryptoUtil.FixedEquals(d.CredentialHash, identity.CredentialHash(token))) throw new PairingException(ErrorCodes.AuthRequired, "bad credential");
        return d;
    }

    public SessionInfo IssueSession(string deviceId)
    {
        var s = new SessionInfo(Guid.NewGuid().ToString(), deviceId, CryptoUtil.RandomB64Url(32), DateTime.UtcNow.AddHours(1));
        _byHttpToken[s.HttpToken] = s;
        return s;
    }

    public SessionInfo? ValidateHttp(string? bearer)
    {
        if (bearer is null || !_byHttpToken.TryGetValue(bearer, out var s)) return null;
        if (DateTime.UtcNow > s.ExpiresUtc) { _byHttpToken.TryRemove(bearer, out _); return null; }
        var d = devices.Get(s.DeviceId);
        if (d is null || d.RevokedAt != null) { _byHttpToken.TryRemove(bearer, out _); return null; }
        return s;
    }

    public void Refresh(SessionInfo s) => _byHttpToken[s.HttpToken] = s with { ExpiresUtc = DateTime.UtcNow.AddHours(1) };
    public void EndSession(SessionInfo s) => _byHttpToken.TryRemove(s.HttpToken, out _);
    public void EndAllFor(string deviceId)
    {
        foreach (var kv in _byHttpToken.Where(k => k.Value.DeviceId == deviceId).ToList()) _byHttpToken.TryRemove(kv.Key, out _);
    }
}

/// <summary>Non-Windows fallback used only by tests/dev host (file permissions 0600 + AES key file). Windows uses DPAPI.</summary>
public sealed class FileKeyProtector : ISecretProtector
{
    private readonly byte[] _key;
    public FileKeyProtector(string keyFile)
    {
        if (File.Exists(keyFile)) _key = File.ReadAllBytes(keyFile);
        else
        {
            _key = CryptoUtil.Random(32);
            Directory.CreateDirectory(Path.GetDirectoryName(keyFile)!);
            File.WriteAllBytes(keyFile, _key);
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(keyFile, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
    }
    public byte[] Protect(byte[] data)
    {
        var nonce = CryptoUtil.Random(12); var tag = new byte[16]; var ct = new byte[data.Length];
        using var g = new AesGcm(_key, 16); g.Encrypt(nonce, data, ct, tag);
        return [.. nonce, .. tag, .. ct];
    }
    public byte[] Unprotect(byte[] blob)
    {
        var pt = new byte[blob.Length - 28];
        using var g = new AesGcm(_key, 16); g.Decrypt(blob.AsSpan(0, 12), blob.AsSpan(28), blob.AsSpan(12, 16), pt);
        return pt;
    }
}
