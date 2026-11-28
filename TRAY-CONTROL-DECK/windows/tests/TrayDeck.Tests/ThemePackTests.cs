using System.IO.Compression;
using System.Text;
using TrayDeck.Core.Data;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Tests;

public class ThemePackTests
{
    private static readonly byte[] Png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");

    private static (TempDir d, Database db, AssetStore assets) Store()
    {
        var d = new TempDir(); var db = new Database(Path.Combine(d.Path, "t.db"));
        return (d, db, new AssetStore(db, Path.Combine(d.Path, "assets")));
    }

    [Fact(DisplayName = "테마팩 내보내기 → 다른 PC에서 가져오기 왕복 (자산 해시 검증, 미리보기, 라이선스)")]
    public void ExportImportRoundTrip()
    {
        var (d, db, a) = Store();
        using var _d = d; using var _db = db;
        var bg = a.ImportBytes(Png, "bg.png");
        var t = BuiltinThemes.Get("web-runner")!; t.ThemeId = "my-web"; t.Name = "MY WEB"; t.Fx.AssetHash = bg.Hash;
        var path = Path.Combine(d.Path, "x.traytheme");
        ThemePackage.Export([t, BuiltinThemes.Get("aurora")!], new("My Pack", "me", "desc", "CC-BY-4.0", null), a, path, bg.Hash, "license text");

        var (d2, db2, a2) = Store();
        using var _d2 = d2; using var _db2 = db2;
        var rep = ThemePackage.Import(path, a2);
        Assert.Equal("My Pack", rep.Meta.Name);
        Assert.Equal(2, rep.Themes.Count);
        Assert.Equal(1, rep.AssetsImported);
        Assert.True(a2.Exists(bg.Hash));
        Assert.Equal(bg.Hash, rep.Themes.First(x => x.ThemeId == "my-web").Fx.AssetHash);
        Assert.NotNull(rep.PreviewHash);
        Assert.Equal("license text", rep.LicenseText);
    }

    private static string Zip(TempDir d, params (string name, byte[] data)[] entries)
    {
        var p = Path.Combine(d.Path, Guid.NewGuid().ToString("N") + ".traytheme");
        using var z = ZipFile.Open(p, ZipArchiveMode.Create);
        foreach (var (n, b) in entries) { using var s = z.CreateEntry(n).Open(); s.Write(b); }
        return p;
    }
    private static byte[] U(string s) => Encoding.UTF8.GetBytes(s);
    private static readonly byte[] Pack = U("""{"format":"traytheme","formatVersion":1,"name":"P"}""");
    private static byte[] Theme(string extra = "") => U("{\"themeId\":\"t1\",\"name\":\"T1\"" + extra + "}");

    [Fact(DisplayName = "테마팩 거부: 경로 순회 / 모르는 항목 / 해시 불일치 / 없는 자산 / 잘못된 색 / pack.json 누락")]
    public void RejectsMalicious()
    {
        var (d, db, a) = Store();
        using var _d = d; using var _db = db;
        Assert.Throws<InvalidDataException>(() => ThemePackage.Import(Zip(d, ("pack.json", Pack), ("../evil.json", Theme())), a));
        Assert.Throws<InvalidDataException>(() => ThemePackage.Import(Zip(d, ("pack.json", Pack), ("themes/t1.json", Theme()), ("run.exe", [1, 2])), a));
        var wrong = new string('a', 64);
        Assert.Throws<InvalidDataException>(() => ThemePackage.Import(Zip(d, ("pack.json", Pack), ("themes/t1.json", Theme()), ($"assets/{wrong}.png", Png)), a));
        Assert.False(a.Exists(wrong));
        Assert.Throws<InvalidDataException>(() => ThemePackage.Import(Zip(d, ("pack.json", Pack), ("themes/t1.json", Theme($",\"fx\":{{\"assetHash\":\"{wrong}\"}}"))), a));
        Assert.Throws<InvalidDataException>(() => ThemePackage.Import(Zip(d, ("pack.json", Pack), ("themes/t1.json", Theme(",\"tokens\":{\"accent\":\"javascript:x\"}"))), a));
        Assert.Throws<InvalidDataException>(() => ThemePackage.Import(Zip(d, ("themes/t1.json", Theme())), a));
        // a valid minimal pack is accepted and v1-style fields get v2 defaults
        var ok = ThemePackage.Import(Zip(d, ("pack.json", Pack), ("themes/t1.json", Theme())), a);
        Assert.Equal("none", ok.Themes[0].Fx.Background);
    }
}
