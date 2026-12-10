using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;
using TrayDeck.Core.Model;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;

namespace TrayDeck.Core.Actions;

public static class OutcomeStatus
{
    public const string Success = "SUCCESS", Failed = "FAILED", Cancelled = "CANCELLED", Timeout = "TIMEOUT", UnknownOutcome = "UNKNOWN_OUTCOME", Partial = "PARTIAL";
}

public sealed record ActionOutcome(string Status, string? Code = null, string? Message = null, JsonObject? Data = null)
{
    public bool Ok => Status == OutcomeStatus.Success;
    public static ActionOutcome Success(string? msg = null, JsonObject? data = null) => new(OutcomeStatus.Success, null, msg, data);
    public static ActionOutcome Fail(string code, string? msg = null) => new(OutcomeStatus.Failed, code, msg ?? ErrorCodes.Get(code).MessageKo);
    public static ActionOutcome From(OpResult r, string? okMsg = null) => r.Ok ? Success(okMsg) : Fail(r.Code ?? ErrorCodes.ActionFailed, r.Message);
    public JsonObject ToJson() => new() { ["status"] = Status, ["code"] = Code, ["message"] = Message, ["data"] = Data?.DeepClone() };
}

public sealed class ActionContext
{
    public required Profile Profile { get; init; }
    public string? DeviceId { get; init; }
    public string CorrelationId { get; init; } = Guid.NewGuid().ToString("N")[..12];
    public bool Confirmed { get; init; }
    public bool FromAutomation { get; init; }
    public CancellationToken Cancel { get; init; }
    public Action<JsonObject>? Progress { get; init; }
    public int Depth { get; init; }
}

public interface IDeckHostServices
{
    void SelectPage(string pageId, string source, string? deviceId);
    ActionOutcome SwitchProfile(string profileId);
    Task<ActionOutcome> RunMacroAsync(string macroId, ActionContext ctx);
    ActionOutcome CancelMacro(string? macroId);
    bool ToggleAutomationPause();
    void ShowAmbient(string? deviceId);
    void NotifyScriptExited(string actionId, int? exitCode, string status);
    string ScreenshotFolder { get; }
    ObsConfig Obs { get; }
}

public sealed record ObsConfig(string Host, int Port, string? Password, bool Enabled);

/// <summary>Executes stored ActionDefs on the real OS through IPlatform. Never fabricates success.</summary>
public sealed class ActionDispatcher(IPlatform platform, IDeckHostServices host, Diagnostics.Logger log)
{
    private static readonly HashSet<string> AllowedUriSchemes = ["http", "https", "ms-settings", "spotify", "steam", "discord", "obsidian", "vscode", "mailto", "zoommtg", "msteams"];

    public async Task<ActionOutcome> ExecuteAsync(ActionDef a, ActionContext ctx)
    {
        var info = ActionCatalog.Get(a.Type);
        if (info is null) return ActionOutcome.Fail(ErrorCodes.CapabilityUnsupported, "알 수 없는 액션 " + a.Type);
        if (!a.Enabled) return ActionOutcome.Fail(ErrorCodes.ActionDisabled);
        if ((a.Confirm || a.RiskClass == RiskClass.High) && !ctx.Confirmed) return ActionOutcome.Fail(ErrorCodes.ConfirmationRequired);
        if (info.NeedsUnlockedSession && platform.Session.IsLocked) return ActionOutcome.Fail(ErrorCodes.SessionLocked);
        if (ctx.Depth > 8) return ActionOutcome.Fail(ErrorCodes.InvalidMessage, "중첩 깊이 초과");
        var sw = Stopwatch.StartNew();
        ActionOutcome result;
        try { result = await Run(a, ctx); }
        catch (OperationCanceledException) { result = new ActionOutcome(OutcomeStatus.Cancelled, ErrorCodes.UserCancelled, "취소됨"); }
        catch (Exception ex) { result = ActionOutcome.Fail(ErrorCodes.ActionFailed, ex.Message); }
        log.Info("action", "ACTION_" + result.Status, $"type={a.Type} id={a.ActionId} code={result.Code}", ctx.CorrelationId, sw.Elapsed.TotalMilliseconds);
        return result;
    }

