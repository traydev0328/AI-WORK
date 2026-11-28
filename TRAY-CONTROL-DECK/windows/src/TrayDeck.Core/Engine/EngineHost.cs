using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using TrayDeck.Core.Actions;
using TrayDeck.Core.Automation;
using TrayDeck.Core.Data;
using TrayDeck.Core.Diagnostics;
using TrayDeck.Core.Model;
using TrayDeck.Core.Network;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;
using TrayDeck.Core.Security;
using TrayDeck.Core.Storage;
using TrayDeck.Core.Telemetry;

namespace TrayDeck.Core.Engine;

public sealed class EngineOptions
{
    public required string DataRoot { get; init; }
    public int Port { get; init; } = ProtocolInfo.DefaultPort;
    public bool LoopbackOnly { get; init; }
    public bool EnableMdns { get; init; } = true;
    public IServiceAdvertiser? Advertiser { get; init; }
    public Func<string, bool>? AutoApprovePairing { get; init; } // test/dev host only
}

public sealed record EngineEvent(string Type, JsonObject Body);

/// <summary>Composition root of the Control Deck Engine. Platform-specific behaviour comes only from IPlatform.</summary>
public sealed partial class EngineHost : IDeckEngine, IDeckHostServices, IMacroHost, IRuleHost, IAsyncDisposable
{
    public EngineOptions Options { get; }
    public IPlatform Platform { get; }
    public Database Db { get; }
    public Logger Log { get; }
    public SettingsStore Settings { get; }
    public ProfileStore Profiles { get; }
    public AssetStore Assets { get; }
    public DeviceStore Devices { get; }
    public CommandLedger Ledger { get; }
    public AuditLog Audit { get; }
    public TelemetryStore TelemetryStore { get; }
    public BackupStore BackupRecords { get; }
    public AppCatalogStore AppCatalog { get; }
    public BackupService Backups { get; }
    public HostIdentity Identity { get; }
    public PairingService Pairing { get; }
    public DeviceAuthenticator Auth { get; }
    public DeckServer Server { get; }
    public SensorHub Sensors { get; }
    public ActionDispatcher Dispatcher { get; }
    public MacroEngine Macros { get; }
    public RuleEngine Rules { get; }
    public AlertEngine Alerts { get; } = new();
    public string HostName => Platform.HostName;
    public bool RemotePaused { get; private set; }
    public DateTime? LastManualPageSelectUtc { get; private set; }
    public bool ManualPinned { get; private set; }
    public string? CurrentPageId { get; private set; }
    public event Action<EngineEvent>? Events;

    private Profile _active = null!;
    private string _activeJson = "", _activeHash = "";
    private HashSet<string> _servable = [];
    private readonly IServiceAdvertiser? _advertiser;
    private readonly CancellationTokenSource _cts = new();
    private readonly List<Task> _loops = [];
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _runningRequests = new();
    private readonly ConcurrentDictionary<string, TaskCompletionSource<bool>> _confirmations = new();
    private readonly ConcurrentDictionary<string, byte[]> _thumbs = new();
    private readonly EngineSensorProvider _engineSensors;
    public WeatherProvider Weather { get; }
    private int _reconnects;

    public EngineHost(IPlatform platform, EngineOptions options)
    {
        Options = options;
        Platform = platform;
        Directory.CreateDirectory(options.DataRoot);
        Log = new Logger(Path.Combine(options.DataRoot, "logs"));
        Db = new Database(Path.Combine(options.DataRoot, "db", "deck.db"));
        var integrity = Db.IntegrityCheck();
        if (integrity != "ok") Log.Error("db", "DB_INTEGRITY_FAILED", integrity);
        Settings = new SettingsStore(Db);
        Profiles = new ProfileStore(Db);
        Assets = new AssetStore(Db, Path.Combine(options.DataRoot, "assets", "sha256"));
        Devices = new DeviceStore(Db);
        Ledger = new CommandLedger(Db);
        Audit = new AuditLog(Db);
        TelemetryStore = new TelemetryStore(Db);
        BackupRecords = new BackupStore(Db);
        AppCatalog = new AppCatalogStore(Db);
        Backups = new BackupService(Db, BackupRecords, Profiles, Assets, Settings.Get("backup.dir", Path.Combine(options.DataRoot, "backups")), Log);
        Identity = HostIdentity.LoadOrCreate(Path.Combine(options.DataRoot, "security"), platform.Secrets, c => Log.Info("security", c));
        Pairing = new PairingService(Identity, Devices, Audit);
        Auth = new DeviceAuthenticator(Identity, Devices);
        Server = new DeckServer(this);
        _engineSensors = new EngineSensorProvider(this);
        Weather = new WeatherProvider(() => new WeatherConfig(Settings.Get("weather.enabled", false), Settings.Get<double?>("weather.lat", null), Settings.Get<double?>("weather.lon", null), Settings.Get<string?>("weather.place", null)));
        Sensors = new SensorHub([.. platform.SensorProviders, _engineSensors, Weather], (c, d) => Log.Warn("sensors", c, d));
        Dispatcher = new ActionDispatcher(platform, this, Log);
        Macros = new MacroEngine(this, Ledger, Log);
        Rules = new RuleEngine(this) { Paused = Settings.Get("automation.paused", false), ManualGrace = TimeSpan.FromSeconds(Settings.Get("automation.manualGraceSec", 30)) };
        RemotePaused = Settings.Get("remote.paused", false);
        ManualPinned = Settings.Get("deck.manualPinned", false);
        CurrentPageId = Settings.Get<string?>("deck.lastPage", null);
        _advertiser = options.Advertiser ?? (options.EnableMdns ? new MdnsResponder() : null);

        Pairing.ClaimReceived += c =>
        {
            Emit("pairing.request", new JsonObject { ["claimId"] = c.ClaimId, ["deviceName"] = c.DeviceName, ["model"] = c.Model, ["address"] = c.Address });
            if (Options.AutoApprovePairing?.Invoke(c.DeviceName) == true) Pairing.Decide(c.ClaimId, true);
        };
        Audit.Added += a => Emit("audit", new JsonObject { ["category"] = a.Category, ["code"] = a.Code, ["severity"] = a.Severity, ["details"] = a.Details, ["ts"] = a.Ts });
        Rules.Logged += e => Emit("automation.log", Json.ToObject(e));
        Alerts.Changed += OnAlert;
        Sensors.Samples += OnSamples;
        platform.Session.LockChanged += locked =>
        {
            if (locked) platform.Input.ReleaseAll();
            Rules.OnEvent(new DeckEvent(locked ? TriggerTypes.SessionLock : TriggerTypes.SessionUnlock));
            PublishAppState(force: true);
        };
    }

