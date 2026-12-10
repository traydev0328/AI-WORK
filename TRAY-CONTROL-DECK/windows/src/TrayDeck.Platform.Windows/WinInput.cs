using System.Runtime.InteropServices;
using TrayDeck.Core.Platform;
using TrayDeck.Core.Protocol;
using static TrayDeck.Platform.Windows.Native;

namespace TrayDeck.Platform.Windows;

/// <summary>SendInput-based keyboard/mouse. Never bypasses UIPI/UAC/secure desktop: failures are reported.</summary>
public sealed class WinInput : IInputController
{
    private readonly HashSet<ushort> _heldKeys = [];
    private readonly HashSet<string> _heldButtons = [];
    private readonly object _lock = new();

    private static readonly Dictionary<string, ushort> Vk = BuildVk();
    private static readonly HashSet<ushort> Extended = [0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0xA3, 0xA5, 0x6F, 0x90, 0x2C];

    private static Dictionary<string, ushort> BuildVk()
    {
        var d = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase)
        {
            ["CTRL"] = 0xA2, ["CONTROL"] = 0xA2, ["LCTRL"] = 0xA2, ["RCTRL"] = 0xA3, ["SHIFT"] = 0xA0, ["LSHIFT"] = 0xA0, ["RSHIFT"] = 0xA1,
            ["ALT"] = 0xA4, ["LALT"] = 0xA4, ["RALT"] = 0xA5, ["WIN"] = 0x5B, ["LWIN"] = 0x5B, ["RWIN"] = 0x5C, ["MENU"] = 0x5D,
            ["ENTER"] = 0x0D, ["RETURN"] = 0x0D, ["ESC"] = 0x1B, ["ESCAPE"] = 0x1B, ["TAB"] = 0x09, ["SPACE"] = 0x20, ["BACKSPACE"] = 0x08,
            ["DELETE"] = 0x2E, ["DEL"] = 0x2E, ["INSERT"] = 0x2D, ["HOME"] = 0x24, ["END"] = 0x23, ["PGUP"] = 0x21, ["PAGEUP"] = 0x21, ["PGDN"] = 0x22, ["PAGEDOWN"] = 0x22,
            ["UP"] = 0x26, ["DOWN"] = 0x28, ["LEFT"] = 0x25, ["RIGHT"] = 0x27, ["PRINTSCREEN"] = 0x2C, ["PRTSC"] = 0x2C, ["PAUSE"] = 0x13, ["CAPSLOCK"] = 0x14,
            ["NUMLOCK"] = 0x90, ["SCROLLLOCK"] = 0x91, ["VOLUMEUP"] = 0xAF, ["VOLUMEDOWN"] = 0xAE, ["VOLUMEMUTE"] = 0xAD,
            ["MEDIANEXT"] = 0xB0, ["MEDIAPREV"] = 0xB1, ["MEDIASTOP"] = 0xB2, ["MEDIAPLAYPAUSE"] = 0xB3, ["HANGUL"] = 0x15, ["HANJA"] = 0x19,
            [";"] = 0xBA, ["="] = 0xBB, [","] = 0xBC, ["-"] = 0xBD, ["."] = 0xBE, ["/"] = 0xBF, ["`"] = 0xC0, ["["] = 0xDB, ["\\"] = 0xDC, ["]"] = 0xDD, ["'"] = 0xDE,
            ["NUMPAD*"] = 0x6A, ["NUMPAD+"] = 0x6B, ["NUMPAD-"] = 0x6D, ["NUMPAD."] = 0x6E, ["NUMPAD/"] = 0x6F,
        };
        for (char c = 'A'; c <= 'Z'; c++) d[c.ToString()] = c;
        for (char c = '0'; c <= '9'; c++) { d[c.ToString()] = c; d["NUMPAD" + c] = (ushort)(0x60 + c - '0'); }
        for (int i = 1; i <= 24; i++) d["F" + i] = (ushort)(0x6F + i);
        return d;
    }

    public static bool IsKnownKey(string k) => Vk.ContainsKey(k);

    private static INPUT Key(ushort vk, bool up) => new()
    {
        type = INPUT_KEYBOARD,
        U = new InputUnion { ki = new KEYBDINPUT { wVk = vk, wScan = (ushort)MapVirtualKey(vk, 0), dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (Extended.Contains(vk) ? KEYEVENTF_EXTENDEDKEY : 0) } }
    };

    private static OpResult Send(INPUT[] inputs)
    {
        if (inputs.Length == 0) return OpResult.Success;
        uint n = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
        if (n == inputs.Length) return OpResult.Success;
        // SendInput fails silently for UIPI (elevated foreground) — detect and explain
        var fg = WinPlatform.ForegroundPid();
        if (fg is { } pid && IsElevated(pid) == true && !SelfElevated())
            return OpResult.Fail(ErrorCodes.PermissionRequired, "관리자 권한으로 실행된 창에는 입력할 수 없습니다 (Windows UIPI 보호)");
        return OpResult.Fail(ErrorCodes.SessionLocked, $"입력이 차단되었습니다 (잠금/보안 화면 등, Win32={Marshal.GetLastWin32Error()})");
    }

    public OpResult Hotkey(IReadOnlyList<string> keys)
    {
        var vks = new List<ushort>();
        foreach (var k in keys)
        {
            if (!Vk.TryGetValue(k.Trim(), out var v)) return OpResult.Fail(ErrorCodes.InvalidMessage, "알 수 없는 키: " + k);
            vks.Add(v);
        }
        lock (_lock)
        {
            // press in order, release in reverse order
            var seq = vks.Select(v => Key(v, false)).Concat(Enumerable.Reverse(vks).Select(v => Key(v, true))).ToArray();
            return Send(seq);
        }
    }

    public OpResult KeyDown(string key)
    {
        if (!Vk.TryGetValue(key, out var v)) return OpResult.Fail(ErrorCodes.InvalidMessage, "알 수 없는 키: " + key);
        lock (_lock)
        {
            var r = Send([Key(v, false)]);
            if (r.Ok) _heldKeys.Add(v);
            return r;
        }
    }

    public OpResult KeyUp(string key)
    {
        if (!Vk.TryGetValue(key, out var v)) return OpResult.Fail(ErrorCodes.InvalidMessage, "알 수 없는 키: " + key);
        lock (_lock) { _heldKeys.Remove(v); return Send([Key(v, true)]); }
    }

    /// <summary>Unicode text via KEYEVENTF_UNICODE (Korean etc.). Content is never logged.</summary>
    public OpResult Text(string text)
    {
        var list = new List<INPUT>(text.Length * 2);
        foreach (var ch in text.Replace("\r\n", "\n"))
        {
            if (ch == '\n') { list.Add(Key(0x0D, false)); list.Add(Key(0x0D, true)); continue; }
            list.Add(new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wScan = ch, dwFlags = KEYEVENTF_UNICODE } } });
            list.Add(new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wScan = ch, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } } });
        }
        lock (_lock)
        {
            // send in chunks so very long text does not stall the input queue
            foreach (var chunk in list.Chunk(200)) { var r = Send(chunk); if (!r.Ok) return r; }
        }
        return OpResult.Success;
    }

    private static INPUT Mouse(uint flags, int dx = 0, int dy = 0, int data = 0) =>
        new() { type = INPUT_MOUSE, U = new InputUnion { mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = unchecked((uint)data), dwFlags = flags } } };

    public OpResult MouseMove(int dx, int dy) => Send([Mouse(MOUSEEVENTF_MOVE, dx, dy)]);

    private static (uint down, uint up) Btn(string b) => b switch
    {
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
    };

    public OpResult MouseButton(string button, bool down)
    {
        var (d, u) = Btn(button);
        lock (_lock)
        {
            var r = Send([Mouse(down ? d : u)]);
            if (r.Ok) { if (down) _heldButtons.Add(button); else _heldButtons.Remove(button); }
            return r;
        }
    }

    public OpResult MouseClick(string button, bool doubleClick)
    {
        var (d, u) = Btn(button);
        var seq = doubleClick ? new[] { Mouse(d), Mouse(u), Mouse(d), Mouse(u) } : [Mouse(d), Mouse(u)];
        return Send(seq);
    }

    public OpResult Scroll(int delta, bool horizontal) => Send([Mouse(horizontal ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL, data: delta)]);

    public void ReleaseAll()
    {
        lock (_lock)
        {
            var seq = _heldKeys.Select(v => Key(v, true)).Concat(_heldButtons.Select(b => Mouse(Btn(b).up))).ToArray();
            _heldKeys.Clear(); _heldButtons.Clear();
            if (seq.Length > 0) SendInput((uint)seq.Length, seq, Marshal.SizeOf<INPUT>());
        }
    }
}
