using System.Text.Json;
using System.Text.Json.Nodes;
using TrayDeck.Core.Data;
using TrayDeck.Core.Ipc;
using TrayDeck.Core.Model;
using TrayDeck.Core.Network;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Storage;

namespace TrayDeck.Core.Engine;

/// <summary>Exposes EngineHost to Studio over IPC. Every method operates on real engine state.</summary>
public static class EngineIpc
{
    public static string PipeName(string userKey) => "TrayControlDeck.Engine." + userKey;

    private static string Req(JsonObject p, string k) => p[k]?.ToString() is { Length: > 0 } s ? s : throw new ArgumentException(k + " required");
    private static JsonNode? J<T>(T v) => JsonNodeFrom(v);
    private static JsonNode? JsonNodeFrom<T>(T v) => System.Text.Json.JsonSerializer.SerializeToNode(v, Json.Options);

    public static JsonObject QrPayload(EngineHost e, Security.PairingTicket t) => new()
    {
        ["v"] = 1, ["hostId"] = e.Identity.HostId, ["hostName"] = e.HostName, ["addresses"] = new JsonArray(NetUtil.LanAddresses().Select(a => (JsonNode)a).ToArray()),
        ["port"] = e.Server.Port, ["spkiSha256"] = e.Identity.SpkiPin, ["pairingId"] = t.PairingId, ["nonce"] = t.Nonce, ["expiresAt"] = t.ExpiresAtUtc.ToString("O")
    };

