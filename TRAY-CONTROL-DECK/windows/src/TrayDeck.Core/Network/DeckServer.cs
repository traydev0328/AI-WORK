using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Security;
using TrayDeck.Core.Storage;

namespace TrayDeck.Core.Network;

public interface IDeckEngine
{
    HostIdentity Identity { get; }
    string HostName { get; }
    PairingService Pairing { get; }
    DeviceAuthenticator Auth { get; }
    DeviceStore Devices { get; }
    Diagnostics.Logger Log { get; }
    JsonObject Manifest();
    (string json, string hash)? Revision(string profileId, long revision);
    bool IsServableAsset(string hash);
    string AssetPath(string hash);
    string AssetMime(string hash);
    byte[]? MediaThumb(string hash);
    JsonObject? WolInfo();
    bool RemotePaused { get; }
    void OnSessionOnline(ClientSession s);
    void OnSessionClosed(ClientSession s);
    Task HandleAsync(ClientSession s, Envelope e);
}

public sealed class RttStats
{
    private readonly Queue<double> _q = new();
    public double? Last { get; private set; }
    public void Add(double ms) { lock (_q) { Last = ms; _q.Enqueue(ms); while (_q.Count > 60) _q.Dequeue(); } }
    public (double? median, double? p95, int n) Get()
    {
        lock (_q)
        {
            if (_q.Count == 0) return (null, null, 0);
            var s = _q.OrderBy(x => x).ToArray();
            return (s[s.Length / 2], s[Math.Clamp((int)Math.Ceiling(s.Length * 0.95) - 1, 0, s.Length - 1)], s.Length);
        }
    }
}

/// <summary>One authenticated tablet WebSocket. Outbound: high-priority unbounded-ish queue for results, bounded drop-oldest queue for telemetry.</summary>
public sealed class ClientSession
{
    public string ConnectionId { get; } = Guid.NewGuid().ToString("N")[..10];
    public string? DeviceId { get; internal set; }
    public string? DeviceName { get; internal set; }
    public SessionInfo? Session { get; internal set; }
    public IPAddress? Remote { get; init; }
    public bool Authenticated => Session != null;
    public HashSet<string> Subscriptions { get; } = [];
    public bool SpectrumSubscribed { get; set; }
    public RttStats Rtt { get; } = new();
    public long BytesSent, BytesReceived;
    public int HeartbeatMisses;
    public DateTime ConnectedUtc { get; } = DateTime.UtcNow;
    public long LastAckRevision { get; set; }
    public string? CurrentPageId { get; set; }
    public JsonObject? DeviceState { get; set; }
    internal readonly WebSocket Ws;
    private readonly Channel<Envelope> _high = Channel.CreateBounded<Envelope>(new BoundedChannelOptions(512) { FullMode = BoundedChannelFullMode.Wait });
    private readonly Channel<Envelope> _low = Channel.CreateBounded<Envelope>(new BoundedChannelOptions(64) { FullMode = BoundedChannelFullMode.DropOldest });
    private long _seq;
    private readonly CancellationTokenSource _cts = new();      // writer loop + general shutdown
    // The receive side gets its own token, cancelled only AFTER the close handshake: cancelling a pending
    // WebSocket ReceiveAsync aborts the socket immediately, which dropped final error frames (e.g. DEVICE_REVOKED) under load.
    private readonly CancellationTokenSource _recvCts = new();
    private int _closing;
    public CancellationToken Closing => _recvCts.Token;

    internal ClientSession(WebSocket ws, IPAddress? remote) { Ws = ws; Remote = remote; }

    public void Send(string type, object? body = null, bool lowPriority = false)
    {
        var e = Envelope.Create(type, body, Session?.SessionId, Interlocked.Increment(ref _seq));
        if (lowPriority) _low.Writer.TryWrite(e);
        else if (!_high.Writer.TryWrite(e)) Close(WebSocketCloseStatus.PolicyViolation, "slow client");
    }

