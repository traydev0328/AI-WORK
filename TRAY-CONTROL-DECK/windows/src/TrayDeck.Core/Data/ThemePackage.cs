using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Core.Data;

public sealed record ThemePackMeta(string Name, string? Author, string? Description, string? License, string? Homepage);
public sealed record ThemePackReport(ThemePackMeta Meta, List<ThemeDef> Themes, List<ValidationIssue> Issues, int AssetsImported,
    string? PreviewHash, string? LicenseText, string? Readme);

/// <summary>
/// <c>.traytheme</c> theme pack (ZIP) — the open format for sharing themes (spec: themes/README.md):
/// <code>
/// pack.json                       {"format":"traytheme","formatVersion":1,"name":"…","author":"…","license":"CC-BY-4.0",…}
/// themes/&lt;themeId&gt;.json           one or more ThemeDef (format v2), max 64
/// assets/&lt;sha256&gt;.&lt;ext&gt;          images / GIF / video referenced by fx.assetHash (hash is verified)
/// preview.(png|jpg|webp)          optional card image
/// LICENSE[.txt|.md], README.md    optional text
/// </code>
/// Nothing executable is accepted: unknown entries, paths outside the archive, symlinks, zip bombs, oversized or
/// mismatching files are rejected before anything is stored. Import never modifies a profile — the caller decides.
/// </summary>
public static partial class ThemePackage
{
    public const int MaxThemes = 64, MaxEntries = 400;
    public const long MaxTotalBytes = 3L << 30, MaxJson = 256 << 10, MaxText = 256 << 10, MaxPreview = 5 << 20;

    [GeneratedRegex("^themes/[A-Za-z0-9._-]{1,64}\\.json$")] private static partial Regex ThemeEntryRx();
    [GeneratedRegex("^assets/([0-9a-f]{64})\\.(png|jpg|jpeg|webp|gif|svg|mp4|webm|mov|mkv)$")] private static partial Regex AssetEntryRx();
    [GeneratedRegex("^preview\\.(png|jpg|jpeg|webp)$")] private static partial Regex PreviewRx();

