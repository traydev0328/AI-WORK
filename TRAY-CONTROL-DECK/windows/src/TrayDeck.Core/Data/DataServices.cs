using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Core.Data;

public sealed record ImportReport(Profile Profile, List<string> Disabled, List<string> MissingApps, List<ValidationIssue> Issues);

/// <summary>.traydeck (ZIP) profile package: manifest.json, profile.json, assets/{sha256}, checksums.json.</summary>
public static partial class ProfilePackage
{
    public const int MaxEntries = 5000;
    public const long MaxTotalBytes = 4L << 30;
    public const double MaxRatio = 200;

    [GeneratedRegex("^assets/[0-9a-f]{64}$")] private static partial Regex AssetEntryRx();

    public static void Export(Profile profile, AssetStore assets, string path)
    {
        var tmp = path + ".tmp";
        var checksums = new JsonObject();
        using (var fs = File.Create(tmp))
        using (var zip = new ZipArchive(fs, ZipArchiveMode.Create))
        {
            var profJson = Json.Serialize(profile, true);
            Add(zip, "profile.json", Encoding.UTF8.GetBytes(profJson), checksums);
            foreach (var h in ProfileValidator.CollectAssetHashes(profile))
            {
                if (!assets.Exists(h)) continue;
                var e = zip.CreateEntry("assets/" + h, CompressionLevel.Fastest);
                using (var src = File.OpenRead(assets.PathFor(h))) using (var dst = e.Open()) src.CopyTo(dst);
                checksums["assets/" + h] = h;
            }
            var manifest = new JsonObject
            {
                ["format"] = "traydeck", ["formatVersion"] = 1, ["appVersion"] = ProtocolInfo.AppVersion, ["exportedAt"] = DateTime.UtcNow.ToString("O"),
                ["profileId"] = profile.ProfileId, ["name"] = profile.Name, ["revision"] = profile.Revision,
                ["assetMime"] = new JsonObject(ProfileValidator.CollectAssetHashes(profile).Where(assets.Exists).Select(h => KeyValuePair.Create(h, (JsonNode?)assets.Get(h)?.Mime)))
            };
            Add(zip, "manifest.json", Encoding.UTF8.GetBytes(manifest.ToJsonString()), checksums);
            var ce = zip.CreateEntry("checksums.json");
            using var cw = new StreamWriter(ce.Open());
            cw.Write(checksums.ToJsonString());
        }
        File.Move(tmp, path, true);
    }

    private static void Add(ZipArchive zip, string name, byte[] data, JsonObject checksums)
    {
        var e = zip.CreateEntry(name, CompressionLevel.Optimal);
        using (var s = e.Open()) s.Write(data);
        checksums[name] = Hashing.Sha256Hex(data);
    }