    private static string S(ActionDef a, string k) => a.Args[k]?.GetValue<object>()?.ToString() ?? "";
    private static double? D(ActionDef a, string k) => a.Args[k].AsDouble() is { } d && double.IsFinite(d) ? d : null;
    private static bool B(ActionDef a, string k) => a.Args[k] is JsonValue v && v.TryGetValue<bool>(out var b) && b;
    private static List<string> L(ActionDef a, string k) => a.Args[k] is JsonArray arr ? arr.Select(x => x?.ToString() ?? "").Where(x => x.Length > 0).ToList() : [];
    private static bool? Mode(ActionDef a) => S(a, "mode") switch { "on" => true, "off" => false, _ => null };

    private async Task<ActionOutcome> Run(ActionDef a, ActionContext ctx)
    {
        switch (a.Type)
        {
            case "app.launch":
            {
                var path = S(a, "path");
                if (S(a, "aumid") is { Length: > 0 } aumid) return ActionOutcome.From(platform.Shell.OpenUri("shell:AppsFolder\\" + aumid), "앱 실행 요청됨");
                if (path.Length == 0) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "실행 경로가 설정되지 않았습니다");
                var r = platform.Shell.Launch(new LaunchSpec(path, L(a, "args"), NullIfEmpty(S(a, "workingDir")), B(a, "shell")), out var pid);
                if (!r.Ok && S(a, "fallback") is { Length: > 0 } fb) r = platform.Shell.Launch(new LaunchSpec(fb, L(a, "args"), null, false), out pid);
                return r.Ok ? ActionOutcome.Success("프로세스 시작됨", new JsonObject { ["pid"] = pid }) : ActionOutcome.From(r);
            }
            case "app.focus": return ActionOutcome.From(platform.Shell.Focus(NullIfEmpty(S(a, "processName")), NullIfEmpty(S(a, "windowTitle"))));
            case "app.close": return ActionOutcome.From(platform.Shell.CloseGracefully(S(a, "processName")), "종료 요청 전송됨");
            case "process.terminate":
            {
                var name = S(a, "processName");
                if (IsProtectedProcess(name)) return ActionOutcome.Fail(ErrorCodes.PermissionRequired, "OS 핵심 프로세스는 종료할 수 없습니다");
                return ActionOutcome.From(platform.Shell.Terminate(name));
            }
            case "url.open":
            {
                var url = S(a, "url");
                if (!IsAllowedUri(url)) return ActionOutcome.Fail(ErrorCodes.PermissionRequired, "허용되지 않은 URL 형식입니다");
                var r = platform.Shell.OpenUri(url);
                if (!r.Ok && S(a, "fallbackUrl") is { Length: > 0 } fb && IsAllowedUri(fb)) r = platform.Shell.OpenUri(fb);
                return ActionOutcome.From(r, "URL 열기 요청됨 (재생 시작 여부는 대상 페이지가 결정)");
            }
            case "file.open":
            case "folder.open":
            {
                var p = S(a, "path");
                if (p.Length == 0) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "경로가 설정되지 않았습니다");
                bool exists = a.Type == "file.open" ? File.Exists(p) : Directory.Exists(p);
                if (!exists) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "경로가 존재하지 않습니다: " + Path.GetFileName(p));
                return ActionOutcome.From(platform.Shell.OpenPath(p));
            }
            case "keyboard.hotkey":
            case "discord.mute":
            case "discord.deafen":
            {
                var keys = L(a, "keys");
                if (keys.Count == 0) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "단축키가 설정되지 않았습니다");
                return ActionOutcome.From(platform.Input.Hotkey(keys));
            }
            case "keyboard.text":
            {
                var t = S(a, "text");
                if (t.Length > 4000) return ActionOutcome.Fail(ErrorCodes.PayloadTooLarge);
                return ActionOutcome.From(platform.Input.Text(t));
            }
            case "mouse.move": return ActionOutcome.From(platform.Input.MouseMove((int)(D(a, "dx") ?? 0), (int)(D(a, "dy") ?? 0)));
            case "mouse.click": return ActionOutcome.From(platform.Input.MouseClick(S(a, "button") is { Length: > 0 } b ? b : "left", B(a, "double")));
            case "mouse.scroll": return ActionOutcome.From(platform.Input.Scroll((int)(D(a, "delta") ?? 120), B(a, "horizontal")));
            case "system.screenshot":
            {
                var folder = S(a, "folder") is { Length: > 0 } f ? f : host.ScreenshotFolder;
                var r = platform.Display.Screenshot(folder, out var path);
                return r.Ok ? ActionOutcome.Success("저장됨: " + Path.GetFileName(path), new JsonObject { ["file"] = Path.GetFileName(path) }) : ActionOutcome.From(r);
            }
            case "audio.master.set": return VolumeResult(platform.Audio.SetMaster(Math.Clamp((D(a, "value") ?? 0) / 100.0, 0, 1)));
            case "audio.master.step":
            {
                var cur = platform.Audio.GetMaster();
                if (cur is null) return ActionOutcome.Fail(ErrorCodes.CapabilityUnsupported, "기본 출력 장치가 없습니다");
                return VolumeResult(platform.Audio.SetMaster(Math.Clamp(cur.Value.volume + (D(a, "delta") ?? 5) / 100.0, 0, 1)));
            }
            case "audio.master.mute": return VolumeResult(platform.Audio.SetMasterMute(Mode(a)));
            case "audio.mic.mute":
            {
                var r = platform.Audio.SetMicMute(Mode(a));
                var m = platform.Audio.GetMic();
                return r.Ok ? ActionOutcome.Success(m?.muted == true ? "마이크 음소거" : "마이크 켜짐", new JsonObject { ["muted"] = m?.muted }) : ActionOutcome.From(r);
            }
            case "audio.app.set": return ActionOutcome.From(platform.Audio.SetAppVolume(S(a, "process"), Math.Clamp((D(a, "value") ?? 0) / 100.0, 0, 1)));
            case "audio.app.mute": return ActionOutcome.From(platform.Audio.SetAppMute(S(a, "process"), Mode(a)));
            case "audio.device.select": return ActionOutcome.From(platform.Audio.OpenDeviceSettings(), "Windows 소리 설정을 열었습니다");
            case "media.toggle": return ActionOutcome.From(await platform.Media.CommandAsync("toggle"));
            case "media.play": return ActionOutcome.From(await platform.Media.CommandAsync("play"));
            case "media.pause": return ActionOutcome.From(await platform.Media.CommandAsync("pause"));
            case "media.stop": return ActionOutcome.From(await platform.Media.CommandAsync("stop"));
            case "media.next": return ActionOutcome.From(await platform.Media.CommandAsync("next"));
            case "media.previous": return ActionOutcome.From(await platform.Media.CommandAsync("previous"));
            case "media.seek":
                return D(a, "positionSec") is { } pos ? ActionOutcome.From(await platform.Media.CommandAsync("seekTo", pos))
                    : ActionOutcome.From(await platform.Media.CommandAsync("seekBy", D(a, "offsetSec") ?? 10));
            case "media.rate": return ActionOutcome.From(await platform.Media.CommandAsync("rate", D(a, "rate") ?? 1.0));
            case "media.open": return OpenMedia(a, [S(a, "path") is { Length: > 0 } p0 ? p0 : S(a, "url")]);
            case "media.playlist": return OpenMedia(a, L(a, "items"));
            case "obs.scene":
            {
                var scene = S(a, "scene");
                if (scene.Length == 0) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "OBS 장면 이름이 설정되지 않았습니다");
                return await Obs("SetCurrentProgramScene", new JsonObject { ["sceneName"] = scene });
            }
            case "obs.record": return await Obs(S(a, "mode") switch { "start" => "StartRecord", "stop" => "StopRecord", _ => "ToggleRecord" }, null);
            case "obs.stream": return await Obs(S(a, "mode") switch { "start" => "StartStream", "stop" => "StopStream", _ => "ToggleStream" }, null);
            case "script.run": return await RunScript(a, ctx);
            case "macro.run":
            {
                var id = S(a, "macroId");
                return await host.RunMacroAsync(id, ctx);
            }
            case "macro.cancel": return host.CancelMacro(NullIfEmpty(S(a, "macroId")));
            case "automation.pause":
            {
                var paused = host.ToggleAutomationPause();
                return ActionOutcome.Success(paused ? "자동화 일시정지" : "자동화 재개", new JsonObject { ["paused"] = paused });
            }
            case "deck.page":
                host.SelectPage(S(a, "pageId"), ctx.FromAutomation ? "automation" : "action", ctx.DeviceId);
                return ActionOutcome.Success();
            case "deck.profile": return host.SwitchProfile(S(a, "profileId"));
            case "deck.ambient": host.ShowAmbient(ctx.DeviceId); return ActionOutcome.Success();
            case "display.brightness":
            {
                var mon = S(a, "monitor") is { Length: > 0 } m ? m : "all";
                return ActionOutcome.From(platform.Display.SetBrightness(mon, D(a, "value") is { } v ? (int)v : null, D(a, "delta") is { } d ? (int)d : null));
            }
            case "display.off": return ActionOutcome.From(platform.Display.MonitorsOff(), "모니터 끄기 신호 전송됨");
            case "pc.lock": return ActionOutcome.From(platform.Power.Lock(), "잠금 요청됨");
            case "pc.sleep":
                if (!platform.Power.CanSleep) return ActionOutcome.Fail(ErrorCodes.CapabilityUnsupported, "이 PC는 절전(S3/S0ix)을 지원하지 않습니다");
                return ActionOutcome.From(platform.Power.Sleep(false), "절전 요청됨 (실제 진입은 연결 해제로 확인)");
            case "pc.hibernate":
                if (!platform.Power.CanHibernate) return ActionOutcome.Fail(ErrorCodes.CapabilityUnsupported, "최대 절전이 비활성화되어 있습니다 (powercfg /hibernate on)");
                return ActionOutcome.From(platform.Power.Sleep(true), "최대 절전 요청됨");
            case "pc.shutdown":
            case "pc.restart":
            {
                int cd = Math.Clamp((int)(D(a, "countdownSec") ?? Math.Max(a.CountdownSec, 10)), 0, 3600);
                var r = platform.Power.Shutdown(a.Type == "pc.restart", cd);
                return r.Ok ? ActionOutcome.Success($"{cd}초 후 {(a.Type == "pc.restart" ? "재부팅" : "종료")} 예약됨 — '종료 취소'로 취소 가능", new JsonObject { ["countdownSec"] = cd })
                            : ActionOutcome.From(r);
            }
            case "pc.abort": return ActionOutcome.From(platform.Power.Abort(), "예약된 종료를 취소했습니다");
            case "pc.schedule":
            {
                int seconds;
                if (D(a, "inMinutes") is { } mins) seconds = (int)(mins * 60);
                else if (TimeOnly.TryParse(S(a, "at"), out var at))
                {
                    var now = DateTime.Now; var target = now.Date + at.ToTimeSpan();
                    if (target <= now) target = target.AddDays(1);
                    seconds = (int)(target - now).TotalSeconds;
                }
                else return ActionOutcome.Fail(ErrorCodes.InvalidMessage, "예약 시각(at) 또는 분(inMinutes)이 필요합니다");
                if (seconds > 315_360_000 || seconds < 0) return ActionOutcome.Fail(ErrorCodes.InvalidMessage, "범위 초과");
                var r = platform.Power.Shutdown(S(a, "kind") == "restart", seconds);
                return r.Ok ? ActionOutcome.Success($"Windows 종료 예약 등록됨 ({DateTime.Now.AddSeconds(seconds):MM-dd HH:mm}), 취소: '종료 취소'", new JsonObject { ["inSeconds"] = seconds }) : ActionOutcome.From(r);
            }
            case "pc.wake":
                return ActionOutcome.Fail(ErrorCodes.CapabilityUnsupported, "PC 켜기는 태블릿에서 직접 전송합니다");
            default:
                return ActionOutcome.Fail(ErrorCodes.CapabilityUnsupported, a.Type);
        }
    }

    private ActionOutcome VolumeResult(OpResult r)
    {
        if (!r.Ok) return ActionOutcome.From(r);
        var m = platform.Audio.GetMaster();
        return ActionOutcome.Success(m is null ? null : $"볼륨 {Math.Round(m.Value.volume * 100)}%{(m.Value.muted ? " (음소거)" : "")}",
            m is null ? null : new JsonObject { ["volume"] = Math.Round(m.Value.volume * 100), ["muted"] = m.Value.muted });
    }

    public static bool IsAllowedUri(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u)) return url.EndsWith(':') && AllowedUriSchemes.Contains(url.TrimEnd(':'));
        return AllowedUriSchemes.Contains(u.Scheme.ToLowerInvariant());
    }

    private static readonly HashSet<string> Protected = new(StringComparer.OrdinalIgnoreCase)
    { "csrss", "wininit", "winlogon", "lsass", "services", "smss", "system", "svchost", "dwm", "explorer", "registry", "fontdrvhost", "TrayControlDeck.Engine", "MsMpEng" };
    public static bool IsProtectedProcess(string name) => Protected.Contains(Path.GetFileNameWithoutExtension(name));

    public static string? FindVlc()
    {
        foreach (var env in new[] { "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432" })
        {
            var root = Environment.GetEnvironmentVariable(env);
            if (root is null) continue;
            var p = Path.Combine(root, "VideoLAN", "VLC", "vlc.exe");
            if (File.Exists(p)) return p;
        }
        return null;
    }

    private ActionOutcome OpenMedia(ActionDef a, List<string> items)
    {
        items = items.Where(i => i.Length > 0).ToList();
        if (items.Count == 0) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "재생할 파일/URL이 없습니다");
        foreach (var it in items)
        {
            bool isUrl = Uri.TryCreate(it, UriKind.Absolute, out var u) && u.Scheme is "http" or "https";
            if (!isUrl && !File.Exists(it)) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "파일 없음: " + Path.GetFileName(it));
            if (isUrl && !IsAllowedUri(it)) return ActionOutcome.Fail(ErrorCodes.PermissionRequired);
        }
        var player = S(a, "player");
        bool wantsAdvanced = B(a, "fullscreen") || D(a, "rate") is not null || S(a, "monitor").Length > 0 || items.Count > 1;
        if (player == "vlc" || (wantsAdvanced && player != "default"))
        {
            var vlc = FindVlc();
            if (vlc is null)
                return player == "vlc" ? ActionOutcome.Fail(ErrorCodes.InstallPrerequisiteMissing, "VLC가 설치되어 있지 않습니다 (전체화면/속도/모니터 지정은 VLC 필요)")
                                       : OpenDefault(items);
            var args = new List<string>();
            if (B(a, "fullscreen")) args.Add("--fullscreen");
            if (D(a, "rate") is { } rate) args.Add("--rate=" + rate.ToString(System.Globalization.CultureInfo.InvariantCulture));
            if (int.TryParse(S(a, "monitor"), out var mon)) args.Add("--qt-fullscreen-screennumber=" + mon);
            if (S(a, "subtitle") is { Length: > 0 } sub && File.Exists(sub)) args.Add("--sub-file=" + sub);
            args.AddRange(items);
            var r = platform.Shell.Launch(new LaunchSpec(vlc, args, null, false), out var pid);
            return r.Ok ? ActionOutcome.Success("VLC에서 열었습니다", new JsonObject { ["pid"] = pid, ["player"] = "vlc" }) : ActionOutcome.From(r);
        }
        return OpenDefault(items);
    }

    private ActionOutcome OpenDefault(List<string> items)
    {
        foreach (var it in items)
        {
            var r = Uri.TryCreate(it, UriKind.Absolute, out var u) && u.Scheme is "http" or "https" ? platform.Shell.OpenUri(it) : platform.Shell.OpenPath(it);
            if (!r.Ok) return ActionOutcome.From(r);
        }
        return ActionOutcome.Success("기본 플레이어/브라우저로 열기 요청됨 (재생 여부는 해당 프로그램이 결정)");
    }

    private async Task<ActionOutcome> Obs(string request, JsonObject? data)
    {
        var cfg = host.Obs;
        if (!cfg.Enabled) return ActionOutcome.Fail(ErrorCodes.CapabilityUnsupported, "OBS 연동이 설정되지 않았습니다 (Studio > 설정 > OBS WebSocket)");
        try
        {
            var r = await ObsClient.RequestAsync(cfg, request, data, TimeSpan.FromSeconds(5));
            return r.ok ? ActionOutcome.Success("OBS: " + request, r.data) : ActionOutcome.Fail(ErrorCodes.ActionFailed, "OBS 거부: " + r.comment);
        }
        catch (Exception ex) { return ActionOutcome.Fail(ErrorCodes.NetworkUnreachable, "OBS WebSocket 연결 실패: " + ex.Message); }
    }

    private async Task<ActionOutcome> RunScript(ActionDef a, ActionContext ctx)
    {
        var exe = S(a, "exe");
        if (exe.Length == 0) return ActionOutcome.Fail(ErrorCodes.ActionDisabled, "스크립트가 설정되지 않았습니다 (Studio에서 실행 파일과 인수를 지정)");
        int timeout = Math.Clamp((int)(D(a, "timeoutSec") ?? 300), 1, 24 * 3600);
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        foreach (var arg in L(a, "argv")) psi.ArgumentList.Add(arg); // structured argv — no shell parsing
        if (S(a, "workingDir") is { Length: > 0 } wd)
        {
            if (!Directory.Exists(wd)) return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "작업 폴더가 없습니다");
            psi.WorkingDirectory = wd;
        }
        var output = new BoundedLog(32 * 1024);
        Process proc;
        try { proc = Process.Start(psi) ?? throw new InvalidOperationException("start failed"); }
        catch (Exception ex) { return ActionOutcome.Fail(ErrorCodes.TargetNotFound, "실행 실패: " + ex.Message); }
        proc.OutputDataReceived += (_, e) => { if (e.Data != null) output.Add(e.Data); };
        proc.ErrorDataReceived += (_, e) => { if (e.Data != null) output.Add("[err] " + e.Data); };
        proc.BeginOutputReadLine(); proc.BeginErrorReadLine();
        ctx.Progress?.Invoke(new JsonObject { ["state"] = "RUNNING", ["pid"] = proc.Id, ["indeterminate"] = true });
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ctx.Cancel);
        cts.CancelAfter(TimeSpan.FromSeconds(timeout));
        try
        {
            await proc.WaitForExitAsync(cts.Token);
        }
        catch (OperationCanceledException)
        {
            try { proc.Kill(entireProcessTree: true); } catch { }
            var st = ctx.Cancel.IsCancellationRequested ? OutcomeStatus.Cancelled : OutcomeStatus.Timeout;
            host.NotifyScriptExited(a.ActionId, null, st);
            return new ActionOutcome(st, st == OutcomeStatus.Timeout ? ErrorCodes.ActionTimeout : ErrorCodes.UserCancelled, "프로세스를 종료했습니다", new JsonObject { ["log"] = Diagnostics.Logger.Redact(output.Text()) });
        }
        int code = proc.ExitCode;
        host.NotifyScriptExited(a.ActionId, code, code == 0 ? OutcomeStatus.Success : OutcomeStatus.Failed);
        var data = new JsonObject { ["exitCode"] = code, ["log"] = Diagnostics.Logger.Redact(output.Text()) };
        return code == 0 ? ActionOutcome.Success("종료 코드 0", data) : new ActionOutcome(OutcomeStatus.Failed, ErrorCodes.ActionFailed, $"종료 코드 {code}", data);
    }

    private static string? NullIfEmpty(string s) => s.Length == 0 ? null : s;
}