    public static ThemePackReport Import(string path, AssetStore assets)
    {
        using var zip = ZipFile.OpenRead(path);
        if (zip.Entries.Count > MaxEntries) throw new InvalidDataException("테마팩 파일 수 상한 초과");
        long total = 0;
        byte[]? packJson = null; string? license = null, readme = null;
        var themeBytes = new List<(string name, byte[] data)>();
        var assetEntries = new List<(ZipArchiveEntry e, string hash)>();
        ZipArchiveEntry? preview = null;
        foreach (var e in zip.Entries)
        {
            var name = e.FullName;
            if (name.EndsWith('/')) continue;
            if (name.Contains('\\') || name.StartsWith('/') || name.Contains("..") || name.Contains(':') || Path.IsPathRooted(name))
                throw new InvalidDataException("허용되지 않는 경로: " + name);
            if ((e.ExternalAttributes >> 16 & 0xF000) == 0xA000) throw new InvalidDataException("심볼릭 링크는 허용되지 않습니다");
            total += e.Length;
            if (total > MaxTotalBytes) throw new InvalidDataException("테마팩 총 크기 상한(3 GiB) 초과");
            if (e.Length > (1 << 20) && e.CompressedLength > 0 && e.Length / (double)e.CompressedLength > ProfilePackage.MaxRatio)
                throw new InvalidDataException("비정상 압축률 (압축 폭탄 의심): " + name);
            if (name == "pack.json") packJson = ReadLimited(e, MaxJson);
            else if (ThemeEntryRx().IsMatch(name)) { if (themeBytes.Count >= MaxThemes) throw new InvalidDataException($"테마는 팩당 최대 {MaxThemes}개"); themeBytes.Add((name, ReadLimited(e, MaxJson))); }
            else if (AssetEntryRx().Match(name) is { Success: true } am) { if (e.Length > AssetStore.MaxVideo) throw new InvalidDataException("자산 크기 상한 초과: " + name); assetEntries.Add((e, am.Groups[1].Value)); }
            else if (PreviewRx().IsMatch(name)) { if (e.Length > MaxPreview) throw new InvalidDataException("미리보기 이미지가 너무 큽니다"); preview = e; }
            else if (name is "LICENSE" or "LICENSE.txt" or "LICENSE.md") license = Encoding.UTF8.GetString(ReadLimited(e, MaxText));
            else if (name == "README.md") readme = Encoding.UTF8.GetString(ReadLimited(e, MaxText));
            else throw new InvalidDataException("테마팩에 허용되지 않는 항목: " + name);
        }
        if (packJson is null) throw new InvalidDataException("pack.json이 없습니다 — .traytheme 파일이 아닙니다");
        if (themeBytes.Count == 0) throw new InvalidDataException("테마(themes/*.json)가 없습니다");
        var pj = JsonNode.Parse(packJson) as JsonObject ?? throw new InvalidDataException("pack.json 형식 오류");
        if (pj["format"]?.ToString() != "traytheme") throw new InvalidDataException("pack.json format이 traytheme이 아닙니다");
        if (pj["formatVersion"]?.GetValue<int>() is not 1) throw new InvalidDataException("지원하지 않는 테마팩 버전 (이 앱은 1)");
        string? S(string k, int max) => pj[k]?.ToString() is { } v ? (v.Length > max ? v[..max] : v) : null;
        var meta = new ThemePackMeta(S("name", 60) ?? Path.GetFileNameWithoutExtension(path), S("author", 80), S("description", 500), S("license", 60), S("homepage", 200));

        // parse + validate every theme before storing any asset
        var themes = new List<ThemeDef>();
        var issues = new List<ValidationIssue>();
        var packHashes = assetEntries.Select(a => a.hash).ToHashSet();
        var seen = new HashSet<string>();
        foreach (var (name, data) in themeBytes)
        {
            ThemeDef t;
            try { t = Json.Deserialize<ThemeDef>(Encoding.UTF8.GetString(data)) ?? throw new InvalidDataException(); }
            catch (Exception ex) when (ex is System.Text.Json.JsonException or InvalidDataException) { throw new InvalidDataException("테마 JSON 형식 오류: " + name); }
            ProfileValidator.ValidateTheme(t, $"themes[{t.ThemeId}]", (p, m) => issues.Add(new("error", p, m)), (p, m) => issues.Add(new("warning", p, m)),
                (p, h) => { if (!packHashes.Contains(h) && !assets.Exists(h)) issues.Add(new("error", p, "팩에도 저장소에도 없는 자산 " + h[..Math.Min(12, h.Length)])); }, seen);
            themes.Add(t);
        }
        if (issues.Any(i => i.Severity == "error")) throw new InvalidDataException("테마 검증 실패:\n" + string.Join("\n", issues.Where(i => i.Severity == "error").Take(10).Select(i => $"• {i.Path}: {i.Message}")));

        int imported = 0;
        var dir = Path.Combine(Path.GetTempPath(), "traydeck-theme-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            foreach (var (e, hash) in assetEntries)
            {
                // friendly original name for the media library: "<pack> · <file>"
                var tmp = Path.Combine(dir, Safe(meta.Name) + "-" + hash[..8] + Path.GetExtension(e.FullName));
                using (var src = e.Open()) using (var dst = System.IO.File.Create(tmp)) CopyLimited(src, dst, AssetStore.MaxVideo);
                if (Hashing.Sha256File(tmp) != hash) throw new InvalidDataException("자산 해시 불일치 (손상된 테마팩): " + hash[..12]);
                assets.Import(tmp, "theme");
                imported++;
            }
            string? previewHash = null;
            if (preview != null)
            {
                var tmp = Path.Combine(dir, Safe(meta.Name) + "-preview" + Path.GetExtension(preview.FullName));
                using (var src = preview.Open()) using (var dst = System.IO.File.Create(tmp)) CopyLimited(src, dst, MaxPreview);
                previewHash = assets.Import(tmp, "theme-preview").Hash;
            }
            return new ThemePackReport(meta, themes, issues, imported, previewHash, license, readme);
        }
        finally { try { Directory.Delete(dir, true); } catch { } }
    }

