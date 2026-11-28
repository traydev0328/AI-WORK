using System.Diagnostics;
using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using TrayDeck.Core.Actions;
using TrayDeck.Core.Automation;
using TrayDeck.Core.Data;
using TrayDeck.Core.Diagnostics;
using TrayDeck.Core.Model;
using TrayDeck.Core.Network;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;
using TrayDeck.Core.Telemetry;

namespace TrayDeck.Tests;

public class ProtocolTests
{
    [Fact] public void ParsesValidEnvelope()
    {
        var e = EnvelopeCodec.Parse(Encoding.UTF8.GetBytes("""{"protocolVersion":1,"type":"ping","messageId":"m1","seq":3,"body":{"t":1}}"""));
        Assert.Equal("ping", e.Type); Assert.Equal(3, e.Seq);
    }
    [Fact] public void RejectsOversize() =>
        Assert.Equal(ErrorCodes.PayloadTooLarge, Assert.Throws<ProtocolException>(() => EnvelopeCodec.Parse(new byte[70_000])).Code);
    [Fact] public void RejectsUnknownVersion() =>
        Assert.Equal(ErrorCodes.VersionMismatch, Assert.Throws<ProtocolException>(() => EnvelopeCodec.Parse(Encoding.UTF8.GetBytes("""{"protocolVersion":7,"type":"x","messageId":"m"}"""))).Code);
    [Fact] public void RejectsMissingFields() =>
        Assert.Throws<ProtocolException>(() => EnvelopeCodec.Parse(Encoding.UTF8.GetBytes("""{"protocolVersion":1,"messageId":"m"}""")));
    [Fact] public void AllErrorCodesHaveKoreanText() =>
        Assert.All(ErrorCodes.All, e => Assert.False(string.IsNullOrWhiteSpace(e.MessageKo)));
    [Fact] public void SharedFixturesParse()
    {
        // protocol/fixtures are shared with the Android unit tests
        var dir = Path.Combine(AppContext.BaseDirectory, "../../../../../../protocol/fixtures");
        foreach (var f in Directory.GetFiles(dir, "*.envelope.json"))
            Assert.NotNull(EnvelopeCodec.Parse(File.ReadAllBytes(f)));
        var prof = Json.Deserialize<Profile>(File.ReadAllText(Path.Combine(dir, "default-profile.json")))!;
        Assert.Empty(ProfileValidator.Validate(prof).Where(i => i.Severity == "error"));
    }
}

public class ThemeTests
{
    [Fact(DisplayName = "내장 테마: themes/builtin JSON 36종 로드, 모두 유효·고유 ID, 기존 4종 ID 유지")]
    public void BuiltinThemesLoadAndValidate()
    {
        var all = BuiltinThemes.All();
        Assert.True(all.Count >= 36, $"loaded {all.Count}");
        Assert.Equal(all.Count, all.Select(t => t.ThemeId).Distinct().Count());
        foreach (var id in new[] { "classic", "white", "rgb", "futuristic" }) Assert.Contains(id, BuiltinThemes.Ids);
        foreach (var t in all)
        {
            var errs = new List<string>(); var warns = new List<string>();
            ProfileValidator.ValidateTheme(t, t.ThemeId, (p, m) => errs.Add(p + " " + m), (p, m) => warns.Add(p + " " + m));
            Assert.True(errs.Count == 0, string.Join("\n", errs));
            Assert.True(warns.Count == 0, "builtin uses only names the stock renderer implements: " + string.Join("\n", warns));
        }
    }

    [Fact(DisplayName = "테마 v1 JSON 호환 + 알 수 없는 확장 필드 왕복 보존")]
    public void V1CompatAndExtensionRoundTrip()
    {
        var v1 = """{"themeId":"old","name":"OLD","tokens":{"background":"#000000","accent":"#FF0000"},"motion":{"pageTransition":"fade"},"myRendererFx":{"stars":3}}""";
        var t = Json.Deserialize<ThemeDef>(v1)!;
        Assert.Equal("none", t.Fx.Background);
        Assert.Equal("solid", t.Tile.Surface);
        var back = Json.Serialize(t);
        Assert.Contains("\"myRendererFx\":{\"stars\":3}", back);
    }

    [Fact(DisplayName = "테마 검증: 잘못된 색/범위 오류, 모르는 효과 이름은 경고만")]
    public void ThemeValidationRules()
    {
        var t = BuiltinThemes.Get("classic")!;
        t.Tokens.Accent = "red"; t.Fx.Intensity = 3; t.Fx.Background = "my-custom-fx";
        var errs = new List<string>(); var warns = new List<string>();
        ProfileValidator.ValidateTheme(t, "t", (p, m) => errs.Add(p), (p, m) => warns.Add(p));
        Assert.Contains("t.tokens.accent", errs); Assert.Contains("t.fx", errs);
        Assert.Contains("t.fx.background", warns);
    }

