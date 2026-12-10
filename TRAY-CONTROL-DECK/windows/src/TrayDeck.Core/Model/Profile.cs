using System.Text.Json.Nodes;

namespace TrayDeck.Core.Model;

// Schema shared with Android (see protocol/deck.schema.json). Identifiers are immutable ids, never names/indices.

public sealed class Profile
{
    public int SchemaVersion { get; set; } = 1;
    public string ProfileId { get; set; } = "default";
    public long Revision { get; set; }
    public string Name { get; set; } = "기본 조작대";
    public string HomePageId { get; set; } = "main";
    public bool LoopPages { get; set; }
    public List<Page> Pages { get; set; } = [];
    public List<ActionDef> Actions { get; set; } = [];
    public List<MacroDef> Macros { get; set; } = [];
    public List<RuleDef> Rules { get; set; } = [];
    public List<AlertRule> Alerts { get; set; } = [];
    public List<ThemeDef> Themes { get; set; } = [];
    public AmbientConfig Ambient { get; set; } = new();
    public DeckSettings Settings { get; set; } = new();
}

public sealed class DeckSettings
{
    public string AnimationLevel { get; set; } = "standard"; // none|light|standard|advanced
    public bool ShowStatusBar { get; set; } = true;
    public bool AutoHideStatusBar { get; set; }
    public bool ShowRtt { get; set; } = true;
    public int LongPressMs { get; set; } = 500;
    public int DoubleTapMs { get; set; } = 280;
    public bool Haptics { get; set; } = true;
    public bool ReduceMotion { get; set; }
}

public sealed class Page
{
    public string PageId { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; set; } = "PAGE";
    public int Order { get; set; }
    public GridSpec Grid { get; set; } = new();
    public string ThemeId { get; set; } = "classic";
    public string? Icon { get; set; }
    public PageBackground? Background { get; set; }
    public List<Tile> Tiles { get; set; } = [];
}

public sealed class GridSpec
{
    public int Columns { get; set; } = 5;
    public int Rows { get; set; } = 3;
}

public sealed class PageBackground
{
    public string Kind { get; set; } = "color"; // color|image|gif|video
    public string? Color { get; set; }
    public string? AssetHash { get; set; }
    public double Dim { get; set; } = 0.35;
}

public static class TileKinds
{
    public const string Action = "action", Sensor = "sensor", Slider = "slider", Dial = "dial", Joystick = "joystick",
        Touchpad = "touchpad", Video = "video", Image = "image", Clock = "clock", NowPlaying = "nowPlaying",
        Visualizer = "visualizer", Label = "label", Timer = "timer", Note = "note", Weather = "weather", Calendar = "calendar", Slideshow = "slideshow";
    public static readonly string[] All = [Action, Sensor, Slider, Dial, Joystick, Touchpad, Video, Image, Clock, NowPlaying, Visualizer, Label, Timer, Note, Weather, Calendar, Slideshow];
    /// <summary>Widgets that run entirely on the tablet (no PC command): they keep working while the PC is offline.</summary>
    public static readonly string[] Widgets = [Timer, Note, Weather, Calendar, Slideshow];
    public static readonly string[] Controls = [Slider, Dial, Joystick, Touchpad];
}