    public void Emit(string type, JsonObject body) { try { Events?.Invoke(new EngineEvent(type, body)); } catch { } }

    // ───────────────────────── lifecycle ─────────────────────────

    public async Task StartAsync()
    {
        var interrupted = Ledger.MarkInterrupted();
        if (interrupted > 0) Log.Warn("ledger", "UNKNOWN_OUTCOME_MARKED", $"{interrupted} commands had no terminal state after restart; not re-executed");
        EnsureProfile();
        TelemetryStore.Recorded = Settings.Get("history.sensors", new HashSet<string> { "cpu.usage.total", "mem.load", "gpu.nv.0.load", "gpu.nv.0.temp", "cpu.temp.package", "net.total.rx", "net.total.tx", "disk.total.read", "disk.total.write", "game.fps" });
        TelemetryStore.RawRetention = TimeSpan.FromHours(Settings.Get("history.rawHours", 24));
        TelemetryStore.AggRetention = TimeSpan.FromDays(Settings.Get("history.aggDays", 30));
        int port = Settings.Get("network.port", Options.Port);
        if (!await Server.StartAsync(port, Options.LoopbackOnly))
            Audit.Add("network", "PORT_UNAVAILABLE", "error", $"port {port}: {Server.StartError}");
        if (_advertiser != null)
        {
            var ok = _advertiser.Start($"TRAY-{HostName}", HostName, Server.Port, new Dictionary<string, string> { ["v"] = "1", ["id"] = Identity.HostId, ["fl"] = "pair,wss,assets" });
            Log.Info("discovery", ok ? "MDNS_STARTED" : "MDNS_FAILED", $"{_advertiser.Name} {_advertiser.LastError}");
        }
        await Sensors.StartAsync();
        _loops.Add(Task.Run(() => Loop(250, RulesTick)));
        _loops.Add(Task.Run(() => Loop(1000, StateTick)));
        _loops.Add(Task.Run(() => Loop(2000, ProcessTick)));
        _loops.Add(Task.Run(() => Loop(500, ForegroundTick)));
        _loops.Add(Task.Run(() => Loop(10_000, () => { TelemetryStore.Flush(); return Task.CompletedTask; })));
        _loops.Add(Task.Run(() => Loop(3_600_000, Housekeeping, initialDelayMs: 60_000)));
        Log.Info("engine", "ENGINE_STARTED", $"port={Server.Port} host={HostName} platform={Platform.Name} profile={_active.ProfileId} rev={_active.Revision}");
    }

    private async Task Loop(int periodMs, Func<Task> body, int initialDelayMs = 0)
    {
        if (initialDelayMs > 0) try { await Task.Delay(initialDelayMs, _cts.Token); } catch { return; }
        while (!_cts.IsCancellationRequested)
        {
            try { await body(); } catch (Exception ex) { Log.Error("engine", "LOOP_EXCEPTION", ex.Message); }
            try { await Task.Delay(periodMs, _cts.Token); } catch { break; }
        }
    }

    private Task Housekeeping()
    {
        TelemetryStore.Retain();
        Ledger.Prune(TimeSpan.FromDays(30));
        Audit.Prune(TimeSpan.FromDays(90));
        if (Settings.Get("backup.auto", true)) { try { Backups.AutoBackupIfChanged(Settings); } catch (Exception ex) { Log.Error("backup", "AUTO_BACKUP_FAILED", ex.Message); } }
        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        Log.Info("engine", "ENGINE_STOPPING");
        Macros.CancelAll();
        Platform.Input.ReleaseAll();
        Platform.Spectrum?.Stop();
        _cts.Cancel();
        try { await Task.WhenAll(_loops).WaitAsync(TimeSpan.FromSeconds(3)); } catch { }
        _advertiser?.Dispose();
        await Server.DisposeAsync();
        await Sensors.DisposeAsync();
        try { TelemetryStore.Flush(); } catch { }
        Db.Dispose();
        Log.Dispose();
    }

    // ───────────────────────── profiles & revisions ─────────────────────────

    public Profile ActiveProfile => _active;
    public string ActiveProfileId => Settings.Get("deck.activeProfile", "default");

    private void EnsureProfile()
    {
        var pid = ActiveProfileId;
        if (Profiles.GetDraft(pid) is null)
        {
            var p = DefaultProfileFactory.Create();
            p.ProfileId = pid;
            BuiltinThemes.EmbedUsed(p);
            Profiles.SaveDraft(p);
            Profiles.Commit(p, "초기 기본 프로필");
            Audit.Add("profile", "DEFAULT_PROFILE_CREATED", "info", pid);
        }
        if (Profiles.ActiveRevision(pid) == 0) Profiles.Commit(Profiles.GetDraft(pid)!, "초기 적용");
        LoadActive();
    }