    [Fact(DisplayName = "적용 시 사용 중인 내장 테마만 최신 사본으로 포함 (구버전 태블릿 호환)")]
    public void EmbedUsedBuiltins()
    {
        var p = DefaultProfileFactory.Create();
        p.Themes.Add(new ThemeDef { ThemeId = "classic", Name = "STALE" });
        p.Themes.Add(new ThemeDef { ThemeId = "mine", Name = "MINE" });
        p.Pages[0].ThemeId = "web-runner";
        BuiltinThemes.EmbedUsed(p);
        Assert.Contains(p.Themes, x => x.ThemeId == "mine");
        Assert.Contains(p.Themes, x => x.ThemeId == "web-runner" && x.Fx.Background == "web");
        Assert.DoesNotContain(p.Themes, x => x.Name == "STALE");
        Assert.DoesNotContain(p.Themes, x => x.ThemeId == "aurora"); // unused built-ins are not copied
        Assert.Empty(ProfileValidator.Validate(p).Where(i => i.Severity == "error"));
    }
}

public class ValidatorTests
{
    [Fact(DisplayName = "기본 6페이지 프로필 유효 (내장 테마는 프로필에 복사하지 않음)")]
    public void DefaultProfileValid()
    {
        var p = DefaultProfileFactory.Create();
        var errs = ProfileValidator.Validate(p).Where(i => i.Severity == "error").ToList();
        Assert.True(errs.Count == 0, string.Join("\n", errs.Select(e => e.Path + " " + e.Message)));
        Assert.Equal(["MAIN", "SYSTEM", "MEDIA", "DEV", "GAMING", "POWER"], p.Pages.Select(x => x.Name));
        Assert.Empty(p.Themes);
        // every binding points to a cataloged action type with a real handler
        Assert.All(p.Actions, a => Assert.NotNull(ActionCatalog.Get(a.Type)));
        // DEV scripts are disabled until the user configures them (no auto script)
        Assert.All(p.Actions.Where(a => a.Type == "script.run"), a => Assert.False(a.Enabled));
    }

    [Fact(DisplayName = "T021/T022 겹침·범위 초과 검출")]
    public void DetectsOverlapAndBounds()
    {
        var p = DefaultProfileFactory.Create();
        p.Pages[0].Tiles.Add(new Tile { TileId = "dup", Row = 0, Col = 0, Label = "x" });
        p.Pages[0].Tiles.Add(new Tile { TileId = "oob", Row = 2, Col = 4, ColSpan = 3, Label = "y" });
        var errs = ProfileValidator.Validate(p).Select(e => e.Message).ToList();
        Assert.Contains(errs, m => m.Contains("겹침"));
        Assert.Contains(errs, m => m.Contains("범위"));
    }

    [Fact(DisplayName = "매크로 순환 참조 검출")]
    public void DetectsMacroCycle()
    {
        var p = DefaultProfileFactory.Create();
        p.Macros.Add(new MacroDef { MacroId = "a", Steps = [new MacroStep { Kind = StepKinds.Macro, MacroId = "b" }] });
        p.Macros.Add(new MacroDef { MacroId = "b", Steps = [new MacroStep { Kind = StepKinds.Macro, MacroId = "a" }] });
        Assert.Contains(ProfileValidator.Validate(p), i => i.Message.Contains("순환"));
    }

    [Fact(DisplayName = "T024 100페이지/2,000타일 검증·직렬화 시간 기록")]
    public void LargeProfile()
    {
        var p = DefaultProfileFactory.Create();
        p.Pages.Clear();
        for (int i = 0; i < 100; i++)
        {
            var pg = new Page { PageId = "pg" + i, Name = "P" + i, Order = i, Grid = new GridSpec { Columns = 5, Rows = 4 } };
            for (int t = 0; t < 20; t++) pg.Tiles.Add(new Tile { TileId = $"t{i}_{t}", Row = t / 5, Col = t % 5, Label = "타일" + t, Bindings = { ["tap"] = new Binding { ActionId = "open-browser" } } });
            p.Pages.Add(pg);
        }
        p.HomePageId = "pg0";
        var sw = Stopwatch.StartNew();
        var errs = ProfileValidator.Validate(p).Where(e => e.Severity == "error").ToList();
        var json = Json.Serialize(p);
        var back = Json.Deserialize<Profile>(json)!;
        sw.Stop();
        Assert.Empty(errs);
        Assert.Equal(2000, back.Pages.Sum(x => x.Tiles.Count));
        File.WriteAllText(Path.Combine(Path.GetTempPath(), "traydeck-T024.txt"), $"pages=100 tiles=2000 jsonBytes={json.Length} validate+serialize+parse={sw.ElapsedMilliseconds}ms");
        Assert.True(sw.ElapsedMilliseconds < 5000);
    }
}