    /// <summary>Safe import. Imported scripts / power automation / absolute paths are disabled pending review.</summary>
    public static ImportReport Import(string path, AssetStore assets, Func<string, bool>? appInstalled = null)
    {
        using var zip = ZipFile.OpenRead(path);
        if (zip.Entries.Count > MaxEntries) throw new InvalidDataException("파일 수 상한 초과");
        long total = 0;
        byte[]? profileBytes = null, checksumBytes = null, manifestBytes = null;
        var assetEntries = new List<ZipArchiveEntry>();
        foreach (var e in zip.Entries)
        {
            var name = e.FullName;
            if (name.Contains('\\') || name.StartsWith('/') || name.Contains("..") || name.Contains(':') || Path.IsPathRooted(name))
                throw new InvalidDataException("허용되지 않는 경로: " + name);
            if ((e.ExternalAttributes >> 16 & 0xF000) == 0xA000) throw new InvalidDataException("심볼릭 링크는 허용되지 않습니다");
            total += e.Length;
            if (total > MaxTotalBytes) throw new InvalidDataException("총 크기 상한 초과");
            if (e.Length > (1 << 20) && e.CompressedLength > 0 && e.Length / (double)e.CompressedLength > MaxRatio) throw new InvalidDataException("비정상 압축률 (압축 폭탄 의심)");
            switch (name)
            {
                case "profile.json": profileBytes = ReadLimited(e, 32 << 20); break;
                case "checksums.json": checksumBytes = ReadLimited(e, 4 << 20); break;
                case "manifest.json": manifestBytes = ReadLimited(e, 1 << 20); break;
                default:
                    if (name.EndsWith('/')) continue;
                    if (!AssetEntryRx().IsMatch(name)) throw new InvalidDataException("알 수 없는 항목: " + name);
                    if (e.Length > AssetStore.MaxVideo) throw new InvalidDataException("자산 크기 상한 초과");
                    assetEntries.Add(e);
                    break;
            }
        }
        if (profileBytes is null || checksumBytes is null || manifestBytes is null) throw new InvalidDataException("필수 항목(manifest/profile/checksums) 누락");
        var checks = JsonNode.Parse(checksumBytes) as JsonObject ?? throw new InvalidDataException("checksums 형식 오류");
        if (checks["profile.json"]?.ToString() != Hashing.Sha256Hex(profileBytes)) throw new InvalidDataException("profile.json 무결성 검사 실패");
        var manifest = JsonNode.Parse(manifestBytes) as JsonObject;
        if (manifest?["format"]?.ToString() != "traydeck" || manifest["formatVersion"]?.GetValue<int>() != 1) throw new InvalidDataException("지원하지 않는 프로필 형식");
        var profile = Json.Deserialize<Profile>(Encoding.UTF8.GetString(profileBytes)) ?? throw new InvalidDataException("profile 형식 오류");
        foreach (var a in profile.Actions)
            if (ActionCatalog.Get(a.Type) is null) throw new InvalidDataException("알 수 없는 액션 종류: " + a.Type);

        foreach (var e in assetEntries)
        {
            var hash = e.FullName[7..];
            var tmp = Path.Combine(Path.GetTempPath(), "traydeck-import-" + Guid.NewGuid().ToString("N"));
            try
            {
                using (var src = e.Open()) using (var dst = File.Create(tmp)) CopyLimited(src, dst, AssetStore.MaxVideo);
                if (Hashing.Sha256File(tmp) != hash) throw new InvalidDataException("자산 해시 불일치: " + hash[..12]);
                assets.Import(tmp, "imported");
            }
            finally { try { File.Delete(tmp); } catch { } }
        }

        var disabled = new List<string>();
        foreach (var a in profile.Actions)
        {
            bool risky = a.Type is "script.run" or "process.terminate" || a.Type.StartsWith("pc.") && a.Type is not ("pc.lock" or "pc.wake" or "pc.abort");
            bool absPath = new[] { "path", "exe", "workingDir", "folder" }.Any(k => a.Args[k]?.ToString() is { Length: > 2 } v && (Path.IsPathRooted(v) || v.Contains(":\\")));
            if ((risky || absPath) && a.Enabled) { a.Enabled = false; disabled.Add($"액션 '{a.Name ?? a.ActionId}' ({a.Type}){(absPath ? " — 절대 경로 재지정 필요" : "")}"); }
        }
        foreach (var r in profile.Rules)
            if (r.Enabled || !r.NeedsReview) { r.Enabled = false; r.NeedsReview = true; disabled.Add($"자동화 규칙 '{r.Name}'"); }
        var missingApps = new List<string>();
        if (appInstalled != null)
            foreach (var a in profile.Actions.Where(a => a.Type == "app.launch"))
                if (a.Args["path"]?.ToString() is { Length: > 0 } p && !appInstalled(p)) missingApps.Add(a.Name ?? p);
        var issues = ProfileValidator.Validate(profile, assets.Exists);
        return new ImportReport(profile, disabled, missingApps, issues);
    }

    private static byte[] ReadLimited(ZipArchiveEntry e, long max)
    {
        using var s = e.Open(); using var ms = new MemoryStream();
        CopyLimited(s, ms, max);
        return ms.ToArray();
    }

    private static void CopyLimited(Stream src, Stream dst, long max)
    {
        var buf = new byte[81920]; long n = 0; int r;
        while ((r = src.Read(buf, 0, buf.Length)) > 0)
        {
            n += r;
            if (n > max) throw new InvalidDataException("항목 크기 상한 초과");
            dst.Write(buf, 0, r);
        }
    }
}

public sealed record RestorePreview(string BackupId, List<(string profileId, string name, long revisions)> Profiles, int Assets, string CreatedAt);

/// <summary>Local backups (spec §16.4): consistent DB snapshot + referenced assets; secrets excluded. Retention 7 daily + 4 weekly.</summary>
public sealed class BackupService(Database db, BackupStore backups, ProfileStore profiles, AssetStore assets, string backupDir, Diagnostics.Logger log)
{
    public string BackupDir { get; set; } = backupDir;
    public int KeepDaily { get; set; } = 7;
    public int KeepWeekly { get; set; } = 4;
    public long MaxTotalBytes { get; set; } = 5L << 30;

