// Renders the NSIS installer bitmaps (welcome/finish side panel 164x314, header 150x57) from HTML with Chromium.
// Usage: node installer/art/render.js  → assets/icons/installer-side.bmp, installer-header.bmp (24-bit BMP via Python/Pillow)
const { chromium } = require('playwright'); const path = require('path'); const { execFileSync } = require('child_process');
const logo = (s, g, last = '#eef2fb') => `<div style="display:grid;grid-template-columns:1fr 1fr;gap:${g}px;width:${s}px;height:${s}px">${['#5b8cff', '#3fd6e0', '#b26bff', last].map(c => `<b style="border-radius:28%;background:${c};box-shadow:0 0 ${s / 3}px ${c}88"></b>`).join('')}</div>`;
const base = `*{margin:0;box-sizing:border-box}body{width:W;height:H;overflow:hidden;font-family:"Noto Sans KR","Segoe UI",sans-serif;color:#eef2fb;background:#070a12;position:relative}
.a{position:absolute;border-radius:50%;filter:blur(28px)}`;
const side = `<style>${base.replace('W', '164px').replace('H', '314px')}</style>
<div class="a" style="width:180px;height:180px;left:-60px;top:-40px;background:#5b8cff;opacity:.55"></div>
<div class="a" style="width:160px;height:160px;right:-70px;top:120px;background:#b26bff;opacity:.45"></div>
<div class="a" style="width:160px;height:160px;left:-20px;bottom:-90px;background:#3fd6e0;opacity:.35"></div>
<div style="position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.05) 1px,transparent 1px);background-size:16px 16px;mask-image:linear-gradient(#000,transparent 75%)"></div>
<div style="position:absolute;left:22px;top:42px">${logo(54, 6)}</div>
<div style="position:absolute;left:22px;top:124px"><div style="font-size:25px;font-weight:800;letter-spacing:.2em">TRAY</div>
<div style="font-size:10.5px;letter-spacing:.24em;color:#9fb6ff;margin-top:2px;font-weight:700">CONTROL DECK</div>
<div style="width:34px;height:3px;border-radius:3px;margin-top:12px;background:linear-gradient(90deg,#5b8cff,#b26bff)"></div>
<div style="font-size:10px;color:#93a0bb;margin-top:12px;line-height:1.55">PC ↔ 태블릿<br>스트림덱 · 실시간 모니터</div></div>
<div style="position:absolute;left:22px;bottom:18px;font-size:9px;color:#6c7894;letter-spacing:.12em">VERSION 1.2.0</div>`;
const header = `<style>${base.replace('W', '150px').replace('H', '57px')}body{background:#fff}</style>
<div style="position:absolute;right:12px;top:11px;display:flex;align-items:center;gap:8px">${logo(30, 3, '#1c2540')}<div><div style="font-size:13px;font-weight:800;letter-spacing:.18em;color:#121826">TRAY</div><div style="font-size:7.5px;letter-spacing:.16em;color:#4673f0;font-weight:700">CONTROL DECK</div></div></div>`;
(async () => {
  const b = await chromium.launch();
  for (const [name, html, w, h] of [['installer-side', side, 164, 314], ['installer-header', header, 150, 57]]) {
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    await p.setContent(html); await p.waitForTimeout(200);
    const png = path.join(__dirname, name + '.png'); await p.screenshot({ path: png });
    execFileSync('python3', ['-c', `from PIL import Image;Image.open(${JSON.stringify(png)}).convert('RGB').save(${JSON.stringify(path.resolve(__dirname, '../../assets/icons/' + name + '.bmp'))})`]);
  }
  await b.close(); console.log('ok');
})();
