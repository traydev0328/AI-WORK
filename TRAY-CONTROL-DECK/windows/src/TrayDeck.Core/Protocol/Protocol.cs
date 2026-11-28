using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace TrayDeck.Core.Protocol;

public static class Json
{
    public static readonly JsonSerializerOptions Options = Create(false);
    public static readonly JsonSerializerOptions Indented = Create(true);

    private static JsonSerializerOptions Create(bool indented)
    {
        var o = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
            WriteIndented = indented,
            NumberHandling = JsonNumberHandling.Strict,
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
            MaxDepth = 32,
        };
        o.Converters.Add(new JsonStringEnumConverter());
        return o;
    }

    public static string Serialize<T>(T value, bool indented = false) => JsonSerializer.Serialize(value, indented ? Indented : Options);
    public static byte[] SerializeUtf8<T>(T value) => JsonSerializer.SerializeToUtf8Bytes(value, Options);
    public static T? Deserialize<T>(string s) => JsonSerializer.Deserialize<T>(s, Options);
    public static T? Deserialize<T>(JsonNode? n) => n is null ? default : n.Deserialize<T>(Options);
    public static JsonObject ToObject<T>(T value) => (JsonObject)JsonSerializer.SerializeToNode(value, Options)!;
    public static T Clone<T>(T value) => JsonSerializer.Deserialize<T>(JsonSerializer.SerializeToUtf8Bytes(value, Options), Options)!;
}

public static class ProtocolInfo
{
    public const int Version = 1;
    public static readonly int[] Supported = [1];
    public const int DefaultPort = 43728;
    public const int MaxControlMessageBytes = 64 * 1024;
    public const int MaxDepth = 16;
    public const string ServiceType = "_traydeck._tcp";
    public const string AppVersion = "1.2.0";
}

public static class MessageTypes
{
    public const string Hello = "hello", HelloOk = "hello.ok";
    public const string AuthChallenge = "auth.challenge", AuthProof = "auth.proof", AuthOk = "auth.ok";
    public const string Ping = "ping", Pong = "pong";
    public const string ProfileManifest = "profile.manifest", ProfileAck = "profile.ack", ProfileNack = "profile.nack";
    public const string PageSelect = "page.select", PageSuggest = "page.suggest", PagePin = "page.pin";
    public const string ActionInvoke = "action.invoke", ActionAccepted = "action.accepted", ActionProgress = "action.progress";
    public const string ActionResult = "action.result", ActionQuery = "action.query", ActionCancel = "action.cancel";
    public const string ControlUpdate = "control.update", ControlEnd = "control.end", ControlState = "control.state";
    public const string TelemetryCatalog = "telemetry.catalog", TelemetrySubscribe = "telemetry.subscribe";
    public const string TelemetrySnapshot = "telemetry.snapshot", TelemetryDelta = "telemetry.delta";
    public const string AppState = "app.state", MediaState = "media.state", MediaSpectrum = "media.spectrum", AutomationState = "automation.state";
    public const string AmbientState = "ambient.state", DeviceState = "device.state", Alert = "alert";
    public const string Error = "error", Disconnect = "disconnect", ActionConfirm = "action.confirm", ProfileSelect = "profile.select";

    public static readonly HashSet<string> ClientToServer =
    [
        Hello, AuthProof, Ping, Pong, ProfileAck, ProfileNack, PageSelect, PagePin, ActionInvoke, ActionQuery, ActionCancel,
        ControlUpdate, ControlEnd, TelemetrySubscribe, AmbientState, DeviceState, Disconnect, Error, ActionConfirm
    ];
}

public sealed class Envelope
{
    public int ProtocolVersion { get; set; } = ProtocolInfo.Version;
    public string Type { get; set; } = "";
    public string MessageId { get; set; } = Guid.NewGuid().ToString();
    public string? SessionId { get; set; }
    public long Seq { get; set; }
    public string SentAt { get; set; } = DateTime.UtcNow.ToString("O");
    public JsonObject Body { get; set; } = new();

    public static Envelope Create(string type, object? body = null, string? sessionId = null, long seq = 0) => new()
    {
        Type = type,
        SessionId = sessionId,
        Seq = seq,
        Body = body switch { null => new JsonObject(), JsonObject jo => jo, _ => Json.ToObject(body) }
    };
}

public sealed class ProtocolException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