    public void SendError(string code, string? detail = null, string? correlationId = null, string? requestId = null)
    {
        var info = ErrorCodes.Get(code);
        Send(MessageTypes.Error, new JsonObject
        {
            ["code"] = code, ["message"] = info.MessageKo, ["hint"] = info.HintKo, ["retryable"] = info.Retryable,
            ["detail"] = detail, ["correlationId"] = correlationId ?? Guid.NewGuid().ToString("N")[..12], ["requestId"] = requestId
        });
    }

    internal async Task WriterLoop()
    {
        var ct = _cts.Token;
        try
        {
            while (!ct.IsCancellationRequested)
            {
                Envelope? e;
                if (!_high.Reader.TryRead(out e) && !_low.Reader.TryRead(out e))
                {
                    var t1 = _high.Reader.WaitToReadAsync(ct).AsTask();
                    var t2 = _low.Reader.WaitToReadAsync(ct).AsTask();
                    await Task.WhenAny(t1, t2);
                    continue;
                }
                if (e.Type == "__close__") { _closeSent.TrySetResult(); Close(WebSocketCloseStatus.PolicyViolation, _closeReason ?? "closing"); break; }
                var bytes = EnvelopeCodec.Encode(e);
                await Ws.SendAsync(bytes, WebSocketMessageType.Text, true, ct);
                Interlocked.Add(ref BytesSent, bytes.Length);
            }
        }
        catch { Close(WebSocketCloseStatus.InternalServerError, "write failed"); }
        finally { _closeSent.TrySetResult(); }
    }

    public void Close(WebSocketCloseStatus status, string reason)
    {
        if (Interlocked.Exchange(ref _closing, 1) == 1) return;
        _cts.Cancel(); // stops the writer loop; the receive loop keeps running until the peer acknowledges the close
        _ = Task.Run(async () =>
        {
            try
            {
                using var t = new CancellationTokenSource(2000);
                if (Ws.State == WebSocketState.Open) await Ws.CloseOutputAsync(status, reason, t.Token);
                // let buffered TLS output (e.g. a final error frame) reach the peer and wait for its close reply
                for (int i = 0; i < 40 && Ws.State is WebSocketState.CloseSent or WebSocketState.Open; i++) await Task.Delay(50);
            }
            catch { }
            try { _recvCts.Cancel(); } catch { }
            try { if (Ws.State != WebSocketState.Closed) Ws.Abort(); } catch { }
        });
    }

    private readonly TaskCompletionSource _closeSent = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private string? _closeReason;

    /// <summary>Queue a final message behind pending high-priority messages, then close (revoke/disconnect notices).</summary>
    public async Task SendAndCloseAsync(string type, object body, string reason)
    {
        _closeReason = reason;
        Send(type, body);
        _high.Writer.TryWrite(Envelope.Create("__close__"));
        try { await _closeSent.Task.WaitAsync(TimeSpan.FromSeconds(3)); } catch { }
        Close(WebSocketCloseStatus.PolicyViolation, reason);
    }
}

public sealed class DeckServer : IAsyncDisposable
{
    private readonly IDeckEngine _engine;
    private WebApplication? _app;
    private readonly ConcurrentDictionary<string, ClientSession> _sessions = new();
    public const int MaxSessions = 4;
    public int Port { get; private set; }
    public string? StartError { get; private set; }
    public IReadOnlyCollection<ClientSession> Sessions => _sessions.Values.ToList();
    public TimeSpan HeartbeatInterval { get; set; } = TimeSpan.FromSeconds(5);

    public DeckServer(IDeckEngine engine) { _engine = engine; }

