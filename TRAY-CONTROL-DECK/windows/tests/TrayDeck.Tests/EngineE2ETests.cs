using System.Net;
using System.Net.Sockets;
using System.Text.Json.Nodes;
using TrayDeck.Core.Engine;
using TrayDeck.Core.Model;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Tests;

/// <summary>End-to-end over real TLS + WebSocket against a real EngineHost (loopback). Platform is a recording double.</summary>
public sealed class EngineE2ETests : IAsyncLifetime
{
    private readonly TempDir _dir = new();
    private RecordingPlatform _plat = null!;
    private EngineHost _e = null!;
    private int _port;

    public static int FreePort() { var l = new TcpListener(IPAddress.Loopback, 0); l.Start(); var p = ((IPEndPoint)l.LocalEndpoint).Port; l.Stop(); return p; }

    public async Task InitializeAsync()
    {
        _plat = new RecordingPlatform(_dir.Path);
        _port = FreePort();
        _e = new EngineHost(_plat, new EngineOptions { DataRoot = _dir.Path, Port = _port, LoopbackOnly = true, EnableMdns = false });
        _e.Server.HeartbeatInterval = TimeSpan.FromSeconds(1);
        await _e.StartAsync();
        Assert.Null(_e.Server.StartError);
    }

    public async Task DisposeAsync() { await _e.DisposeAsync(); _dir.Dispose(); }

    private TestDeckClient Client() => new(_port, _e.Identity.SpkiPin);

    private async Task<(TestDeckClient c, string dev, string tok)> Online()
    {
        var c = Client();
        var (dev, tok) = await c.PairAsync(_e, "dev-" + Guid.NewGuid().ToString("N")[..10]);
        Assert.False(string.IsNullOrEmpty(tok));
        await c.ConnectAsync(dev, tok);
        return (c, dev, tok);
    }

    private JsonObject Invoke(string tileId, string gesture = "tap", string? requestId = null, long? revision = null, bool confirmed = false) => new()
    {
        ["requestId"] = requestId ?? Guid.NewGuid().ToString(), ["profileId"] = _e.ActiveProfile.ProfileId, ["revision"] = revision ?? _e.ActiveProfile.Revision,
        ["tileId"] = tileId, ["gesture"] = gesture, ["confirmed"] = confirmed
    };

