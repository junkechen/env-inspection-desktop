// 风险排查「单号/名称」友好标题验证（node build/_e2e_checklist_title.cjs）
// 背景：云端 checklist_tasks 无 title/name 字段，v1.0.50 前主行恒回退显示原始
//       taskKey 哈希串（如 56ba808e..._random_2026-12-ENV），与 APK 不一致。
// 修复（v1.0.51）：主行 = 车间 · 频次标签（对齐 APK checklist_screen 标题规则），
//       周期列改用真实存在的 periodKey/dueDate 字段（原 periodStart/deadline 恒空）。
// 断言：
//  1) 登录成功进入 #/checklist
//  2) 第一列主行匹配「XX车间 · (双随机|日检|每周|双周|月度)」且不含 32 位哈希
//  3) 周期列出现 periodKey 模式（2026-12 / 2026-W50 / 2026-12-09）而非恒 '—'
//  4) 状态列出现「待检查」等中文状态（compensated=已补检 口径对齐）
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { startStaticServer } = require('../static_server');

const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const CDP_PORT = 9343;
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
  close() { try { this.ws.close(); } catch (e) { } }
}

(async () => {
  const { server, port } = await startStaticServer(path.join(ROOT, 'app'));
  const base = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e_ck-'));
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--window-size=1440,900', `--user-data-dir=${dir}`, `--remote-debugging-port=${CDP_PORT}`, 'about:blank'], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      const l = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      target = l.find(t => t.type === 'page');
      if (target) break;
    } catch (e) { }
  }
  if (!target) { console.error('FAIL: chrome target not found'); process.exit(2); }
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable');

  let pass = 0, fail = 0;
  function check(step, ok, detail) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${ok ? '' : '  -> ' + JSON.stringify(detail).slice(0, 400)}`);
    ok ? pass++ : fail++;
  }

  await cdp.send('Page.navigate', { url: base + '/' });
  await sleep(3000);
  await cdp.eval(`(() => {
    const inputs = [...document.querySelectorAll('.login-card input')];
    if (inputs.length < 2) return false;
    const setVal = (el, v) => {
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setVal(inputs[0], '邴景国');
    setVal(inputs[1], '123456');
    return true;
  })()`);
  await sleep(400);
  await cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find(x => /登\\s*录/.test(x.innerText || '')); if (b) b.click(); return !!b; })()`);
  let loggedIn = false;
  for (let i = 0; i < 30; i++) {
    await sleep(900);
    if (await cdp.eval(`!!document.querySelector('.menu .menu-item')`)) { loggedIn = true; break; }
  }
  check('登录成功', loggedIn);
  await sleep(1500);

  await cdp.eval(`(() => { location.hash = '#/checklist'; return true; })()`);
  await sleep(6000); // 等表格数据加载（网关往返 + 渲染）

  const probe = await cdp.eval(`(() => {
    const txt = (document.getElementById('app') || {}).innerText || '';
    const rows = [...document.querySelectorAll('.el-table__body-wrapper .el-table__row')];
    // 第一列「单号/名称」：主行（首行文本）应等于「车间 · 频次标签」
    const firstCol = rows.map(r => {
      const td = r.querySelector('td');
      return td ? (td.innerText || '').trim() : '';
    });
    const titles = firstCol.map(c => (c.split('\\n')[0] || '').trim()).filter(Boolean);
    const HASH = /^[0-9a-f]{16,}_/;
    const titleOk = titles.length > 0
      && titles.some(t => /(车间|部|科) · (双随机|日检|每周|双周|月度)/.test(t))
      && !titles.some(t => HASH.test(t));
    // 周期列：第 7 列（索引 6，前面依次是 单号/类型/业务线/等级/检查人/批次），
    // 应出现 periodKey 模式而非恒 '—'
    const periodCells = rows.map(r => {
      const tds = r.querySelectorAll('td');
      return tds[6] ? (tds[6].innerText || '').trim() : '';
    });
    const periodOk = periodCells.length > 0
      && periodCells.some(c => /截止 2026-/.test(c));
    return {
      rowCount: rows.length,
      titles: titles.slice(0, 6),
      periodCells: periodCells.slice(0, 4),
      titleOk, periodOk,
      hasStatus: /待检查|已完成|已免检|已补检/.test(txt),
      hasErr: /加载失败|页面加载失败/.test(txt)
    };
  })()`);
  console.log('probe:', JSON.stringify(probe, null, 1));
  check('风险排查页渲染（无加载错误）', probe.rowCount > 0 && !probe.hasErr, probe);
  check('主行=「车间 · 频次」友好名（无哈希串）', probe.titleOk, probe.titles);
  check('周期列显示 periodKey/dueDate（原恒 —）', probe.periodOk, probe.periodCells);
  check('状态列中文口径（含待检查/已完成等）', probe.hasStatus, null);

  // 切「全部」状态 tab → 应出现双随机单的友好标题（用户截图报障场景）
  await cdp.eval(`(() => {
    const r = [...document.querySelectorAll('.el-radio-button__inner, .el-radio__label')]
      .find(x => /全部/.test(x.innerText || ''));
    if (r) r.click();
    return !!r;
  })()`);
  await sleep(4000);
  const probeAll = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.el-table__body-wrapper .el-table__row')];
    const titles = rows.map(r => {
      const td = r.querySelector('td');
      return td ? (td.innerText || '').trim().split('\\n')[0] : '';
    }).filter(Boolean);
    const HASH = /^[0-9a-f]{16,}_/;
    return {
      total: titles.length,
      randomTitles: titles.filter(t => t.includes('双随机')).slice(0, 4),
      hashLeak: titles.filter(t => HASH.test(t)).slice(0, 3)
    };
  })()`);
  check('双随机单标题=「车间 · 双随机」（全部 tab）',
    probeAll.randomTitles.length > 0 && !probeAll.hashLeak.length, probeAll);

  // ===== v1.0.52：数据层 flags 过滤一致性（node 侧拉云端 flags 复刻推导期望，比对页面渲染集合） =====
  const GW = 'https://anuanbu1-1-6gjqaydwd067dbb1-1421679372.ap-shanghai.app.tcloudbase.com/api';
  const ENVC = 'anuanbu1-1-6gjqaydwd067dbb1';
  async function rpc(action, extra = {}) {
    const res = await fetch(GW, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TCB-Env': ENVC },
      body: JSON.stringify(Object.assign({ action }, extra)) });
    return res.json();
  }
  const loginR = await rpc('login', { query: { username: '邴景国', name: '邴景国', password: '123456' } });
  const eUser = loginR.user || {};
  const cfgAll = (await rpc('query', { collection: 'appConfig' })).data || [];
  const flagsDoc = cfgAll.find((d) => d && d.key === 'feature_flags') || {};
  const flags = flagsDoc.flags || {};
  function nodeFlagOn(key) {
    const def = flags[key];
    if (!def) return true;
    if (def.enabled === false) return false;
    const scope = def.scope || 'all';
    if (scope === 'all') return true;
    if (scope === 'roles') return (def.roles || []).indexOf(eUser.role) >= 0;
    if (scope === 'users') { const list = def.users || []; return list.indexOf(eUser.username || '') >= 0 || list.indexOf(eUser.name || '') >= 0; }
    return true;
  }
  function nodeFlagAllows(t) {
    const bt = String(t.businessType || '').toUpperCase();
    if (t.freqType === 'random') return bt === 'SAFE' ? nodeFlagOn('double_random_safe') : nodeFlagOn('double_random_env');
    return bt === 'SAFE' ? nodeFlagOn('checklist_safe') : nodeFlagOn('checklist_env');
  }
  const allTasks = ((await rpc('getMyCheckTasks', { data: { status: 'all' } })).list || []);
  const expectedKeys = new Set(allTasks.filter(nodeFlagAllows).map((t) => t.taskKey));
  const pageKeys = [...new Set(await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.el-table__body-wrapper .el-table__row')];
    return rows.map(r => (r.innerText.match(/编号 (\\S+)/) || [])[1]).filter(Boolean);
  })()`))];
  const leaked = pageKeys.filter((k) => !expectedKeys.has(k));
  const missing = [...expectedKeys].filter((k) => !pageKeys.includes(k));
  const snap = {};
  ['checklist_safe', 'checklist_env', 'double_random_safe', 'double_random_env'].forEach((k) => {
    snap[k] = flags[k] ? (nodeFlagOn(k) ? 'on(' + (flags[k].scope || 'all') + ')' : 'off') : 'unset(on)';
  });
  console.log('flags 快照:', JSON.stringify(snap), '| 期望', expectedKeys.size, '单 / 页面', pageKeys.length, '单');
  check('被关业务线单据不泄漏（对齐 APK 数据口径）', leaked.length === 0, { leaked: leaked.slice(0, 5) });
  check('期望单据无缺失（全部 tab 集合相等）', missing.length === 0, { expected: expectedKeys.size, page: pageKeys.length, missing: missing.slice(0, 5) });

  try {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const out = path.join(ROOT, '..', '_e2e_out');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'checklist_title.png'), Buffer.from(shot.data, 'base64'));
    console.log('截图: _e2e_out/checklist_title.png');
  } catch (e) { }

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  cdp.close(); chrome.kill(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL(e2e):', e.message); process.exit(2); });