    public BackupRecord Create(string kind)
    {
        Directory.CreateDirectory(BackupDir);
        var id = DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + kind;
        var file = Path.Combine(BackupDir, $"TRAY_ControlDeck_{id}.traybak");
        var tmpDb = Path.Combine(Path.GetTempPath(), $"traydeck-bk-{Guid.NewGuid():N}.db");
        try
        {
            db.BackupTo(tmpDb);
            using (var c = new SqliteConnection($"Data Source={tmpDb};Pooling=False"))
            {
                c.Open();
                using var cmd = c.CreateCommand();
                // strip credentials and secrets from the backup copy
                cmd.CommandText = "UPDATE devices SET credential_hash=''; DELETE FROM settings WHERE key LIKE 'secret.%' OR key='obs'; DELETE FROM telemetry_raw; VACUUM;";
                cmd.ExecuteNonQuery();
            }
            var hashes = new HashSet<string>();
            foreach (var (pid, _, _) in profiles.List())
            {
                if (profiles.GetDraft(pid) is { } d) hashes.UnionWith(ProfileValidator.CollectAssetHashes(d));
                foreach (var r in profiles.Revisions(pid, 20))
                    if (profiles.GetRevision(pid, r.Revision) is { } snap && Json.Deserialize<Profile>(snap.json) is { } sp) hashes.UnionWith(ProfileValidator.CollectAssetHashes(sp));
            }
            var tmp = file + ".tmp";
            using (var fs = File.Create(tmp))
            using (var zip = new ZipArchive(fs, ZipArchiveMode.Create))
            {
                zip.CreateEntryFromFile(tmpDb, "db/deck.db", CompressionLevel.Optimal);
                foreach (var h in hashes.Where(assets.Exists))
                    zip.CreateEntryFromFile(assets.PathFor(h), "assets/" + h, CompressionLevel.Fastest);
                var e = zip.CreateEntry("manifest.json");
                using var w = new StreamWriter(e.Open());
                w.Write(new JsonObject { ["format"] = "traybak", ["version"] = 1, ["createdAt"] = DateTime.UtcNow.ToString("O"), ["kind"] = kind, ["assets"] = hashes.Count, ["dbHash"] = Hashing.Sha256File(tmpDb) }.ToJsonString());
            }
            File.Move(tmp, file, true);
            var rec = new BackupRecord(id, null, file, Hashing.Sha256File(file), new FileInfo(file).Length, kind, DateTime.UtcNow.ToString("O"), "OK");
            backups.Add(rec);
            log.Info("backup", "BACKUP_CREATED", $"{Path.GetFileName(file)} {rec.Bytes} bytes");
            ApplyRetention();
            return rec;
        }
        finally { try { File.Delete(tmpDb); } catch { } }
    }

    public bool Verify(BackupRecord b) => File.Exists(b.FilePath) && Hashing.Sha256File(b.FilePath) == b.Hash;

    public RestorePreview Preview(BackupRecord b)
    {
        var dir = Extract(b);
        try
        {
            using var c = new SqliteConnection($"Data Source={Path.Combine(dir, "db", "deck.db")};Mode=ReadOnly;Pooling=False");
            c.Open();
            using var cmd = c.CreateCommand();
            cmd.CommandText = "SELECT p.profile_id, p.name, (SELECT COUNT(*) FROM revisions r WHERE r.profile_id=p.profile_id) FROM profiles p";
            var list = new List<(string, string, long)>();
            using (var rd = cmd.ExecuteReader()) while (rd.Read()) list.Add((rd.GetString(0), rd.GetString(1), rd.GetInt64(2)));
            int nAssets = Directory.Exists(Path.Combine(dir, "assets")) ? Directory.GetFiles(Path.Combine(dir, "assets")).Length : 0;
            return new RestorePreview(b.BackupId, list, nAssets, b.CreatedAt);
        }
        finally { SqliteConnection.ClearAllPools(); try { Directory.Delete(dir, true); } catch { } }
    }

