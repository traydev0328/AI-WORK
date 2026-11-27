using System.Text.Json.Nodes;

namespace TrayDeck.Core.Model;

public sealed record ActionTypeInfo(string Type, string Category, string NameKo, string Risk, bool Idempotent,
    bool TabletLocal = false, bool NeedsUnlockedSession = false, string ArgsHint = "");

/// <summary>Spec §07.1 action catalog. Every entry here has a real handler (see ActionDispatcher / tablet).</summary>
public static class ActionCatalog
{
    public static readonly ActionTypeInfo[] All =
    [
        new("app.launch", "앱", "프로그램 실행", RiskClass.Low, false, ArgsHint: "path, args[], workingDir | aumid"),
        new("app.focus", "앱", "창 활성화", RiskClass.Low, true, ArgsHint: "processName | windowTitle"),
        new("app.close", "앱", "정상 종료 요청", RiskClass.Medium, false, ArgsHint: "processName"),
        new("process.terminate", "앱", "프로세스 강제 종료", RiskClass.High, false, ArgsHint: "processName"),
        new("url.open", "앱", "URL 열기", RiskClass.Low, false, ArgsHint: "url"),
        new("file.open", "파일", "파일 열기", RiskClass.Low, false, ArgsHint: "path"),
        new("folder.open", "파일", "폴더 열기", RiskClass.Low, false, ArgsHint: "path"),
        new("keyboard.hotkey", "입력", "단축키", RiskClass.Low, false, NeedsUnlockedSession: true, ArgsHint: "keys[] 예: CTRL,SHIFT,ESC"),
        new("keyboard.text", "입력", "텍스트 입력", RiskClass.Low, false, NeedsUnlockedSession: true, ArgsHint: "text"),
        new("mouse.move", "입력", "마우스 이동", RiskClass.Low, false, NeedsUnlockedSession: true, ArgsHint: "dx, dy"),
        new("mouse.click", "입력", "마우스 클릭", RiskClass.Low, false, NeedsUnlockedSession: true, ArgsHint: "button(left|right|middle), double"),
        new("mouse.scroll", "입력", "마우스 휠", RiskClass.Low, false, NeedsUnlockedSession: true, ArgsHint: "delta, horizontal"),
        new("system.screenshot", "시스템", "화면 캡처 저장", RiskClass.Low, false, ArgsHint: "folder"),
        new("audio.master.set", "오디오", "마스터 볼륨 설정", RiskClass.Low, true, ArgsHint: "value(0~100)"),
        new("audio.master.step", "오디오", "마스터 볼륨 증감", RiskClass.Low, false, ArgsHint: "delta"),
        new("audio.master.mute", "오디오", "마스터 음소거", RiskClass.Low, false, ArgsHint: "mode(toggle|on|off)"),
        new("audio.mic.mute", "오디오", "마이크 음소거", RiskClass.Low, false, ArgsHint: "mode(toggle|on|off)"),
        new("audio.app.set", "오디오", "앱별 볼륨 설정", RiskClass.Low, true, ArgsHint: "process, value"),
        new("audio.app.mute", "오디오", "앱별 음소거", RiskClass.Low, false, ArgsHint: "process, mode"),
        new("audio.device.select", "오디오", "출력 장치 설정 열기", RiskClass.Low, true),
        new("media.toggle", "미디어", "재생/일시정지", RiskClass.Low, false),
        new("media.play", "미디어", "재생", RiskClass.Low, true),
        new("media.pause", "미디어", "일시정지", RiskClass.Low, true),
        new("media.stop", "미디어", "정지", RiskClass.Low, true),
        new("media.next", "미디어", "다음 트랙", RiskClass.Low, false),
        new("media.previous", "미디어", "이전 트랙", RiskClass.Low, false),
        new("media.seek", "미디어", "위치 이동", RiskClass.Low, false, ArgsHint: "offsetSec | positionSec"),
        new("media.rate", "미디어", "재생 속도", RiskClass.Low, true, ArgsHint: "rate"),
        new("media.open", "미디어", "영상/음악 열기 (PC)", RiskClass.Low, false, ArgsHint: "path | url, player(default|vlc), fullscreen, rate, monitor"),
        new("media.playlist", "미디어", "재생목록 열기 (PC)", RiskClass.Low, false, ArgsHint: "items[], player"),
        new("obs.scene", "방송", "OBS 장면 전환", RiskClass.Low, true, ArgsHint: "scene"),
        new("obs.record", "방송", "OBS 녹화 토글", RiskClass.Medium, false, ArgsHint: "mode(toggle|start|stop)"),
        new("obs.stream", "방송", "OBS 방송 토글", RiskClass.High, false, ArgsHint: "mode(toggle|start|stop)"),
        new("discord.mute", "방송", "Discord 마이크(단축키)", RiskClass.Low, false, NeedsUnlockedSession: false, ArgsHint: "keys[] (Discord에 등록한 전역 단축키)"),
        new("discord.deafen", "방송", "Discord 헤드셋(단축키)", RiskClass.Low, false, ArgsHint: "keys[]"),
        new("script.run", "자동화", "승인된 스크립트 실행", RiskClass.High, false, ArgsHint: "exe, argv[], workingDir, timeoutSec"),
        new("macro.run", "자동화", "매크로 실행", RiskClass.Medium, false, ArgsHint: "macroId"),
        new("macro.cancel", "자동화", "매크로 취소", RiskClass.Low, true, ArgsHint: "macroId"),
        new("automation.pause", "자동화", "자동화 일시정지 토글", RiskClass.Low, false),
        new("deck.page", "조작대", "페이지 이동", RiskClass.Low, true, TabletLocal: true, ArgsHint: "pageId | next | prev | home"),
        new("deck.profile", "조작대", "프로필 전환", RiskClass.Low, true, ArgsHint: "profileId"),
        new("deck.ambient", "조작대", "대기 화면 시작", RiskClass.Low, true, TabletLocal: true),
        new("display.brightness", "모니터", "모니터 밝기", RiskClass.Low, true, ArgsHint: "monitor(all|index), value | delta"),
        new("display.off", "모니터", "모니터 끄기", RiskClass.Medium, true),
        new("pc.lock", "전원", "PC 잠금", RiskClass.Medium, true),
        new("pc.sleep", "전원", "절전", RiskClass.High, false),
        new("pc.hibernate", "전원", "최대 절전", RiskClass.High, false),
        new("pc.shutdown", "전원", "종료", RiskClass.High, false, ArgsHint: "countdownSec"),
        new("pc.restart", "전원", "재부팅", RiskClass.High, false, ArgsHint: "countdownSec"),
        new("pc.abort", "전원", "예약 종료 취소", RiskClass.Low, true),
        new("pc.schedule", "전원", "예약 종료/재부팅", RiskClass.High, false, ArgsHint: "kind(shutdown|restart), at(HH:mm) | inMinutes"),
        new("pc.wake", "전원", "PC 켜기 (Wake-on-LAN)", RiskClass.Medium, false, TabletLocal: true),
    ];