    public async Task<bool> StartAsync(int port, bool loopbackOnly = false)
    {
        try
        {
            var b = WebApplication.CreateSlimBuilder();
            b.Logging.ClearProviders();
            b.WebHost.UseKestrel(o =>
            {
                o.AddServerHeader = false;
                o.Limits.MaxRequestBodySize = ProtocolInfo.MaxControlMessageBytes;
                o.Limits.MaxConcurrentConnections = 64;
                o.Limits.KeepAliveTimeout = TimeSpan.FromMinutes(2);
                o.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(15);
                void Https(ListenOptions l) => l.UseHttps(h =>
                {
                    h.ServerCertificate = _engine.Identity.Certificate;
                    h.SslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13;
                });
                if (loopbackOnly) o.Listen(IPAddress.Loopback, port, Https);
                else
                {
                    o.Listen(IPAddress.Any, port, Https);
                    try { if (System.Net.Sockets.Socket.OSSupportsIPv6) o.Listen(IPAddress.IPv6Any, port, Https); } catch { }
                }
            });
            var app = b.Build();
            app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(20) });
            app.Use(async (ctx, next) =>
            {
                // LAN only: reject public-internet sources outright
                if (!NetUtil.IsPrivateOrLocal(ctx.Connection.RemoteIpAddress)) { ctx.Response.StatusCode = 403; return; }
                ctx.Response.Headers["Cache-Control"] = "no-store";
                await next();
            });
            Map(app);
            await app.StartAsync();
            _app = app;
            Port = port;
            _ = Task.Run(HeartbeatLoop);
            return true;
        }
        catch (Exception ex)
        {
            StartError = ex.Message;
            _engine.Log.Error("server", "SERVER_START_FAILED", ex.Message);
            return false;
        }
    }

    private static async Task<JsonObject?> ReadJson(HttpContext ctx)
    {
        if (ctx.Request.ContentLength is > ProtocolInfo.MaxControlMessageBytes) return null;
        using var ms = new MemoryStream();
        await ctx.Request.Body.CopyToAsync(ms);
        if (ms.Length > ProtocolInfo.MaxControlMessageBytes) return null;
        try { return JsonNode.Parse(ms.ToArray(), documentOptions: new System.Text.Json.JsonDocumentOptions { MaxDepth = 8 }) as JsonObject; } catch { return null; }
    }

    private static IResult Err(string code, int status) => Results.Json(new { code, message = ErrorCodes.Get(code).MessageKo, hint = ErrorCodes.Get(code).HintKo }, statusCode: status);

    private SessionInfo? Bearer(HttpContext ctx)
    {
        var h = ctx.Request.Headers.Authorization.ToString();
        return h.StartsWith("Bearer ") ? _engine.Auth.ValidateHttp(h[7..]) : null;
    }

    private void Map(WebApplication app)
    {
        app.MapGet("/v1/capabilities", () => Results.Json(new
        {
            product = "TRAY Control Deck", hostId = _engine.Identity.HostId, appVersion = ProtocolInfo.AppVersion,
            protocolVersions = ProtocolInfo.Supported, pairing = "qr-v1"
        }));

        app.MapPost("/v1/pair/claim", async ctx =>
        {
            var body = await ReadJson(ctx);
            if (body is null) { await Err(ErrorCodes.InvalidMessage, 400).ExecuteAsync(ctx); return; }
            try
            {
                var ip = ctx.Connection.RemoteIpAddress?.ToString();
                var c = body.GetString("shortCode", 32) is { Length: > 0 } code
                    ? _engine.Pairing.ClaimWithCode(code, body.RequireString("deviceId", 64), body.RequireString("deviceName", 64), body.GetString("model", 96), ip)
                    : _engine.Pairing.Claim(body.RequireString("pairingId", 64), body.RequireString("nonce", 128), body.RequireString("deviceId", 64),
                        body.RequireString("deviceName", 64), body.GetString("model", 96), ip);
                await Results.Json(new { status = "PENDING", claimId = c.ClaimId, claimSecret = c.ClaimSecret, hostId = _engine.Identity.HostId, hostName = _engine.HostName }).ExecuteAsync(ctx);
            }
            catch (PairingException pe) { await Err(pe.Code, pe.Code == ErrorCodes.RateLimited ? 429 : 403).ExecuteAsync(ctx); }
            catch (ProtocolException pe) { await Err(pe.Code, 400).ExecuteAsync(ctx); }
        });

        app.MapPost("/v1/pair/status", async ctx =>
        {
            var body = await ReadJson(ctx);
            if (body is null) { await Err(ErrorCodes.InvalidMessage, 400).ExecuteAsync(ctx); return; }
            try
            {
                var (state, deviceId, token) = _engine.Pairing.Status(body.RequireString("claimId", 64), body.RequireString("claimSecret", 128), ctx.Connection.RemoteIpAddress?.ToString());
                await Results.Json(new { status = state, deviceId, deviceToken = token, hostId = _engine.Identity.HostId, hostName = _engine.HostName, wol = state == "APPROVED" ? _engine.WolInfo() : null })
                    .ExecuteAsync(ctx);
            }
            catch (PairingException pe) { await Err(pe.Code, 429).ExecuteAsync(ctx); }
            catch (ProtocolException pe) { await Err(pe.Code, 400).ExecuteAsync(ctx); }
        });

        app.MapGet("/v1/profile/manifest", ctx =>
            Bearer(ctx) is null ? Err(ErrorCodes.AuthRequired, 401).ExecuteAsync(ctx) : Results.Json(_engine.Manifest()).ExecuteAsync(ctx));

        app.MapGet("/v1/profile/{id}/revision/{n:long}", (HttpContext ctx, string id, long n) =>
        {
            if (Bearer(ctx) is null) return Err(ErrorCodes.AuthRequired, 401);
            var r = _engine.Revision(id, n);
            if (r is null) return Err(ErrorCodes.RevisionStale, 404);
            ctx.Response.Headers["X-Snapshot-Sha256"] = r.Value.hash;
            return Results.Text(r.Value.json, "application/json", System.Text.Encoding.UTF8);
        });

        app.MapGet("/v1/assets/{sha}", (HttpContext ctx, string sha) =>
        {
            if (Bearer(ctx) is null) return Err(ErrorCodes.AuthRequired, 401);
            if (!Model.ProfileValidator.HashRx().IsMatch(sha) || !_engine.IsServableAsset(sha)) return Results.NotFound();
            return Results.File(_engine.AssetPath(sha), _engine.AssetMime(sha), enableRangeProcessing: true);
        });

        app.MapGet("/v1/media/thumb/{sha}", (HttpContext ctx, string sha) =>
        {
            if (Bearer(ctx) is null) return Err(ErrorCodes.AuthRequired, 401);
            var b = _engine.MediaThumb(sha);
            return b is null ? Results.NotFound() : Results.Bytes(b, "image/png");
        });

        app.Map("/v1/ws", async ctx =>
        {
            if (!ctx.WebSockets.IsWebSocketRequest) { ctx.Response.StatusCode = 400; return; }
            if (_sessions.Count >= MaxSessions) { ctx.Response.StatusCode = 503; return; }
            using var ws = await ctx.WebSockets.AcceptWebSocketAsync(new WebSocketAcceptContext { DangerousEnableCompression = false });
            var s = new ClientSession(ws, ctx.Connection.RemoteIpAddress);
            _sessions[s.ConnectionId] = s;
            try { await RunSession(s); }
            finally
            {
                _sessions.TryRemove(s.ConnectionId, out _);
                if (s.Session != null) _engine.Auth.EndSession(s.Session);
                if (s.Authenticated) _engine.OnSessionClosed(s);
            }
        });
    }

    private async Task RunSession(ClientSession s)
    {
        var writer = Task.Run(s.WriterLoop);
        var buf = new byte[ProtocolInfo.MaxControlMessageBytes];
        string? challenge = null;
        bool helloDone = false;
        var helloDeadline = DateTime.UtcNow.AddSeconds(15);
        int invalidCount = 0;
        var limiter = new RateLimiter(60, TimeSpan.FromSeconds(1));
        try
        {
            while (s.Ws.State == WebSocketState.Open && !s.Closing.IsCancellationRequested)
            {
                using var recvCts = CancellationTokenSource.CreateLinkedTokenSource(s.Closing);
                recvCts.CancelAfter(s.Authenticated ? TimeSpan.FromSeconds(45) : helloDeadline - DateTime.UtcNow);
                int len = 0;
                WebSocketReceiveResult r;
                do
                {
                    if (len >= buf.Length) { s.SendError(ErrorCodes.PayloadTooLarge); s.Close(WebSocketCloseStatus.MessageTooBig, "too big"); return; }
                    r = await s.Ws.ReceiveAsync(new ArraySegment<byte>(buf, len, buf.Length - len), recvCts.Token);
                    if (r.MessageType == WebSocketMessageType.Close) return;
                    len += r.Count;
                } while (!r.EndOfMessage);
                Interlocked.Add(ref s.BytesReceived, len);
                if (!limiter.Allow("m")) { s.SendError(ErrorCodes.RateLimited); continue; }
                Envelope e;
                try { e = EnvelopeCodec.Parse(buf.AsSpan(0, len)); }
                catch (ProtocolException pe)
                {
                    s.SendError(pe.Code, pe.Message);
                    if (pe.Code == ErrorCodes.VersionMismatch || ++invalidCount > 20) { s.Close(WebSocketCloseStatus.ProtocolError, pe.Code); return; }
                    continue;
                }
                if (!MessageTypes.ClientToServer.Contains(e.Type)) { s.SendError(ErrorCodes.InvalidMessage, "unknown type " + e.Type); continue; }

                if (!helloDone)
                {
                    if (e.Type != MessageTypes.Hello) { s.SendError(ErrorCodes.AuthRequired); s.Close(WebSocketCloseStatus.PolicyViolation, "hello required"); return; }
                    var versions = e.Body["protocolVersions"] as JsonArray;
                    var common = versions?.Select(v => v is JsonValue jv && jv.TryGetValue<int>(out var i) ? i : -1).Intersect(ProtocolInfo.Supported).DefaultIfEmpty(-1).Max() ?? -1;
                    if (common < 1)
                    {
                        await s.SendAndCloseAsync(MessageTypes.Error, new JsonObject { ["code"] = ErrorCodes.VersionMismatch, ["message"] = ErrorCodes.Get(ErrorCodes.VersionMismatch).MessageKo, ["supported"] = new JsonArray(ProtocolInfo.Supported.Select(x => (JsonNode)x).ToArray()) }, "version");
                        return;
                    }
                    helloDone = true;
                    challenge = CryptoUtil.RandomB64Url(32);
                    s.Send(MessageTypes.HelloOk, new JsonObject { ["protocolVersion"] = common, ["hostId"] = _engine.Identity.HostId, ["hostName"] = _engine.HostName, ["appVersion"] = ProtocolInfo.AppVersion, ["serverTime"] = DateTime.UtcNow.ToString("O") });
                    s.Send(MessageTypes.AuthChallenge, new JsonObject { ["challenge"] = challenge });
                    continue;
                }
                if (!s.Authenticated)
                {
                    if (e.Type != MessageTypes.AuthProof) { s.SendError(ErrorCodes.AuthRequired); continue; }
                    try
                    {
                        if (e.Body.GetString("challenge", 128) != challenge) throw new PairingException(ErrorCodes.AuthRequired, "challenge mismatch");
                        var dev = _engine.Auth.Verify(e.Body.RequireString("deviceId", 64), e.Body.RequireString("deviceToken", 128), s.Remote?.ToString());
                        s.DeviceId = dev.DeviceId; s.DeviceName = dev.FriendlyName;
                        // one live session per device: replace older one
                        foreach (var old in _sessions.Values.Where(x => x != s && x.DeviceId == dev.DeviceId)) old.Close(WebSocketCloseStatus.NormalClosure, "replaced");
                        s.Session = _engine.Auth.IssueSession(dev.DeviceId);
                        _engine.Devices.Seen(dev.DeviceId, s.Remote?.ToString());
                        s.Send(MessageTypes.AuthOk, new JsonObject
                        {
                            ["sessionId"] = s.Session.SessionId, ["httpToken"] = s.Session.HttpToken, ["expiresAt"] = s.Session.ExpiresUtc.ToString("O"),
                            ["deviceName"] = dev.FriendlyName, ["wol"] = _engine.WolInfo(), ["remotePaused"] = _engine.RemotePaused,
                            ["heartbeatSec"] = (int)HeartbeatInterval.TotalSeconds
                        });
                        _engine.Log.Info("server", "SESSION_AUTHENTICATED", $"device={dev.FriendlyName} ip={s.Remote}");
                        _engine.OnSessionOnline(s);
                    }
                    catch (PairingException pe)
                    {
                        _engine.Log.Warn("server", "AUTH_FAILED", $"{pe.Code} ip={s.Remote}");
                        await s.SendAndCloseAsync(MessageTypes.Error, new JsonObject { ["code"] = pe.Code, ["message"] = ErrorCodes.Get(pe.Code).MessageKo, ["hint"] = ErrorCodes.Get(pe.Code).HintKo }, pe.Code);
                        return;
                    }
                    catch (ProtocolException pe) { s.SendError(pe.Code, pe.Message); }
                    continue;
                }
                switch (e.Type)
                {
                    case MessageTypes.Ping:
                        s.Send(MessageTypes.Pong, new JsonObject { ["echo"] = e.Body["t"]?.DeepClone(), ["serverTime"] = DateTime.UtcNow.ToString("O") });
                        break;
                    case MessageTypes.Pong:
                        if (e.Body.GetLong("t") is { } t0) s.Rtt.Add((Stopwatch.GetTimestamp() - t0) * 1000.0 / Stopwatch.Frequency);
                        Interlocked.Exchange(ref s.HeartbeatMisses, 0);
                        break;
                    case MessageTypes.Disconnect:
                        s.Close(WebSocketCloseStatus.NormalClosure, "bye");
                        return;
                    default:
                        try { await _engine.HandleAsync(s, e); }
                        catch (ProtocolException pe) { s.SendError(pe.Code, pe.Message, requestId: e.Body.GetString("requestId", 64)); }
                        catch (Exception ex) { _engine.Log.Error("server", "HANDLER_EXCEPTION", ex.Message); s.SendError(ErrorCodes.Internal); }
                        break;
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException) { }
        finally
        {
            s.Close(WebSocketCloseStatus.NormalClosure, "end");
            try { await writer.WaitAsync(TimeSpan.FromSeconds(2)); } catch { }
        }
    }

    private async Task HeartbeatLoop()
    {
        while (_app != null)
        {
            await Task.Delay(HeartbeatInterval);
            foreach (var s in _sessions.Values.Where(x => x.Authenticated))
            {
                if (Interlocked.Increment(ref s.HeartbeatMisses) > 3) { _engine.Log.Warn("server", "HEARTBEAT_LOST", s.DeviceName); s.Close(WebSocketCloseStatus.EndpointUnavailable, "heartbeat"); continue; }
                s.Send(MessageTypes.Ping, new JsonObject { ["t"] = Stopwatch.GetTimestamp() });
            }
        }
    }

    public void Broadcast(string type, object body, bool lowPriority = false)
    {
        foreach (var s in _sessions.Values.Where(x => x.Authenticated)) s.Send(type, body, lowPriority);
    }

    public async Task DisconnectDevice(string deviceId, string code)
    {
        foreach (var s in _sessions.Values.Where(x => x.DeviceId == deviceId))
            await s.SendAndCloseAsync(MessageTypes.Error, new JsonObject { ["code"] = code, ["message"] = ErrorCodes.Get(code).MessageKo, ["hint"] = ErrorCodes.Get(code).HintKo }, code);
    }

    public async ValueTask DisposeAsync()
    {
        var app = _app; _app = null;
        foreach (var s in _sessions.Values) s.Close(WebSocketCloseStatus.EndpointUnavailable, "engine stopping");
        if (app != null) { try { using var st = new CancellationTokenSource(3000); await app.StopAsync(st.Token); } catch { } await app.DisposeAsync(); }
    }
}