    /// <summary>Restores profiles (drafts + revisions) and assets. Takes a safety backup first. Device pairings and keys are untouched.</summary>
    public int Restore(BackupRecord b)
    {
        if (!Verify(b)) throw new InvalidDataException("백업 파일 무결성 검사 실패");
        Create("pre-restore");
        var dir = Extract(b);
        try
        {
            var assetDir = Path.Combine(dir, "assets");
            if (Directory.Exists(assetDir))
                foreach (var f in Directory.GetFiles(assetDir))
                    if (Hashing.Sha256File(f) == Path.GetFileName(f)) assets.Import(f, "restored");
            int n = 0;
            using var c = new SqliteConnection($"Data Source={Path.Combine(dir, "db", "deck.db")};Mode=ReadOnly;Pooling=False");
            c.Open();
            var drafts = new List<(string, string)>(); var revs = new List<(string, long, string, string, string, string?)>();
            using (var cmd = c.CreateCommand())
            {
                cmd.CommandText = "SELECT profile_id, draft_json FROM profiles";
                using var rd = cmd.ExecuteReader();
                while (rd.Read()) drafts.Add((rd.GetString(0), rd.GetString(1)));
            }
            using (var cmd = c.CreateCommand())
            {
                cmd.CommandText = "SELECT profile_id, revision, snapshot_json, snapshot_hash, created_at, note FROM revisions";
                using var rd = cmd.ExecuteReader();
                while (rd.Read()) revs.Add((rd.GetString(0), rd.GetInt64(1), rd.GetString(2), rd.GetString(3), rd.GetString(4), rd.IsDBNull(5) ? null : rd.GetString(5)));
            }
            db.InTransaction(() =>
            {
                foreach (var (pid, json) in drafts)
                {
                    var p = Json.Deserialize<Profile>(json)!;
                    db.Exec("DELETE FROM revisions WHERE profile_id=$p", ("$p", pid));
                    db.Exec("INSERT INTO profiles(profile_id,name,draft_json,active_revision,updated_at) VALUES($p,$n,$j,0,$t) ON CONFLICT(profile_id) DO UPDATE SET name=$n, draft_json=$j, updated_at=$t",
                        ("$p", pid), ("$n", p.Name), ("$j", json), ("$t", Database.Now()));
                    n++;
                }
                foreach (var r in revs)
                    db.Exec("INSERT OR REPLACE INTO revisions(profile_id,revision,schema_version,snapshot_json,snapshot_hash,created_at,note) VALUES($p,$r,1,$j,$h,$t,$n)",
                        ("$p", r.Item1), ("$r", r.Item2), ("$j", r.Item3), ("$h", r.Item4), ("$t", r.Item5), ("$n", r.Item6));
            });
            log.Info("backup", "BACKUP_RESTORED", b.BackupId);
            return n;
        }
        finally { SqliteConnection.ClearAllPools(); try { Directory.Delete(dir, true); } catch { } }
    }

    private string Extract(BackupRecord b)
    {
        var dir = Path.Combine(Path.GetTempPath(), "traydeck-restore-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        using var zip = ZipFile.OpenRead(b.FilePath);
        foreach (var e in zip.Entries)
        {
            if (e.FullName.Contains("..") || Path.IsPathRooted(e.FullName) || e.FullName.Contains('\\')) throw new InvalidDataException("잘못된 백업 항목");
            if (!(e.FullName == "manifest.json" || e.FullName == "db/deck.db" || Regex.IsMatch(e.FullName, "^assets/[0-9a-f]{64}$"))) continue;
            var dest = Path.GetFullPath(Path.Combine(dir, e.FullName));
            if (!dest.StartsWith(dir)) throw new InvalidDataException("zip-slip");
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            e.ExtractToFile(dest, true);
        }
        return dir;
    }

    /// <summary>Daily backup if the active revisions changed since the last automatic backup.</summary>
    public BackupRecord? AutoBackupIfChanged(SettingsStore settings)
    {
        var sig = string.Join(",", profiles.List().Select(p => p.id + ":" + p.active));
        var last = settings.Get<string>("backup.lastSignature", "");
        var lastAt = settings.Get<DateTime>("backup.lastAt", DateTime.MinValue);
        if (sig == last || DateTime.UtcNow - lastAt < TimeSpan.FromHours(20)) return null;
        var r = Create("daily");
        settings.Set("backup.lastSignature", sig);
        settings.Set("backup.lastAt", DateTime.UtcNow);
        return r;
    }

    public void ApplyRetention()
    {
        var auto = backups.List().Where(b => b.Kind is "daily").OrderByDescending(b => b.CreatedAt).ToList();
        var keep = new HashSet<string>(auto.Take(KeepDaily).Select(b => b.BackupId));
        foreach (var wk in auto.GroupBy(b => System.Globalization.ISOWeek.GetWeekOfYear(DateTime.Parse(b.CreatedAt)) + DateTime.Parse(b.CreatedAt).Year * 100).Take(KeepWeekly))
            keep.Add(wk.First().BackupId);
        foreach (var b in auto.Where(b => !keep.Contains(b.BackupId))) Delete(b);
        long total = 0;
        foreach (var b in backups.List().OrderByDescending(b => b.CreatedAt))
        {
            total += b.Bytes;
            if (total > MaxTotalBytes && b.Kind != "manual") Delete(b);
        }
    }

    public void Delete(BackupRecord b)
    {
        try { File.Delete(b.FilePath); } catch { }
        backups.Remove(b.BackupId);
    }
}