    public static readonly Dictionary<string, ActionTypeInfo> ByType = All.ToDictionary(a => a.Type);
    public static ActionTypeInfo? Get(string type) => ByType.GetValueOrDefault(type);
}

public static class BuiltinThemes
{
    public static ThemeDef Classic() => new()
    {
        ThemeId = "classic", Name = "CLASSIC DARK",
        Tokens = new() { Background = "#11151F", Surface = "#1A2030", SurfaceAlt = "#232B3E", Text = "#F2F5FA", TextDim = "#98A3B8", Accent = "#4F7EFF", Radius = 18, Shadow = 2 },
        Motion = new() { PageTransition = "slide", DurationMs = 220, PressScale = 0.96 }
    };
    public static ThemeDef White() => new()
    {
        ThemeId = "white", Name = "PREMIUM WHITE",
        Tokens = new() { Background = "#F4F6FA", Surface = "#FFFFFF", SurfaceAlt = "#EBEEF5", Text = "#141A26", TextDim = "#5E6A80", Accent = "#4276E5", Success = "#1FA463", Warning = "#D98A00", Danger = "#D93A42", Radius = 22, Shadow = 3, Light = true },
        Motion = new() { PageTransition = "spring", DurationMs = 240, PressScale = 0.97 }
    };
    public static ThemeDef Rgb() => new()
    {
        ThemeId = "rgb", Name = "EXTREME RGB",
        Tokens = new() { Background = "#160F28", Surface = "#21173A", SurfaceAlt = "#2C1F4D", Text = "#F7F2FF", TextDim = "#B5A6D6", Accent = "#B15CFF", Radius = 16, Shadow = 1, Glow = true, Rgb = true, Outline = true },
        Motion = new() { PageTransition = "parallax", DurationMs = 260, PressScale = 0.95 }
    };
    public static ThemeDef Futuristic() => new()
    {
        ThemeId = "futuristic", Name = "FUTURISTIC",
        Tokens = new() { Background = "#071C28", Surface = "#0B2636", SurfaceAlt = "#0F3245", Text = "#E2FBFF", TextDim = "#7FB4C2", Accent = "#39CED9", Radius = 6, Shadow = 0, Glow = true, Outline = true },
        Motion = new() { PageTransition = "fade", DurationMs = 200, PressScale = 0.97 }
    };
    public static List<ThemeDef> All() => [Classic(), White(), Rgb(), Futuristic()];
    public static readonly string[] Ids = ["classic", "white", "rgb", "futuristic"];
}