    [Fact(DisplayName = "T004 첫 QR 페어링 → 인증 → manifest/카탈로그 수신")]
    public async Task PairAndConnect()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        var man = await c.WaitFor("profile.manifest");
        Assert.Equal(_e.ActiveProfile.Revision, man["body"]!["revision"]!.GetValue<long>());
        await c.WaitFor("telemetry.catalog");
        await c.WaitFor("app.state");
    }

    [Fact(DisplayName = "T006 만료된 QR 거절 + 새 QR 성공 / T007 재사용 거절")]
    public async Task QrExpiryAndReuse()
    {
        await using var c = Client();
        var t = _e.Pairing.Start();
        var first = await c.PostAsync("/v1/pair/claim", new JsonObject { ["pairingId"] = t.PairingId, ["nonce"] = t.Nonce, ["deviceId"] = "device-aaaa", ["deviceName"] = "A" });
        Assert.Equal("PENDING", first["status"]!.ToString());
        var reuse = await c.PostAsync("/v1/pair/claim", new JsonObject { ["pairingId"] = t.PairingId, ["nonce"] = t.Nonce, ["deviceId"] = "device-bbbb", ["deviceName"] = "B" });
        Assert.Equal(ErrorCodes.PairingReused, reuse["code"]!.ToString());
        var old = TrayDeck.Core.Security.PairingService.TicketLifetime;
        TrayDeck.Core.Security.PairingService.TicketLifetime = TimeSpan.FromMilliseconds(50);
        try
        {
            var t2 = _e.Pairing.Start();
            await Task.Delay(150);
            var exp = await c.PostAsync("/v1/pair/claim", new JsonObject { ["pairingId"] = t2.PairingId, ["nonce"] = t2.Nonce, ["deviceId"] = "device-cccc", ["deviceName"] = "C" });
            Assert.Equal(ErrorCodes.PairingExpired, exp["code"]!.ToString());
        }
        finally { TrayDeck.Core.Security.PairingService.TicketLifetime = old; }
        var t3 = _e.Pairing.Start();
        var wrong = await c.PostAsync("/v1/pair/claim", new JsonObject { ["pairingId"] = t3.PairingId, ["nonce"] = "WRONG", ["deviceId"] = "device-dddd", ["deviceName"] = "D" });
        Assert.Equal(ErrorCodes.PairingInvalid, wrong["code"]!.ToString());
        var ok = await c.PostAsync("/v1/pair/claim", new JsonObject { ["pairingId"] = t3.PairingId, ["nonce"] = t3.Nonce, ["deviceId"] = "device-eeee", ["deviceName"] = "E" });
        Assert.Equal("PENDING", ok["status"]?.ToString()); // a wrong-nonce attempt must not consume the valid QR
    }

    [Fact(DisplayName = "T006b 새 QR 재발급 시 이전 QR 무효, 거절 시 토큰 미발급")]
    public async Task ReissueAndDeny()
    {
        await using var c = Client();
        var t1 = _e.Pairing.Start();
        var t2 = _e.Pairing.Start();
        var r1 = await c.PostAsync("/v1/pair/claim", new JsonObject { ["pairingId"] = t1.PairingId, ["nonce"] = t1.Nonce, ["deviceId"] = "device-1111", ["deviceName"] = "A" });
        Assert.NotEqual("PENDING", r1["status"]?.ToString());
        var r2 = await c.PostAsync("/v1/pair/claim", new JsonObject { ["pairingId"] = t2.PairingId, ["nonce"] = t2.Nonce, ["deviceId"] = "device-2222", ["deviceName"] = "B" });
        Assert.Equal("PENDING", r2["status"]!.ToString());
        _e.Pairing.Decide(r2["claimId"]!.ToString(), false);
        var st = await c.PostAsync("/v1/pair/status", new JsonObject { ["claimId"] = r2["claimId"]!.ToString(), ["claimSecret"] = r2["claimSecret"]!.ToString() });
        Assert.Equal("DENIED", st["status"]!.ToString());
        Assert.Null(st["deviceToken"]);
    }

    [Fact(DisplayName = "수동 연결: 일회용 코드 페어링 (카메라 없이), 잘못된 코드 거절")]
    public async Task ShortCodePairing()
    {
        await using var c = Client();
        var t = _e.Pairing.Start();
        var bad = await c.PostAsync("/v1/pair/claim", new JsonObject { ["shortCode"] = "00000-00000", ["deviceId"] = "device-sc01", ["deviceName"] = "A" });
        Assert.Equal(ErrorCodes.PairingInvalid, bad["code"]!.ToString());
        var ok = await c.PostAsync("/v1/pair/claim", new JsonObject { ["shortCode"] = t.ShortCode[..5].ToLower() + "-" + t.ShortCode[5..], ["deviceId"] = "device-sc02", ["deviceName"] = "B" });
        Assert.Equal("PENDING", ok["status"]!.ToString());
        var again = await c.PostAsync("/v1/pair/claim", new JsonObject { ["shortCode"] = t.ShortCode, ["deviceId"] = "device-sc03", ["deviceName"] = "C" });
        Assert.NotEqual("PENDING", again["status"]?.ToString());
        Assert.Equal(26, TrayDeck.Core.Security.ShortCodeGen.Fingerprint(_e.Identity.SpkiPin).Length);
    }

    [Fact(DisplayName = "T008 비인증 요청: 프로필·자산·명령 차단")]
    public async Task UnauthenticatedBlocked()
    {
        await using var c = Client();
        Assert.Equal(HttpStatusCode.Unauthorized, (await c.Http.GetAsync("/v1/profile/manifest")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await c.Http.GetAsync($"/v1/profile/default/revision/{_e.ActiveProfile.Revision}")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await c.Http.GetAsync("/v1/assets/" + new string('a', 64))).StatusCode);
        // WS without auth → action rejected and connection closed
        await c.ConnectAsync("nobody-123456", "bad-token", expectOk: false);
        var err = await c.WaitFor("error");
        Assert.Equal(ErrorCodes.AuthRequired, err["body"]!["code"]!.ToString());
        Assert.Equal(0, _plat.LaunchCount);
    }

    [Fact(DisplayName = "T009 가짜 서버(다른 인증서) → pin 불일치로 연결 거절")]
    public async Task WrongPinRejected()
    {
        await using var c = new TestDeckClient(_port, Convert.ToBase64String(new byte[32]));
        await Assert.ThrowsAnyAsync<HttpRequestException>(() => c.Http.GetAsync("/v1/capabilities"));
    }

    [Fact(DisplayName = "T003/T029 버튼 → 실제 실행 경로 호출 → action.result SUCCESS")]
    public async Task InvokeLaunch()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        await c.SendAsync("action.invoke", Invoke("t-explorer"));
        await c.WaitFor("action.accepted");
        var res = await c.WaitFor("action.result");
        Assert.Equal("SUCCESS", res["body"]!["status"]!.ToString());
        Assert.Contains(_plat.Calls, x => x == "launch:explorer.exe");
    }

    [Fact(DisplayName = "T046 동일 requestId 재전송 → 1회만 실행, 기존 결과 반환 / 다른 payload 충돌")]
    public async Task DuplicateRequest()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        var rid = Guid.NewGuid().ToString();
        await c.SendAsync("action.invoke", Invoke("t-explorer", requestId: rid));
        await c.WaitFor("action.result", b => b["requestId"]?.ToString() == rid);
        await c.SendAsync("action.invoke", Invoke("t-explorer", requestId: rid));
        var dup = await c.WaitFor("action.result", b => b["duplicate"]?.GetValue<bool>() == true);
        Assert.Equal("SUCCESS", dup["body"]!["status"]!.ToString());
        Assert.Equal(1, _plat.LaunchCount);
        await c.SendAsync("action.invoke", Invoke("t-taskmgr", requestId: rid));
        var conflict = await c.WaitFor("action.result", b => b["code"]?.ToString() == ErrorCodes.RequestConflict);
        Assert.NotNull(conflict);
        Assert.Equal(1, _plat.LaunchCount);
    }

    [Fact(DisplayName = "REVISION_STALE / TILE_NOT_FOUND / 확인 필요한 위험 동작")]
    public async Task Rejections()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        await c.SendAsync("action.invoke", Invoke("t-explorer", revision: 999));
        Assert.Equal(ErrorCodes.RevisionStale, (await c.WaitFor("action.result"))["body"]!["code"]!.ToString());
        await c.SendAsync("action.invoke", Invoke("no-such-tile"));
        Assert.Equal(ErrorCodes.TileNotFound, (await c.WaitFor("action.result"))["body"]!["code"]!.ToString());
        await c.SendAsync("action.invoke", Invoke("p-lock"));
        Assert.Equal(ErrorCodes.ConfirmationRequired, (await c.WaitFor("action.result"))["body"]!["code"]!.ToString());
        Assert.DoesNotContain(_plat.Calls, x => x == "lock");
        await c.SendAsync("action.invoke", Invoke("p-lock", confirmed: true));
        Assert.Equal("SUCCESS", (await c.WaitFor("action.result", b => b["status"]?.ToString() == "SUCCESS"))["body"]!["status"]!.ToString());
        Assert.Contains(_plat.Calls, x => x == "lock");
        _e.SetRemotePaused(true);
        await c.SendAsync("action.invoke", Invoke("t-explorer"));
        Assert.Equal(ErrorCodes.RemotePaused, (await c.WaitFor("action.result", b => b["code"]?.ToString() == ErrorCodes.RemotePaused))["body"]!["code"]!.ToString());
        _e.SetRemotePaused(false);
    }

    [Fact(DisplayName = "T082/T048 잠금 상태 입력 명령 차단 (SESSION_LOCKED)")]
    public async Task LockedBlocksInput()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        _plat.Locked = true;
        await c.SendAsync("action.invoke", Invoke("t-copy"));
        Assert.Equal(ErrorCodes.SessionLocked, (await c.WaitFor("action.result"))["body"]!["code"]!.ToString());
        Assert.DoesNotContain(_plat.Calls, x => x.StartsWith("hotkey"));
        _plat.Locked = false;
        await c.SendAsync("action.invoke", Invoke("t-copy"));
        await c.WaitFor("action.result", b => b["status"]?.ToString() == "SUCCESS");
        Assert.Contains(_plat.Calls, x => x == "hotkey:CTRL+C");
    }

    [Fact(DisplayName = "T035 슬라이더 → 마스터 볼륨 변경 + readback, 늦은 입력 폐기")]
    public async Task SliderVolume()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        var rev = _e.ActiveProfile.Revision;
        await c.SendAsync("control.update", new JsonObject { ["tileId"] = "t-volume", ["revision"] = rev, ["seq"] = 5, ["phase"] = "move", ["value"] = 30 });
        var st = await c.WaitFor("control.state");
        Assert.Equal(30, st["body"]!["value"]!.GetValue<double>(), 1);
        await c.SendAsync("control.update", new JsonObject { ["tileId"] = "t-volume", ["revision"] = rev, ["seq"] = 3, ["phase"] = "move", ["value"] = 90 }); // late
        await Task.Delay(300);
        Assert.Equal(0.30, _plat.Volume, 2);
        await c.SendAsync("control.update", new JsonObject { ["tileId"] = "t-volume", ["revision"] = rev, ["seq"] = 6, ["phase"] = "move", ["value"] = 250 }); // out of range → clamped
        await c.WaitFor("control.state", b => b["applied"]?.GetValue<double>() == 100);
        Assert.Equal(1.0, _plat.Volume, 2);
    }

    [Fact(DisplayName = "T037/T042 조이스틱 방향키 → release 후 neutral, 연결 끊김 시 정리")]
    public async Task JoystickAndRelease()
    {
        var (c, _, _) = await Online();
        var rev = _e.ActiveProfile.Revision;
        await c.SendAsync("control.update", new JsonObject { ["tileId"] = "g-joy", ["revision"] = rev, ["seq"] = 1, ["phase"] = "move", ["x"] = 0.9, ["y"] = 0 });
        await Task.Delay(300);
        lock (_plat.Held) Assert.Contains("RIGHT", _plat.Held);
        await c.SendAsync("control.end", new JsonObject { ["tileId"] = "g-joy", ["revision"] = rev, ["seq"] = 2 });
        await Task.Delay(300);
        lock (_plat.Held) Assert.Empty(_plat.Held);
        // hold again, then let the watchdog fire (no updates for > 1s)
        await c.SendAsync("control.update", new JsonObject { ["tileId"] = "g-joy", ["revision"] = rev, ["seq"] = 3, ["phase"] = "move", ["x"] = -0.9, ["y"] = 0 });
        await Task.Delay(1800);
        lock (_plat.Held) Assert.Empty(_plat.Held);
        // hold and drop connection
        await c.SendAsync("control.update", new JsonObject { ["tileId"] = "g-joy", ["revision"] = rev, ["seq"] = 4, ["phase"] = "move", ["x"] = 0, ["y"] = 0.95 });
        await Task.Delay(200);
        c.Ws!.Abort();
        await Task.Delay(800);
        Assert.Contains(_plat.Calls, x => x == "releaseAll");
        lock (_plat.Held) Assert.Empty(_plat.Held);
        await c.DisposeAsync();
    }

    [Fact(DisplayName = "T010 기기 철회 → 연결 종료, 재인증 실패")]
    public async Task Revoke()
    {
        var (c, dev, tok) = await Online();
        await _e.RevokeDevice(dev);
        var err = await c.WaitFor("error");
        Assert.Equal(ErrorCodes.DeviceRevoked, err["body"]!["code"]!.ToString());
        await c.DisposeAsync();
        await using var c2 = Client();
        await c2.ConnectAsync(dev, tok, expectOk: false);
        Assert.Equal(ErrorCodes.DeviceRevoked, (await c2.WaitFor("error"))["body"]!["code"]!.ToString());
    }

    [Fact(DisplayName = "T015 프로토콜 버전 불일치 → VERSION_MISMATCH 후 차단")]
    public async Task VersionMismatch()
    {
        await using var c = Client();
        await c.ConnectAsync("x-device-1234", "t", versions: [99], expectOk: false);
        Assert.Equal(ErrorCodes.VersionMismatch, (await c.WaitFor("error"))["body"]!["code"]!.ToString());
    }

    [Fact(DisplayName = "T092 과대·비정상 메시지 → 거절, 서버 생존")]
    public async Task MalformedMessages()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        await c.SendRawAsync("{not json");
        Assert.Equal(ErrorCodes.InvalidMessage, (await c.WaitFor("error"))["body"]!["code"]!.ToString());
        await c.SendRawAsync("{\"protocolVersion\":1,\"type\":\"action.invoke\",\"messageId\":\"x\",\"body\":{\"a\":" + new string('[', 40) + new string(']', 40) + "}}");
        Assert.Equal(ErrorCodes.InvalidMessage, (await c.WaitFor("error"))["body"]!["code"]!.ToString());
        await c.SendRawAsync("{\"protocolVersion\":1,\"type\":\"exploit.shell\",\"messageId\":\"x\",\"body\":{\"cmd\":\"rm -rf\"}}");
        Assert.Equal(ErrorCodes.InvalidMessage, (await c.WaitFor("error"))["body"]!["code"]!.ToString());
        // still alive
        await c.SendAsync("ping", new JsonObject { ["t"] = 1 });
        await c.WaitFor("pong");
    }

    [Fact(DisplayName = "T018/T025/T026 revision 동기화: snapshot 해시 검증, 자산 Range 전송")]
    public async Task ProfileSyncAndAssets()
    {
        // add a real asset and a page
        var img = Path.Combine(_dir.Path, "a.png");
        File.WriteAllBytes(img, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        var asset = _e.Assets.Import(img);
        var draft = _e.Profiles.GetDraft(_e.ActiveProfileId)!;
        draft.Pages.Add(new Page { PageId = "newpage", Name = "NEW", Order = 9, Tiles = [new Tile { TileId = "n-img", Kind = TileKinds.Image, Label = "img", Style = new TileStyle { ImageHash = asset.Hash } }] });
        var (c, _, _) = await Online();
        await using var _c = c;
        await c.WaitFor("profile.manifest");
        var r = _e.Apply(draft, "test");
        Assert.True(r.ok, string.Join(";", r.issues.Select(i => i.Message)));
        var man = await c.WaitFor("profile.manifest", b => b["revision"]!.GetValue<long>() == r.revision);
        var resp = await c.Http.GetAsync($"/v1/profile/default/revision/{r.revision}");
        var json = await resp.Content.ReadAsStringAsync();
        Assert.Equal(man["body"]!["snapshotHash"]!.ToString(), Hashing.Sha256Hex(json));
        var prof = Json.Deserialize<Profile>(json)!;
        Assert.Contains(prof.Pages, p => p.PageId == "newpage");
        var full = await c.Http.GetByteArrayAsync("/v1/assets/" + asset.Hash);
        Assert.Equal(asset.Hash, Hashing.Sha256Hex(full));
        var req = new HttpRequestMessage(HttpMethod.Get, "/v1/assets/" + asset.Hash); req.Headers.Range = new(2, 5);
        var part = await (await c.Http.SendAsync(req)).Content.ReadAsByteArrayAsync();
        Assert.Equal(4, part.Length);
        // assets not referenced by the active profile are never served
        var other = Path.Combine(_dir.Path, "b.png");
        File.WriteAllBytes(other, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 9, 9, 9]);
        var unref = _e.Assets.Import(other);
        Assert.Equal(HttpStatusCode.NotFound, (await c.Http.GetAsync("/v1/assets/" + unref.Hash)).StatusCode);
        await c.SendAsync("profile.ack", new JsonObject { ["revision"] = r.revision });
        await Task.Delay(200);
        Assert.Equal(r.revision, _e.Server.Sessions.First(s => s.Authenticated).LastAckRevision);
    }

    [Fact(DisplayName = "잘못된 draft는 적용 거부, 이전 revision 유지")]
    public void InvalidApplyKeepsPrevious()
    {
        var before = _e.ActiveProfile.Revision;
        var d = _e.Profiles.GetDraft(_e.ActiveProfileId)!;
        d.Pages[0].Tiles.Add(new Tile { TileId = "overlap", Row = 0, Col = 0, Label = "x" });
        var r = _e.Apply(d);
        Assert.False(r.ok);
        Assert.Equal(before, _e.ActiveProfile.Revision);
    }

    [Fact(DisplayName = "T066 센서 delta 구독 / 미지원 null 구분 (T065)")]
    public async Task TelemetrySubscribe()
    {
        var (c, _, _) = await Online();
        await using var _c = c;
        await c.SendAsync("telemetry.subscribe", new JsonObject { ["sensorIds"] = new JsonArray("link.devices", "does.not.exist") });
        var snap = await c.WaitFor("telemetry.snapshot");
        var missing = snap["body"]!["sensors"]!.AsArray().First(x => x!["id"]!.ToString() == "does.not.exist")!;
        Assert.Equal("UNSUPPORTED", missing["status"]!.ToString());
        Assert.Null(missing["v"]);
        var d = await c.WaitFor("telemetry.delta", b => b["samples"]!.AsArray().Any(s => s!["id"]!.ToString() == "link.devices"), 5000);
        Assert.Equal(1, d["body"]!["samples"]!.AsArray().First(s => s!["id"]!.ToString() == "link.devices")!["v"]!.GetValue<double>());
    }

    [Fact(DisplayName = "T047 엔진 재시작: 미완료 명령 UNKNOWN_OUTCOME, 자동 재실행 없음")]
    public async Task CrashRecovery()
    {
        _e.Ledger.TryBegin("devX", "req-crash", "digest", "t-explorer", "app.launch");
        _e.Ledger.Update("devX", "req-crash", LedgerState.Running);
        await _e.DisposeAsync();
        _e = new EngineHost(_plat, new EngineOptions { DataRoot = _dir.Path, Port = _port, LoopbackOnly = true, EnableMdns = false });
        await _e.StartAsync();
        Assert.Equal(LedgerState.UnknownOutcome, _e.Ledger.Get("devX", "req-crash")!.State);
        Assert.Equal(0, _plat.LaunchCount);
    }

    [Fact(DisplayName = "T091 로그에 토큰/nonce 미기록")]
    public async Task LogsHaveNoSecrets()
    {
        var (c, _, tok) = await Online();
        await using var _c = c;
        await c.SendAsync("action.invoke", Invoke("t-explorer"));
        await c.WaitFor("action.result");
        var log = string.Join("\n", _e.Log.Tail(2000));
        Assert.DoesNotContain(tok, log);
        Assert.DoesNotContain(c.HttpToken!, log);
        var audits = string.Join("\n", _e.Audit.Recent(500).Select(a => a.Details));
        Assert.DoesNotContain(tok, audits);
        Assert.DoesNotContain(_e.Pairing.Current?.Nonce ?? "zzzz", log);
    }

    [Fact(DisplayName = "자동화: 전면 앱 → 페이지 제안 (T071), 수동 고정 시 금지 (T072)")]
    public async Task AutomationPageSwitch()
    {
        var d = _e.Profiles.GetDraft(_e.ActiveProfileId)!;
        d.Rules.Add(new RuleDef { RuleId = "r-game", Name = "게임", Enabled = true, Trigger = new RuleTrigger { Type = TriggerTypes.ForegroundApp, ProcessName = "game" }, Actions = [new RuleAction { Type = "deck.page.select", PageId = "gaming" }], DebounceMs = 0, CooldownMs = 0 });
        Assert.True(_e.Apply(d).ok);
        var (c, _, _) = await Online();
        await using var _c = c;
        _plat.Foreground = "notepad";
        _e.Rules.OnEvent(new Core.Automation.DeckEvent(TriggerTypes.ForegroundApp, ProcessName: "game"));
        await _e.Rules.TickAsync();
        Assert.Contains(_e.Rules.Log(), l => l.Decision == "SKIPPED"); // app no longer in foreground after debounce
        _plat.Foreground = "game";
        _e.Rules.OnEvent(new Core.Automation.DeckEvent(TriggerTypes.ForegroundApp, ProcessName: "game"));
        await _e.Rules.TickAsync();
        var sug = await c.WaitFor("page.suggest");
        Assert.Equal("gaming", sug["body"]!["pageId"]!.ToString());
        // manual pin → automation must not switch
        await c.SendAsync("page.pin", new JsonObject { ["pinned"] = true });
        await Task.Delay(200);
        _e.Rules.OnEvent(new Core.Automation.DeckEvent(TriggerTypes.ForegroundApp, ProcessName: "game"));
        await _e.Rules.TickAsync();
        Assert.Contains(_e.Rules.Log(), l => l.Detail?.Contains("수동 고정") == true);
    }
}
