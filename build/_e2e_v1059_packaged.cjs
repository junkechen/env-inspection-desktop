// v1.0.59 打包产物验证（真实 Electron + CDP）：
// 重点验证 admin 三类业务权限与 APK 一致、多按钮表格列宽与按钮显示，以及 v1.0.58 图片代理/看板回归。
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '..', '_e2e_out');
const EXE = path.join(ROOT, 'dist_release_v1059', 'win-unpacked', 'GZ环保巡查管理系统.exe');
const P = 9369;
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
  if (!fs.existsSync(EXE)) throw new Error('未找到打包产物: ' + EXE);
  fs.mkdirSync(OUT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg58-'));
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS; // 沙箱 shim 注入的 NODE_OPTIONS 对打包 Electron 无效且产生告警
  // --disable-gpu：RDP/无头会话里 GPU 进程起不来会导致 Electron FATAL 退出
  const child = spawn(EXE, ['--disable-gpu', '--no-sandbox', `--remote-debugging-port=${P}`, `--user-data-dir=${dir}`], { stdio: 'ignore', env });

  let target = null;
  for (let i = 0; i < 70; i++) {
    await sleep(1000);
    try {
      const l = await (await fetch(`http://127.0.0.1:${P}/json/list`)).json();
      target = l.find(t => t.type === 'page' && /^http:\/\/127\.0\.0\.1/.test(t.url));
      if (target) break;
    } catch (e) {}
  }
  if (!target) { console.log('FAIL  打包 Electron 未在 70s 内暴露页面'); child.kill(); process.exit(1); }
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
  const uncaught = [];
  cdp.on('Runtime.exceptionThrown', p => uncaught.push(String(((p.exceptionDetails || {}).exception || {}).description || (p.exceptionDetails || {}).text).slice(0, 300)));

  let pass = 0, fail = 0;
  function check(step, ok, detail) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${ok ? '' : '  -> ' + JSON.stringify(detail).slice(0, 400)}`);
    ok ? pass++ : fail++;
  }
  async function shot(name) {
    try { const s = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, name), Buffer.from(s.data, 'base64')); } catch (e) {}
  }
  const clickText = (sel, text) => `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => (x.innerText || '').includes(${JSON.stringify(text)})); if (el) { el.click(); return true; } return false; })()`;

  check('Electron 已注入 electronAPI（含 fetchImageUrl）', await cdp.eval(`!!(window.electronAPI && typeof window.electronAPI.fetchImageUrl === 'function')`));
  check('版本号读取为 1.0.59', (await cdp.eval(`window.electronAPI.getAppVersion()`)) === '1.0.59', await cdp.eval(`window.electronAPI.getAppVersion()`));

  console.log('STEP 等待登录卡片...');
  for (let i = 0; i < 20; i++) { await sleep(500); if (await cdp.eval(`document.querySelectorAll('.login-card input').length >= 2`)) break; }
  console.log('STEP 登录卡片就绪，填写账号');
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
  check('打包 Electron 登录成功', loggedIn);
  await sleep(1200);

  // 1) 重污染应急：看板
  uncaught.length = 0;
  await cdp.eval(`(() => { location.hash = '#/emergency'; return true; })()`);
  await sleep(4000);
  let r = await cdp.eval(`(() => {
    const tabs = [...document.querySelectorAll('.el-tabs__item')].map(x => (x.innerText || '').trim());
    return { tabs, hasPlan: tabs.some(t => t.indexOf('一厂一策看板') === 0) };
  })()`);
  check('Electron 应急页含「一厂一策看板」页签', r.hasPlan, r.tabs);
  await cdp.eval(clickText('.el-tabs__item', '一厂一策看板'));
  await sleep(1000);
  r = await cdp.eval(`(() => {
    const pane = [...document.querySelectorAll('.el-tab-pane')].find(p => p.style.display !== 'none' && p.querySelector('.em-plan-list'));
    const cards = pane ? [...pane.querySelectorAll('.em-plan-card')] : [];
    return { cards: cards.length, levels: cards.map(c => c.querySelectorAll('.em-lv').length) };
  })()`);
  check('Electron 一厂一策看板：4 家企业 × 3 级措施表', r.cards === 4 && r.levels.every(n => n === 3), r);
  await cdp.eval(clickText('.el-tabs__item', '减排量看板'));
  await sleep(900);
  r = await cdp.eval(`(() => {
    const pane = [...document.querySelectorAll('.el-tab-pane')].find(p => p.style.display !== 'none' && p.querySelector('.em-board'));
    if (!pane) return { zones: 0 };
    const zones = [...pane.querySelectorAll('.em-zone')];
    const firstRows = zones[0] ? [...zones[0].querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => (td.innerText || '').trim())) : [];
    return { zones: zones.length, empty: !!pane.querySelector('.el-empty'), firstRows };
  })()`);
  check('Electron 减排量看板：6 厂区 + 股份基准 12.500 / 预测 10.625', r.zones === 6 && !r.empty && r.firstRows[0] && r.firstRows[0][1] === '12.500' && r.firstRows[1] && r.firstRows[1][1] === '10.625', r);
  check('Electron 应急页无未捕获异常', uncaught.length === 0, uncaught[0]);
  await shot('v1058_pkg_reduction.png');

  // 2) 合理化建议详情：现场照片经主进程代理（data:image）
  uncaught.length = 0;
  await cdp.eval(`(() => { location.hash = '#/suggestions'; return true; })()`);
  await sleep(3500);
  await cdp.eval(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const rows = [...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    const tr = rows.find(x => (x.innerText || '').includes('安装变压器'));
    const btn = tr && [...tr.querySelectorAll('button')].find(b => (b.innerText || '').includes('详情'));
    if (btn) btn.click();
    await sleep(3500);
    return true;
  })()`);
  r = await cdp.eval(`(() => {
    const dialog = [...document.querySelectorAll('.el-dialog')].find(d => (d.innerText || '').includes('建议详情'));
    if (!dialog) return { found: false };
    const imgs = [...dialog.querySelectorAll('img')];
    return {
      found: true, imgCount: imgs.length,
      loaded: imgs.map(im => ({ ok: im.complete && im.naturalWidth > 0, w: im.naturalWidth, data: (im.getAttribute('src') || '').slice(0, 22) })),
      failedText: (dialog.innerText || '').includes('加载失败'),
      avgNan: (dialog.innerText || '').includes('NaN')
    };
  })()`);
  check('Electron 建议现场照片加载成功（data:image 代理）', r.found && r.imgCount >= 2 && r.loaded.every(x => x.ok && x.data.startsWith('data:image')) && !r.failedText, r);
  check('Electron 建议详情无 NaN / 无未捕获异常', !r.avgNan && uncaught.length === 0, { avgNan: r.avgNan, err: uncaught[0] });
  await shot('v1058_pkg_suggestion.png');
  await cdp.eval(`(() => { const d = [...document.querySelectorAll('.el-dialog')].find(x => (x.innerText || '').includes('建议详情')); const b = d && [...d.querySelectorAll('button')].find(x => (x.innerText || '').includes('返回')); if (b) b.click(); return !!b; })()`);
  await sleep(600);

  // 3) 模块考核落实单详情：签字图经主进程代理
  uncaught.length = 0;
  await cdp.eval(`(() => { location.hash = '#/assessments'; return true; })()`);
  await sleep(4000);
  r = await cdp.eval(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const rows = [...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    for (let i = 0; i < rows.length; i++) {
      const tr = document.querySelectorAll('.el-table__body-wrapper tbody tr')[i];
      const btn = tr && [...tr.querySelectorAll('button')].find(b => (b.innerText || '').includes('详情'));
      if (!btn) continue;
      btn.click();
      await sleep(2200);
      const dialog = [...document.querySelectorAll('.el-dialog')].find(d => (d.innerText || '').includes('落实单详情') && d.offsetParent !== null);
      if (!dialog) continue;
      const imgs = [...dialog.querySelectorAll('img')];
      if (imgs.length) {
        await sleep(1200);
        const imgs2 = [...dialog.querySelectorAll('img')];
        return { clicked: true, rows: rows.length, imgCount: imgs2.length,
          loaded: imgs2.map(im => ({ ok: im.complete && im.naturalWidth > 0, w: im.naturalWidth, data: (im.getAttribute('src') || '').slice(0, 22) })),
          failedText: (dialog.innerText || '').includes('加载失败') };
      }
      const back = [...dialog.querySelectorAll('button')].find(x => (x.innerText || '').includes('返回'));
      if (back) back.click();
      await sleep(700);
    }
    return { clicked: false, rows: rows.length, head: (document.body.innerText || '').slice(0, 200) };
  })()`);
  check('Electron 落实单签字图加载成功（data:image 代理）', r.clicked && r.imgCount > 0 && r.loaded.some(x => x.ok && x.data.startsWith('data:image')) && !r.failedText, r);
  check('Electron 落实单详情无未捕获异常', uncaught.length === 0, uncaught[0]);
  await shot('v1059_pkg_assessment.png');

  // 4) v1.0.59：admin 权限与 APK 一致 + 多按钮表格完整显示
  r = await cdp.eval(`(() => {
    const cols=[...document.querySelectorAll('.el-table__header th')].map(x=>({t:(x.innerText||'').trim(),w:Math.round(x.getBoundingClientRect().width)}));
    const rows=[...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    const ops=rows.map(tr=>((tr.querySelectorAll('td')[tr.querySelectorAll('td').length-1]||{}).innerText||'').replace(/\\s+/g,' ').trim());
    return { op: cols[cols.length-1], ops, hasDelete: ops.some(x=>x.includes('删除')), folded: ops.some(x=>x.includes('…')||x.includes('...')) };
  })()`);
  check('Electron 落实单操作列完整（>=290px，含删除，无折叠）', r.op && r.op.w >= 290 && r.hasDelete && !r.folded, r);

  await cdp.eval(`(() => { const d=[...document.querySelectorAll('.el-dialog__headerbtn')].find(x=>x.offsetParent!==null); if(d)d.click(); location.hash='#/hazards'; return true; })()`);
  await sleep(3500);
  r = await cdp.eval(`(() => {
    const rows=[...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    const data=rows.map(tr=>{const tds=[...tr.querySelectorAll('td')];return {status:(tds[7]?.innerText||'').trim(),ops:(tds[tds.length-1]?.innerText||'').replace(/\\s+/g,' ').trim()};});
    const cols=[...document.querySelectorAll('.el-table__header th')];
    return { opW: Math.round((cols[cols.length-1]||{}).getBoundingClientRect?.().width||0), rows:data };
  })()`);
  check('Electron 隐患 admin 任意状态均可编辑/撤回', r.rows.length > 0 && r.rows.every(x => x.ops.includes('编辑') && x.ops.includes('撤回')), r.rows.slice(0, 4));
  check('Electron 隐患操作列 >=290px', r.opW >= 290, r.opW);

  await cdp.eval(`(() => { location.hash='#/suggestions'; return true; })()`);
  await sleep(3000);
  r = await cdp.eval(`(() => {
    const cols=[...document.querySelectorAll('.el-table__header th')];
    const rows=[...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    const ops=rows.map(tr=>((tr.querySelectorAll('td')[tr.querySelectorAll('td').length-1]||{}).innerText||'').replace(/\\s+/g,' ').trim());
    return { opW: Math.round((cols[cols.length-1]||{}).getBoundingClientRect?.().width||0), ops };
  })()`);
  check('Electron 合理化建议 admin 可见删除按钮且操作列 >=290px', r.opW >= 290 && r.ops.some(x=>x.includes('删除')), { opW: r.opW, ops: r.ops.slice(0,3) });
  check('Electron v1.0.59 全流程无未捕获异常', uncaught.length === 0, uncaught[0]);

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  cdp.close(); child.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL(e2e-pkg):', e.stack || e.message); process.exit(2); });