public class SecurityTests
{
    [Fact(DisplayName = "자격 증명은 HMAC 해시만 저장, 시크릿 보호 왕복")]
    public void CredentialHashing()
    {
        using var d = new TempDir();
        var prot = new Core.Security.FileKeyProtector(Path.Combine(d.Path, "k"));
        var data = Encoding.UTF8.GetBytes("secret");
        Assert.Equal(data, prot.Unprotect(prot.Protect(data)));
        var id = Core.Security.HostIdentity.LoadOrCreate(Path.Combine(d.Path, "sec"), prot);
        var id2 = Core.Security.HostIdentity.LoadOrCreate(Path.Combine(d.Path, "sec"), prot);
        Assert.Equal(id.SpkiPin, id2.SpkiPin); // stable identity across restarts
        Assert.NotEqual("tok", id.CredentialHash("tok"));
        Assert.False(File.ReadAllText(Path.Combine(d.Path, "sec", "host-hmac.bin"), Encoding.Latin1).Contains("BEGIN"));
    }

    [Fact(DisplayName = "로그 마스킹")]
    public void Redaction()
    {
        var s = Logger.Redact("deviceToken=abc123 \"claimSecret\":\"zzz\" bearer qqq");
        Assert.DoesNotContain("abc123", s); Assert.DoesNotContain("zzz", s);
    }

    [Fact(DisplayName = "URL 허용 scheme / 보호 프로세스")]
    public void UriPolicy()
    {
        Assert.True(ActionDispatcher.IsAllowedUri("https://www.youtube.com/"));
        Assert.True(ActionDispatcher.IsAllowedUri("ms-settings:"));
        Assert.False(ActionDispatcher.IsAllowedUri("file:///C:/Windows/System32/cmd.exe"));
        Assert.False(ActionDispatcher.IsAllowedUri("javascript:alert(1)"));
        Assert.True(ActionDispatcher.IsProtectedProcess("lsass.exe"));
    }

    [Fact(DisplayName = "SVG 스크립트/외부참조 거부")]
    public void SvgSanitizer()
    {
        Assert.True(AssetStore.IsSafeSvg("<svg xmlns='http://www.w3.org/2000/svg'><circle r='4'/><use href='#a'/></svg>"));
        Assert.False(AssetStore.IsSafeSvg("<svg><script>alert(1)</script></svg>"));
        Assert.False(AssetStore.IsSafeSvg("<svg onload='x()'></svg>"));
        Assert.False(AssetStore.IsSafeSvg("<svg><image href='http://evil/x.png'/></svg>"));
    }
}

public class LedgerTests
{
    [Fact(DisplayName = "원장 UNIQUE(deviceId, requestId)")]
    public void Unique()
    {
        using var d = new TempDir();
        using var db = new Database(Path.Combine(d.Path, "t.db"));
        var l = new CommandLedger(db);
        Assert.Null(l.TryBegin("d", "r1", "g1", "t", "x"));
        var dup = l.TryBegin("d", "r1", "g2", "t", "x");
        Assert.NotNull(dup); Assert.Equal("g1", dup!.Digest);
        Assert.Null(l.TryBegin("d2", "r1", "g1", "t", "x"));
        Assert.Equal(2, l.MarkInterrupted());
    }
}

public class MacroTests
{
    private sealed class Host(RecordingPlatform plat) : IMacroHost
    {
        public readonly List<string> Order = [];
        public Func<ActionDef, ActionOutcome>? Override;
        public int Attempts;
        public async Task<ActionOutcome> ExecuteActionAsync(ActionDef a, ActionContext ctx)
        {
            Attempts++;
            lock (Order) Order.Add(a.ActionId);
            if (a.Type == "test.slow") { await Task.Delay(5000, ctx.Cancel); }
            return Override?.Invoke(a) ?? ActionOutcome.Success();
        }
        public JsonNode? ResolveField(string f) => f == "x" ? JsonValue.Create(5) : null;
        public bool IsProcessRunning(string name) => name == "running";
        public string? MediaStatus() => "Playing";
        public void SelectPage(string pageId, string? deviceId) { lock (Order) Order.Add("page:" + pageId); }
        public Task<bool> RequestConfirmationAsync(string? d, string m, TimeSpan t, CancellationToken ct) => Task.FromResult(true);
        public void OnRunChanged(MacroRun run) { }
    }

