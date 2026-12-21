// v1.0.58 修复验证（headless Chrome + CDP）：
//  1) 重污染应急：一厂一策看板 tab 存在且有 4 家企业 × 3 级措施；减排量看板显示真实基准/预测
//  2) 模块考核落实单：详情签字图不再「加载失败」
//  3) 合理化建议：详情现场照片不再「加载失败」
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { startStaticServer } = require('../static_server');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '..', '_e2e_out');
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const CDP_PORT = 9348;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.handlers = new Map();
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      } else if (m.method) (this.handlers.get(m.method) || []).forEach(h => h(m.params));
    };
  }
  on(m, fn) { if (!this.handlers.has(m)) this.handlers.set(m, []); this.handlers.get(m).push(fn); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 40000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('页面异常: ' + ((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text));
    return r.result && r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { server, port } = await startStaticServer(path.join(ROOT, 'app'));
  const base = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e_fix58-'));
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--window-size=1440,1000', `--user-data-dir=${dir}`, `--remote-debugging-port=${CDP_PORT}`, 'about:blank'], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      const l = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      target = l.find(t => t.type === 'page');
      if (target) break;
    } catch (e) {}
  }
  if (!target) { console.error('FAIL: chrome target not found'); process.exit(2); }
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable');

  const uncaught = [];
  cdp.on('Runtime.exceptionThrown', p => {
    uncaught.push(String(((p.exceptionDetails || {}).exception || {}).description || (p.exceptionDetails || {}).text).slice(0, 300));
  });

  let pass = 0, fail = 0;
  function check(step, ok, detail) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${ok ? '' : '  -> ' + JSON.stringify(detail).slice(0, 400)}`);
    ok ? pass++ : fail++;
  }
  async function shot(name) {
    try {
      const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, name), Buffer.from(s.data, 'base64'));
    } catch (e) {}
  }
  const clickText = (sel, text) => `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => (x.innerText || '').includes(${JSON.stringify(text)})); if (el) { el.click(); return true; } return false; })()`;

  await cdp.send('Page.navigate', { url: base + '/' });
  await sleep(3000);
  await cdp.eval(`(() => {
    const inputs = [...document.querySelectorAll('.login-card input')];
    const setVal = (el, v) => { const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; s.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    if (inputs.length >= 2) { setVal(inputs[0], 'admin'); setVal(inputs[1], '123456'); return true; }
    return false;
  })()`);
  await sleep(400);
  await cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find(x => /登\\s*录/.test(x.innerText || '')); if (b) b.click(); return !!b; })()`);
  let loggedIn = false;
  for (let i = 0; i < 30; i++) { await sleep(900); if (await cdp.eval(`!!document.querySelector('.menu .menu-item')`)) { loggedIn = true; break; } }
  check('登录成功（admin）', loggedIn);
  await sleep(1200);

  // ---------- 1. 重污染应急：一厂一策看板 + 减排量看板 ----------
  uncaught.length = 0;
  await cdp.eval(`(() => { location.hash = '#/emergency'; return true; })()`);
  await sleep(3500);
  let r = await cdp.eval(`(() => {
    const tabs = [...document.querySelectorAll('.el-tabs__item')].map(x => (x.innerText || '').trim());
    return { tabs };
  })()`);
  const planTab = (r.tabs || []).find(t => t.indexOf('一厂一策看板') === 0);
  check('存在「一厂一策看板」页签', !!planTab, r.tabs);

  if (planTab) {
    await cdp.eval(clickText('.el-tabs__item', '一厂一策看板'));
    await sleep(1200);
    r = await cdp.eval(`(() => {
      const pane = [...document.querySelectorAll('.el-tab-pane')].find(p => p.style.display !== 'none' && p.querySelector('.em-plan-list'));
      if (!pane) return { cards: 0 };
      const cards = [...pane.querySelectorAll('.em-plan-card')];
      return {
        cards: cards.length,
        names: cards.map(c => (c.querySelector('.em-plan-name') || {}).innerText || ''),
        levels: cards.map(c => c.querySelectorAll('.em-lv').length),
        filled: cards.map(c => [...c.querySelectorAll('.em-lv-table tr')].slice(1).filter(tr => { const tds = tr.querySelectorAll('td'); return tds.length === 2 && (tds[1].innerText || '').trim() !== '—'; }).length),
        title: (cards[0] && cards[0].querySelector('.em-lv-title') ? cards[0].querySelector('.em-lv-title').innerText : '')
      };
    })()`);
    check('一厂一策看板渲染 4 家企业', r.cards === 4, r);
    check('每家企业 3 级措施表且 4 环节有真实措施', r.levels && r.levels.every(n => n === 3) && r.filled && r.filled.every(n => n === 12), r.filled);
    await shot('v1058_plan_board.png');
  }

  uncaught.length = 0;
  await cdp.eval(clickText('.el-tabs__item', '减排量看板'));
  await sleep(900);
  r = await cdp.eval(`(() => {
    const pane = [...document.querySelectorAll('.el-tab-pane')].find(p => p.style.display !== 'none' && p.querySelector('.em-board'));
    if (!pane) return { zones: 0 };
    const zones = [...pane.querySelectorAll('.em-zone')];
    const firstRows = zones[0] ? [...zones[0].querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => (td.innerText || '').trim())) : [];
    return {
      zones: zones.length,
      empty: !!pane.querySelector('.el-empty'),
      win: [...pane.querySelectorAll('.em-board-win span')].map(s => s.innerText),
      firstZone: zones[0] ? zones[0].querySelector('.em-zone-name').innerText : '',
      firstRows,
      note: (pane.querySelector('.em-board-note') || {}).innerText || ''
    };
  })()`);
  check('减排量看板显示 6 个厂区板块（非空态）', r.zones === 6 && !r.empty, { zones: r.zones, empty: r.empty });
  check('股份 基准=12.500 / 预测=10.625（真实基准数据）', r.firstRows && r.firstRows[0] && r.firstRows[0][1] === '12.500' && r.firstRows[1] && r.firstRows[1][1] === '10.625', r.firstRows);
  check('显示基准区间与应急区间', Array.isArray(r.win) && r.win.some(t => t.includes('基准数据区间')) && r.win.some(t => t.includes('应急区间')), r.win);
  check('减排量看板无未捕获异常', uncaught.length === 0, uncaught[0]);
  await shot('v1058_reduction_board.png');

  // ---------- 2. 模块考核落实单：签字图 ----------
  uncaught.length = 0;
  await cdp.eval(`(() => { location.hash = '#/assessments'; return true; })()`);
  await sleep(3500);
  // 列表第一页可能有多条无签字记录：逐条打开，直到找到带签字图的详情
  r = await cdp.eval(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const rows = [...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    for (let i = 0; i < rows.length; i++) {
      const tr = document.querySelectorAll('.el-table__body-wrapper tbody tr')[i];
      const btn = tr && [...tr.querySelectorAll('button')].find(b => (b.innerText || '').includes('详情'));
      if (!btn) continue;
      btn.click();
      await sleep(1800);
      const dialog = [...document.querySelectorAll('.el-dialog')].find(d => (d.innerText || '').includes('落实单详情') && d.offsetParent !== null);
      if (!dialog) continue;
      const imgs = [...dialog.querySelectorAll('img')].filter(im => { const s = im.getAttribute('src') || ''; return /^https?:|^data:/.test(s); });
      if (imgs.length) {
        await sleep(600);
        const imgs2 = [...dialog.querySelectorAll('img')].filter(im => { const s = im.getAttribute('src') || ''; return /^https?:|^data:/.test(s); });
        return { clicked: true, rows: rows.length, report: (dialog.innerText || '').slice(0, 40),
          imgCount: imgs2.length,
          loaded: imgs2.map(im => ({ ok: im.complete && im.naturalWidth > 0, w: im.naturalWidth, src: (im.getAttribute('src') || '').slice(0, 40) })),
          failedText: (dialog.innerText || '').includes('加载失败') };
      }
      const back = [...dialog.querySelectorAll('button')].find(x => (x.innerText || '').includes('返回'));
      if (back) back.click();
      await sleep(700);
    }
    return { clicked: false, rows: rows.length, head: (document.body.innerText || '').slice(0, 200) };
  })()`);
  check('落实单详情签字图已加载（非「加载失败」）', r.clicked && r.imgCount > 0 && r.loaded.some(x => x.ok) && !r.failedText, r);
  check('落实单详情无未捕获异常', uncaught.length === 0, uncaught[0]);
  await shot('v1058_assessment_sign.png');

  // ---------- 3. 合理化建议：现场照片 ----------
  uncaught.length = 0;
  await cdp.eval(`(() => { const d = [...document.querySelectorAll('.el-dialog')].find(x => (x.innerText || '').includes('落实单详情')); const b = d && [...d.querySelectorAll('button')].find(x => (x.innerText || '').includes('返回')); if (b) b.click(); return !!b; })()`);
  await sleep(600);
  await cdp.eval(`(() => { location.hash = '#/suggestions'; return true; })()`);
  await sleep(3000);
  r = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    const tr = rows.find(x => (x.innerText || '').includes('安装变压器'));
    const btn = tr && [...tr.querySelectorAll('button')].find(b => (b.innerText || '').includes('详情'));
    if (btn) { btn.click(); return { clicked: true, rows: rows.length }; }
    return { clicked: false, rows: rows.length, head: (document.body.innerText || '').slice(0, 200) };
  })()`);
  check('合理化建议列表打开「安装变压器」详情', r.clicked, r);
  await sleep(3000);
  r = await cdp.eval(`(() => {
    const dialog = [...document.querySelectorAll('.el-dialog')].find(d => (d.innerText || '').includes('建议详情'));
    if (!dialog) return { found: false };
    const imgs = [...dialog.querySelectorAll('img')].filter(im => { const s = im.getAttribute('src') || ''; return /^https?:|^data:/.test(s); });
    return {
      found: true,
      imgCount: imgs.length,
      loaded: imgs.map(im => ({ ok: im.complete && im.naturalWidth > 0, w: im.naturalWidth, src: (im.getAttribute('src') || '').slice(0, 45) })),
      failedText: (dialog.innerText || '').includes('加载失败')
    };
  })()`);
  check('建议详情现场照片已加载（非「加载失败」）', r.found && r.imgCount >= 2 && r.loaded.every(x => x.ok) && !r.failedText, r);
  check('建议详情无未捕获异常', uncaught.length === 0, uncaught[0]);
  await shot('v1058_suggestion_photos.png');

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  fs.writeFileSync(path.join(OUT, '_v1058_fix_result.json'), JSON.stringify({ pass, fail }, null, 1));
  cdp.close(); chrome.kill(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL(e2e):', e.stack || e.message); process.exit(2); });