public sealed class Tile
{
    public string TileId { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Kind { get; set; } = TileKinds.Action;
    public int Row { get; set; }
    public int Col { get; set; }
    public int RowSpan { get; set; } = 1;
    public int ColSpan { get; set; } = 1;
    public string Label { get; set; } = "";
    public string? IconRef { get; set; } // builtin:name | asset:sha256
    public string? A11yLabel { get; set; }
    public TileStyle Style { get; set; } = new();
    public Dictionary<string, Binding> Bindings { get; set; } = []; // tap | longPress | doubleTap
    public SensorTileConfig? Sensor { get; set; }
    public ControlConfig? Control { get; set; }
    public MediaTileConfig? Media { get; set; }
    /// <summary>Config for widget tiles (timer, note, weather, calendar, slideshow).</summary>
    public WidgetConfig? Widget { get; set; }
    public int DebounceMs { get; set; } = 250;
    /// <summary>Optional sensor/app state binding shown as ACTIVE/INACTIVE (e.g. "audio.master.mute").</summary>
    public string? StateKey { get; set; }
}

public sealed class Binding
{
    public string ActionId { get; set; } = "";
}

public sealed class TileStyle
{
    public string? Accent { get; set; }
    public string? Background { get; set; }
    public string? Foreground { get; set; }
    public string? ImageHash { get; set; }
    public string ImageMode { get; set; } = "icon"; // icon|fill|fit
    public double ImageOpacity { get; set; } = 1.0;
    public double FontScale { get; set; } = 1.0;
    public string Animation { get; set; } = "default"; // default|none|glow|rgb|pulse
    public bool ShowLabel { get; set; } = true;
    public Dictionary<string, StateStyle>? States { get; set; } // ACTIVE, FAILED ...
    // ── advanced per-tile look (v1.3). null/-1 = follow the theme ──
    /// <summary>Second background colour → linear gradient with <see cref="GradientAngle"/>.</summary>
    public string? Background2 { get; set; }
    public int GradientAngle { get; set; } = 135;
    public string? BorderColor { get; set; }
    public double BorderWidth { get; set; } = -1;
    public int Radius { get; set; } = -1;
    public double IconScale { get; set; } = 1.0;
    /// <summary>center | top | bottom</summary>
    public string LabelPos { get; set; } = "center";
    /// <summary>400–900</summary>
    public int FontWeight { get; set; } = 700;
    /// <summary>Small corner badge text (≤ 8 chars), e.g. "NEW", "F13".</summary>
    public string? Badge { get; set; }
    /// <summary>Per-tile overrides of the theme's touch effect / idle motion (null = theme).</summary>
    public string? Press { get; set; }
    public string? Idle { get; set; }
}

public sealed class StateStyle
{
    public string? Accent { get; set; }
    public string? Background { get; set; }
    public string? IconRef { get; set; }
    public string? Label { get; set; }
}

public sealed class SensorTileConfig
{
    public List<string> SensorIds { get; set; } = [];
    public string Display { get; set; } = "number"; // number|line|area|gauge|semigauge|bar|vbar|multi|netdual|fps|topProcesses
    public double? Min { get; set; }
    public double? Max { get; set; }
    public double? Warn { get; set; }
    public double? Critical { get; set; }
    public int Decimals { get; set; } = 0;
    public int WindowSec { get; set; } = 60;
    public string? Unit { get; set; }
}

public sealed class ControlConfig
{
    /// <summary>audio.master | audio.app | display.brightness | media.seek | mouse | arrows | scroll</summary>
    public string Target { get; set; } = "audio.master";
    public string? TargetArg { get; set; } // e.g. process name for audio.app, monitor id
    public double Min { get; set; }
    public double Max { get; set; } = 100;
    public double Step { get; set; } = 1;
    public double Sensitivity { get; set; } = 1.0;
    public double DeadZone { get; set; } = 0.15;
    public bool Vertical { get; set; }
}

public sealed class MediaTileConfig
{
    public string? AssetHash { get; set; }
    public string? PosterHash { get; set; }
    public string Mode { get; set; } = "tileLoop"; // tileLoop|tapPlay|player
    public bool Muted { get; set; } = true;
    public bool Loop { get; set; } = true;
}

public sealed class WidgetConfig
{
    // timer
    /// <summary>countdown | stopwatch | pomodoro</summary>
    public string? TimerMode { get; set; }
    public int DurationSec { get; set; } = 300;
    public int WorkMin { get; set; } = 25;
    public int BreakMin { get; set; } = 5;
    public int LongBreakMin { get; set; } = 15;
    public int Rounds { get; set; } = 4;
    /// <summary>Optional action run on the PC when a countdown / pomodoro phase ends (e.g. a notification macro).</summary>
    public string? OnFinishActionId { get; set; }
    // note
    public string? Text { get; set; }
    public string Align { get; set; } = "left"; // left|center
    // weather
    public string WeatherStyle { get; set; } = "detail"; // compact|detail
    // calendar
    public int FirstDay { get; set; } // 0 = Sunday, 1 = Monday
    // slideshow
    public List<string> AssetHashes { get; set; } = [];
    public int IntervalSec { get; set; } = 8;
    public string Fit { get; set; } = "cover"; // cover|contain
    public string Transition { get; set; } = "kenburns"; // fade|kenburns|slide
}

public static class RiskClass
{
    public const string Low = "low", Medium = "medium", High = "high";
}

public sealed class ActionDef
{
    public string ActionId { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Type { get; set; } = "";
    public string? Name { get; set; }
    public JsonObject Args { get; set; } = new();
    public bool Enabled { get; set; } = true;
    public string RiskClass { get; set; } = Model.RiskClass.Low;
    public bool Confirm { get; set; }
    public int CountdownSec { get; set; }
}

public sealed class MacroDef
{
    public string MacroId { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; set; } = "매크로";
    public List<MacroStep> Steps { get; set; } = [];
    public int TimeoutSec { get; set; } = 300;
    public bool AllowLongRunning { get; set; }
}

public static class StepKinds
{
    public const string Action = "action", Delay = "delay", Condition = "condition", Loop = "loop", WaitProcess = "waitProcess",
        WaitMedia = "waitMedia", Page = "page", Log = "log", Confirm = "confirm", Group = "group", Stop = "stop", Macro = "macro";
}

public static class FailurePolicy
{
    public const string Stop = "STOP", Continue = "CONTINUE", RetrySafe = "RETRY_SAFE";
}

public sealed class MacroStep
{
    public string StepId { get; set; } = Guid.NewGuid().ToString("N")[..8];
    public string Kind { get; set; } = StepKinds.Action;
    public string? ActionId { get; set; }
    public ActionDef? Inline { get; set; }
    public string? MacroId { get; set; }
    public int DelayMs { get; set; }
    public Condition? Condition { get; set; }
    public List<MacroStep>? Then { get; set; }
    public List<MacroStep>? Else { get; set; }
    public List<MacroStep>? Body { get; set; }
    public int Count { get; set; } = 1;
    public string? ProcessName { get; set; }
    public string? ProcessState { get; set; } // running|exited
    public string? MediaStatus { get; set; } // Playing|Paused|Stopped
    public string? PageId { get; set; }
    public string? Message { get; set; }
    public int TimeoutMs { get; set; } = 30_000;
    public string OnFailure { get; set; } = FailurePolicy.Stop;
    public int Retries { get; set; } = 2;
}

public sealed class Condition
{
    public string Field { get; set; } = "";
    public string Op { get; set; } = "eq"; // eq|ne|gt|ge|lt|le|contains|exists
    public JsonNode? Value { get; set; }
}

public sealed class RuleDef
{
    public string RuleId { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; set; } = "규칙";
    public bool Enabled { get; set; }
    public int Priority { get; set; } = 50;
    public RuleTrigger Trigger { get; set; } = new();
    public List<Condition> Conditions { get; set; } = [];
    public string ConditionMode { get; set; } = "AND";
    public List<RuleAction> Actions { get; set; } = [];
    public int DebounceMs { get; set; } = 1500;
    public int CooldownMs { get; set; } = 10_000;
    public bool RespectManualOverride { get; set; } = true;
    /// <summary>High-risk actions (shutdown, scripts…) only run from a rule when explicitly allowed.</summary>
    public bool AllowHighRisk { get; set; }
    /// <summary>Set by import: imported automation stays disabled until reviewed.</summary>
    public bool NeedsReview { get; set; }
}

public static class TriggerTypes
{
    public const string ForegroundApp = "foreground.app.changed", ProcessStarted = "process.started", ProcessExited = "process.exited",
        MediaPlayback = "media.playback.changed", SensorThreshold = "sensor.threshold", Schedule = "time.schedule",
        DeviceConnected = "device.connected", DeviceDisconnected = "device.disconnected", SessionLock = "session.locked",
        SessionUnlock = "session.unlocked", ScriptExited = "script.exited", TabletCharging = "tablet.charging.changed";
}

public sealed class RuleTrigger
{
    public string Type { get; set; } = TriggerTypes.ForegroundApp;
    public string? ProcessName { get; set; }
    public string? SensorId { get; set; }
    public string? Op { get; set; }
    public double? Threshold { get; set; }
    public int DurationSec { get; set; }
    public string? Time { get; set; } // HH:mm local
    public List<int>? Days { get; set; } // 0=Sunday
    public string? MediaStatus { get; set; }
    public string? ActionId { get; set; } // for script.exited
    public int? ExitCode { get; set; }
}

public sealed class RuleAction
{
    public string Type { get; set; } = "deck.page.select"; // deck.page.select|action.run|macro.run|notify
    public string? PageId { get; set; }
    public string? ActionId { get; set; }
    public string? MacroId { get; set; }
    public string? Message { get; set; }
}

public sealed class AlertRule
{
    public string AlertId { get; set; } = Guid.NewGuid().ToString("N")[..12];
    public bool Enabled { get; set; } = true;
    public string SensorId { get; set; } = "";
    public string Op { get; set; } = "gt";
    public double Threshold { get; set; }
    public int DurationSec { get; set; } = 10;
    public double Recover { get; set; }
    public int RecoverSec { get; set; } = 20;
    public int CooldownSec { get; set; } = 120;
    public string Message { get; set; } = "";
    public string? SwitchPageId { get; set; }
}

/// <summary>
/// Theme (format v2). Every field has a safe default so v1 themes keep working. Unknown fields written by newer or
/// community-modified renderers are preserved in <see cref="Extra"/> (round-trip), so forks can extend the format.
/// Authoring guide: themes/README.md · JSON schema: themes/schema/theme.schema.json
/// </summary>
public sealed class ThemeDef
{
    public string ThemeId { get; set; } = "";
    public string Name { get; set; } = "";
    public int FormatVersion { get; set; } = 2;
    public string? Author { get; set; }
    public string? Description { get; set; }
    public List<string> Tags { get; set; } = [];
    public ThemeTokens Tokens { get; set; } = new();
    public ThemeMotion Motion { get; set; } = new();
    public ThemeFx Fx { get; set; } = new();
    public ThemeTileLook Tile { get; set; } = new();
    [System.Text.Json.Serialization.JsonExtensionData] public Dictionary<string, System.Text.Json.JsonElement>? Extra { get; set; }
}

public sealed class ThemeTokens
{
    public string Background { get; set; } = "#11151F";
    public string Surface { get; set; } = "#1A2030";
    public string SurfaceAlt { get; set; } = "#232B3E";
    public string Text { get; set; } = "#F2F5FA";
    public string TextDim { get; set; } = "#9AA6BD";
    public string Accent { get; set; } = "#4F7EFF";
    /// <summary>Secondary/tertiary accents used by gradients, RGB borders and effects (null = derived from Accent).</summary>
    public string? Accent2 { get; set; }
    public string? Accent3 { get; set; }
    public string Success { get; set; } = "#3CCB7F";
    public string Warning { get; set; } = "#F5B23C";
    public string Danger { get; set; } = "#F2545B";
    public int Radius { get; set; } = 18;
    public int Spacing { get; set; } = 10;
    public int Shadow { get; set; } = 2;
    public bool Glow { get; set; }
    public bool Rgb { get; set; }
    public bool Outline { get; set; }
    public double FontScale { get; set; } = 1.0;
    public bool Light { get; set; }
    /// <summary>system | rounded | mono | condensed | serif | display (local font stacks only — nothing is downloaded)</summary>
    public string Font { get; set; } = "system";
    /// <summary>none | upper</summary>
    public string LabelCase { get; set; } = "none";
}

public sealed class ThemeMotion
{
    public string PageTransition { get; set; } = "slide"; // slide|fade|spring|flip|parallax|zoom|cube|glitch
    public int DurationMs { get; set; } = 220;
    public double PressScale { get; set; } = 0.96;
    /// <summary>Touch feedback: scale | ripple | burst | shockwave | glitch | web | spark | pixel</summary>
    public string Press { get; set; } = "ripple";
    /// <summary>Ambient tile animation: none | float | breathe | shimmer | scan | pulse</summary>
    public string Idle { get; set; } = "none";
    /// <summary>Tiles enter one after another when a page appears.</summary>
    public bool Stagger { get; set; } = true;
}

public sealed class ThemeFx
{
    /// <summary>Animated page background (themes/runtime/themefx.js): none | aurora | stars | warp | particles | web | grid | matrix |
    /// rain | snow | sakura | embers | bubbles | waves | hex | circuit | nebula | lightning | plasma | bokeh | fireflies | sunset | glitch | topo</summary>
    public string Background { get; set; } = "none";
    public double Intensity { get; set; } = 0.6;
    public double Speed { get; set; } = 1.0;
    /// <summary>Effect palette; empty = theme accents.</summary>
    public List<string> Colors { get; set; } = [];
    /// <summary>Screen overlay: none | scanlines | vignette | noise | crt | halftone</summary>
    public string Overlay { get; set; } = "none";
    /// <summary>Optional image/GIF/video under the effect (sha256 asset; packed into .traytheme).</summary>
    public string? AssetHash { get; set; }
    public double AssetDim { get; set; } = 0.35;
    /// <summary>Effect reacts to touches (sparks, ripples in the background).</summary>
    public bool Interactive { get; set; } = true;
}

public sealed class ThemeTileLook
{
    /// <summary>solid | glass | gradient | outline | neon | holo | metal | paper | comic</summary>
    public string Surface { get; set; } = "solid";
    /// <summary>rounded | pill | cut | sharp | blob</summary>
    public string Shape { get; set; } = "rounded";
    public double Border { get; set; } = 1.0;
    /// <summary>tint | glow | duotone | mono</summary>
    public string IconStyle { get; set; } = "tint";
    /// <summary>Glass blur in px (glass/holo surfaces).</summary>
    public int Blur { get; set; } = 14;
}

public sealed class AmbientConfig
{
    public bool Enabled { get; set; } = true;
    public int TimeoutSec { get; set; } = 300;
    public string Mode { get; set; } = "clock"; // clock|sensor|media|slideshow
    public string ClockStyle { get; set; } = "digital"; // digital|analog
    public List<string> SensorIds { get; set; } = ["cpu.usage.total", "mem.load", "gpu.nv.0.load", "gpu.nv.0.temp"];
    public List<string> PhotoHashes { get; set; } = [];
    public string? VideoHash { get; set; }
    public int SlideSec { get; set; } = 10;
    public string NightStart { get; set; } = "23:00";
    public string NightEnd { get; set; } = "07:00";
    public double NightBrightness { get; set; } = 0.15;
    public double Brightness { get; set; } = 0.6;
    public bool KeepOnWhileCharging { get; set; } = true;
    public bool BurnInShift { get; set; } = true;
    public int LowBatteryPercent { get; set; } = 20;
    public string ThemeId { get; set; } = "futuristic";
}
