using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Telemetry;

namespace TrayDeck.Core.Storage;

public static class Hashing
{
    public static string Sha256Hex(ReadOnlySpan<byte> data) => Convert.ToHexStringLower(SHA256.HashData(data));
    public static string Sha256Hex(string s) => Sha256Hex(Encoding.UTF8.GetBytes(s));
    public static string Sha256File(string path)
    {
        using var fs = File.OpenRead(path);
        return Convert.ToHexStringLower(SHA256.HashData(fs));
    }
}

public sealed class SettingsStore(Database db)
{
    public string? Get(string key) => db.Scalar<string>("SELECT typed_value FROM settings WHERE key=$k", ("$k", key));
    public T Get<T>(string key, T def)
    {
        var s = Get(key);
        if (s is null) return def;
        try { return Json.Deserialize<T>(s) ?? def; } catch { return def; }
    }
    public void Set<T>(string key, T value) =>
        db.Exec("INSERT INTO settings(key,typed_value,updated_at) VALUES($k,$v,$t) ON CONFLICT(key) DO UPDATE SET typed_value=$v, updated_at=$t",
            ("$k", key), ("$v", Json.Serialize(value)), ("$t", Database.Now()));
    public Dictionary<string, string> All() => db.Query("SELECT key, typed_value FROM settings", r => (r.GetString(0), r.GetString(1))).ToDictionary(x => x.Item1, x => x.Item2);
}

public sealed record RevisionInfo(string ProfileId, long Revision, string SnapshotHash, string CreatedAt, string? Note, long Bytes);

public sealed class ProfileStore(Database db)
{
    public List<(string id, string name, long active)> List() =>
        db.Query("SELECT profile_id, name, active_revision FROM profiles ORDER BY name", r => (r.GetString(0), r.GetString(1), r.GetInt64(2)));

    public Profile? GetDraft(string profileId)
    {
        var j = db.Scalar<string>("SELECT draft_json FROM profiles WHERE profile_id=$p", ("$p", profileId));
        return j is null ? null : Json.Deserialize<Profile>(j);
    }

    public void SaveDraft(Profile p) =>
        db.Exec("""
            INSERT INTO profiles(profile_id,name,draft_json,active_revision,updated_at) VALUES($p,$n,$j,0,$t)
            ON CONFLICT(profile_id) DO UPDATE SET name=$n, draft_json=$j, updated_at=$t
            """, ("$p", p.ProfileId), ("$n", p.Name), ("$j", Json.Serialize(p)), ("$t", Database.Now()));

    public void Delete(string profileId) => db.Exec("DELETE FROM profiles WHERE profile_id=$p", ("$p", profileId));

    /// <summary>Atomically creates a new revision from the given (validated) profile and marks it active.</summary>
    public (long revision, string json, string hash) Commit(Profile draft, string? note)
    {
        long rev = 0; string json = "", hash = "";
        db.InTransaction(() =>
        {
            var cur = db.Scalar<long?>("SELECT MAX(revision) FROM revisions WHERE profile_id=$p", ("$p", draft.ProfileId)) ?? 0;
            rev = cur + 1;
            var snap = Json.Clone(draft);
            snap.Revision = rev;
            json = Json.Serialize(snap);
            hash = Hashing.Sha256Hex(json);
            draft.Revision = rev;
            db.Exec("""
                INSERT INTO profiles(profile_id,name,draft_json,active_revision,updated_at) VALUES($p,$n,$j,$r,$t)
                ON CONFLICT(profile_id) DO UPDATE SET name=$n, draft_json=$j, active_revision=$r, updated_at=$t
                """, ("$p", draft.ProfileId), ("$n", draft.Name), ("$j", Json.Serialize(draft)), ("$r", rev), ("$t", Database.Now()));
            db.Exec("INSERT INTO revisions(profile_id,revision,schema_version,snapshot_json,snapshot_hash,created_at,note) VALUES($p,$r,1,$j,$h,$t,$n)",
                ("$p", draft.ProfileId), ("$r", rev), ("$j", json), ("$h", hash), ("$t", Database.Now()), ("$n", note));
        });
        return (rev, json, hash);
    }

