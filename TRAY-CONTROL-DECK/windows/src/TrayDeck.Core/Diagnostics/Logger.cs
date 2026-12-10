using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace TrayDeck.Core.Diagnostics;

/// <summary>JSON-lines structured log with rotation (10 MiB × 5) and secret redaction (spec §18.3).</summary>
public sealed partial class Logger : IDisposable
{
    private readonly string _dir;
    private readonly object _lock = new();
    private StreamWriter? _w;
    private long _size;
    public const long MaxBytes = 10L << 20;
    public const int MaxFiles = 5;
    public bool Verbose { get; set; }
    public DateTime? VerboseUntil { get; set; }
    public event Action<JsonObject>? Written;

    public Logger(string dir)
    {
        _dir = dir;
        Directory.CreateDirectory(dir);
        Open();
    }

    public string CurrentFile => Path.Combine(_dir, "engine.log");

    private void Open()
    {
        _w = new StreamWriter(new FileStream(CurrentFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), new UTF8Encoding(false)) { AutoFlush = true };
        _size = new FileInfo(CurrentFile).Length;
    }

    [GeneratedRegex(@"(?i)(token|secret|password|nonce|authorization|bearer|claimSecret|deviceToken|httpToken)(""?\s*[:=]\s*""?)([^""\s,}]+)")]
    private static partial Regex SecretRx();

    public static string Redact(string? s) => s is null ? "" : SecretRx().Replace(s, m => m.Groups[1].Value + m.Groups[2].Value + "***");

    public void Info(string component, string code, string? details = null, string? correlationId = null, double? durationMs = null) => Write("info", component, code, details, correlationId, durationMs);
    public void Warn(string component, string code, string? details = null, string? correlationId = null) => Write("warn", component, code, details, correlationId, null);
    public void Error(string component, string code, string? details = null, string? correlationId = null) => Write("error", component, code, details, correlationId, null);
    public void Debug(string component, string code, string? details = null)
    {
        if (!Verbose) return;
        if (VerboseUntil is { } u && DateTime.UtcNow > u) { Verbose = false; return; }
        Write("debug", component, code, details, null, null);
    }

    private void Write(string level, string component, string code, string? details, string? cid, double? dur)
    {
        var o = new JsonObject
        {
            ["timestamp"] = DateTime.UtcNow.ToString("O"), ["level"] = level, ["component"] = component, ["eventCode"] = code,
            ["correlationId"] = cid, ["durationMs"] = dur, ["details"] = Redact(details)
        };
        var line = o.ToJsonString();
        lock (_lock)
        {
            try
            {
                if (_size + line.Length > MaxBytes) Rotate();
                _w!.WriteLine(line);
                _size += line.Length + 1;
            }
            catch { /* logging must never crash the engine */ }
        }
        Written?.Invoke(o);
    }

    private void Rotate()
    {
        _w?.Dispose();
        for (int i = MaxFiles - 1; i >= 1; i--)
        {
            var src = Path.Combine(_dir, $"engine.{i}.log");
            var dst = Path.Combine(_dir, $"engine.{i + 1}.log");
            if (File.Exists(src)) File.Move(src, dst, true);
        }
        File.Move(CurrentFile, Path.Combine(_dir, "engine.1.log"), true);
        var extra = Path.Combine(_dir, $"engine.{MaxFiles + 1}.log");
        if (File.Exists(extra)) File.Delete(extra);
        Open();
    }

    public List<string> Tail(int lines)
    {
        lock (_lock)
        {
            using var fs = new FileStream(CurrentFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var r = new StreamReader(fs);
            var q = new Queue<string>();
            while (r.ReadLine() is { } l) { q.Enqueue(l); if (q.Count > lines) q.Dequeue(); }
            return [.. q];
        }
    }

    public void Dispose() { lock (_lock) _w?.Dispose(); }
}
