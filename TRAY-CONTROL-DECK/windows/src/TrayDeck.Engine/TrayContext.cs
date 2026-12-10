using System.Diagnostics;
using System.Text.Json.Nodes;
using TrayDeck.Core.Engine;
using TrayDeck.Core.Ipc;

namespace TrayDeck.Engine;

/// <summary>Tray icon + menu (spec §10.4). Approves pairing requests itself when Studio is not open.</summary>
internal sealed class TrayContext : ApplicationContext
{
    public static TrayContext? Current { get; private set; }
    private readonly EngineHost _engine;
    private readonly IpcServer _ipc;
    private readonly string _baseDir;
    private readonly NotifyIcon _icon;
    private readonly SynchronizationContext _ui;
    private readonly ToolStripMenuItem _devices, _remote, _automation, _status;
    private bool _exiting;

    public TrayContext(EngineHost engine, IpcServer ipc, string baseDir, bool background)
    {
        Current = this;
        _engine = engine; _ipc = ipc; _baseDir = baseDir;
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        using var s = typeof(TrayContext).Assembly.GetManifestResourceStream("traydeck.ico");
        var menu = new ContextMenuStrip();
        _status = new ToolStripMenuItem("TRAY Control Deck") { Enabled = false };
        menu.Items.Add(_status);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Studio 열기", null, (_, _) => OpenStudio(null));
        menu.Items.Add("새 태블릿 연결 (QR)…", null, (_, _) => OpenStudio("--page=connect"));
        _devices = new ToolStripMenuItem("연결된 기기");
        menu.Items.Add(_devices);
        menu.Items.Add(new ToolStripSeparator());
        _remote = new ToolStripMenuItem("원격 조작 일시정지", null, (_, _) => _engine.SetRemotePaused(!_engine.RemotePaused)) { CheckOnClick = false };
        _automation = new ToolStripMenuItem("자동화 일시정지", null, (_, _) => _engine.ToggleAutomationPause());
        menu.Items.Add(_remote); menu.Items.Add(_automation);
        menu.Items.Add("로그 폴더 열기", null, (_, _) => Process.Start(new ProcessStartInfo(Path.Combine(_engine.Options.DataRoot, "logs")) { UseShellExecute = true }));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("엔진 종료", null, (_, _) =>
        {
            if (MessageBox.Show("엔진을 종료하면 태블릿에서 PC를 조작할 수 없습니다.\n실행 중인 매크로는 취소됩니다. 종료할까요?", "TRAY Control Deck", MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes) ExitEngine();
        });
        menu.Opening += (_, _) => RefreshMenu();
        _icon = new NotifyIcon { Icon = s != null ? new Icon(s) : SystemIcons.Application, Text = "TRAY Control Deck", Visible = true, ContextMenuStrip = menu };
        _icon.DoubleClick += (_, _) => OpenStudio(null);
        _engine.Events += OnEngineEvent;
        if (!background) OpenStudio(null);
        else _icon.ShowBalloonTip(3000, "TRAY Control Deck", $"엔진이 실행 중입니다 (포트 {_engine.Server.Port}).", ToolTipIcon.None);
    }

    private void RefreshMenu()
    {
        var online = _engine.Server.Sessions.Where(x => x.Authenticated).ToList();
        _status.Text = $"TRAY Control Deck · 포트 {_engine.Server.Port} · {(online.Count > 0 ? $"{online.Count}대 연결" : "연결 대기")}";
        _remote.Checked = _engine.RemotePaused;
        _automation.Checked = _engine.Rules.Paused;
        _devices.DropDownItems.Clear();
        foreach (var d in _engine.Devices.List().Where(d => d.RevokedAt is null))
        {
            bool on = online.Any(o => o.DeviceId == d.DeviceId);
            var item = new ToolStripMenuItem($"{(on ? "● " : "○ ")}{d.FriendlyName}");
            item.DropDownItems.Add("연결 해제 (인증 철회)", null, async (_, _) =>
            {
                if (MessageBox.Show($"'{d.FriendlyName}'의 연결을 해제할까요?\n다시 쓰려면 QR로 새로 페어링해야 합니다.", "기기 연결 해제", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                    await _engine.RevokeDevice(d.DeviceId);
            });
            _devices.DropDownItems.Add(item);
        }
        if (_devices.DropDownItems.Count == 0) _devices.DropDownItems.Add(new ToolStripMenuItem("등록된 기기 없음") { Enabled = false });
    }

    private void OnEngineEvent(EngineEvent ev)
    {
        switch (ev.Type)
        {
            case "pairing.request":
                _ui.Post(_ =>
                {
                    if (_ipc.ClientCount > 0) { _icon.ShowBalloonTip(5000, "새 태블릿 연결 요청", $"{ev.Body["deviceName"]} — Studio에서 승인해 주세요", ToolTipIcon.Info); return; }
                    var claim = ev.Body["claimId"]?.ToString();
                    var msg = $"태블릿 연결 요청\n\n이름: {ev.Body["deviceName"]}\n모델: {ev.Body["model"]}\n주소: {ev.Body["address"]}\n\n이 기기를 승인할까요? 직접 QR을 스캔한 기기가 맞는지 확인해 주세요.";
                    var r = MessageBox.Show(msg, "TRAY Control Deck — 기기 승인", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2, MessageBoxOptions.DefaultDesktopOnly);
                    if (claim != null) _engine.Pairing.Decide(claim, r == DialogResult.Yes);
                }, null);
                break;
            case "device.connected":
                _ui.Post(_ => _icon.Text = $"TRAY Control Deck · {ev.Body["name"]} 연결됨", null);
                break;
            case "device.disconnected":
                _ui.Post(_ => _icon.Text = "TRAY Control Deck · 연결 대기", null);
                break;
            case "alert":
                if (ev.Body["state"]?.ToString() == "ACTIVE") _ui.Post(_ => _icon.ShowBalloonTip(5000, "센서 경고", ev.Body["message"]?.ToString(), ToolTipIcon.Warning), null);
                break;
        }
    }

    private void OpenStudio(string? arg)
    {
        var exe = Path.Combine(_baseDir, "TrayControlDeck.Studio.exe");
        if (!File.Exists(exe)) { MessageBox.Show("Studio 실행 파일을 찾을 수 없습니다: " + exe, "TRAY Control Deck"); return; }
        try { Process.Start(new ProcessStartInfo(exe, arg ?? "") { UseShellExecute = false }); } catch (Exception ex) { _engine.Log.Error("tray", "STUDIO_START_FAILED", ex.Message); }
    }

    public void ExitEngine()
    {
        if (_exiting) return;
        _exiting = true;
        _engine.Macros.CancelAll();
        _icon.Visible = false;
        _icon.Dispose();
        ExitThread();
    }
}