    public long ActiveRevision(string profileId) => db.Scalar<long?>("SELECT active_revision FROM profiles WHERE profile_id=$p", ("$p", profileId)) ?? 0;

    public (string json, string hash)? GetRevision(string profileId, long rev)
    {
        var r = db.Query("SELECT snapshot_json, snapshot_hash FROM revisions WHERE profile_id=$p AND revision=$r", x => (x.GetString(0), x.GetString(1)), ("$p", profileId), ("$r", rev));
        return r.Count == 0 ? null : r[0];
    }

    public List<RevisionInfo> Revisions(string profileId, int limit = 100) =>
        db.Query("SELECT profile_id, revision, snapshot_hash, created_at, note, length(snapshot_json) FROM revisions WHERE profile_id=$p ORDER BY revision DESC LIMIT $l",
            r => new RevisionInfo(r.GetString(0), r.GetInt64(1), r.GetString(2), r.GetString(3), r.IsDBNull(4) ? null : r.GetString(4), r.GetInt64(5)), ("$p", profileId), ("$l", limit));

    public void PruneRevisions(string profileId, int keep) =>
        db.Exec("DELETE FROM revisions WHERE profile_id=$p AND revision NOT IN (SELECT revision FROM revisions WHERE profile_id=$p ORDER BY revision DESC LIMIT $k)",
            ("$p", profileId), ("$k", keep));
}

public sealed record AssetInfo(string Hash, string Mime, long Bytes, string? OriginalName, string? Tags, bool Favorite, string CreatedAt);

public sealed class AssetStore
{
    public const long MaxImage = 20L << 20, MaxGif = 50L << 20, MaxVideo = 1L << 30, MaxAudio = 200L << 20;
    private readonly Database _db;
    public string Root { get; }

    public AssetStore(Database db, string root)
    {
        _db = db; Root = root;
        Directory.CreateDirectory(Root);
    }

    public string PathFor(string hash) => System.IO.Path.Combine(Root, hash[..2], hash);
    public bool Exists(string hash) => ProfileValidator.HashRx().IsMatch(hash) && File.Exists(PathFor(hash));

    public AssetInfo? Get(string hash) => _db.Query("SELECT hash,mime,bytes,original_name,tags,favorite,created_at FROM assets WHERE hash=$h", Map, ("$h", hash)).FirstOrDefault();
    public List<AssetInfo> List() => _db.Query("SELECT hash,mime,bytes,original_name,tags,favorite,created_at FROM assets ORDER BY created_at DESC", Map);
    private static AssetInfo Map(Microsoft.Data.Sqlite.SqliteDataReader r) =>
        new(r.GetString(0), r.GetString(1), r.GetInt64(2), r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(4) ? null : r.GetString(4), r.GetInt64(5) != 0, r.GetString(6));

    public static string SniffMime(ReadOnlySpan<byte> headSpan, string? fileName)
    {
        var head = headSpan.ToArray();
        bool S(params byte[] sig) => head.Length >= sig.Length && head.AsSpan(0, sig.Length).SequenceEqual(sig);
        if (S(0x89, 0x50, 0x4E, 0x47)) return "image/png";
        if (S(0xFF, 0xD8, 0xFF)) return "image/jpeg";
        if (S(0x47, 0x49, 0x46, 0x38)) return "image/gif";
        if (head.Length >= 12 && S(0x52, 0x49, 0x46, 0x46) && head.AsSpan(8, 4).SequenceEqual("WEBP"u8)) return "image/webp";
        if (head.Length >= 12 && head.AsSpan(4, 4).SequenceEqual("ftyp"u8)) return head.AsSpan(8, 4).SequenceEqual("qt  "u8) ? "video/quicktime" : "video/mp4";
        if (S(0x1A, 0x45, 0xDF, 0xA3)) return (fileName?.EndsWith(".webm", StringComparison.OrdinalIgnoreCase) ?? false) ? "video/webm" : "video/x-matroska";
        if (S(0x49, 0x44, 0x33) || S(0xFF, 0xFB) || S(0xFF, 0xF3)) return "audio/mpeg";
        if (S(0x66, 0x4C, 0x61, 0x43)) return "audio/flac";
        if (head.Length >= 12 && S(0x52, 0x49, 0x46, 0x46) && head.AsSpan(8, 4).SequenceEqual("WAVE"u8)) return "audio/wav";
        if (S(0x4F, 0x67, 0x67, 0x53)) return "audio/ogg";
        var txt = Encoding.UTF8.GetString(head).TrimStart('﻿', ' ', '\r', '\n', '\t');
        if (txt.StartsWith("<svg", StringComparison.OrdinalIgnoreCase) || (txt.StartsWith("<?xml") && txt.Contains("<svg", StringComparison.OrdinalIgnoreCase))) return "image/svg+xml";
        return "application/octet-stream";
    }