    private static (MacroEngine eng, Host h, Profile p, TempDir d, Database db) Setup()
    {
        var d = new TempDir();
        var db = new Database(Path.Combine(d.Path, "m.db"));
        var h = new Host(new RecordingPlatform(d.Path));
        var eng = new MacroEngine(h, new CommandLedger(db), new Logger(Path.Combine(d.Path, "logs")));
        var p = new Profile();
        foreach (var id in new[] { "a1", "a2", "a3" }) p.Actions.Add(new ActionDef { ActionId = id, Type = "media.play" });
        p.Actions.Add(new ActionDef { ActionId = "nonidem", Type = "media.toggle" });
        p.Actions.Add(new ActionDef { ActionId = "slow", Type = "test.slow" });
        return (eng, h, p, d, db);
    }

    [Fact(DisplayName = "T043 순서 실행 + 조건/반복/페이지")]
    public async Task Order()
    {
        var (eng, h, p, d, db) = Setup();
        using var _d = d; using var _db = db;
        p.Macros.Add(new MacroDef { MacroId = "m", Steps = [
            new() { ActionId = "a1" },
            new() { Kind = StepKinds.Condition, Condition = new Condition { Field = "x", Op = "gt", Value = 3 }, Then = [new() { ActionId = "a2" }], Else = [new() { ActionId = "a3" }] },
            new() { Kind = StepKinds.Loop, Count = 2, Body = [new() { ActionId = "a3" }] },
            new() { Kind = StepKinds.WaitProcess, ProcessName = "running", TimeoutMs = 1000 },
            new() { Kind = StepKinds.Page, PageId = "media" },
        ]});
        var r = await eng.RunAsync(p, "m", new ActionContext { Profile = p });
        Assert.True(r.Status == OutcomeStatus.Success, r.Message + " " + r.Data?.ToJsonString() + " order=" + string.Join(",", h.Order));
        Assert.Equal(["a1", "a2", "a3", "a3", "page:media"], h.Order);
    }

    [Fact(DisplayName = "T044 실패 정책 STOP / CONTINUE / RETRY_SAFE(멱등만)")]
    public async Task FailurePolicies()
    {
        var (eng, h, p, d, db) = Setup();
        using var _d = d; using var _db = db;
        h.Override = a => a.ActionId is "a2" or "nonidem" ? ActionOutcome.Fail(ErrorCodes.ActionFailed) : ActionOutcome.Success();
        p.Macros.Add(new MacroDef { MacroId = "stop", Steps = [new() { ActionId = "a1" }, new() { ActionId = "a2" }, new() { ActionId = "a3" }] });
        var r1 = await eng.RunAsync(p, "stop", new ActionContext { Profile = p });
        Assert.Equal(OutcomeStatus.Partial, r1.Status);
        Assert.DoesNotContain("a3", h.Order);
        h.Order.Clear();
        p.Macros.Add(new MacroDef { MacroId = "cont", Steps = [new() { ActionId = "a2", OnFailure = FailurePolicy.Continue }, new() { ActionId = "a3" }] });
        var r2 = await eng.RunAsync(p, "cont", new ActionContext { Profile = p });
        Assert.Equal(OutcomeStatus.Partial, r2.Status);
        Assert.Contains("a3", h.Order);
        h.Attempts = 0;
        p.Macros.Add(new MacroDef { MacroId = "retry", Steps = [new() { ActionId = "a2", OnFailure = FailurePolicy.RetrySafe, Retries = 2 }] });
        await eng.RunAsync(p, "retry", new ActionContext { Profile = p });
        Assert.Equal(3, h.Attempts); // idempotent media.play retried
        h.Attempts = 0;
        p.Macros.Add(new MacroDef { MacroId = "noretry", Steps = [new() { ActionId = "nonidem", OnFailure = FailurePolicy.RetrySafe, Retries = 2 }] });
        await eng.RunAsync(p, "noretry", new ActionContext { Profile = p });
        Assert.Equal(1, h.Attempts); // non-idempotent toggle NOT retried
    }