public sealed class BoundedLog(int maxChars)
{
    private readonly LinkedList<string> _lines = new();
    private int _chars;
    public void Add(string line)
    {
        lock (_lines)
        {
            _lines.AddLast(line); _chars += line.Length + 1;
            while (_chars > maxChars && _lines.First != null) { _chars -= _lines.First.Value.Length + 1; _lines.RemoveFirst(); }
        }
    }
    public string Text() { lock (_lines) return string.Join('\n', _lines); }
}

/// <summary>Minimal OBS WebSocket v5 client (SHA-256 challenge auth). Connection per request; localhost by default.</summary>
public static class ObsClient
{
    public static async Task<(bool ok, string? comment, JsonObject? data)> RequestAsync(ObsConfig cfg, string requestType, JsonObject? requestData, TimeSpan timeout)
    {
        using var cts = new CancellationTokenSource(timeout);
        using var ws = new System.Net.WebSockets.ClientWebSocket();
        await ws.ConnectAsync(new Uri($"ws://{cfg.Host}:{cfg.Port}"), cts.Token);
        var hello = await Recv(ws, cts.Token);
        var identify = new JsonObject { ["op"] = 1, ["d"] = new JsonObject { ["rpcVersion"] = 1 } };
        if (hello["d"]?["authentication"] is JsonObject auth)
        {
            if (string.IsNullOrEmpty(cfg.Password)) return (false, "OBS 비밀번호가 필요합니다", null);
            var secret = Convert.ToBase64String(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(cfg.Password + auth["salt"])));
            var authStr = Convert.ToBase64String(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(secret + auth["challenge"])));
            ((JsonObject)identify["d"]!)["authentication"] = authStr;
        }
        await Send(ws, identify, cts.Token);
        var ident = await Recv(ws, cts.Token);
        if (ident["op"]?.GetValue<int>() != 2) return (false, "인증 실패", null);
        var reqId = Guid.NewGuid().ToString("N");
        await Send(ws, new JsonObject { ["op"] = 6, ["d"] = new JsonObject { ["requestType"] = requestType, ["requestId"] = reqId, ["requestData"] = requestData } }, cts.Token);
        while (true)
        {
            var m = await Recv(ws, cts.Token);
            if (m["op"]?.GetValue<int>() == 7 && m["d"]?["requestId"]?.ToString() == reqId)
            {
                var st = m["d"]!["requestStatus"]!;
                return (st["result"]?.GetValue<bool>() == true, st["comment"]?.ToString(), m["d"]!["responseData"] as JsonObject);
            }
        }
    }

    private static async Task Send(System.Net.WebSockets.ClientWebSocket ws, JsonObject o, CancellationToken ct) =>
        await ws.SendAsync(Encoding.UTF8.GetBytes(o.ToJsonString()), System.Net.WebSockets.WebSocketMessageType.Text, true, ct);

    private static async Task<JsonObject> Recv(System.Net.WebSockets.ClientWebSocket ws, CancellationToken ct)
    {
        var buf = new byte[64 * 1024]; using var ms = new MemoryStream();
        while (true)
        {
            var r = await ws.ReceiveAsync(buf, ct);
            if (r.MessageType == System.Net.WebSockets.WebSocketMessageType.Close) throw new IOException("closed");
            ms.Write(buf, 0, r.Count);
            if (r.EndOfMessage) break;
            if (ms.Length > 1 << 20) throw new IOException("too large");
        }
        return JsonNode.Parse(ms.ToArray()) as JsonObject ?? throw new IOException("bad json");
    }
}