    public static long LimitFor(string mime) => mime switch
    {
        "image/gif" => MaxGif,
        _ when mime.StartsWith("image/") => MaxImage,
        _ when mime.StartsWith("video/") => MaxVideo,
        _ when mime.StartsWith("audio/") => MaxAudio,
        _ => 0
    };

    /// <summary>SVG must not contain scripts, event handlers, foreignObject or external references.</summary>
    public static bool IsSafeSvg(string svg)
    {
        var s = svg.ToLowerInvariant();
        if (s.Contains("<script") || s.Contains("<foreignobject") || s.Contains("<!entity") || s.Contains("javascript:")) return false;
        if (System.Text.RegularExpressions.Regex.IsMatch(s, @"\son[a-z]+\s*=")) return false;
        foreach (System.Text.RegularExpressions.Match m in System.Text.RegularExpressions.Regex.Matches(s, @"(?:xlink:)?href\s*=\s*[""']([^""']*)[""']"))
            if (!m.Groups[1].Value.StartsWith('#') && !m.Groups[1].Value.StartsWith("data:image/")) return false;
        if (System.Text.RegularExpressions.Regex.IsMatch(s, @"url\(\s*['""]?(?!#)")) return false;
        return true;
    }

    public AssetInfo Import(string sourcePath, string? tags = null)
    {
        var fi = new FileInfo(sourcePath);
        if (!fi.Exists) throw new FileNotFoundException("파일이 없습니다", sourcePath);
        byte[] head = new byte[64];
        int n;
        using (var fs = fi.OpenRead()) n = fs.Read(head, 0, head.Length);
        var mime = SniffMime(head.AsSpan(0, n), fi.Name);
        var limit = LimitFor(mime);
        if (limit == 0) throw new InvalidDataException("지원하지 않는 파일 형식입니다 (PNG/JPEG/WebP/SVG/GIF/MP4/MKV/WebM/MOV/MP3/FLAC/WAV/OGG)");
        if (fi.Length > limit) throw new InvalidDataException($"파일이 너무 큽니다 ({fi.Length / 1048576.0:F1} MiB > {limit / 1048576} MiB)");
        if (mime == "image/svg+xml" && !IsSafeSvg(File.ReadAllText(sourcePath))) throw new InvalidDataException("SVG에 스크립트나 외부 참조가 포함되어 있어 거부했습니다");
        var hash = Hashing.Sha256File(sourcePath);
        var dest = PathFor(hash);
        if (!File.Exists(dest))
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(dest)!);
            var tmp = dest + ".tmp" + Guid.NewGuid().ToString("N")[..6];
            File.Copy(sourcePath, tmp, true);
            if (Hashing.Sha256File(tmp) != hash) { File.Delete(tmp); throw new IOException("복사 중 해시 불일치"); }
            File.Move(tmp, dest, true);
        }
        Upsert(hash, mime, fi.Length, fi.Name, tags);
        return Get(hash)!;
    }

    public AssetInfo ImportBytes(byte[] data, string name, string? mime = null, string? tags = null)
    {
        mime ??= SniffMime(data.AsSpan(0, Math.Min(64, data.Length)), name);
        var hash = Hashing.Sha256Hex(data);
        var dest = PathFor(hash);
        if (!File.Exists(dest))
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(dest)!);
            var tmp = dest + ".tmp";
            File.WriteAllBytes(tmp, data);
            File.Move(tmp, dest, true);
        }
        Upsert(hash, mime, data.LongLength, name, tags);
        return Get(hash)!;
    }

    private void Upsert(string hash, string mime, long bytes, string? name, string? tags) =>
        _db.Exec("INSERT INTO assets(hash,mime,bytes,storage_path,original_name,tags,created_at) VALUES($h,$m,$b,$p,$n,$tg,$t) ON CONFLICT(hash) DO UPDATE SET tags=COALESCE($tg,tags)",
            ("$h", hash), ("$m", mime), ("$b", bytes), ("$p", hash[..2] + "/" + hash), ("$n", name), ("$tg", tags), ("$t", Database.Now()));

    public void SetMeta(string hash, string? tags, bool? favorite)
    {
        if (tags != null) _db.Exec("UPDATE assets SET tags=$t WHERE hash=$h", ("$t", tags), ("$h", hash));
        if (favorite != null) _db.Exec("UPDATE assets SET favorite=$f WHERE hash=$h", ("$f", favorite.Value ? 1 : 0), ("$h", hash));
    }

    /// <summary>Deletes only when no draft or retained revision references the asset.</summary>
    public bool TryDelete(string hash, IEnumerable<Profile> referencing, out string reason)
    {
        var users = referencing.Where(p => ProfileValidator.CollectAssetHashes(p).Contains(hash)).Select(p => p.Name).ToList();
        if (users.Count > 0) { reason = "사용 중인 프로필: " + string.Join(", ", users); return false; }
        _db.Exec("DELETE FROM assets WHERE hash=$h", ("$h", hash));
        try { File.Delete(PathFor(hash)); } catch { }
        reason = "";
        return true;
    }
}