    private void LoadActive()
    {
        var pid = ActiveProfileId;
        var rev = Profiles.ActiveRevision(pid);
        var snap = Profiles.GetRevision(pid, rev) ?? throw new InvalidOperationException("active revision missing");
        var p = Json.Deserialize<Profile>(snap.json)!;
        _active = p; _activeJson = snap.json; _activeHash = snap.hash;
        _servable = ProfileValidator.CollectAssetHashes(p);
    }

    public List<ValidationIssue> SaveDraft(Profile draft)
    {
        var issues = ProfileValidator.Validate(draft, Assets.Exists);
        Profiles.SaveDraft(draft);
        return issues;
    }

    /// <summary>Validate → atomic revision commit → switch active → broadcast manifest. Previous revision kept on failure.</summary>
    public (bool ok, long revision, List<ValidationIssue> issues) Apply(Profile draft, string? note = null)
    {
        BuiltinThemes.EmbedUsed(draft);
        var issues = ProfileValidator.Validate(draft, Assets.Exists);
        if (issues.Any(i => i.Severity == "error")) return (false, _active.Revision, issues);
        var (rev, _, _) = Profiles.Commit(draft, note);
        if (draft.ProfileId == ActiveProfileId) LoadActive();
        Profiles.PruneRevisions(draft.ProfileId, Settings.Get("revisions.keep", 50));
        Audit.Add("profile", "REVISION_APPLIED", "info", $"{draft.ProfileId} r{rev}");
        if (draft.ProfileId == ActiveProfileId) BroadcastManifest();
        return (true, rev, issues);
    }

    public bool RestoreRevision(string profileId, long revision)
    {
        var snap = Profiles.GetRevision(profileId, revision);
        if (snap is null) return false;
        var p = Json.Deserialize<Profile>(snap.Value.json)!;
        return Apply(p, $"r{revision} 복원").ok;
    }

