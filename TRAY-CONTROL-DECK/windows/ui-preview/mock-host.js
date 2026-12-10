// PREVIEW ONLY — stands in for the WebView2 host + Engine so the Studio UI can be rendered in plain Chromium for screenshots.
// Values below are sample data for layout checks; the shipped Studio never loads this file.
(() => {
  const profile = window.__PROFILE__, actions = window.__ACTIONS__;
  // preview-only sample macro (sample-macro) so the flow editor has branches/loops to draw
  if (profile && !(profile.macros || []).length) {
    const a0 = profile.actions[0]?.actionId, a1 = profile.actions[1]?.actionId;
    const st = (o) => ({ kind: 'action', delayMs: 0, count: 1, timeoutMs: 30000, onFailure: 'STOP', retries: 2, ...o });
    profile.macros = [{ macroId: 'sample-macro', name: '방송 시작 루틴', timeoutSec: 300, allowLongRunning: false, steps: [
      st({ stepId: 's1', kind: 'action', actionId: a0 }), st({ stepId: 's2', kind: 'delay', delayMs: 1500 }),
      st({ stepId: 's3', kind: 'condition', condition: { field: 'time.hour', op: 'ge', value: 18 }, then: [st({ stepId: 's4', kind: 'page', pageId: 'media' })], else: [st({ stepId: 's5', kind: 'log', message: '낮 방송' })] }),
      st({ stepId: 's6', kind: 'loop', count: 3, body: [st({ stepId: 's7', kind: 'action', actionId: a1 }), st({ stepId: 's8', kind: 'delay', delayMs: 500 })] }),
      st({ stepId: 's9', kind: 'confirm', message: '녹화를 시작할까요?' })] }];
  }
  const tk = (o) => ({ background: '#11151F', surface: '#1A2030', surfaceAlt: '#232B3E', text: '#F2F5FA', textDim: '#9AA6BD', accent: '#4F7EFF', success: '#3CCB7F', warning: '#F5B23C', danger: '#F2545B', radius: 18, spacing: 10, shadow: 2, glow: false, rgb: false, outline: false, fontScale: 1, light: false, ...o });
  const themes = window.__THEMES__ || [
    { themeId: 'classic', name: 'CLASSIC DARK', tokens: tk({ textDim: '#98A3B8' }), motion: { pageTransition: 'slide', durationMs: 220, pressScale: .96 } },
    { themeId: 'white', name: 'PREMIUM WHITE', tokens: tk({ background: '#F4F6FA', surface: '#FFFFFF', surfaceAlt: '#EBEEF5', text: '#141A26', textDim: '#5E6A80', accent: '#4276E5', success: '#1FA463', warning: '#D98A00', danger: '#D93A42', radius: 22, light: true }), motion: { pageTransition: 'spring', durationMs: 240, pressScale: .97 } },
    { themeId: 'rgb', name: 'EXTREME RGB', tokens: tk({ background: '#160F28', surface: '#21173A', surfaceAlt: '#2C1F4D', text: '#F7F2FF', textDim: '#B5A6D6', accent: '#B15CFF', radius: 16, glow: true, rgb: true, outline: true }), motion: { pageTransition: 'parallax', durationMs: 260, pressScale: .95 } },
    { themeId: 'futuristic', name: 'FUTURISTIC', tokens: tk({ background: '#071C28', surface: '#0B2636', surfaceAlt: '#0F3245', text: '#E2FBFF', textDim: '#7FB4C2', accent: '#39CED9', radius: 6, glow: true, outline: true }), motion: { pageTransition: 'fade', durationMs: 200, pressScale: .97 } },
  ];
  const sensors = [['cpu.usage.total', 'CPU 전체 사용률', 'CPU', '%'], ['cpu.usage.core.0', 'CPU 코어 0', 'CPU', '%'], ['cpu.clock.avg', 'CPU 평균 클럭', 'CPU', 'MHz'], ['cpu.temp.package', 'CPU 패키지 온도', 'CPU', '°C', 'PERMISSION_REQUIRED'],
    ['mem.load', '메모리 사용률', '메모리', '%'], ['mem.used', '사용 중 메모리', '메모리', 'B'], ['gpu.nv.0.load', 'GPU 사용률 (RTX)', 'GPU', '%'], ['gpu.nv.0.temp', 'GPU 온도', 'GPU', '°C'], ['gpu.nv.0.power', 'GPU 전력', 'GPU', 'W'],
    ['net.rx', '네트워크 수신', '네트워크', 'B/s'], ['net.tx', '네트워크 송신', '네트워크', 'B/s'], ['disk.c.free', 'C: 여유 공간', '디스크', 'B'], ['sys.uptime', '가동 시간', '시스템', 's'], ['board.fan.1', '시스템 팬 1', '보드', 'RPM', 'UNSUPPORTED']]
    .map(([id, name, group, unit, status]) => ({ id, name, group, unit, status: status || 'OK', reason: status === 'PERMISSION_REQUIRED' ? '관리자 센서 도우미 필요' : status ? '이 하드웨어에서 지원 안 됨' : undefined }));
  let t = 0;
  const val = id => { t += .07; const base = { 'cpu.usage.total': 34, 'cpu.usage.core.0': 51, 'cpu.clock.avg': 4280, 'mem.load': 61, 'mem.used': 19.6e9, 'gpu.nv.0.load': 72, 'gpu.nv.0.temp': 64, 'gpu.nv.0.power': 211, 'net.rx': 2.4e6, 'net.tx': 3.1e5, 'disk.c.free': 412e9, 'sys.uptime': 93811 }[id] ?? 10; return base * (1 + Math.sin(t + id.length) * .12); };
  const now = Date.now();
  const status = { version: '1.1.0', protocol: 1, hostName: 'TRAY-DESKTOP', port: 43728, addresses: ['192.168.0.24'], remotePaused: false, automationPaused: false, activeName: profile.name, activeProfile: profile.profileId, revision: 7, currentPage: 'main', manualPinned: false, dataRoot: 'C:\\Users\\tray\\AppData\\Local\\TRAY Control Deck',
    sessions: [{ name: 'Galaxy Tab S6 Lite', address: '192.168.0.31', rttMedian: 4.2, rttP95: 9.8, ackRevision: 7, page: 'main', deviceState: { battery: 86, charging: true } }] };
  const engine = {
    'status.get': () => status, 'profile.getDraft': () => structuredClone(profile), 'profile.saveDraft': () => true, 'profile.apply': () => ({ ok: true, revision: ++status.revision }),
    'sensors.catalog': () => ({ sensors }), 'sensors.snapshot': p => ({ sensors: (p.ids || []).map(id => { const s = sensors.find(x => x.id === id); return s ? { id, status: s.status, v: s.status === 'OK' ? val(id) : null } : { id, status: 'UNAVAILABLE' }; }) }),
    'sensors.health': () => [{ provider: 'PerfCounter', ok: true, sensorCount: 64, message: '정상', lastReadMs: 3 }, { provider: 'NVML', ok: true, sensorCount: 18, message: 'NVIDIA 드라이버 566', lastReadMs: 2 }, { provider: 'LHM', ok: false, sensorCount: 0, message: '관리자 센서 도우미 미설치', lastReadMs: 0 }, { provider: 'PresentMon', ok: true, sensorCount: 4, message: '대기 (게임 없음)', lastReadMs: 0 }],
    'sensors.recorded.get': () => ['cpu.usage.total', 'gpu.nv.0.temp'], 'sensors.history': () => Array.from({ length: 240 }, (_, i) => [now - (240 - i) * 15000, i > 120 && i < 132 ? null : 40 + 20 * Math.sin(i / 14) + 8 * Math.sin(i / 3)]),
    'audit.recent': () => [['pairing', 'DEVICE_APPROVED', 'Galaxy Tab S6 Lite'], ['sync', 'PROFILE_ACK', 'r7'], ['profile', 'PROFILE_APPLIED', 'r7 Studio 적용'], ['network', 'SESSION_OPEN', '192.168.0.31'], ['backup', 'BACKUP_CREATED', 'auto 2.1 MiB'], ['alert', 'GPU_TEMP_HIGH', 'gpu.nv.0.temp 84°C 10s', 'warn']]
      .map(([category, code, details, severity], i) => ({ ts: new Date(now - i * 420000).toISOString(), category, code, details, severity: severity || 'info' })),
    'apps.list': () => [['Visual Studio Code', 'C:\\Program Files\\Microsoft VS Code\\Code.exe'], ['Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'], ['Discord', 'Discord.Discord'], ['Steam', 'C:\\Program Files (x86)\\Steam\\steam.exe'], ['OBS Studio', 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe'], ['Spotify', 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify']]
      .map(([name, launchTarget]) => ({ name, launchTarget, launchType: launchTarget.includes('!') || !launchTarget.includes('\\') ? 'aumid' : 'path', installed: true })),
    'assets.list': () => [], 'assets.usage': () => [], 'helper.status': () => ({ installed: false, running: false }),
    'automation.log': () => [{ utc: new Date(now - 60000).toISOString(), ruleName: '게임 실행 시 게이밍 페이지', event: 'process.started eldenring', decision: 'MATCHED', detail: '→ 페이지 gaming' }, { utc: new Date(now - 30000).toISOString(), ruleName: '게임 실행 시 게이밍 페이지', event: 'process.started eldenring', decision: 'SKIPPED_COOLDOWN', detail: '' }],
    'pairing.pending': () => [], 'pairing.start': () => ({ qr: 'traydeck://pair?v=1&h=192.168.0.24&p=43728&fp=PREVIEW', expiresAt: new Date(Date.now() + 120000).toISOString(), addresses: ['192.168.0.24'], port: 43728, fingerprint: 'SHA256:9F:2C:…:41 (preview)', shortCode: '482 913' }),
    'devices.list': () => [{ deviceId: 'd1', name: 'Galaxy Tab S6 Lite', model: 'SM-P610', online: true, pairedAt: '2026-11-20T10:00:00Z', lastSeen: new Date().toISOString(), lastAddress: '192.168.0.31' }, { deviceId: 'd2', name: 'Pixel 7', model: 'GVU6C', online: false, pairedAt: '2026-11-21T10:00:00Z', lastSeen: '2026-11-26T21:13:00Z', lastAddress: '192.168.0.40' }],
    'network.diagnostics': () => ({ port: 43728, addresses: ['192.168.0.24'], mdns: '광고 중 (_traydeck._tcp)', sessions: 1 }), 'wol.adapters': () => [{ id: 'eth0', name: 'Realtek PCIe 2.5GbE', mac: 'D8:BB:C1:..', type: 'Ethernet', iPv4: '192.168.0.24' }], 'settings.get': p => ({ 'network.port': 43728, 'automation.manualGraceSec': 30, 'history.rawHours': 24, 'history.aggDays': 30 }[p.key] ?? null),
    'storage.usage': () => ({ dataRoot: status.dataRoot, db: 5.2e6, assets: 182e6, backups: 41e6, logs: 3.3e6, telemetryRows: 86400 }), 'backup.list': () => [{ backupId: 'b1', createdAt: new Date(now - 3600e3).toISOString(), kind: 'auto', bytes: 2.1e6, ok: true }, { backupId: 'b2', createdAt: new Date(now - 86400e3).toISOString(), kind: 'manual', bytes: 2.0e6, ok: true }],
    'logs.tail': () => ['{"t":"2026-11-28T09:00:01Z","level":"Information","msg":"engine started"}', '{"t":"2026-11-28T09:00:02Z","level":"Warning","msg":"LHM provider unavailable"}'], 'ledger.recent': () => [], 'autostart.get': () => true, 'profile.list': () => [{ profileId: 'default', name: profile.name, active: true, activeRevision: 7 }, { profileId: 'gaming', name: '게이밍 조작대', active: false, activeRevision: 3 }],
  };
  const handlers = new Set();
  const reply = m => setTimeout(() => handlers.forEach(fn => fn({ data: m })), 5);
  window.chrome = { webview: {
    addEventListener: (_, fn) => handlers.add(fn),
    postMessage: ({ id, op, args }) => {
      try {
        let r;
        if (op === 'init') r = { studioVersion: '1.1.0', protocol: 1, defaultPort: 43728, startPage: window.__START__ || 'home', connected: true, catalog: { actions, themes, themeIds: themes.map(t => t.themeId), tileKinds: [], controls: [] } };
        else if (op === 'engine.connect') r = true;
        else if (op === 'engine') { const f = engine[args.method]; r = f ? f(args.params || {}) : null; }
        else if (op === 'profile.validate') r = [];
        else if (op === 'qr') r = 'data:image/svg+xml,' + encodeURIComponent(qrSvg());
        else r = null;
        reply({ id, ok: true, result: r });
      } catch (e) { reply({ id, ok: false, error: String(e) }); }
    },
  } };
  window.__mockEmit = (event, body) => reply({ event, body });
  // decorative stand-in pattern (not a scannable code) for layout screenshots
  function qrSvg() { let s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"><rect width="29" height="29" fill="#fff"/>'; let x = 7; for (let i = 0; i < 29; i++) for (let j = 0; j < 29; j++) { x = (x * 1103515245 + 12345) & 0x7fffffff; const f = (i < 8 && j < 8) || (i < 8 && j > 20) || (i > 20 && j < 8); const fin = f && !((i % 21 > 0 && i % 21 < 6 && j % 21 > 0 && j % 21 < 6) && !(i % 21 > 1 && i % 21 < 5 && j % 21 > 1 && j % 21 < 5)); if ((f ? fin : (x >> 8) & 1)) s += `<rect x="${j}" y="${i}" width="1" height="1" fill="#0a0e1a"/>`; } return s + '</svg>'; }
})();