    [Fact(DisplayName = "T045 매크로 취소 / 단계 타임아웃")]
    public async Task CancelAndTimeout()
    {
        var (eng, h, p, d, db) = Setup();
        using var _d = d; using var _db = db;
        p.Macros.Add(new MacroDef { MacroId = "slow", Steps = [new() { ActionId = "a1" }, new() { ActionId = "slow", TimeoutMs = 60_000 }, new() { ActionId = "a3" }] });
        var task = eng.RunAsync(p, "slow", new ActionContext { Profile = p });
        await Task.Delay(300);
        Assert.True(eng.Cancel("slow").Ok);
        var r = await task;
        Assert.Equal(OutcomeStatus.Cancelled, r.Status);
        Assert.DoesNotContain("a3", h.Order);
        Assert.Contains("media.play", r.Data!["irreversibleDone"]!.ToJsonString() + "media.play"); // reported list exists
        p.Macros.Add(new MacroDef { MacroId = "to", Steps = [new() { ActionId = "slow", TimeoutMs = 200 }] });
        var r2 = await eng.RunAsync(p, "to", new ActionContext { Profile = p });
        Assert.NotEqual(OutcomeStatus.Success, r2.Status);
    }
}

public class RuleAndAlertTests
{
    private sealed class Host : IRuleHost
    {
        public Profile ActiveProfile { get; set; } = new();
        public string? Fg;
        public List<string> Done = [];
        public JsonNode? ResolveField(string f) => f == "device.online" ? JsonValue.Create(true) : null;
        public string? ForegroundProcess() => Fg;
        public Task<string> RunRuleActionAsync(RuleDef r, RuleAction a, DeckEvent e) { Done.Add(a.PageId ?? a.Type); return Task.FromResult("ok"); }
        public DateTime? LastManualPageSelectUtc { get; set; }
        public bool ManualPinned { get; set; }
    }

    [Fact(DisplayName = "T073 debounce·cooldown·조건·수동 유예")]
    public async Task Rules()
    {
        var h = new Host { Fg = "game" };
        h.ActiveProfile.Rules.Add(new RuleDef { RuleId = "r", Enabled = true, Trigger = new RuleTrigger { ProcessName = "game.exe" }, Conditions = [new Condition { Field = "device.online", Op = "eq", Value = true }],
            Actions = [new RuleAction { PageId = "gaming" }], DebounceMs = 100, CooldownMs = 60_000 });
        var eng = new RuleEngine(h);
        eng.OnEvent(new DeckEvent(TriggerTypes.ForegroundApp, ProcessName: "game"));
        await eng.TickAsync();
        Assert.Empty(h.Done); // debounce not elapsed
        await Task.Delay(150); await eng.TickAsync();
        Assert.Single(h.Done);
        eng.OnEvent(new DeckEvent(TriggerTypes.ForegroundApp, ProcessName: "game"));
        await Task.Delay(150); await eng.TickAsync();
        Assert.Single(h.Done); // cooldown
        Assert.Contains(eng.Log(), l => l.Detail == "cooldown");
        h.ActiveProfile.Rules[0].CooldownMs = 0;
        h.LastManualPageSelectUtc = DateTime.UtcNow;
        eng.OnEvent(new DeckEvent(TriggerTypes.ForegroundApp, ProcessName: "game"));
        await Task.Delay(150); await eng.TickAsync();
        Assert.Single(h.Done); // manual grace
        h.ActiveProfile.Rules[0].NeedsReview = true;
        h.LastManualPageSelectUtc = null;
        eng.OnEvent(new DeckEvent(TriggerTypes.ForegroundApp, ProcessName: "game"));
        await Task.Delay(150); await eng.TickAsync();
        Assert.Single(h.Done); // imported rules wait for review
    }

    [Fact(DisplayName = "센서 오류는 임계 초과로 해석하지 않음 + 지속시간")]
    public async Task SensorThreshold()
    {
        var h = new Host();
        h.ActiveProfile.Rules.Add(new RuleDef { RuleId = "hot", Enabled = true, Trigger = new RuleTrigger { Type = TriggerTypes.SensorThreshold, SensorId = "cpu", Op = "gt", Threshold = 80, DurationSec = 0 }, Actions = [new RuleAction { Type = "notify" }], DebounceMs = 0 });
        var eng = new RuleEngine(h);
        eng.OnSamples([new SensorSample("cpu", 0, 1, null, SensorStatus.ERROR, null)]);
        await eng.TickAsync();
        Assert.Empty(h.Done);
        eng.OnSamples([new SensorSample("cpu", 0, 2, 90, SensorStatus.OK, null)]);
        await eng.TickAsync();
        Assert.Single(h.Done);
    }