public sealed record DeviceRecord(string DeviceId, string FriendlyName, string? Model, string CredentialHash, string PairedAt, string? RevokedAt, string? LastSeen, string? LastAddress);

public sealed class DeviceStore(Database db)
{
    public void Add(string id, string name, string? model, string credHash) =>
        db.Exec("INSERT INTO devices(device_id,friendly_name,model,credential_hash,paired_at) VALUES($i,$n,$m,$c,$t) ON CONFLICT(device_id) DO UPDATE SET friendly_name=$n, model=$m, credential_hash=$c, paired_at=$t, revoked_at=NULL",
            ("$i", id), ("$n", name), ("$m", model), ("$c", credHash), ("$t", Database.Now()));
    public DeviceRecord? Get(string id) => db.Query("SELECT device_id,friendly_name,model,credential_hash,paired_at,revoked_at,last_seen,last_address FROM devices WHERE device_id=$i", Map, ("$i", id)).FirstOrDefault();
    public List<DeviceRecord> List() => db.Query("SELECT device_id,friendly_name,model,credential_hash,paired_at,revoked_at,last_seen,last_address FROM devices ORDER BY paired_at DESC", Map);
    public void Revoke(string id) => db.Exec("UPDATE devices SET revoked_at=$t, credential_hash='' WHERE device_id=$i", ("$t", Database.Now()), ("$i", id));
    public void Forget(string id) => db.Exec("DELETE FROM devices WHERE device_id=$i", ("$i", id));
    public void Seen(string id, string? addr) => db.Exec("UPDATE devices SET last_seen=$t, last_address=$a WHERE device_id=$i", ("$t", Database.Now()), ("$a", addr), ("$i", id));
    private static DeviceRecord Map(Microsoft.Data.Sqlite.SqliteDataReader r) => new(r.GetString(0), r.GetString(1), r.IsDBNull(2) ? null : r.GetString(2), r.GetString(3), r.GetString(4),
        r.IsDBNull(5) ? null : r.GetString(5), r.IsDBNull(6) ? null : r.GetString(6), r.IsDBNull(7) ? null : r.GetString(7));
}

public static class LedgerState
{
    public const string Accepted = "ACCEPTED", Running = "RUNNING", Success = "SUCCESS", Failed = "FAILED", Cancelled = "CANCELLED", UnknownOutcome = "UNKNOWN_OUTCOME", Rejected = "REJECTED";
}

public sealed record LedgerEntry(string DeviceId, string RequestId, string Digest, string State, string? ResultJson, string Ts);