/// <summary>Spec §06.3 default pages. Templates never auto-run scripts; DEV commands must be configured by the user.</summary>
public static class DefaultProfileFactory
{
    public static Profile Create()
    {
        var p = new Profile { Themes = BuiltinThemes.All() };
        var acts = p.Actions;
        string A(string id, string type, string name, JsonObject? args = null, string risk = RiskClass.Low, bool confirm = false, int countdown = 0, bool enabled = true)
        {
            acts.Add(new ActionDef { ActionId = id, Type = type, Name = name, Args = args ?? new JsonObject(), RiskClass = risk, Confirm = confirm, CountdownSec = countdown, Enabled = enabled });
            return id;
        }
        Tile T(string id, int r, int c, string label, string icon, string? tap, string? accent = null, string kind = TileKinds.Action, int rs = 1, int cs = 1)
        {
            var t = new Tile { TileId = id, Kind = kind, Row = r, Col = c, RowSpan = rs, ColSpan = cs, Label = label, IconRef = "builtin:" + icon, Style = new TileStyle { Accent = accent } };
            if (tap != null) t.Bindings["tap"] = new Binding { ActionId = tap };
            return t;
        }
        Tile S(string id, int r, int c, string label, string display, string[] sensors, double? min = null, double? max = null, int rs = 1, int cs = 1, int dec = 0, double? warn = null)
            => new() { TileId = id, Kind = TileKinds.Sensor, Row = r, Col = c, RowSpan = rs, ColSpan = cs, Label = label, IconRef = "builtin:chip",
                Sensor = new SensorTileConfig { SensorIds = [.. sensors], Display = display, Min = min, Max = max, Decimals = dec, Warn = warn } };

        A("open-browser", "url.open", "브라우저", new JsonObject { ["url"] = "https://www.google.com/" });
        A("open-explorer", "app.launch", "파일 탐색기", new JsonObject { ["path"] = "explorer.exe" });
        A("open-taskmgr", "app.launch", "작업 관리자", new JsonObject { ["path"] = "taskmgr.exe" });
        A("open-settings", "url.open", "Windows 설정", new JsonObject { ["url"] = "ms-settings:" });
        A("open-terminal", "app.launch", "터미널", new JsonObject { ["path"] = "wt.exe", ["fallback"] = "cmd.exe" });
        A("vol-mute", "audio.master.mute", "음소거", new JsonObject { ["mode"] = "toggle" });
        A("vol-up", "audio.master.step", "볼륨 +", new JsonObject { ["delta"] = 5 });
        A("vol-down", "audio.master.step", "볼륨 -", new JsonObject { ["delta"] = -5 });
        A("mic-mute", "audio.mic.mute", "마이크", new JsonObject { ["mode"] = "toggle" });
        A("media-toggle", "media.toggle", "재생/정지");
        A("media-next", "media.next", "다음");
        A("media-prev", "media.previous", "이전");
        A("media-fwd", "media.seek", "+10초", new JsonObject { ["offsetSec"] = 10 });
        A("media-back", "media.seek", "-10초", new JsonObject { ["offsetSec"] = -10 });
        A("open-youtube", "url.open", "YouTube", new JsonObject { ["url"] = "https://www.youtube.com/" });
        A("open-spotify", "url.open", "Spotify", new JsonObject { ["url"] = "spotify:", ["fallbackUrl"] = "https://open.spotify.com/" });
        A("open-vscode", "app.launch", "VS Code", new JsonObject { ["path"] = "code", ["shell"] = true });
        A("dev-build", "script.run", "빌드 (설정 필요)", new JsonObject { ["exe"] = "", ["argv"] = new JsonArray(), ["workingDir"] = "", ["timeoutSec"] = 600 }, RiskClass.High, enabled: false);
        A("dev-test", "script.run", "테스트 (설정 필요)", new JsonObject { ["exe"] = "", ["argv"] = new JsonArray(), ["workingDir"] = "", ["timeoutSec"] = 600 }, RiskClass.High, enabled: false);
        A("dev-folder", "folder.open", "프로젝트 폴더 (설정 필요)", new JsonObject { ["path"] = "" }, enabled: false);
        A("copy", "keyboard.hotkey", "복사", new JsonObject { ["keys"] = new JsonArray("CTRL", "C") });
        A("paste", "keyboard.hotkey", "붙여넣기", new JsonObject { ["keys"] = new JsonArray("CTRL", "V") });
        A("screenshot", "system.screenshot", "화면 캡처", new JsonObject { ["folder"] = "" });
        A("game-bar", "keyboard.hotkey", "Game Bar", new JsonObject { ["keys"] = new JsonArray("WIN", "G") });
        A("obs-record", "obs.record", "OBS 녹화", new JsonObject { ["mode"] = "toggle" }, RiskClass.Medium, enabled: false);
        A("obs-scene", "obs.scene", "OBS 장면 (설정 필요)", new JsonObject { ["scene"] = "" }, enabled: false);
        A("pc-lock", "pc.lock", "PC 잠금", null, RiskClass.Medium, confirm: true);
        A("pc-sleep", "pc.sleep", "절전", null, RiskClass.High, confirm: true);
        A("pc-restart", "pc.restart", "재부팅", new JsonObject { ["countdownSec"] = 10 }, RiskClass.High, confirm: true, countdown: 10);
        A("pc-shutdown", "pc.shutdown", "종료", new JsonObject { ["countdownSec"] = 10 }, RiskClass.High, confirm: true, countdown: 10);
        A("pc-abort", "pc.abort", "종료 취소");
        A("pc-wake", "pc.wake", "PC 켜기 (WOL)", null, RiskClass.Medium, confirm: true);
        A("display-off", "display.off", "모니터 끄기", null, RiskClass.Medium, confirm: true);
        A("bright-up", "display.brightness", "밝기 +", new JsonObject { ["monitor"] = "all", ["delta"] = 10 });
        A("bright-down", "display.brightness", "밝기 -", new JsonObject { ["monitor"] = "all", ["delta"] = -10 });
        A("go-home", "deck.page", "홈", new JsonObject { ["pageId"] = "home" });
        A("go-media", "deck.page", "미디어", new JsonObject { ["pageId"] = "media" });
        A("go-system", "deck.page", "시스템", new JsonObject { ["pageId"] = "system" });
        A("ambient-now", "deck.ambient", "대기 화면");

        var main = new Page { PageId = "main", Name = "MAIN", Order = 0, ThemeId = "classic" };
        main.Tiles.AddRange([
            T("t-browser", 0, 0, "브라우저", "globe", "open-browser", "#4878E0"),
            T("t-explorer", 0, 1, "파일 탐색기", "folder", "open-explorer", "#E0A83C"),
            T("t-taskmgr", 0, 2, "작업 관리자", "activity", "open-taskmgr", "#3CCB7F"),
            T("t-settings", 0, 3, "설정", "settings", "open-settings", "#8A95AD"),
            T("t-terminal", 0, 4, "터미널", "terminal", "open-terminal", "#6B7CFF"),
            new Tile { TileId = "t-volume", Kind = TileKinds.Slider, Row = 1, Col = 0, RowSpan = 2, ColSpan = 1, Label = "볼륨", IconRef = "builtin:volume", StateKey = "audio.master.volume", Control = new ControlConfig { Target = "audio.master", Min = 0, Max = 100, Step = 1, Vertical = true } },
            T("t-mute", 1, 1, "음소거", "mute", "vol-mute", "#F2545B") is var mt ? Set(mt, "audio.master.mute") : null!,
            T("t-mic", 1, 2, "마이크", "mic", "mic-mute", "#F5B23C") is var mc ? Set(mc, "audio.mic.mute") : null!,
            T("t-play", 1, 3, "재생/정지", "play", "media-toggle", "#4F7EFF"),
            T("t-next", 1, 4, "다음", "next", "media-next"),
            T("t-copy", 2, 1, "복사", "copy", "copy"),
            T("t-paste", 2, 2, "붙여넣기", "paste", "paste"),
            S("t-cpu", 2, 3, "CPU", "gauge", ["cpu.usage.total"], 0, 100, warn: 90),
            T("t-gosys", 2, 4, "시스템", "chip", "go-system", "#39CED9"),
        ]);

        var sys = new Page { PageId = "system", Name = "SYSTEM", Order = 1, ThemeId = "futuristic", Grid = new GridSpec { Columns = 5, Rows = 3 } };
        sys.Tiles.AddRange([
            S("s-cpu", 0, 0, "CPU 사용률", "line", ["cpu.usage.total"], 0, 100, cs: 2, warn: 90),
            S("s-gpu", 0, 2, "GPU 부하", "gauge", ["gpu.nv.0.load"], 0, 100),
            S("s-gputemp", 0, 3, "GPU 온도", "number", ["gpu.nv.0.temp"], 20, 95, warn: 83),
            S("s-cputemp", 0, 4, "CPU 온도", "number", ["cpu.temp.package"], 20, 100, warn: 90),
            S("s-ram", 1, 0, "RAM", "semigauge", ["mem.load"], 0, 100),
            S("s-ramused", 1, 1, "RAM 사용량", "number", ["mem.used"], dec: 1),
            S("s-vram", 1, 2, "VRAM", "bar", ["gpu.nv.0.memUsed", "gpu.nv.0.memTotal"], dec: 1),
            S("s-gpupower", 1, 3, "GPU 전력", "number", ["gpu.nv.0.power"], dec: 0),
            S("s-fps", 1, 4, "FPS", "fps", ["game.fps", "game.low1"], dec: 0),
            S("s-net", 2, 0, "네트워크", "netdual", ["net.total.rx", "net.total.tx"], cs: 2),
            S("s-disk", 2, 2, "디스크 IO", "netdual", ["disk.total.read", "disk.total.write"], cs: 2),
            S("s-top", 2, 4, "Top 프로세스", "topProcesses", ["proc.top"]),
        ]);

        var media = new Page { PageId = "media", Name = "MEDIA", Order = 2, ThemeId = "rgb" };
        media.Tiles.AddRange([
            new Tile { TileId = "m-now", Kind = TileKinds.NowPlaying, Row = 0, Col = 0, RowSpan = 2, ColSpan = 2, Label = "현재 재생" },
            T("m-prev", 0, 2, "이전", "prev", "media-prev"),
            T("m-play", 0, 3, "재생/정지", "play", "media-toggle", "#B15CFF"),
            T("m-next", 0, 4, "다음", "next", "media-next"),
            T("m-back", 1, 2, "-10초", "rewind", "media-back"),
            new Tile { TileId = "m-seek", Kind = TileKinds.Slider, Row = 1, Col = 3, ColSpan = 2, Label = "재생 위치", IconRef = "builtin:clock", StateKey = "media.position", Control = new ControlConfig { Target = "media.seek", Min = 0, Max = 100 } },
            new Tile { TileId = "m-viz", Kind = TileKinds.Visualizer, Row = 2, Col = 0, ColSpan = 2, Label = "PC 오디오" },
            T("m-yt", 2, 2, "YouTube", "youtube", "open-youtube", "#FF3B3B"),
            T("m-sp", 2, 3, "Spotify", "music", "open-spotify", "#1ED760"),
            new Tile { TileId = "m-vol", Kind = TileKinds.Dial, Row = 2, Col = 4, Label = "볼륨", IconRef = "builtin:volume", StateKey = "audio.master.volume", Control = new ControlConfig { Target = "audio.master", Min = 0, Max = 100, Step = 2 } },
        ]);

        var dev = new Page { PageId = "dev", Name = "DEV", Order = 3, ThemeId = "classic" };
        dev.Tiles.AddRange([
            T("d-code", 0, 0, "VS Code", "code", "open-vscode", "#2F80ED"),
            T("d-term", 0, 1, "터미널", "terminal", "open-terminal"),
            T("d-folder", 0, 2, "프로젝트 폴더", "folder", "dev-folder", "#E0A83C"),
            T("d-build", 0, 3, "빌드", "hammer", "dev-build", "#F5B23C"),
            T("d-test", 0, 4, "테스트", "check", "dev-test", "#3CCB7F"),
            new Tile { TileId = "d-pad", Kind = TileKinds.Touchpad, Row = 1, Col = 0, RowSpan = 2, ColSpan = 3, Label = "터치패드", Control = new ControlConfig { Target = "mouse", Sensitivity = 1.6 } },
            S("d-cpu", 1, 3, "CPU", "line", ["cpu.usage.total"], 0, 100, cs: 2),
            T("d-copy", 2, 3, "복사", "copy", "copy"),
            T("d-paste", 2, 4, "붙여넣기", "paste", "paste"),
        ]);

        var game = new Page { PageId = "gaming", Name = "GAMING", Order = 4, ThemeId = "rgb" };
        game.Tiles.AddRange([
            S("g-fps", 0, 0, "FPS", "fps", ["game.fps", "game.low1"], cs: 2),
            S("g-ft", 0, 2, "프레임타임", "line", ["game.frametime"], 0, 50, cs: 2, dec: 1),
            T("g-bar", 0, 4, "Game Bar", "gamepad", "game-bar", "#3CCB7F"),
            S("g-gpu", 1, 0, "GPU", "gauge", ["gpu.nv.0.load"], 0, 100),
            S("g-gtemp", 1, 1, "GPU 온도", "number", ["gpu.nv.0.temp"], warn: 83),
            S("g-vram", 1, 2, "VRAM", "bar", ["gpu.nv.0.memUsed", "gpu.nv.0.memTotal"], dec: 1),
            T("g-rec", 1, 3, "OBS 녹화", "record", "obs-record", "#F2545B"),
            T("g-scene", 1, 4, "OBS 장면", "video", "obs-scene"),
            T("g-shot", 2, 0, "화면 캡처", "camera", "screenshot"),
            new Tile { TileId = "g-joy", Kind = TileKinds.Joystick, Row = 2, Col = 1, Label = "방향키", Control = new ControlConfig { Target = "arrows", DeadZone = 0.3 } },
            S("g-cpu", 2, 2, "CPU", "gauge", ["cpu.usage.total"], 0, 100),
            T("g-mute", 2, 3, "음소거", "mute", "vol-mute") is var gm ? Set(gm, "audio.master.mute") : null!,
            T("g-mic", 2, 4, "마이크", "mic", "mic-mute") is var gmi ? Set(gmi, "audio.mic.mute") : null!,
        ]);

        var power = new Page { PageId = "power", Name = "POWER", Order = 5, ThemeId = "white" };
        power.Tiles.AddRange([
            T("p-lock", 0, 0, "PC 잠금", "lock", "pc-lock", "#4276E5"),
            T("p-sleep", 0, 1, "절전", "moon", "pc-sleep", "#7A5CFF"),
            T("p-restart", 0, 2, "재부팅", "refresh", "pc-restart", "#F5B23C"),
            T("p-shutdown", 0, 3, "종료", "power", "pc-shutdown", "#D93A42"),
            T("p-abort", 0, 4, "종료 취소", "x", "pc-abort"),
            T("p-wake", 1, 0, "PC 켜기", "zap", "pc-wake", "#1FA463"),
            T("p-display", 1, 1, "모니터 끄기", "monitor", "display-off"),
            T("p-bup", 1, 2, "밝기 +", "sun", "bright-up"),
            T("p-bdown", 1, 3, "밝기 -", "sun-dim", "bright-down"),
            T("p-ambient", 1, 4, "대기 화면", "clock", "ambient-now"),
            new Tile { TileId = "p-clock", Kind = TileKinds.Clock, Row = 2, Col = 0, ColSpan = 2, Label = "시계" },
            S("p-uptime", 2, 2, "업타임", "number", ["sys.uptime"]),
            T("p-home", 2, 4, "홈", "home", "go-home"),
        ]);

        p.Pages.AddRange([main, sys, media, dev, game, power]);
        p.Alerts.Add(new AlertRule { AlertId = "cpu-hot", SensorId = "cpu.temp.package", Op = "gt", Threshold = 85, DurationSec = 10, Recover = 80, RecoverSec = 20, Message = "CPU 온도가 높습니다", Enabled = true });
        p.Alerts.Add(new AlertRule { AlertId = "gpu-hot", SensorId = "gpu.nv.0.temp", Op = "gt", Threshold = 83, DurationSec = 10, Recover = 78, RecoverSec = 20, Message = "GPU 온도가 높습니다", Enabled = true });
        return p;

        static Tile Set(Tile t, string key) { t.StateKey = key; return t; }
    }
}
