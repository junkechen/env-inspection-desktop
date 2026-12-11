// 手机端 v3.7.80~85 功能同步桌面端的 UI 回归（node build/_e2e_apk_sync.cjs）
// 覆盖：
//  1) 菜单新增「临时抽查」（adminOnly + double_random_any），路由 /temp-lottery 可达
//  2) 临时抽查页渲染（业务线选择、刷新按钮、防误触说明），不做真实抽签写操作
//  3) 双随机单执行弹窗出现「现场签字」区，未签时提交按钮禁用（云端 code:-4 的前端防线）
//  4) 异常项可出现照片上传入口（≤3 张，对齐 APK）
//  5) 完成单只读回显（查看详情 + 只读提示）
//  6) 源码契约：submit payload 带 signature / items[].photos；api 暴露 refreshTempLottery
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { startStaticServer } = require('../static_server');

const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const CDP_PORT = 9345;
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e_apk-'));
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
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail).slice(0, 400)}`);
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
    setVal(inputs[0], '邴景国'); setVal(inputs[1], '123456');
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
  await sleep(1200);

  // 源码契约（无需浏览器）
  const ckSrc = fs.readFileSync(path.join(ROOT, 'app/js/views/checklist.js'), 'utf8');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'app/js/api.js'), 'utf8');
  check('源码契约：提交带 signature（random 强校验）',
    /payload\.signature\s*=/.test(ckSrc) && /status === 'completed' && needSig\.value/.test(ckSrc));
  check('源码契约：异常项 photos 随提交回写',
    /photos:\s*Array\.isArray\(it\.photos\)/.test(ckSrc) && /uploadFiles\(files\.slice/.test(ckSrc));
  check('源码契约：api 暴露 refreshTempLottery',
    /refreshTempLottery:\s*async/.test(apiSrc) && /rpc\('refreshTempLottery'/.test(apiSrc));

  // 菜单 + 临时抽查页
  const menuHas = await cdp.eval(`(() => {
    const t = (document.querySelector('.menu') || {}).innerText || '';
    return { hasTemp: t.includes('临时抽查'), hasDR: t.includes('双随机名单池'), menu: t.slice(0, 400) };
  })()`);
  check('菜单含「临时抽查」与「双随机名单池」', menuHas.hasTemp && menuHas.hasDR, menuHas);

  await cdp.eval(`(() => { location.hash = '#/temp-lottery'; return true; })()`);
  await sleep(1800);
  const tempProbe = await cdp.eval(`(() => {
    const t = (document.getElementById('app') || {}).innerText || '';
    return {
      hash: location.hash,
      title: t.includes('临时双随机抽查'),
      biz: t.includes('环保线') && t.includes('安全线'),
      btn: t.includes('刷新一轮临时抽查'),
      note: t.includes('不计入') && t.includes('独立'),
      adminOnly: !t.includes('仅管理员可刷新临时抽查')
    };
  })()`);
  check('临时抽查页可达且渲染完整（业务线/刷新按钮/说明）',
    tempProbe.hash === '#/temp-lottery' && tempProbe.title && tempProbe.biz && tempProbe.btn && tempProbe.note, tempProbe);
  check('admin 登录可见刷新按钮（非管理员提示未出现）', tempProbe.adminOnly, tempProbe);
  await cdp.send('Page.captureScreenshot', { format: 'png' }).then(r =>
    fs.writeFileSync(path.join(ROOT, '..', '_e2e_out', 'apk_sync_temp_lottery.png'), Buffer.from(r.data, 'base64'))).catch(() => {});

  // 双随机检查单：签字区 + 未签禁用 + 异常项照片入口
  await cdp.eval(`(() => { location.hash = '#/checklist'; return true; })()`);
  await sleep(5500);
  const opened = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.el-table__body-wrapper .el-table__row')];
    const btn = rows.map(r => [...r.querySelectorAll('button')].find(b => (b.innerText || '').includes('执行检查')))
      .find(Boolean);
    if (!btn) return { found: false, rows: rows.length };
    btn.click();
    return { found: true, rows: rows.length };
  })()`);
  check('找到待检查单并打开执行弹窗', opened.found, opened);
  await sleep(1200);
  const dlg = await cdp.eval(`(() => {
    const ds = [...document.querySelectorAll('.el-dialog')].filter(d => d.style.display !== 'none');
    const t = ds.map(d => d.innerText || '').join('\\n');
    const submitBtn = ds.flatMap(d => [...d.querySelectorAll('button')]).find(b => (b.innerText || '').includes('提交检查结果'));
    return {
      hasSig: t.includes('现场签字'),
      needSig: t.includes('未签字'),
      hasPhotoLabel: t.includes('现场照片'),
      submitDisabled: submitBtn ? !!submitBtn.disabled : null,
      text: t.slice(0, 500)
    };
  })()`);
  check('双随机单弹窗显示「现场签字」区（APK v3.7.80 契约）', dlg.hasSig && dlg.needSig, dlg);
  check('未签字时提交按钮禁用（云端 code:-4 前端防线）', dlg.submitDisabled === true, dlg);

  // 点一个异常项，验证照片入口出现
  const photoEntry = await cdp.eval(`(() => {
    const ds = [...document.querySelectorAll('.el-dialog')].filter(d => d.style.display !== 'none');
    const radio = ds.flatMap(d => [...d.querySelectorAll('label')]).find(l => (l.innerText || '').trim() === '异常');
    if (radio) radio.click();
    return !!radio;
  })()`);
  await sleep(700);
  const hasInput = await cdp.eval(`(() => {
    const ds = [...document.querySelectorAll('.el-dialog')].filter(d => d.style.display !== 'none');
    return ds.some(d => d.innerText.includes('现场照片') && d.querySelector('input[type=file]'));
  })()`);
  check('异常项出现照片上传入口（≤3 张）', photoEntry && hasInput, { photoEntry, hasInput });
  await cdp.send('Page.captureScreenshot', { format: 'png' }).then(r =>
    fs.writeFileSync(path.join(ROOT, '..', '_e2e_out', 'apk_sync_checklist_sign.png'), Buffer.from(r.data, 'base64'))).catch(() => {});

  // 完成单只读
  const tabClicked = await cdp.eval(`(() => {
    const r = [...document.querySelectorAll('.el-radio-button__inner, .el-radio__label')]
      .find(x => /已完成/.test(x.innerText || ''));
    if (r) r.click();
    return !!r;
  })()`);
  check('切换到「已完成」tab', tabClicked);
  await sleep(4000);
  const doneProbe = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.el-table__body-wrapper .el-table__row')];
    const btn = rows.map(r => [...r.querySelectorAll('button')].find(b => /查看详情|执行检查/.test(b.innerText || '')))[0];
    const label = btn ? btn.innerText.trim() : '';
    if (btn) btn.click();
    return { rows: rows.length, label };
  })()`);
  await sleep(1000);
  const doneText = await cdp.eval(`(() => {
    const ds = [...document.querySelectorAll('.el-dialog')].filter(d => d.style.display !== 'none');
    return ds.map(d => d.innerText || '').join('\\n').slice(0, 400);
  })()`);
  check('已完成单只读回显（按钮=查看详情 + 只读提示）',
    doneProbe.label === '查看详情' && doneText.includes('只读回显'), { doneProbe, doneText });

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  try { cdp.close(); chrome.kill(); server.close(); } catch (e) { }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E ERROR:', e && e.stack || e); process.exit(2); });