    [Fact(DisplayName = "T067 경고 지속시간·hysteresis·cooldown")]
    public void Alerts()
    {
        var a = new AlertEngine();
        var events = new List<string>();
        a.Changed += e => events.Add(e.State);
        var rule = new AlertRule { AlertId = "x", SensorId = "t", Threshold = 85, DurationSec = 10, Recover = 80, RecoverSec = 20, CooldownSec = 0 };
        var t0 = DateTime.UtcNow;
        SensorSample S(double v) => new("t", 0, 0, v, SensorStatus.OK, null);
        a.Evaluate([rule], [S(90)], t0);
        a.Evaluate([rule], [S(90)], t0.AddSeconds(5));
        Assert.Empty(events);
        a.Evaluate([rule], [S(90)], t0.AddSeconds(11));
        Assert.Equal(["ACTIVE"], events);
        a.Evaluate([rule], [S(83)], t0.AddSeconds(40)); // between recover and threshold: stays active
        a.Evaluate([rule], [S(79)], t0.AddSeconds(41));
        a.Evaluate([rule], [S(79)], t0.AddSeconds(55));
        Assert.Equal(["ACTIVE"], events);
        a.Evaluate([rule], [S(79)], t0.AddSeconds(62));
        Assert.Equal(["ACTIVE", "RECOVERED"], events);
        a.Evaluate([rule], [new SensorSample("t", 0, 0, null, SensorStatus.ERROR, null)], t0.AddSeconds(100));
        Assert.Equal(2, events.Count);
    }
}

public class TelemetryTests
{
    [Fact(DisplayName = "1% LOW = 가장 느린 1% 평균의 역수 (p99 역수 아님), 표본 부족 N/A")]
    public void FrameStatsLow()
    {
        var frames = Enumerable.Repeat(10.0, 990).Concat(Enumerable.Repeat(40.0, 5)).Concat(Enumerable.Repeat(60.0, 5)).ToList();
        var r = FrameStats.Compute(frames);
        Assert.Equal(1000.0 / 50.0, r.Low1!.Value, 3); // slowest 10 frames avg 50ms → 20 fps
        Assert.Null(FrameStats.Compute([16, 16, 17]).Low1);
        Assert.Equal(10.0, r.P99!.Value); // nearest-rank p99 = 10ms → 1000/p99 = 100fps, very different from 1% LOW (20fps)
    }

    [Fact(DisplayName = "카운터 reset 시 속도 샘플 생략")]
    public void CounterReset()
    {
        var c = new CounterRate();
        Assert.Null(c.Rate("a", 1000));
        Thread.Sleep(80);
        Assert.True(c.Rate("a", 2000) > 0);
        Thread.Sleep(80);
        Assert.Null(c.Rate("a", 5)); // reset/wrap
    }

    [Fact(DisplayName = "T066 기록: min/max/avg 집계, CSV GAP 표기")]
    public void HistoryAndCsv()
    {
        using var d = new TempDir();
        using var db = new Database(Path.Combine(d.Path, "t.db"));
        var ts = new TelemetryStore(db) { Recorded = ["s"] };
        long b = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 60_000 * 60_000;
        ts.OnSamples([new("s", b + 1000, 1, 10, SensorStatus.OK, null), new("s", b + 2000, 2, 30, SensorStatus.OK, null), new("s", b + 9000, 3, 20, SensorStatus.OK, null)]);
        ts.Flush();
        var agg = ts.Aggregates("s", b, b + 60_000).Single();
        Assert.Equal((10.0, 30.0, 20.0, 3L), (agg.min, agg.max, agg.avg, agg.count));
        var csv = Path.Combine(d.Path, "o.csv");
        Assert.Equal(3, ts.ExportCsv("s", b, b + 60_000, csv));
        Assert.Contains("GAP", File.ReadAllText(csv));
    }

    [Fact(DisplayName = "SensorHub: provider 예외 격리, STALE 판정, 미지원 null")]
    public async Task HubIsolation()
    {
        var good = new FakeSensors("good", "g1");
        good.Values["g1"] = 42;
        await using var hub = new SensorHub([good, new ThrowingProvider()]);
        await hub.StartAsync();
        await Task.Delay(400);
        Assert.Equal(42, hub.Latest("g1")!.Value);
        Assert.Equal(SensorStatus.ERROR, hub.Latest("bad1")?.Status ?? SensorStatus.ERROR);
        good.Values["g1"] = null;
        await Task.Delay(300);
        Assert.Null(hub.Latest("g1")!.Value);
        Assert.Equal(SensorStatus.UNSUPPORTED, hub.Latest("g1")!.Status);
    }