public static class EnvelopeCodec
{
    /// <summary>Strict parser: size, depth, required fields, version, finite numbers.</summary>
    public static Envelope Parse(ReadOnlySpan<byte> utf8, int maxBytes = ProtocolInfo.MaxControlMessageBytes)
    {
        if (utf8.Length > maxBytes) throw new ProtocolException(ErrorCodes.PayloadTooLarge, $"message {utf8.Length} bytes > {maxBytes}");
        JsonNode? node;
        try
        {
            node = JsonNode.Parse(utf8, documentOptions: new JsonDocumentOptions { MaxDepth = ProtocolInfo.MaxDepth, AllowTrailingCommas = false, CommentHandling = JsonCommentHandling.Disallow });
        }
        catch (Exception ex) { throw new ProtocolException(ErrorCodes.InvalidMessage, "invalid json: " + ex.Message); }
        if (node is not JsonObject o) throw new ProtocolException(ErrorCodes.InvalidMessage, "envelope must be object");
        var pv = o["protocolVersion"];
        if (pv is null || pv.GetValueKind() != JsonValueKind.Number) throw new ProtocolException(ErrorCodes.InvalidMessage, "protocolVersion required");
        int ver = pv.GetValue<int>();
        if (!ProtocolInfo.Supported.Contains(ver)) throw new ProtocolException(ErrorCodes.VersionMismatch, $"unsupported protocolVersion {ver}");
        string type = Str(o, "type", 64, true)!;
        string messageId = Str(o, "messageId", 64, true)!;
        var body = o["body"] as JsonObject ?? (o["body"] is null ? new JsonObject() : throw new ProtocolException(ErrorCodes.InvalidMessage, "body must be object"));
        CheckFinite(body);
        long seq = o["seq"] is JsonValue sv && sv.TryGetValue<long>(out var s) ? s : 0;
        o.Remove("body");
        return new Envelope
        {
            ProtocolVersion = ver, Type = type, MessageId = messageId, SessionId = Str(o, "sessionId", 64, false), Seq = seq,
            SentAt = Str(o, "sentAt", 40, false) ?? "", Body = body
        };
    }

    private static string? Str(JsonObject o, string name, int max, bool required)
    {
        var n = o[name];
        if (n is null) return required ? throw new ProtocolException(ErrorCodes.InvalidMessage, name + " required") : null;
        if (n.GetValueKind() != JsonValueKind.String) throw new ProtocolException(ErrorCodes.InvalidMessage, name + " must be string");
        var v = n.GetValue<string>();
        if (v.Length == 0 && required || v.Length > max) throw new ProtocolException(ErrorCodes.InvalidMessage, name + " length");
        return v;
    }

    private static void CheckFinite(JsonNode? n)
    {
        switch (n)
        {
            case JsonObject jo: foreach (var kv in jo) CheckFinite(kv.Value); break;
            case JsonArray ja: foreach (var x in ja) CheckFinite(x); break;
            case JsonValue jv when jv.GetValueKind() == JsonValueKind.Number:
                if (jv.AsDouble() is not { } dv || !double.IsFinite(dv)) throw new ProtocolException(ErrorCodes.InvalidMessage, "non-finite number");
                break;
        }
    }

    public static byte[] Encode(Envelope e) => Encoding.UTF8.GetBytes(Json.Serialize(e));
}

public static class BodyExt
{
    /// <summary>Numeric value of any JsonValue (parsed or CLR-backed int/long/double/decimal).</summary>
    public static double? AsDouble(this JsonNode? n)
    {
        if (n is not JsonValue v || v.GetValueKind() != JsonValueKind.Number) return null;
        if (v.TryGetValue<double>(out var d)) return d;
        return double.TryParse(v.ToJsonString(), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out d) ? d : null;
    }

    public static string? GetString(this JsonObject o, string name, int maxLen = 256)
    {
        if (o[name] is not JsonValue v || v.GetValueKind() != JsonValueKind.String) return null;
        var s = v.GetValue<string>();
        return s.Length > maxLen ? throw new ProtocolException(ErrorCodes.InvalidMessage, name + " too long") : s;
    }
    public static string RequireString(this JsonObject o, string name, int maxLen = 256) =>
        o.GetString(name, maxLen) is { Length: > 0 } s ? s : throw new ProtocolException(ErrorCodes.InvalidMessage, name + " required");
    public static double? GetDouble(this JsonObject o, string name) => o[name].AsDouble();
    public static long? GetLong(this JsonObject o, string name) =>
        o[name] is JsonValue v && v.GetValueKind() == JsonValueKind.Number && v.TryGetValue<long>(out var l) ? l : (o.GetDouble(name) is { } d ? (long)d : null);
    public static bool? GetBool(this JsonObject o, string name) =>
        o[name] is JsonValue v && (v.GetValueKind() is JsonValueKind.True or JsonValueKind.False) ? v.GetValue<bool>() : null;
}
