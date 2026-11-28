using System.IO.Compression;
using System.Text;
using TrayDeck.Core.Data;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Tests;

public class WidgetAndWeatherTests
{
    [Fact(DisplayName = "위젯 타일: 타이머/메모/슬라이드쇼/달력 검증 + 슬라이드쇼 사진이 동기화 대상에 포함")]
    public void WidgetValidation()
    {
        var p = DefaultProfileFactory.Create();
        var pg = new Page { PageId = "widgets", Name = "W", Order = 99 }; p.Pages.Add(pg);
        var cell = (r: 0, c: 0);
        var h = new string('c', 64);
        var tile = new Tile { TileId = "w1", Kind = TileKinds.Slideshow, Row = cell.r, Col = cell.c, Widget = new WidgetConfig { AssetHashes = [h], IntervalSec = 8 } };
        pg.Tiles.Add(tile);
        var errs = ProfileValidator.Validate(p).Where(i => i.Severity == "error").ToList();
        Assert.True(errs.Count == 0, string.Join("\n", errs.Select(e => e.Path + " " + e.Message)));
        Assert.Contains(h, ProfileValidator.CollectAssetHashes(p));
        tile.Widget.AssetHashes.Clear();
        Assert.Contains(ProfileValidator.Validate(p), i => i.Path.Contains("w1") && i.Severity == "error");
        tile.Kind = TileKinds.Timer; tile.Widget = new WidgetConfig { TimerMode = "pomodoro", WorkMin = 0 };
        Assert.Contains(ProfileValidator.Validate(p), i => i.Path.Contains("w1") && i.Severity == "error");
        tile.Widget = new WidgetConfig { TimerMode = "countdown", DurationSec = 90, OnFinishActionId = "nope" };
        Assert.Contains(ProfileValidator.Validate(p), i => i.Path.Contains("onFinishActionId"));
        tile.Kind = TileKinds.Note; tile.Widget = new WidgetConfig { Text = new string('x', 5000) };
        Assert.Contains(ProfileValidator.Validate(p), i => i.Path.Contains("widget.text"));
    }

    [Fact(DisplayName = "날씨: Open-Meteo 응답 파싱, 좌표 0.01° 반올림, 꺼져 있으면 UNAVAILABLE(0 아님)")]
    public async Task WeatherParseAndPrivacy()
    {
        var json = """{"current":{"temperature_2m":3.4,"relative_humidity_2m":71,"apparent_temperature":-0.8,"weather_code":61,"wind_speed_10m":12.3,"is_day":1},"daily":{"temperature_2m_max":[6.1],"temperature_2m_min":[-1.2]}}""";
        var n = TrayDeck.Core.Telemetry.WeatherProvider.Parse(json);
        Assert.Equal(3.4, n.Temp); Assert.Equal(61, n.Code); Assert.Equal(6.1, n.Max); Assert.Equal(-1.2, n.Min);
        Assert.Equal("약한 비", TrayDeck.Core.Telemetry.WeatherProvider.Describe(61));
        Assert.Contains("latitude=37.57&longitude=126.98", TrayDeck.Core.Telemetry.WeatherProvider.Url(37.566535, 126.977969));
        await using var off = new TrayDeck.Core.Telemetry.WeatherProvider(() => new(false, 37.5, 127, "서울"));
        var r = await off.ReadBatchAsync(CancellationToken.None);
        Assert.All(r, x => { Assert.Null(x.Value); Assert.Equal(TrayDeck.Core.Telemetry.SensorStatus.UNAVAILABLE, x.Status); });
    }
}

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

    /// <summary>Runs only when TRAY_PACKS_DIR points at the generated official packs (dist/packs).</summary>
    [Fact(DisplayName = "공식 영상 테마팩: 엔진 가져오기 검증 통과 (TRAY_PACKS_DIR 지정 시)")]
    public void OfficialVideoPacks()
    {
        var dir = Environment.GetEnvironmentVariable("TRAY_PACKS_DIR");
        if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return;
        var files = Directory.GetFiles(dir, "*.traytheme");
        Assert.NotEmpty(files);
        foreach (var f in files)
        {
            var (d, db, a) = Store();
            using var _d = d; using var _db = db;
            var rep = ThemePackage.Import(f, a);
            var t = Assert.Single(rep.Themes);
            Assert.NotNull(t.Fx.AssetHash);
            Assert.True(a.Exists(t.Fx.AssetHash!), f);
            Assert.Equal("video/mp4", a.Get(t.Fx.AssetHash!)!.Mime);
            Assert.Equal("CC-BY-4.0", rep.Meta.License);
            Assert.NotNull(rep.PreviewHash);
            Assert.DoesNotContain(rep.Issues, i => i.Severity == "error");
        }
    }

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