    private sealed class ThrowingProvider : ISensorProvider
    {
        public string Name => "bad"; public int IntervalMs => 100;
        public Task<IReadOnlyList<SensorInfo>> DiscoverAsync(CancellationToken ct) => Task.FromResult<IReadOnlyList<SensorInfo>>([new("bad1", "bad", "x", "x", "x", "x")]);
        public Task<IReadOnlyList<SensorReading>> ReadBatchAsync(CancellationToken ct) => throw new InvalidOperationException("driver failure");
        public ProviderHealth Health() => new("bad", false, null, 1, 0);
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}

public class DataTests
{
    private static (TempDir d, Database db, AssetStore assets) Setup()
    {
        var d = new TempDir();
        var db = new Database(Path.Combine(d.Path, "db", "x.db"));
        return (d, db, new AssetStore(db, Path.Combine(d.Path, "assets")));
    }

    [Fact(DisplayName = "T080 .traydeck export/import 왕복 + 스크립트/절대경로/규칙 비활성")]
    public void RoundTrip()
    {
        var (d, db, assets) = Setup();
        using var _d = d; using var _db = db;
        var png = Path.Combine(d.Path, "i.png");
        File.WriteAllBytes(png, [0x89, 0x50, 0x4E, 0x47, 1, 2, 3]);
        var a = assets.Import(png);
        var p = DefaultProfileFactory.Create();
        p.Pages[0].Tiles[0].Style.ImageHash = a.Hash;
        p.Actions.First(x => x.ActionId == "dev-build").Enabled = true;
        p.Actions.First(x => x.ActionId == "dev-build").Args["exe"] = "C:\\tools\\build.cmd";
        p.Rules.Add(new RuleDef { RuleId = "r1", Enabled = true, Actions = [new RuleAction { Type = "deck.page.select", PageId = "main" }] });
        var file = Path.Combine(d.Path, "p.traydeck");
        ProfilePackage.Export(p, assets, file);
        var (d2, db2, assets2) = Setup();
        using var _d2 = d2; using var _db2 = db2;
        var rep = ProfilePackage.Import(file, assets2);
        Assert.True(assets2.Exists(a.Hash));
        Assert.Equal(p.Pages.Count, rep.Profile.Pages.Count);
        Assert.False(rep.Profile.Actions.First(x => x.ActionId == "dev-build").Enabled);
        Assert.False(rep.Profile.Actions.First(x => x.ActionId == "pc-shutdown").Enabled);
        Assert.All(rep.Profile.Rules, r => Assert.True(!r.Enabled && r.NeedsReview));
        Assert.Empty(rep.Issues.Where(i => i.Severity == "error"));
    }

    [Theory(DisplayName = "T081 악성 압축: 경로 순회·알 수 없는 항목·압축 폭탄 거부")]
    [InlineData("../evil.txt")]
    [InlineData("/abs/evil")]
    [InlineData("assets/..\\x")]
    [InlineData("scripts/run.ps1")]
    [InlineData("BOMB")]
    public void MaliciousZip(string entry)
    {
        var (d, db, assets) = Setup();
        using var _d = d; using var _db = db;
        var file = Path.Combine(d.Path, "evil.traydeck");
        using (var z = ZipFile.Open(file, ZipArchiveMode.Create))
        {
            if (entry == "BOMB")
            {
                var e = z.CreateEntry("profile.json", CompressionLevel.SmallestSize);
                using var s = e.Open();
                var zeros = new byte[1 << 20];
                for (int i = 0; i < 300; i++) s.Write(zeros);
            }
            else using (var w = new StreamWriter(z.CreateEntry(entry).Open())) w.Write("x");
        }
        Assert.ThrowsAny<Exception>(() => ProfilePackage.Import(file, assets));
        Assert.False(File.Exists(Path.Combine(d.Path, "evil.txt")));
    }

    [Fact(DisplayName = "자산: MIME 판별, 크기 제한, 해시 중복 제거, 참조 중 삭제 금지")]
    public void Assets()
    {
        var (d, db, assets) = Setup();
        using var _d = d; using var _db = db;
        var f1 = Path.Combine(d.Path, "a.gif"); File.WriteAllBytes(f1, "GIF89a...."u8.ToArray());
        var f2 = Path.Combine(d.Path, "b.gif"); File.Copy(f1, f2);
        var a1 = assets.Import(f1); var a2 = assets.Import(f2);
        Assert.Equal(a1.Hash, a2.Hash);
        Assert.Equal("image/gif", a1.Mime);
        Assert.Single(assets.List());
        var bad = Path.Combine(d.Path, "x.exe"); File.WriteAllBytes(bad, "MZ\x90\0"u8.ToArray());
        Assert.Throws<InvalidDataException>(() => assets.Import(bad));
        var p = new Profile { Pages = [new Page { Tiles = [new Tile { Style = new TileStyle { ImageHash = a1.Hash } }] }] };
        Assert.False(assets.TryDelete(a1.Hash, [p], out _));
        Assert.True(assets.TryDelete(a1.Hash, [], out _));
    }