public sealed class CommandLedger(Database db)
{
    /// <summary>Atomic insert; returns null if new, otherwise the existing entry (caller decides duplicate vs conflict).</summary>
    public LedgerEntry? TryBegin(string deviceId, string requestId, string digest, string? tileId, string? actionType)
    {
        var inserted = db.ExecCount("INSERT OR IGNORE INTO command_ledger(device_id,request_id,payload_digest,tile_id,action_type,state,ts,updated_at) VALUES($d,$r,$g,$tl,$at,$s,$t,$t)",
            ("$d", deviceId), ("$r", requestId), ("$g", digest), ("$tl", tileId), ("$at", actionType), ("$s", LedgerState.Accepted), ("$t", Database.Now()));
        return inserted == 1 ? null : Get(deviceId, requestId);
    }

    public LedgerEntry? Get(string deviceId, string requestId) =>
        db.Query("SELECT device_id,request_id,payload_digest,state,result_json,ts FROM command_ledger WHERE device_id=$d AND request_id=$r",
            r => new LedgerEntry(r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3), r.IsDBNull(4) ? null : r.GetString(4), r.GetString(5)), ("$d", deviceId), ("$r", requestId)).FirstOrDefault();

    public void Update(string deviceId, string requestId, string state, string? resultJson = null) =>
        db.Exec("UPDATE command_ledger SET state=$s, result_json=COALESCE($j,result_json), updated_at=$t WHERE device_id=$d AND request_id=$r",
            ("$s", state), ("$j", resultJson), ("$t", Database.Now()), ("$d", deviceId), ("$r", requestId));

    /// <summary>After a crash: anything accepted/running without terminal state becomes UNKNOWN_OUTCOME (never auto re-run).</summary>
    public int MarkInterrupted() =>
        db.ExecCount("UPDATE command_ledger SET state=$u, result_json='{\"code\":\"UNKNOWN_OUTCOME\"}', updated_at=$t WHERE state IN ($a,$r)",
            ("$u", LedgerState.UnknownOutcome), ("$t", Database.Now()), ("$a", LedgerState.Accepted), ("$r", LedgerState.Running));

    public List<LedgerEntry> Recent(int n) =>
        db.Query("SELECT device_id,request_id,payload_digest,state,result_json,ts FROM command_ledger ORDER BY ts DESC LIMIT $n",
            r => new LedgerEntry(r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3), r.IsDBNull(4) ? null : r.GetString(4), r.GetString(5)), ("$n", n));

    public void Prune(TimeSpan keep) => db.Exec("DELETE FROM command_ledger WHERE ts < $t", ("$t", DateTime.UtcNow.Subtract(keep).ToString("O")));

    public void Step(string executionId, string stepId, string status, string? safeLog) =>
        db.Exec("INSERT INTO execution_steps(execution_id,step_id,status,started_at,ended_at,safe_log) VALUES($e,$s,$st,$t,$t,$l)",
            ("$e", executionId), ("$s", stepId), ("$st", status), ("$t", Database.Now()), ("$l", safeLog));

    public List<(string step, string status, string ts, string? log)> Steps(string executionId) =>
        db.Query("SELECT step_id,status,started_at,safe_log FROM execution_steps WHERE execution_id=$e ORDER BY rowid", r => (r.GetString(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3)), ("$e", executionId));
}

public sealed record AuditEvent(long Id, string Category, string Code, string Severity, string? Details, string Ts);

public sealed class AuditLog(Database db)
{
    public event Action<AuditEvent>? Added;
    public void Add(string category, string code, string severity, string? details)
    {
        db.Exec("INSERT INTO audit_events(category,event_code,severity,safe_details,ts) VALUES($c,$e,$s,$d,$t)",
            ("$c", category), ("$e", code), ("$s", severity), ("$d", details), ("$t", Database.Now()));
        Added?.Invoke(new AuditEvent(0, category, code, severity, details, Database.Now()));
    }
    public List<AuditEvent> Recent(int n, string? category = null, string? search = null) =>
        db.Query("SELECT event_id,category,event_code,severity,safe_details,ts FROM audit_events WHERE ($c IS NULL OR category=$c) AND ($q IS NULL OR event_code LIKE $q OR safe_details LIKE $q) ORDER BY event_id DESC LIMIT $n",
            r => new AuditEvent(r.GetInt64(0), r.GetString(1), r.GetString(2), r.GetString(3), r.IsDBNull(4) ? null : r.GetString(4), r.GetString(5)),
            ("$c", category), ("$q", search is null ? null : "%" + search + "%"), ("$n", n));
    public void Prune(TimeSpan keep) => db.Exec("DELETE FROM audit_events WHERE ts < $t", ("$t", DateTime.UtcNow.Subtract(keep).ToString("O")));
}