    public static void Export(IReadOnlyList<ThemeDef> themes, ThemePackMeta meta, AssetStore assets, string path, string? previewHash = null, string? licenseText = null)
    {
        if (themes.Count is 0 or > MaxThemes) throw new ArgumentException($"테마 1~{MaxThemes}개를 선택하세요");
        var tmp = path + ".tmp";
        using (var fs = System.IO.File.Create(tmp))
        using (var zip = new ZipArchive(fs, ZipArchiveMode.Create))
        {
            var pj = new JsonObject
            {
                ["format"] = "traytheme", ["formatVersion"] = 1, ["name"] = meta.Name, ["author"] = meta.Author, ["description"] = meta.Description,
                ["license"] = meta.License, ["homepage"] = meta.Homepage, ["appVersion"] = ProtocolInfo.AppVersion, ["exportedAt"] = DateTime.UtcNow.ToString("O"),
            };
            Text(zip, "pack.json", pj.ToJsonString(Json.Indented));
            var done = new HashSet<string>();
            foreach (var t in themes)
            {
                Text(zip, $"themes/{t.ThemeId}.json", Json.Serialize(t, true));
                if (t.Fx.AssetHash is { } h && done.Add(h) && assets.Exists(h)) AddFile(zip, $"assets/{h}.{Ext(assets.Get(h)?.Mime)}", assets.PathFor(h), CompressionLevel.NoCompression);
            }
            if (previewHash != null && assets.Exists(previewHash))
            {
                var ext = Ext(assets.Get(previewHash)?.Mime);
                if (ext is "png" or "jpg" or "webp") AddFile(zip, "preview." + ext, assets.PathFor(previewHash), CompressionLevel.NoCompression);
            }
            if (!string.IsNullOrWhiteSpace(licenseText)) Text(zip, "LICENSE.txt", licenseText);
        }
        System.IO.File.Move(tmp, path, true);
    }

    private static string Ext(string? mime) => mime switch
    {
        "image/png" => "png", "image/jpeg" => "jpg", "image/webp" => "webp", "image/gif" => "gif", "image/svg+xml" => "svg",
        "video/mp4" => "mp4", "video/webm" => "webm", "video/quicktime" => "mov", "video/x-matroska" => "mkv",
        _ => throw new InvalidDataException("테마팩에 넣을 수 없는 자산 형식: " + mime)
    };
    private static string Safe(string s) => new(s.Select(c => char.IsLetterOrDigit(c) || c is '-' or '_' ? c : '_').Take(40).ToArray());
    private static void Text(ZipArchive z, string name, string text) { using var w = new StreamWriter(z.CreateEntry(name, CompressionLevel.Optimal).Open(), new UTF8Encoding(false)); w.Write(text); }
    private static void AddFile(ZipArchive z, string name, string src, CompressionLevel level) { using var s = System.IO.File.OpenRead(src); using var d = z.CreateEntry(name, level).Open(); s.CopyTo(d); }

    private static byte[] ReadLimited(ZipArchiveEntry e, long max) { using var s = e.Open(); using var ms = new MemoryStream(); CopyLimited(s, ms, max); return ms.ToArray(); }
    private static void CopyLimited(Stream src, Stream dst, long max)
    {
        var buf = new byte[81920]; long n = 0; int r;
        while ((r = src.Read(buf, 0, buf.Length)) > 0) { n += r; if (n > max) throw new InvalidDataException("항목 크기 상한 초과"); dst.Write(buf, 0, r); }
    }
}
