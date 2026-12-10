// 新视图渲染冒烟（node build/_e2e_new_views.cjs）
// 目的：headless Chrome 逐个导航 7 个新页面，验证：
//  1) 页面标题渲染（路由挂载成功）
//  2) 无未捕获 JS 异常（语法/导入/模板绑定错误会在这里暴露）
// 数据加载失败（云端 6MB 超限等环境问题）不算失败——error alert 显示即渲染成功。
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { startStaticServer } = require('../static_server');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '..', '_e2e_out');
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const CDP_PORT = 9337;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const NEW_VIEWS = [
  ['#/checklist', '风险排查'],
  ['#/overview', '总览'],
  ['#/ranking', '车间自查问题排行榜'],
  ['#/company-inspection', '公司级检查'],
  ['#/emergency', '重污染天气应急'],
  ['#/double-random', '双随机名单池'],
  ['#/feature-flags', '功能开关']
];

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
  fs.mkdirSync(OUT, { recursive: true });
  const { server, port } = await startStaticServer(path.join(ROOT, 'app'));
  const base = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e_nv-'));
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

  const uncaught = [];
  cdp.on('Runtime.exceptionThrown', p => {
    uncaught.push(String(((p.exceptionDetails || {}).exception || {}).description || (p.exceptionDetails || {}).text).slice(0, 300));
  });

  let pass = 0, fail = 0;
  function check(step, ok, detail) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${ok ? '' : '  -> ' + JSON.stringify(detail).slice(0, 300)}`);
    ok ? pass++ : fail++;
  }

  await cdp.send('Page.navigate', { url: base + '/' });
  await sleep(3000);
  // 真实登录（与 _e2e_modules 同模式）：避免 mock 会话被 /login hash 分支拦截
  const didFill = await cdp.eval(`(() => {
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
  check('登录成功进入主界面', loggedIn);
  await sleep(1500);

  for (const [hash, title] of NEW_VIEWS) {
    uncaught.length = 0;
    await cdp.eval(`(() => { location.hash = '${hash}'; return true; })()`);
    await sleep(2500);
    // v1.0.49：该视图可能已被云端功能开关关闭（路由守卫拦截跳回首页）——
    // 这是开关生效的正确行为，记 SKIP 不记失败。
    const blocked = await cdp.eval(`(() => ({
      hash: location.hash,
      warned: [...document.querySelectorAll('.el-message')].some(x => /已被管理员关闭/.test(x.innerText || ''))
    }))()`);
    if (blocked.hash !== hash || blocked.warned) {
      console.log(`SKIP  ${hash} 被功能开关关闭（路由守卫拦截，hash=${blocked.hash}）`);
      continue;
    }
    const probe = await cdp.eval(`(() => {
      const app = document.getElementById('app');
      const txt = (app && app.innerText || '').replace(/\\s+/g, ' ');
      const hasTitle = txt.includes(${JSON.stringify(title)});
      const hasSkeleton = !!document.querySelector('.page-title, .el-table, .card, .ov-hero');
      return { hasTitle, hasSkeleton, head: txt.slice(0, 100) };
    })()`);
    check(hash + ' 渲染', probe.hasTitle && probe.hasSkeleton, probe);
    if (uncaught.length) {
      check(hash + ' 无未捕获异常', false, uncaught[0]);
    } else {
      check(hash + ' 无未捕获异常', true);
    }
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, 'newview_' + hash.replace(/\W+/g, '_') + '.png'), Buffer.from(shot.data, 'base64'));
    } catch (e) { /* 截图失败不阻断 */ }
  }

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  fs.writeFileSync(path.join(OUT, '_new_views_result.json'), JSON.stringify({ pass, fail }, null, 1));
  cdp.close(); chrome.kill(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL(e2e):', e.message); process.exit(2); });