    public static void Register(IpcServer ipc, EngineHost e)
    {
        e.Events += ev => ipc.Push(ev.Type, ev.Body);

        ipc.Register("status.get", _ => new JsonObject
        {
            ["product"] = "TRAY Control Deck", ["version"] = ProtocolInfo.AppVersion, ["protocol"] = ProtocolInfo.Version, ["hostName"] = e.HostName, ["hostId"] = e.Identity.HostId,
            ["platform"] = e.Platform.Name, ["os"] = e.Platform.OsDescription, ["port"] = e.Server.Port, ["serverError"] = e.Server.StartError, ["spkiPin"] = e.Identity.SpkiPin,
            ["addresses"] = new JsonArray(NetUtil.LanAddresses().Select(a => (JsonNode)a).ToArray()), ["dataRoot"] = e.Options.DataRoot,
            ["activeProfile"] = e.ActiveProfile.ProfileId, ["activeName"] = e.ActiveProfile.Name, ["revision"] = e.ActiveProfile.Revision, ["currentPage"] = e.CurrentPageId,
            ["remotePaused"] = e.RemotePaused, ["automationPaused"] = e.Rules.Paused, ["manualPinned"] = e.ManualPinned,
            ["sessions"] = new JsonArray(e.Server.Sessions.Where(s => s.Authenticated).Select(s => (JsonNode)new JsonObject
            {
                ["deviceId"] = s.DeviceId, ["name"] = s.DeviceName, ["address"] = s.Remote?.ToString(), ["connectedAt"] = s.ConnectedUtc.ToString("O"),
                ["ackRevision"] = s.LastAckRevision, ["rttMedian"] = s.Rtt.Get().median, ["rttP95"] = s.Rtt.Get().p95, ["page"] = s.CurrentPageId, ["deviceState"] = s.DeviceState?.DeepClone()
            }).ToArray()),
            ["appState"] = e.AppStateJson(),
        });

        // ── profiles
        ipc.Register("profile.list", _ => new JsonArray(e.Profiles.List().Select(p => (JsonNode)new JsonObject { ["profileId"] = p.id, ["name"] = p.name, ["activeRevision"] = p.active, ["active"] = p.id == e.ActiveProfileId }).ToArray()));
        ipc.Register("profile.getDraft", p => J(e.Profiles.GetDraft(p["profileId"]?.ToString() ?? e.ActiveProfileId)));
        ipc.Register("profile.getActive", _ => J(e.ActiveProfile));
        ipc.Register("profile.validate", p => J(ProfileValidator.Validate(Json.Deserialize<Profile>(p["profile"])!, e.Assets.Exists)));
        ipc.Register("profile.saveDraft", p => J(e.SaveDraft(Json.Deserialize<Profile>(p["profile"]) ?? throw new ArgumentException("profile"))));
        ipc.Register("profile.apply", p =>
        {
            var r = e.Apply(Json.Deserialize<Profile>(p["profile"]) ?? throw new ArgumentException("profile"), p["note"]?.ToString());
            return new JsonObject { ["ok"] = r.ok, ["revision"] = r.revision, ["issues"] = J(r.issues) };
        });
        ipc.Register("profile.revisions", p => J(e.Profiles.Revisions(p["profileId"]?.ToString() ?? e.ActiveProfileId)));
        ipc.Register("profile.restoreRevision", p => JsonValue.Create(e.RestoreRevision(Req(p, "profileId"), p["revision"]!.GetValue<long>())));
        ipc.Register("profile.create", p =>
        {
            var prof = p["template"]?.ToString() == "empty"
                ? new Profile { Pages = [new Page { PageId = "main", Name = "MAIN" }] }
                : DefaultProfileFactory.Create();
            prof.ProfileId = "p" + Guid.NewGuid().ToString("N")[..10];
            prof.Name = p["name"]?.ToString() ?? "새 프로필";
            prof.HomePageId = prof.Pages[0].PageId;
            e.Profiles.SaveDraft(prof);
            return JsonValue.Create(prof.ProfileId);
        });
        ipc.Register("profile.delete", p =>
        {
            var id = Req(p, "profileId");
            if (id == e.ActiveProfileId) throw new InvalidOperationException("사용 중인 프로필은 삭제할 수 없습니다");
            e.Profiles.Delete(id); return JsonValue.Create(true);
        });
        ipc.Register("profile.switch", p => e.SwitchProfile(Req(p, "profileId")).ToJson());
        ipc.Register("profile.export", p =>
        {
            var prof = e.Profiles.GetDraft(p["profileId"]?.ToString() ?? e.ActiveProfileId)!;
            ProfilePackage.Export(prof, e.Assets, Req(p, "path"));
            return JsonValue.Create(true);
        });
        ipc.Register("profile.import", p =>
        {
            var rep = ProfilePackage.Import(Req(p, "path"), e.Assets, path => File.Exists(path) || !Path.IsPathRooted(path));
            var prof = rep.Profile;
            if (e.Profiles.GetDraft(prof.ProfileId) != null) prof.ProfileId = "p" + Guid.NewGuid().ToString("N")[..10];
            prof.Name += " (가져옴)";
            e.Profiles.SaveDraft(prof);
            e.Audit.Add("profile", "PROFILE_IMPORTED", "info", $"{prof.Name}, disabled={rep.Disabled.Count}");
            return new JsonObject { ["profileId"] = prof.ProfileId, ["disabled"] = J(rep.Disabled), ["missingApps"] = J(rep.MissingApps), ["issues"] = J(rep.Issues) };
        });

        // ── theme packs (.traytheme) — import stores assets and returns the themes; the Studio adds them to the draft (undoable)
        ipc.Register("theme.importPack", p =>
        {
            var rep = ThemePackage.Import(Req(p, "path"), e.Assets);
            e.Audit.Add("profile", "THEME_PACK_IMPORTED", "info", $"{rep.Meta.Name}: {rep.Themes.Count} themes, {rep.AssetsImported} assets");
            return new JsonObject
            {
                ["meta"] = JsonSerializer.SerializeToNode(rep.Meta, Json.Options), ["themes"] = JsonSerializer.SerializeToNode(rep.Themes, Json.Options),
                ["issues"] = J(rep.Issues), ["assetsImported"] = rep.AssetsImported, ["previewHash"] = rep.PreviewHash, ["license"] = rep.LicenseText, ["readme"] = rep.Readme,
            };
        });
        ipc.Register("theme.exportPack", p =>
        {
            var themes = JsonSerializer.Deserialize<List<ThemeDef>>(p["themes"]!.ToJsonString(), Json.Options) ?? [];
            var m = p["meta"] as JsonObject ?? new JsonObject();
            var meta = new ThemePackMeta(m["name"]?.ToString() ?? themes.FirstOrDefault()?.Name ?? "Theme pack", m["author"]?.ToString(), m["description"]?.ToString(), m["license"]?.ToString(), m["homepage"]?.ToString());
            var errs = new List<string>();
            foreach (var t in themes) ProfileValidator.ValidateTheme(t, t.ThemeId, (path, msg) => errs.Add($"{path}: {msg}"), (_, _) => { });
            if (errs.Count > 0) throw new InvalidDataException("테마 검증 실패:\n" + string.Join("\n", errs.Take(10)));
            ThemePackage.Export(themes, meta, e.Assets, Req(p, "path"), p["previewHash"]?.ToString(), p["licenseText"]?.ToString());
            return JsonValue.Create(true);
        });
        ipc.Register("theme.builtins", _ => JsonSerializer.SerializeToNode(BuiltinThemes.All(), Json.Options));

        // ── assets
        ipc.Register("assets.import", p => J(e.Assets.Import(Req(p, "path"), p["tags"]?.ToString())));
        ipc.Register("assets.importBytes", p => J(e.Assets.ImportBytes(Convert.FromBase64String(Req(p, "base64")), Req(p, "name"), p["mime"]?.ToString(), p["tags"]?.ToString())));
        ipc.Register("assets.list", _ => J(e.Assets.List()));
        ipc.Register("assets.path", p => JsonValue.Create(e.Assets.PathFor(Req(p, "hash"))));
        ipc.Register("assets.meta", p => { e.Assets.SetMeta(Req(p, "hash"), p["tags"]?.ToString(), p["favorite"]?.GetValue<bool>()); return JsonValue.Create(true); });
        ipc.Register("assets.usage", p =>
        {
            var h = Req(p, "hash");
            var used = new JsonArray();
            foreach (var (id, name, _) in e.Profiles.List())
                if (e.Profiles.GetDraft(id) is { } d && ProfileValidator.CollectAssetHashes(d).Contains(h)) used.Add(name);
            return used;
        });
        ipc.Register("assets.delete", p =>
        {
            var all = e.Profiles.List().Select(x => e.Profiles.GetDraft(x.id)).Where(x => x != null).Cast<Profile>().Append(e.ActiveProfile);
            var ok = e.Assets.TryDelete(Req(p, "hash"), all, out var reason);
            return new JsonObject { ["ok"] = ok, ["reason"] = reason };
        });

        // ── app library
        ipc.Register("apps.scan", _ =>
        {
            var apps = e.Platform.Apps.Scan();
            var rows = new List<(string, string, string, string, string?, string)>();
            foreach (var a in apps)
            {
                string? icon = null;
                if (a.IconPng is { Length: > 0 and < 2_000_000 }) icon = e.Assets.ImportBytes(a.IconPng, a.Name + ".png", "image/png", "app-icon").Hash;
                rows.Add((a.AppId, a.Name, a.LaunchType, a.LaunchTarget, icon, a.Source));
            }
            e.AppCatalog.Replace(rows);
            e.Audit.Add("library", "APPS_SCANNED", "info", $"{rows.Count} apps");
            return new JsonArray(e.AppCatalog.List().Select(x => (JsonNode)x).ToArray());
        });
        ipc.Register("apps.list", _ => new JsonArray(e.AppCatalog.List().Select(x => (JsonNode)x).ToArray()));

        // ── sensors
        ipc.Register("sensors.catalog", _ => e.TelemetryCatalogJson());
        ipc.Register("sensors.snapshot", p => e.TelemetrySnapshotJson((p["ids"] as JsonArray)?.Select(x => x!.ToString()) ?? e.Sensors.Catalog.Select(c => c.SensorId), (int)(p["history"]?.GetValue<int>() ?? 0)));
        ipc.Register("sensors.health", _ => J(e.Sensors.Health()));
        ipc.Register("sensors.history", p =>
        {
            var id = Req(p, "sensorId");
            long to = p["toMs"]?.GetValue<long>() ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), from = p["fromMs"]?.GetValue<long>() ?? to - 3_600_000;
            return p["aggregate"]?.GetValue<bool>() == true
                ? new JsonArray(e.TelemetryStore.Aggregates(id, from, to).Select(a => (JsonNode)new JsonArray(a.bucket, a.min, a.max, a.avg, a.count)).ToArray())
                : new JsonArray(e.TelemetryStore.Raw(id, from, to).Select(r => (JsonNode)new JsonArray(r.ts, r.value, r.status)).ToArray());
        });
        ipc.Register("sensors.exportCsv", p =>
        {
            long to = p["toMs"]?.GetValue<long>() ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), from = p["fromMs"]?.GetValue<long>() ?? to - 86_400_000;
            e.TelemetryStore.Flush();
            return JsonValue.Create(e.TelemetryStore.ExportCsv(Req(p, "sensorId"), from, to, Req(p, "path")));
        });
        ipc.Register("sensors.recorded.get", _ => J(e.TelemetryStore.Recorded));
        ipc.Register("sensors.recorded.set", p =>
        {
            var set = (p["ids"] as JsonArray)?.Select(x => x!.ToString()).Take(100).ToHashSet() ?? [];
            e.TelemetryStore.Recorded = set; e.Settings.Set("history.sensors", set); return JsonValue.Create(set.Count);
        });

        // ── pairing & devices
        ipc.Register("pairing.start", _ =>
        {
            var t = e.Pairing.Start();
            return new JsonObject
            {
                ["qr"] = QrPayload(e, t).ToJsonString(), ["expiresAt"] = t.ExpiresAtUtc.ToString("O"), ["pairingId"] = t.PairingId,
                ["shortCode"] = t.ShortCode[..5] + "-" + t.ShortCode[5..], ["fingerprint"] = Security.ShortCodeGen.Fingerprint(e.Identity.SpkiPin),
                ["addresses"] = new JsonArray(NetUtil.LanAddresses().Select(a => (JsonNode)a).ToArray()), ["port"] = e.Server.Port
            };
        });
        ipc.Register("pairing.pending", _ => new JsonArray(e.Pairing.Pending().Select(c => (JsonNode)new JsonObject { ["claimId"] = c.ClaimId, ["deviceName"] = c.DeviceName, ["model"] = c.Model, ["address"] = c.Address, ["createdAt"] = c.CreatedUtc.ToString("O") }).ToArray()));
        ipc.Register("pairing.decide", p => JsonValue.Create(e.Pairing.Decide(Req(p, "claimId"), p["approve"]?.GetValue<bool>() == true)));
        ipc.Register("devices.list", _ => new JsonArray(e.Devices.List().Select(d => (JsonNode)new JsonObject
        {
            ["deviceId"] = d.DeviceId, ["name"] = d.FriendlyName, ["model"] = d.Model, ["pairedAt"] = d.PairedAt, ["revokedAt"] = d.RevokedAt, ["lastSeen"] = d.LastSeen, ["lastAddress"] = d.LastAddress,
            ["online"] = e.Server.Sessions.Any(s => s.DeviceId == d.DeviceId && s.Authenticated)
        }).ToArray()));
        ipc.Register("devices.revoke", async p => { await e.RevokeDevice(Req(p, "deviceId")); return JsonValue.Create(true); });
        ipc.Register("devices.forget", async p => { var id = Req(p, "deviceId"); await e.RevokeDevice(id); e.Devices.Forget(id); return JsonValue.Create(true); });

        // ── actions, macros, automation
        ipc.Register("action.catalog", _ => J(ActionCatalog.All));
        ipc.Register("action.test", async p => (await e.TestAction(Json.Deserialize<ActionDef>(p["action"])!)).ToJson());
        ipc.Register("macro.active", _ => J(e.Macros.Active.Select(r => new { r.ExecutionId, r.MacroId, r.Name, r.State, r.CompletedSteps, r.TotalSteps })));
        ipc.Register("macro.cancel", p => e.Macros.Cancel(p["macroId"]?.ToString()).ToJson());
        ipc.Register("macro.steps", p => J(e.Ledger.Steps(Req(p, "executionId")).Select(x => new { x.step, x.status, x.ts, x.log })));
        ipc.Register("automation.log", _ => J(e.Rules.Log()));
        ipc.Register("automation.setPaused", p =>
        {
            var want = p["paused"]?.GetValue<bool>() == true;
            if (e.Rules.Paused != want) e.ToggleAutomationPause();
            return JsonValue.Create(e.Rules.Paused);
        });
        ipc.Register("automation.testEvent", p =>
        {
            // dry evaluation: which enabled rules would match the event; nothing is executed
            var ev = new Automation.DeckEvent(Req(p, "type"), ProcessName: p["processName"]?.ToString(), MediaStatus: p["mediaStatus"]?.ToString());
            return new JsonArray(e.ActiveProfile.Rules.Where(r => Automation.RuleEngine.TriggerMatches(r.Trigger, ev)).Select(r => (JsonNode)new JsonObject { ["ruleId"] = r.RuleId, ["name"] = r.Name, ["enabled"] = r.Enabled }).ToArray());
        });
        ipc.Register("remote.setPaused", p => { e.SetRemotePaused(p["paused"]?.GetValue<bool>() == true); return JsonValue.Create(e.RemotePaused); });
        ipc.Register("deck.setPinned", p => { e.SetManualPinned(p["pinned"]?.GetValue<bool>() == true); return JsonValue.Create(e.ManualPinned); });
        ipc.Register("deck.selectPage", p => { e.SelectPage(Req(p, "pageId"), "studio", null); return JsonValue.Create(true); });
        ipc.Register("confirm.answer", p => { e.AnswerConfirmation(Req(p, "confirmId"), p["accept"]?.GetValue<bool>() == true); return JsonValue.Create(true); });
        ipc.Register("visualizer.setConsent", p => { e.SetVisualizerConsent(p["enabled"]?.GetValue<bool>() == true); return JsonValue.Create(true); });

        // ── data
        ipc.Register("backup.create", _ => J(e.Backups.Create("manual")));
        ipc.Register("backup.list", _ => J(e.BackupRecords.List().Select(b => new { b.BackupId, b.FilePath, b.Bytes, b.Kind, b.CreatedAt, b.Status, ok = File.Exists(b.FilePath) })));
        ipc.Register("backup.preview", p => J(e.Backups.Preview(Find(e, Req(p, "backupId")))));
        ipc.Register("backup.restore", p =>
        {
            var n = e.Backups.Restore(Find(e, Req(p, "backupId")));
            return JsonValue.Create(n);
        });
        ipc.Register("backup.verify", p => JsonValue.Create(e.Backups.Verify(Find(e, Req(p, "backupId")))));
        ipc.Register("backup.delete", p => { e.Backups.Delete(Find(e, Req(p, "backupId"))); return JsonValue.Create(true); });
        ipc.Register("storage.usage", _ =>
        {
            long Dir(string d) => Directory.Exists(d) ? new DirectoryInfo(d).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) : 0;
            return new JsonObject
            {
                ["db"] = new FileInfo(e.Db.Path).Length, ["assets"] = Dir(e.Assets.Root), ["backups"] = Dir(e.Backups.BackupDir),
                ["logs"] = Dir(Path.Combine(e.Options.DataRoot, "logs")), ["telemetryRows"] = e.TelemetryStore.RawRowCount(), ["dataRoot"] = e.Options.DataRoot
            };
        });

        // ── diagnostics & settings
        ipc.Register("logs.tail", p => J(e.Log.Tail(p["lines"]?.GetValue<int>() ?? 300)));
        ipc.Register("logs.setVerbose", p => { e.Log.Verbose = p["enabled"]?.GetValue<bool>() == true; e.Log.VerboseUntil = DateTime.UtcNow.AddHours(1); return JsonValue.Create(e.Log.Verbose); });
        ipc.Register("audit.recent", p => J(e.Audit.Recent(p["n"]?.GetValue<int>() ?? 200, p["category"]?.ToString(), p["search"]?.ToString())));
        ipc.Register("ledger.recent", p => J(e.Ledger.Recent(p["n"]?.GetValue<int>() ?? 100).Select(l => new { l.RequestId, l.State, l.ResultJson, l.Ts })));
        ipc.Register("settings.get", p => e.Settings.Get(Req(p, "key")) is { } v ? JsonNode.Parse(v) : null);
        ipc.Register("settings.set", p => { var k = Req(p, "key"); e.Settings.Set(k, p["value"]); if (k.StartsWith("weather.")) e.Weather.ForceRefresh(); return JsonValue.Create(true); });
        // weather (opt-in, Open-Meteo, no key) — place search runs only when the user presses search in Studio
        ipc.Register("weather.geocode", async p => await e.Weather.GeocodeAsync(Req(p, "query"), CancellationToken.None));
        ipc.Register("weather.refresh", _ => { e.Weather.ForceRefresh(); return JsonValue.Create(true); });
        ipc.Register("network.diagnostics", _ => new JsonObject
        {
            ["port"] = e.Server.Port, ["serverError"] = e.Server.StartError, ["addresses"] = new JsonArray(NetUtil.LanAddresses().Select(a => (JsonNode)a).ToArray()),
            ["adapters"] = J(e.Platform.Network.Adapters()), ["mdns"] = "광고 중 (_traydeck._tcp)", ["sessions"] = e.Server.Sessions.Count
        });
        ipc.Register("wol.adapters", _ => J(e.Platform.Network.Adapters()));
        ipc.Register("wol.info", _ => e.WolInfo());
        ipc.Register("monitors.list", _ => J(e.Platform.Display.Monitors()));
        ipc.Register("audio.sessions", _ => J(e.Platform.Audio.Sessions()));
        ipc.Register("audio.devices", _ => J(e.Platform.Audio.Devices()));
        ipc.Register("media.sessions", async _ => J((await e.Platform.Media.GetSessionsAsync()).Select(m => new { m.SessionKey, m.AppId, m.Title, m.Artist, m.Status, m.CanSeek })));
        ipc.Register("processes.top", p => J(e.Platform.Processes.Top(p["n"]?.GetValue<int>() ?? 15)));
        ipc.Register("ping", _ => JsonValue.Create("pong"));
    }

    private static Storage.BackupRecord Find(EngineHost e, string id) => e.BackupRecords.List().FirstOrDefault(b => b.BackupId == id) ?? throw new ArgumentException("백업 없음");
}