/// <summary>Spec §09.3 history: 1s raw for retention (default 24h) + 1-minute aggregates (default 30d). Gaps stay gaps.</summary>
public sealed class TelemetryStore(Database db)
{
    private readonly object _lock = new();
    private readonly List<SensorSample> _pending = [];
    private readonly Dictionary<(string, long), (double min, double max, double sum, int count)> _agg = [];
    public HashSet<string> Recorded { get; set; } = [];
    public TimeSpan RawRetention { get; set; } = TimeSpan.FromHours(24);
    public TimeSpan AggRetention { get; set; } = TimeSpan.FromDays(30);

    public void OnSamples(IReadOnlyList<SensorSample> samples)
    {
        lock (_lock)
            foreach (var s in samples)
            {
                if (!Recorded.Contains(s.SensorId)) continue;
                _pending.Add(s);
                if (s.Status == SensorStatus.OK && s.Value is { } v)
                {
                    var key = (s.SensorId, s.Ts / 60_000 * 60_000);
                    _agg[key] = _agg.TryGetValue(key, out var a) ? (Math.Min(a.min, v), Math.Max(a.max, v), a.sum + v, a.count + 1) : (v, v, v, 1);
                }
            }
    }

    public int Flush()
    {
        List<SensorSample> batch;
        List<KeyValuePair<(string, long), (double min, double max, double sum, int count)>> aggs;
        lock (_lock)
        {
            batch = [.. _pending]; _pending.Clear();
            aggs = [.. _agg]; _agg.Clear();
        }
        if (batch.Count == 0 && aggs.Count == 0) return 0;
        db.InTransaction(() =>
        {
            foreach (var s in batch)
                db.Exec("INSERT INTO telemetry_raw(sensor_id,ts,value,status) VALUES($s,$t,$v,$st)", ("$s", s.SensorId), ("$t", s.Ts), ("$v", s.Value), ("$st", s.Status.ToString()));
            foreach (var (k, a) in aggs)
                db.Exec("""
                    INSERT INTO telemetry_aggregate(sensor_id,bucket_start,min,max,avg,count) VALUES($s,$b,$mi,$ma,$av,$c)
                    ON CONFLICT(sensor_id,bucket_start) DO UPDATE SET min=MIN(min,$mi), max=MAX(max,$ma), avg=(avg*count+$av*$c)/(count+$c), count=count+$c
                    """, ("$s", k.Item1), ("$b", k.Item2), ("$mi", a.min), ("$ma", a.max), ("$av", a.sum / a.count), ("$c", a.count));
        });
        return batch.Count;
    }

    public void Retain()
    {
        long rawCut = DateTimeOffset.UtcNow.Subtract(RawRetention).ToUnixTimeMilliseconds();
        long aggCut = DateTimeOffset.UtcNow.Subtract(AggRetention).ToUnixTimeMilliseconds();
        db.Exec("DELETE FROM telemetry_raw WHERE ts < $t", ("$t", rawCut));
        db.Exec("DELETE FROM telemetry_aggregate WHERE bucket_start < $t", ("$t", aggCut));
    }

    public List<(long ts, double? value, string status)> Raw(string sensorId, long fromMs, long toMs) =>
        db.Query("SELECT ts,value,status FROM telemetry_raw WHERE sensor_id=$s AND ts BETWEEN $f AND $t ORDER BY ts",
            r => (r.GetInt64(0), r.IsDBNull(1) ? (double?)null : r.GetDouble(1), r.GetString(2)), ("$s", sensorId), ("$f", fromMs), ("$t", toMs));

