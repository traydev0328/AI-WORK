// PREVIEW-ONLY mock of the native bridge (TrayNative). Not packaged in the APK. Values below are fake preview data.
(function () {
  const params = new URLSearchParams(location.search);
  const scenario = params.get('s') || 'deck';
  const profile = window.__PROFILE__;
  const now = () => Date.now();
  const ids = ['cpu.usage.total','gpu.nv.0.load','gpu.nv.0.temp','mem.load','mem.used','gpu.nv.0.memUsed','gpu.nv.0.memTotal','gpu.nv.0.power','net.total.rx','net.total.tx','disk.total.read','disk.total.write','game.fps','game.low1','game.frametime','sys.uptime','cpu.temp.package','proc.top'];
  const units = {'cpu.usage.total':'%','gpu.nv.0.load':'%','gpu.nv.0.temp':'°C','mem.load':'%','mem.used':'B','gpu.nv.0.memUsed':'B','gpu.nv.0.memTotal':'B','gpu.nv.0.power':'W','net.total.rx':'B/s','net.total.tx':'B/s','disk.total.read':'B/s','disk.total.write':'B/s','game.fps':'','game.low1':'','game.frametime':'ms','sys.uptime':'s','cpu.temp.package':'°C','proc.top':''};
  const catalog = Object.fromEntries(ids.map(i => [i, { name: i, unit: units[i], group: '', status: 'OK' }]));
  const base = {'cpu.usage.total':[23,9],'gpu.nv.0.load':[61,15],'gpu.nv.0.temp':[64,2],'mem.load':[47,1],'mem.used':[15.2e9,1e8],'gpu.nv.0.memUsed':[3.1e9,1e7],'gpu.nv.0.memTotal':[8e9,0],'gpu.nv.0.power':[96,12],'net.total.rx':[2.4e6,1.2e6],'net.total.tx':[3.1e5,1e5],'disk.total.read':[5.5e6,3e6],'disk.total.write':[1.2e6,8e5],'game.fps':[144,10],'game.low1':[97,3],'game.frametime':[6.9,.6],'sys.uptime':[93000,0]};
  const val = (id, k) => { const b = base[id]; return b ? b[0] + b[1] * Math.sin(k / 7 + id.length) : null; };
  window.TrayNative = {
    call(method, argsJson) {
      const args = JSON.parse(argsJson || '[]');
      if (method === 'ready') return JSON.stringify({
        link: scenario === 'pair' ? { state: 'UNPAIRED', ko: '페어링 필요', canControl: false, paired: false, host: null } : { state: scenario === 'offline' ? 'OFFLINE' : 'ONLINE', ko: scenario === 'offline' ? '오프라인' : '연결됨', canControl: scenario !== 'offline', paired: true, host: 'TRAY-PC', error: scenario === 'offline' ? { message: 'PC에 연결할 수 없습니다.' } : null },
        profile: scenario === 'pair' ? null : profile, catalog, appState: { audio: { volume: 42, muted: false }, mic: { muted: true } },
        media: { title: 'Midnight City', artist: 'M83', status: 'Playing', positionSec: 83, durationSec: 243, positionAt: new Date().toISOString(), rate: 1 },
        device: { battery: 78, charging: true, thermal: 0 }, prefs: { lastPage: params.get('page') || null } });
      if (method === 'subscribe') {
        const sub = args[0];
        setTimeout(() => { const hist = {}; for (const id of sub) if (base[id]) hist[id] = Array.from({ length: 120 }, (_, k) => [now() - (120 - k) * 1000, val(id, k)]); window.deck.emit('teleHist', hist);
          const t = {}; for (const id of sub) { if (base[id]) t[id] = { v: val(id, 120), ts: now() }; else if (id === 'cpu.temp.package') t[id] = { v: null, s: 'PERMISSION_REQUIRED', ts: now() }; else if (id === 'proc.top') t[id] = { v: 3, ts: now(), t: 'chrome              4.2%   1520 MiB\nCode                2.9%    980 MiB\nobs64               1.8%    410 MiB' }; } window.deck.emit('tele', t); }, 50);
        if (args[1]) setInterval(() => window.deck.emit('spectrum', Array.from({ length: 32 }, (_, i) => Math.max(0, .75 - i / 50 + .2 * Math.sin(now() / 180 + i)))), 60);
        return '{}';
      }
      if (method === 'info') return JSON.stringify({ hostName: 'TRAY-PC', addresses: '192.168.0.10 : 43728', fingerprint: 'WERC8GMRZGE196QVYK49JVXS4G', wol: 'D8:BB:C1:12:34:56', app: '1.1.0 (2)', device: 'Preview', display: '', cache: '' });
      if (method === 'invoke') { const id = args[0]; window.deck.emit('runs', { [id]: { state: 'PENDING' } }); setTimeout(() => window.deck.emit('runs', { [id]: { state: id === 't-mute' ? 'FAILED' : 'SUCCESS', message: '이 PC에서 지원하지 않습니다' } }), 400); return '{}'; }
      return '{}';
    }
  };
})();