    public ActionOutcome SwitchProfile(string profileId)
    {
        if (Profiles.GetDraft(profileId) is null) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "프로필이 없습니다");
        if (Profiles.ActiveRevision(profileId) == 0)
        {
            var r = Apply(Profiles.GetDraft(profileId)!, "첫 적용");
            if (!r.ok) return ActionOutcome.Fail(ErrorCodes.SyncFailed, "프로필 검증 실패");
        }
        Settings.Set("deck.activeProfile", profileId);
        LoadActive();
        BroadcastManifest();
        return ActionOutcome.Success("프로필 전환: " + _active.Name);
    }

    public JsonObject Manifest()
    {
        var assets = new JsonArray();
        long total = 0;
        foreach (var h in _servable)
        {
            var info = Assets.Get(h);
            if (info is null) continue;
            total += info.Bytes;
            assets.Add(new JsonObject { ["hash"] = h, ["bytes"] = info.Bytes, ["mime"] = info.Mime });
        }
        return new JsonObject { ["profileId"] = _active.ProfileId, ["revision"] = _active.Revision, ["snapshotHash"] = _activeHash, ["snapshotBytes"] = _activeJson.Length, ["assets"] = assets, ["totalAssetBytes"] = total, ["homePageId"] = _active.HomePageId };
    }

    private void BroadcastManifest()
    {
        var m = Manifest();
        Server.Broadcast(MessageTypes.ProfileManifest, m);
        Emit("profile.applied", m);
    }

    public (string json, string hash)? Revision(string profileId, long revision) => Profiles.GetRevision(profileId, revision);
    public bool IsServableAsset(string hash) => _servable.Contains(hash) && Assets.Exists(hash);
    public string AssetPath(string hash) => Assets.PathFor(hash);
    public string AssetMime(string hash) => Assets.Get(hash)?.Mime ?? "application/octet-stream";
    public byte[]? MediaThumb(string hash) => _thumbs.GetValueOrDefault(hash);

    public JsonObject? WolInfo()
    {
        var nics = Platform.Network.Adapters();
        var id = Settings.Get<string?>("wol.adapterId", null);
        var nic = nics.FirstOrDefault(n => n.Id == id) ?? (id is null ? nics.Where(n => n.Up && n.IsPrivate && n.Type == "Ethernet").FirstOrDefault() : null);
        if (nic is null || string.IsNullOrEmpty(nic.Mac)) return null;
        return new JsonObject { ["mac"] = nic.Mac, ["broadcast"] = nic.Broadcast, ["ip"] = nic.IPv4, ["adapter"] = nic.Name, ["type"] = nic.Type, ["autoSelected"] = id is null, ["port"] = Settings.Get("wol.port", 9) };
    }

    // ───────────────────────── sessions ─────────────────────────

    public void OnSessionOnline(ClientSession s)
    {
        s.Send(MessageTypes.ProfileManifest, Manifest());
        s.Send(MessageTypes.TelemetryCatalog, TelemetryCatalogJson());
        PublishAppState(force: true, only: s);
        if (CurrentPageId != null) s.Send(MessageTypes.PageSelect, new JsonObject { ["pageId"] = CurrentPageId, ["source"] = "restore", ["pinned"] = ManualPinned });
        if (_lastMedia != null) s.Send(MessageTypes.MediaState, _lastMedia);
        Rules.OnEvent(new DeckEvent(TriggerTypes.DeviceConnected, DeviceId: s.DeviceId));
        Emit("device.connected", new JsonObject { ["deviceId"] = s.DeviceId, ["name"] = s.DeviceName, ["address"] = s.Remote?.ToString() });
    }

    private void UpdateDemand()
    {
        var all = new HashSet<string>();
        foreach (var x in Server.Sessions) lock (x.Subscriptions) all.UnionWith(x.Subscriptions);
        foreach (var p in Sensors.Providers.OfType<IDemandAware>()) { try { p.SetDemand(all); } catch { } }
    }

    public void OnSessionClosed(ClientSession s)
    {
        lock (s.Subscriptions) s.Subscriptions.Clear();
        UpdateDemand();
        Platform.Input.ReleaseAll(); // never leave keys/buttons held after a disconnect
        StopJoystick(s.ConnectionId);
        Interlocked.Increment(ref _reconnects);
        Rules.OnEvent(new DeckEvent(TriggerTypes.DeviceDisconnected, DeviceId: s.DeviceId));
        Emit("device.disconnected", new JsonObject { ["deviceId"] = s.DeviceId, ["name"] = s.DeviceName });
        Log.Info("server", "SESSION_CLOSED", s.DeviceName);
    }

    public async Task RevokeDevice(string deviceId)
    {
        Devices.Revoke(deviceId);
        Auth.EndAllFor(deviceId);
        await Server.DisconnectDevice(deviceId, ErrorCodes.DeviceRevoked);
        Audit.Add("pairing", "DEVICE_REVOKED", "info", deviceId[..Math.Min(8, deviceId.Length)]);
    }

    public void SetRemotePaused(bool paused)
    {
        RemotePaused = paused;
        Settings.Set("remote.paused", paused);
        if (paused) { Macros.CancelAll(); Platform.Input.ReleaseAll(); }
        Audit.Add("security", paused ? "REMOTE_PAUSED" : "REMOTE_RESUMED", "info", null);
        PublishAppState(force: true);
    }

    public bool ToggleAutomationPause()
    {
        Rules.Paused = !Rules.Paused;
        Settings.Set("automation.paused", Rules.Paused);
        PublishAppState(force: true);
        return Rules.Paused;
    }

    public void SetManualPinned(bool pinned)
    {
        ManualPinned = pinned;
        Settings.Set("deck.manualPinned", pinned);
    }

    // ───────────────────────── message handling ─────────────────────────

    public async Task HandleAsync(ClientSession s, Envelope e)
    {
        var b = e.Body;
        switch (e.Type)
        {
            case MessageTypes.ActionInvoke: await InvokeAction(s, b); break;
            case MessageTypes.ActionQuery:
            {
                var rid = b.RequireString("requestId", 64);
                var entry = Ledger.Get(s.DeviceId!, rid);
                s.Send(MessageTypes.ActionResult, entry is null
                    ? new JsonObject { ["requestId"] = rid, ["status"] = "NOT_FOUND" }
                    : new JsonObject { ["requestId"] = rid, ["status"] = entry.State, ["result"] = entry.ResultJson is null ? null : JsonNode.Parse(entry.ResultJson), ["replay"] = true });
                break;
            }
            case MessageTypes.ActionCancel:
            {
                var rid = b.RequireString("requestId", 64);
                if (_runningRequests.TryGetValue(s.DeviceId + "/" + rid, out var cts)) { cts.Cancel(); s.Send(MessageTypes.ActionProgress, new JsonObject { ["requestId"] = rid, ["state"] = MacroState.Cancelling }); }
                else s.SendError(ErrorCodes.TargetNotFound, "실행 중이 아닙니다", requestId: rid);
                break;
            }
            case MessageTypes.ActionConfirm:
                if (_confirmations.TryRemove(b.RequireString("confirmId", 64), out var tcs)) tcs.TrySetResult(b.GetBool("accept") == true);
                break;
            case MessageTypes.ControlUpdate:
            case MessageTypes.ControlEnd: HandleControl(s, b, e.Type == MessageTypes.ControlEnd); break;
            case MessageTypes.PageSelect:
            {
                var pid = b.RequireString("pageId", 64);
                if (_active.Pages.All(p => p.PageId != pid)) { s.SendError(ErrorCodes.TargetNotFound); break; }
                CurrentPageId = pid; s.CurrentPageId = pid;
                if (b.GetBool("manual") != false) LastManualPageSelectUtc = DateTime.UtcNow;
                Settings.Set("deck.lastPage", pid);
                Emit("page.changed", new JsonObject { ["pageId"] = pid, ["source"] = "tablet" });
                break;
            }
            case MessageTypes.PagePin:
                SetManualPinned(b.GetBool("pinned") == true);
                break;
            case MessageTypes.ProfileAck:
                s.LastAckRevision = b.GetLong("revision") ?? 0;
                Audit.Add("sync", "PROFILE_ACK", "info", $"{s.DeviceName} r{s.LastAckRevision}");
                Emit("profile.ack", new JsonObject { ["deviceId"] = s.DeviceId, ["revision"] = s.LastAckRevision });
                break;
            case MessageTypes.ProfileNack:
                Audit.Add("sync", "PROFILE_NACK", "warn", $"{s.DeviceName} r{b.GetLong("revision")} {b.GetString("reason", 200)}");
                Emit("profile.nack", new JsonObject { ["deviceId"] = s.DeviceId, ["revision"] = b.GetLong("revision"), ["reason"] = b.GetString("reason", 200), ["code"] = b.GetString("code", 64) });
                break;
            case MessageTypes.TelemetrySubscribe:
            {
                var ids = (b["sensorIds"] as JsonArray)?.Select(x => x?.ToString() ?? "").Where(x => x.Length is > 0 and < 128).Take(300).ToHashSet() ?? [];
                var added = ids.Except(s.Subscriptions).ToList();
                lock (s.Subscriptions) { s.Subscriptions.Clear(); s.Subscriptions.UnionWith(ids); }
                s.SpectrumSubscribed = b.GetBool("spectrum") == true;
                UpdateSpectrum();
                UpdateDemand();
                if (added.Count > 0) s.Send(MessageTypes.TelemetrySnapshot, TelemetrySnapshotJson(added, (int)(b.GetLong("historySamples") ?? 120)), lowPriority: false);
                break;
            }
            case MessageTypes.DeviceState:
            {
                bool? prevCharging = s.DeviceState?.GetBool("charging");
                s.DeviceState = (JsonObject)b.DeepClone();
                _engineSensors.UpdateTablet(b);
                if (b.GetBool("charging") is { } ch && ch != prevCharging) Rules.OnEvent(new DeckEvent(TriggerTypes.TabletCharging, Flag: ch, DeviceId: s.DeviceId));
                break;
            }
            case MessageTypes.AmbientState:
                Emit("ambient.state", new JsonObject { ["deviceId"] = s.DeviceId, ["mode"] = b.GetString("mode", 32) });
                break;
            case MessageTypes.Error:
                Log.Warn("server", "CLIENT_ERROR", $"{b.GetString("code", 64)} {b.GetString("detail", 200)}");
                break;
        }
    }

    private static string Digest(JsonObject b) =>
        Hashing.Sha256Hex($"{b.GetString("profileId", 64)}|{b.GetLong("revision")}|{b.GetString("tileId", 64)}|{b.GetString("gesture", 16)}|{b.GetBool("confirmed")}");

    private async Task InvokeAction(ClientSession s, JsonObject b)
    {
        var requestId = b.RequireString("requestId", 64);
        var tileId = b.RequireString("tileId", 64);
        var gesture = b.RequireString("gesture", 16);
        var revision = b.GetLong("revision") ?? -1;
        var profileId = b.GetString("profileId", 64);
        void Reject(string code, string? detail = null)
        {
            var info = ErrorCodes.Get(code);
            s.Send(MessageTypes.ActionResult, new JsonObject { ["requestId"] = requestId, ["tileId"] = tileId, ["status"] = OutcomeStatus.Failed, ["code"] = code, ["message"] = detail ?? info.MessageKo, ["hint"] = info.HintKo });
        }
        if (RemotePaused) { Reject(ErrorCodes.RemotePaused); return; }
        if (!_invokeLimiter.Allow(s.DeviceId!)) { Reject(ErrorCodes.RateLimited); return; }
        if (profileId != _active.ProfileId || revision != _active.Revision) { Reject(ErrorCodes.RevisionStale); return; }
        var tile = _active.Pages.SelectMany(p => p.Tiles).FirstOrDefault(t => t.TileId == tileId);
        if (tile is null) { Reject(ErrorCodes.TileNotFound); return; }
        // timer widgets run on the tablet; when a countdown/pomodoro phase ends the tablet may request the configured PC action
        Binding? binding = gesture == "timerEnd" && tile.Kind == TileKinds.Timer && tile.Widget?.OnFinishActionId is { } fin ? new Binding { ActionId = fin }
            : tile.Bindings.TryGetValue(gesture, out var b0) ? b0 : null;
        if (binding is null) { Reject(ErrorCodes.TileNotFound, "이 제스처에 연결된 동작이 없습니다"); return; }
        var action = _active.Actions.FirstOrDefault(a => a.ActionId == binding.ActionId);
        if (action is null) { Reject(ErrorCodes.TileNotFound); return; }
        if (!action.Enabled) { Reject(ErrorCodes.ActionDisabled); return; }

        var digest = Digest(b);
        var existing = Ledger.TryBegin(s.DeviceId!, requestId, digest, tileId, action.Type);
        if (existing != null)
        {
            if (existing.Digest != digest) { Reject(ErrorCodes.RequestConflict); return; }
            // duplicate delivery: return the recorded outcome, never execute again
            s.Send(MessageTypes.ActionResult, new JsonObject
            {
                ["requestId"] = requestId, ["tileId"] = tileId, ["status"] = existing.State, ["duplicate"] = true,
                ["result"] = existing.ResultJson is null ? null : JsonNode.Parse(existing.ResultJson)
            });
            return;
        }
        s.Send(MessageTypes.ActionAccepted, new JsonObject { ["requestId"] = requestId, ["tileId"] = tileId, ["actionType"] = action.Type });
        Ledger.Update(s.DeviceId!, requestId, LedgerState.Running);
        var key = s.DeviceId + "/" + requestId;
        var cts = new CancellationTokenSource();
        _runningRequests[key] = cts;
        _ = Task.Run(async () =>
        {
            ActionOutcome outcome;
            try
            {
                outcome = await Dispatcher.ExecuteAsync(action, new ActionContext
                {
                    Profile = _active, DeviceId = s.DeviceId, CorrelationId = requestId[..Math.Min(12, requestId.Length)], Confirmed = b.GetBool("confirmed") == true, Cancel = cts.Token,
                    Progress = p => { p["requestId"] = requestId; p["tileId"] = tileId; s.Send(MessageTypes.ActionProgress, p); }
                });
            }
            catch (Exception ex) { outcome = ActionOutcome.Fail(ErrorCodes.Internal, ex.Message); }
            finally { _runningRequests.TryRemove(key, out _); cts.Dispose(); }
            var res = outcome.ToJson();
            Ledger.Update(s.DeviceId!, requestId, outcome.Status switch
            {
                OutcomeStatus.Success => LedgerState.Success, OutcomeStatus.Cancelled => LedgerState.Cancelled,
                OutcomeStatus.UnknownOutcome => LedgerState.UnknownOutcome, _ => LedgerState.Failed
            }, res.ToJsonString());
            res["requestId"] = requestId; res["tileId"] = tileId;
            if (outcome.Code != null) res["hint"] = ErrorCodes.Get(outcome.Code).HintKo;
            s.Send(MessageTypes.ActionResult, res);
            Emit("action.result", new JsonObject { ["requestId"] = requestId, ["tileId"] = tileId, ["actionType"] = action.Type, ["status"] = outcome.Status, ["code"] = outcome.Code, ["message"] = outcome.Message, ["device"] = s.DeviceName });
            PublishAppState();
        });
    }

    private readonly RateLimiter _invokeLimiter = new(20, TimeSpan.FromSeconds(1));

    /// <summary>Studio "실행 테스트": explicit user-confirmed real execution of a draft action.</summary>
    public Task<ActionOutcome> TestAction(ActionDef a) =>
        Dispatcher.ExecuteAsync(a, new ActionContext { Profile = Profiles.GetDraft(ActiveProfileId) ?? _active, Confirmed = true, CorrelationId = "studio-test" });

    // ───────────────────────── IDeckHostServices / IMacroHost / IRuleHost ─────────────────────────

    public void SelectPage(string pageId, string source, string? deviceId)
    {
        if (pageId is "home") pageId = _active.HomePageId;
        if (pageId is "next" or "prev")
        {
            Server.Broadcast(MessageTypes.PageSuggest, new JsonObject { ["relative"] = pageId, ["source"] = source });
            return;
        }
        if (_active.Pages.All(p => p.PageId != pageId)) return;
        CurrentPageId = pageId;
        Settings.Set("deck.lastPage", pageId);
        Server.Broadcast(MessageTypes.PageSuggest, new JsonObject { ["pageId"] = pageId, ["source"] = source });
        Emit("page.changed", new JsonObject { ["pageId"] = pageId, ["source"] = source });
    }

    void IMacroHost.SelectPage(string pageId, string? deviceId) => SelectPage(pageId, "macro", deviceId);
    public Task<ActionOutcome> RunMacroAsync(string macroId, ActionContext ctx) => Macros.RunAsync(ctx.Profile, macroId, ctx);
    public ActionOutcome CancelMacro(string? macroId) => Macros.Cancel(macroId);
    public void ShowAmbient(string? deviceId) => Server.Broadcast(MessageTypes.AmbientState, new JsonObject { ["mode"] = "enter" });
    public string ScreenshotFolder => Settings.Get("screenshot.dir", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyPictures), "TRAY Control Deck"));
    public ObsConfig Obs => Settings.Get("obs", new ObsConfig("127.0.0.1", 4455, null, false));
    public Task<ActionOutcome> ExecuteActionAsync(ActionDef a, ActionContext ctx) => Dispatcher.ExecuteAsync(a, ctx);
    public bool IsProcessRunning(string name) => Platform.Processes.IsRunning(name);
    public string? MediaStatus() => _lastMedia?["status"]?.ToString();
    public string? ForegroundProcess() => Platform.Shell.ForegroundProcessName();

    public void NotifyScriptExited(string actionId, int? exitCode, string status)
    {
        Rules.OnEvent(new DeckEvent(TriggerTypes.ScriptExited, ActionId: actionId, ExitCode: exitCode));
        Emit("script.exited", new JsonObject { ["actionId"] = actionId, ["exitCode"] = exitCode, ["status"] = status });
    }

    public async Task<bool> RequestConfirmationAsync(string? deviceId, string message, TimeSpan timeout, CancellationToken ct)
    {
        var id = Guid.NewGuid().ToString("N")[..12];
        var tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        _confirmations[id] = tcs;
        var targets = Server.Sessions.Where(x => x.Authenticated && (deviceId is null || x.DeviceId == deviceId)).ToList();
        foreach (var s in targets) s.Send(MessageTypes.ActionProgress, new JsonObject { ["state"] = MacroState.WaitingConfirmation, ["confirmId"] = id, ["message"] = message });
        Emit("confirm.request", new JsonObject { ["confirmId"] = id, ["message"] = message });
        try { return await tcs.Task.WaitAsync(timeout, ct); }
        catch (TimeoutException) { return false; }
        finally { _confirmations.TryRemove(id, out _); }
    }

    public void AnswerConfirmation(string confirmId, bool accept) { if (_confirmations.TryRemove(confirmId, out var t)) t.TrySetResult(accept); }

    public void OnRunChanged(MacroRun run)
    {
        var body = new JsonObject { ["executionId"] = run.ExecutionId, ["macroId"] = run.MacroId, ["name"] = run.Name, ["state"] = run.State, ["completed"] = run.CompletedSteps, ["total"] = run.TotalSteps, ["currentStep"] = run.CurrentStep };
        Server.Broadcast(MessageTypes.AutomationState, new JsonObject { ["macro"] = body });
        Emit("macro.state", body);
    }

    public async Task<string> RunRuleActionAsync(RuleDef rule, RuleAction a, DeckEvent ev)
    {
        switch (a.Type)
        {
            case "deck.page.select":
                SelectPage(a.PageId!, "automation:" + rule.Name, null);
                return "페이지 → " + a.PageId;
            case "notify":
                Server.Broadcast(MessageTypes.Alert, new JsonObject { ["level"] = "info", ["message"] = a.Message ?? rule.Name, ["source"] = rule.Name });
                Emit("notify", new JsonObject { ["message"] = a.Message ?? rule.Name });
                return "알림";
            case "action.run":
            {
                var act = _active.Actions.FirstOrDefault(x => x.ActionId == a.ActionId);
                if (act is null) return "액션 없음";
                if (RemotePaused) return "원격 조작 일시정지 상태";
                var r = await Dispatcher.ExecuteAsync(act, new ActionContext { Profile = _active, Confirmed = rule.AllowHighRisk, FromAutomation = true, CorrelationId = "rule-" + rule.RuleId });
                return $"{r.Status} {r.Code}";
            }
            case "macro.run":
            {
                var r = await Macros.RunAsync(_active, a.MacroId!, new ActionContext { Profile = _active, Confirmed = rule.AllowHighRisk, FromAutomation = true });
                return $"{r.Status} {r.Message}";
            }
            default: return "지원하지 않는 규칙 동작";
        }
    }

    public JsonNode? ResolveField(string field)
    {
        if (field.StartsWith("sensor:")) { var s = Sensors.Latest(field[7..]); return s?.Status == SensorStatus.OK ? JsonValue.Create(s.Value) : null; }
        if (field.StartsWith("process.running:")) return JsonValue.Create(Platform.Processes.IsRunning(field[16..]));
        return field switch
        {
            "device.online" => JsonValue.Create(Server.Sessions.Any(x => x.Authenticated)),
            "media.status" => JsonValue.Create(MediaStatus()),
            "media.title" => JsonValue.Create(_lastMedia?["title"]?.ToString()),
            "foreground.app" => JsonValue.Create(Platform.Shell.ForegroundProcessName()),
            "session.locked" => JsonValue.Create(Platform.Session.IsLocked),
            "audio.muted" => Platform.Audio.GetMaster() is { } m ? JsonValue.Create(m.muted) : null,
            "audio.volume" => Platform.Audio.GetMaster() is { } m2 ? JsonValue.Create(Math.Round(m2.volume * 100)) : null,
            "time.hour" => JsonValue.Create(DateTime.Now.Hour),
            "time.dayOfWeek" => JsonValue.Create((int)DateTime.Now.DayOfWeek),
            "tablet.charging" => JsonValue.Create(_engineSensors.TabletCharging),
            "deck.page" => JsonValue.Create(CurrentPageId),
            _ => null
        };
    }

    // ───────────────────────── periodic ticks ─────────────────────────

    private Task RulesTick() => Rules.TickAsync();

    private HashSet<string> _lastProcs = new(StringComparer.OrdinalIgnoreCase);
    private Task ProcessTick()
    {
        var now = Platform.Processes.RunningProcessNames().ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (_lastProcs.Count > 0)
        {
            foreach (var p in now.Except(_lastProcs)) Rules.OnEvent(new DeckEvent(TriggerTypes.ProcessStarted, ProcessName: p));
            foreach (var p in _lastProcs.Except(now)) Rules.OnEvent(new DeckEvent(TriggerTypes.ProcessExited, ProcessName: p));
        }
        _lastProcs = now;
        return Task.CompletedTask;
    }

    private string? _lastForeground;
    private Task ForegroundTick()
    {
        var fg = Platform.Shell.ForegroundProcessName();
        if (fg != null && !string.Equals(fg, _lastForeground, StringComparison.OrdinalIgnoreCase))
        {
            _lastForeground = fg;
            Rules.OnEvent(new DeckEvent(TriggerTypes.ForegroundApp, ProcessName: fg));
            Emit("foreground.changed", new JsonObject { ["process"] = fg });
        }
        return Task.CompletedTask;
    }

    private string? _lastAppStateJson;
    private JsonObject? _lastMedia;
    private string? _lastMediaKey;

    private async Task StateTick()
    {
        PublishAppState();
        try
        {
            var m = await Platform.Media.GetCurrentAsync();
            JsonObject? mj = null;
            if (m != null)
            {
                string? thumbHash = null;
                if (m.Thumbnail is { Length: > 0 and < 2_000_000 } tb)
                {
                    thumbHash = Hashing.Sha256Hex(tb);
                    if (_thumbs.TryAdd(thumbHash, tb) && _thumbs.Count > 16) foreach (var k in _thumbs.Keys.Where(k => k != thumbHash).Take(_thumbs.Count - 16)) _thumbs.TryRemove(k, out _);
                }
                mj = new JsonObject
                {
                    ["sessionKey"] = m.SessionKey, ["app"] = m.AppId, ["title"] = m.Title, ["artist"] = m.Artist, ["album"] = m.Album, ["status"] = m.Status,
                    ["positionSec"] = m.PositionSec, ["durationSec"] = m.DurationSec, ["positionAt"] = m.PositionUpdatedUtc?.ToString("O"), ["rate"] = m.Rate,
                    ["canPlay"] = m.CanPlay, ["canPause"] = m.CanPause, ["canNext"] = m.CanNext, ["canPrevious"] = m.CanPrevious, ["canSeek"] = m.CanSeek, ["thumbHash"] = thumbHash
                };
            }
            var key = mj is null ? "none" : $"{mj["sessionKey"]}|{mj["title"]}|{mj["status"]}|{mj["thumbHash"]}|{Math.Round(m!.PositionSec ?? -1)}|{m.DurationSec}";
            if (key != _lastMediaKey)
            {
                var prevStatus = _lastMedia?["status"]?.ToString();
                _lastMediaKey = key;
                _lastMedia = mj;
                Server.Broadcast(MessageTypes.MediaState, mj ?? new JsonObject { ["status"] = "None" });
                if (prevStatus != mj?["status"]?.ToString()) Rules.OnEvent(new DeckEvent(TriggerTypes.MediaPlayback, MediaStatus: mj?["status"]?.ToString() ?? "None"));
            }
        }
        catch (Exception ex) { Log.Debug("media", "MEDIA_POLL_FAILED", ex.Message); }
    }

    public JsonObject AppStateJson()
    {
        var m = Platform.Audio.GetMaster();
        var mic = Platform.Audio.GetMic();
        return new JsonObject
        {
            ["audio"] = m is null ? null : new JsonObject { ["volume"] = Math.Round(m.Value.volume * 100), ["muted"] = m.Value.muted },
            ["mic"] = mic is null ? null : new JsonObject { ["muted"] = mic.Value.muted, ["volume"] = Math.Round(mic.Value.volume * 100) },
            ["automationPaused"] = Rules.Paused, ["remotePaused"] = RemotePaused, ["locked"] = Platform.Session.IsLocked, ["manualPinned"] = ManualPinned,
            ["macros"] = new JsonArray(Macros.Active.Select(r => (JsonNode)new JsonObject { ["macroId"] = r.MacroId, ["state"] = r.State, ["completed"] = r.CompletedSteps, ["total"] = r.TotalSteps }).ToArray()),
            ["alerts"] = new JsonArray(Alerts.ActiveAlerts().Select(a => (JsonNode)a).ToArray()),
        };
    }

    public void PublishAppState(bool force = false, ClientSession? only = null)
    {
        var st = AppStateJson();
        var js = st.ToJsonString();
        if (only != null) { only.Send(MessageTypes.AppState, st); return; }
        if (!force && js == _lastAppStateJson) return;
        _lastAppStateJson = js;
        Server.Broadcast(MessageTypes.AppState, st);
        Emit("app.state", (JsonObject)st.DeepClone());
    }

    // ───────────────────────── telemetry ─────────────────────────

    public JsonObject TelemetryCatalogJson() => new()
    {
        ["sensors"] = new JsonArray(Sensors.Catalog.Select(c => (JsonNode)new JsonObject
        {
            ["id"] = c.SensorId, ["provider"] = c.Provider, ["group"] = c.Group, ["name"] = c.Name, ["kind"] = c.Kind, ["unit"] = c.Unit,
            ["status"] = c.Status.ToString(), ["reason"] = c.StatusReason, ["intervalMs"] = c.RecommendedIntervalMs, ["requiresPrivilege"] = c.RequiresPrivilege, ["note"] = c.AccuracyNote
        }).ToArray())
    };

    public JsonObject TelemetrySnapshotJson(IEnumerable<string> ids, int historySamples)
    {
        var arr = new JsonArray();
        foreach (var id in ids)
        {
            var hist = Sensors.History(id, Math.Clamp(historySamples, 0, SensorHub.RingSeconds));
            var latest = Sensors.Latest(id);
            arr.Add(new JsonObject
            {
                ["id"] = id, ["status"] = (latest?.Status ?? (Sensors.Info(id) is null ? SensorStatus.UNSUPPORTED : SensorStatus.UNAVAILABLE)).ToString(),
                ["v"] = latest?.Value, ["text"] = latest?.Text, ["ts"] = latest?.Ts,
                ["history"] = new JsonArray(hist.Select(h => (JsonNode)new JsonArray(h.Ts, h.Status == SensorStatus.OK ? h.Value : null)).ToArray())
            });
        }
        return new JsonObject { ["sensors"] = arr, ["serverTime"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
    }

    private void OnSamples(IReadOnlyList<SensorSample> samples)
    {
        TelemetryStore.OnSamples(samples);
        Rules.OnSamples(samples);
        Alerts.Evaluate(_active.Alerts, samples);
        foreach (var s in Server.Sessions)
        {
            if (!s.Authenticated) continue;
            JsonArray? arr = null;
            lock (s.Subscriptions)
                foreach (var x in samples)
                    if (s.Subscriptions.Contains(x.SensorId))
                        (arr ??= []).Add(new JsonObject { ["id"] = x.SensorId, ["v"] = x.Value, ["s"] = x.Status == SensorStatus.OK ? null : x.Status.ToString(), ["t"] = x.Text, ["ts"] = x.Ts });
            if (arr != null) s.Send(MessageTypes.TelemetryDelta, new JsonObject { ["samples"] = arr }, lowPriority: true);
        }
        Emit("telemetry", new JsonObject { ["count"] = samples.Count });
    }

    private void OnAlert(AlertEvent a)
    {
        Audit.Add("alert", "ALERT_" + a.State, a.State == "ACTIVE" ? "warn" : "info", $"{a.SensorId}={a.Value:F1} {a.Message}");
        Server.Broadcast(MessageTypes.Alert, new JsonObject { ["alertId"] = a.AlertId, ["state"] = a.State, ["sensorId"] = a.SensorId, ["value"] = a.Value, ["message"] = a.Message, ["level"] = "warning" });
        if (a.State == "ACTIVE" && a.SwitchPageId != null && !ManualPinned) SelectPage(a.SwitchPageId, "alert", null);
        Emit("alert", Json.ToObject(a));
        PublishAppState(force: true);
    }

    private bool _spectrumOn;
    private DateTime _lastSpectrumSent;
    private bool _spectrumSilentSent;
    private void UpdateSpectrum()
    {
        bool want = Settings.Get("visualizer.enabled", false) && Server.Sessions.Any(s => s.SpectrumSubscribed) && Platform.Spectrum != null;
        if (want == _spectrumOn) return;
        _spectrumOn = want;
        if (want)
            Platform.Spectrum!.Start(32, bands =>
            {
                if (bands is null)
                {
                    if (_spectrumSilentSent) return;
                    _spectrumSilentSent = true;
                    foreach (var s in Server.Sessions.Where(x => x.SpectrumSubscribed)) s.Send(MessageTypes.MediaSpectrum, new JsonObject { ["silent"] = true }, lowPriority: true);
                    return;
                }
                if (DateTime.UtcNow - _lastSpectrumSent < TimeSpan.FromMilliseconds(45)) return;
                _lastSpectrumSent = DateTime.UtcNow; _spectrumSilentSent = false;
                var arr = new JsonArray(bands.Select(v => (JsonNode)Math.Round(v, 3)).ToArray());
                foreach (var s in Server.Sessions.Where(x => x.SpectrumSubscribed)) s.Send(MessageTypes.MediaSpectrum, new JsonObject { ["bands"] = arr.DeepClone() }, lowPriority: true);
            });
        else Platform.Spectrum?.Stop();
    }

    public void SetVisualizerConsent(bool enabled) { Settings.Set("visualizer.enabled", enabled); _spectrumOn = !enabled && _spectrumOn; UpdateSpectrum(); }

    internal int ReconnectCount => _reconnects;
}