    public List<(long bucket, double min, double max, double avg, long count)> Aggregates(string sensorId, long fromMs, long toMs) =>
        db.Query("SELECT bucket_start,min,max,avg,count FROM telemetry_aggregate WHERE sensor_id=$s AND bucket_start BETWEEN $f AND $t ORDER BY bucket_start",
            r => (r.GetInt64(0), r.GetDouble(1), r.GetDouble(2), r.GetDouble(3), r.GetInt64(4)), ("$s", sensorId), ("$f", fromMs), ("$t", toMs));

    /// <summary>CSV with explicit gap rows (status=GAP) where consecutive samples are &gt; 3s apart.</summary>
    public int ExportCsv(string sensorId, long fromMs, long toMs, string path)
    {
        var rows = Raw(sensorId, fromMs, toMs);
        using var w = new StreamWriter(path, false, new UTF8Encoding(true));
        w.WriteLine("timestamp_utc,sensor_id,value,status");
        long prev = 0;
        foreach (var (ts, v, st) in rows)
        {
            if (prev != 0 && ts - prev > 3000)
                w.WriteLine($"{DateTimeOffset.FromUnixTimeMilliseconds(prev + 1000):O},{sensorId},,GAP");
            w.WriteLine($"{DateTimeOffset.FromUnixTimeMilliseconds(ts):O},{sensorId},{v?.ToString(CultureInfo.InvariantCulture)},{st}");
            prev = ts;
        }
        return rows.Count;
    }

    public long RawRowCount() => db.Scalar<long?>("SELECT COUNT(*) FROM telemetry_raw") ?? 0;
}

public sealed record BackupRecord(string BackupId, long? Revision, string FilePath, string Hash, long Bytes, string Kind, string CreatedAt, string Status);

public sealed class BackupStore(Database db)
{
    public void Add(BackupRecord b) => db.Exec("INSERT INTO backups(backup_id,revision,file_path,hash,bytes,kind,created_at,status) VALUES($i,$r,$p,$h,$b,$k,$t,$s)",
        ("$i", b.BackupId), ("$r", b.Revision), ("$p", b.FilePath), ("$h", b.Hash), ("$b", b.Bytes), ("$k", b.Kind), ("$t", b.CreatedAt), ("$s", b.Status));
    public List<BackupRecord> List() => db.Query("SELECT backup_id,revision,file_path,hash,bytes,kind,created_at,status FROM backups ORDER BY created_at DESC",
        r => new BackupRecord(r.GetString(0), r.IsDBNull(1) ? null : r.GetInt64(1), r.GetString(2), r.GetString(3), r.GetInt64(4), r.GetString(5), r.GetString(6), r.GetString(7)));
    public void Remove(string id) => db.Exec("DELETE FROM backups WHERE backup_id=$i", ("$i", id));
}

public sealed class AppCatalogStore(Database db)
{
    public void Replace(IEnumerable<(string id, string name, string type, string target, string? icon, string source)> apps)
    {
        var now = Database.Now();
        db.InTransaction(() =>
        {
            db.Exec("UPDATE app_catalog SET installed=0");
            foreach (var a in apps)
                db.Exec("""
                    INSERT INTO app_catalog(app_id,name,launch_type,launch_target,icon_hash,source,installed,last_seen) VALUES($i,$n,$ty,$tg,$ic,$s,1,$t)
                    ON CONFLICT(app_id) DO UPDATE SET name=$n, launch_type=$ty, launch_target=$tg, icon_hash=COALESCE($ic,icon_hash), source=$s, installed=1, last_seen=$t
                    """, ("$i", a.id), ("$n", a.name), ("$ty", a.type), ("$tg", a.target), ("$ic", a.icon), ("$s", a.source), ("$t", now));
        });
    }
    public List<JsonObject> List() => db.Query("SELECT app_id,name,launch_type,launch_target,icon_hash,source,installed,last_seen FROM app_catalog ORDER BY installed DESC, name",
        r => new JsonObject
        {
            ["appId"] = r.GetString(0), ["name"] = r.GetString(1), ["launchType"] = r.GetString(2), ["launchTarget"] = r.GetString(3),
            ["iconHash"] = r.IsDBNull(4) ? null : r.GetString(4), ["source"] = r.IsDBNull(5) ? null : r.GetString(5), ["installed"] = r.GetInt64(6) != 0, ["lastSeen"] = r.GetString(7)
        });
}