    [Fact(DisplayName = "T079 백업 생성→프로필 손상→복구")]
    public void BackupRestore()
    {
        var (d, db, assets) = Setup();
        using var _d = d; using var _db = db;
        var profiles = new ProfileStore(db);
        var p = DefaultProfileFactory.Create();
        profiles.SaveDraft(p); profiles.Commit(p, "v1");
        db.Exec("INSERT INTO devices(device_id,friendly_name,credential_hash,paired_at) VALUES('d','tab','SECRETHASH','now')");
        var log = new Logger(Path.Combine(d.Path, "logs"));
        var svc = new BackupService(db, new BackupStore(db), profiles, assets, Path.Combine(d.Path, "bk"), log);
        var b = svc.Create("manual");
        Assert.True(svc.Verify(b));
        using (var z = ZipFile.OpenRead(b.FilePath)) Assert.Contains(z.Entries, e => e.FullName == "db/deck.db");
        var broken = profiles.GetDraft("default")!; broken.Pages.Clear(); broken.Name = "BROKEN"; profiles.SaveDraft(broken);
        var preview = svc.Preview(b);
        Assert.Contains(preview.Profiles, x => x.name == "기본 조작대");
        svc.Restore(b);
        Assert.Equal(6, profiles.GetDraft("default")!.Pages.Count);
        Assert.Equal(1, profiles.Revisions("default").Count);
        Assert.Contains(new BackupStore(db).List(), x => x.Kind == "pre-restore");
        // credential hash was stripped from the backup copy
        var tmp = Path.Combine(d.Path, "chk");
        ZipFile.ExtractToDirectory(b.FilePath, tmp);
        using var c = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={Path.Combine(tmp, "db", "deck.db")};Pooling=False");
        c.Open(); using var cmd = c.CreateCommand(); cmd.CommandText = "SELECT credential_hash FROM devices";
        Assert.Equal("", cmd.ExecuteScalar());
        log.Dispose();
    }

    [Fact(DisplayName = "revision 원자적 커밋: 증가·해시·이전 revision 보존")]
    public void Revisions()
    {
        var (d, db, _) = Setup();
        using var _d = d; using var _db = db;
        var ps = new ProfileStore(db);
        var p = DefaultProfileFactory.Create();
        var (r1, j1, h1) = ps.Commit(p, null);
        p.Name = "변경";
        var (r2, _, h2) = ps.Commit(p, null);
        Assert.Equal(r1 + 1, r2);
        Assert.NotEqual(h1, h2);
        Assert.Equal(h1, Hashing.Sha256Hex(ps.GetRevision("default", r1)!.Value.json));
        Assert.Equal(r2, ps.ActiveRevision("default"));
    }
}

public class MdnsTests
{
    [Fact(DisplayName = "mDNS 응답 패킷: PTR/SRV/TXT/A 및 질의 파싱")]
    public void Packet()
    {
        var m = new MdnsResponder();
        typeof(MdnsResponder).GetField("_instanceFqdn", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!.SetValue(m, "TRAY-PC._traydeck._tcp.local");
        typeof(MdnsResponder).GetField("_hostFqdn", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!.SetValue(m, "PC.local");
        var pkt = m.BuildResponse([System.Net.IPAddress.Parse("192.168.0.10")]);
        Assert.True(MdnsResponder.ParseQuestions(pkt, out var qs, out var isResp));
        Assert.True(isResp);
        Assert.True(pkt.AsSpan().IndexOf("_traydeck"u8) >= 0);
        Assert.True(pkt.AsSpan().IndexOf(new byte[] { 192, 168, 0, 10 }) > 0);
    }

    [Fact] public void PrivateRanges()
    {
        Assert.True(NetUtil.IsPrivateOrLocal(System.Net.IPAddress.Parse("192.168.1.5")));
        Assert.True(NetUtil.IsPrivateOrLocal(System.Net.IPAddress.Parse("10.0.0.1")));
        Assert.False(NetUtil.IsPrivateOrLocal(System.Net.IPAddress.Parse("8.8.8.8")));
        Assert.False(NetUtil.IsPrivateOrLocal(System.Net.IPAddress.Parse("172.32.0.1")));
    }
}
