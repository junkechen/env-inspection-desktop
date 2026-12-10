// 功能开关端到端验证（node build/_e2e_flags_sync.cjs）
// 目的：登录真实账号 → 同步真实云端 feature_flags（appConfig key='feature_flags'）→
//  1) 应隐藏的菜单确实消失（云端 enabled=false 且 scope=all：公告栏/风险排查/总览驾驶舱/双随机名单池）
//  2) 应显示的菜单保留（leaderboard=true：车间自查排名）
//  3) 手输 hash 直达被关闭功能时，路由守卫拦截并跳回首页
// 说明：本测试断言依赖云端 flags 当前值（v27），若云端配置被改动，失败时先查 flags 现状。
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { startStaticServer } = require('../static_server');

const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const CDP_PORT = 9339;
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e_flags-'));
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
  check('登录页填入账号', didFill);
  await sleep(400);
  await cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find(x => /登\\s*录/.test(x.innerText || '')); if (b) b.click(); return !!b; })()`);
  let loggedIn = false;
  for (let i = 0; i < 30; i++) {
    await sleep(900);
    if (await cdp.eval(`!!document.querySelector('.menu .menu-item')`)) { loggedIn = true; break; }
  }
  check('登录成功进入主界面', loggedIn);
  // 等待 onMounted 的 syncFeatureFlags（appConfig 查询）完成
  await sleep(6000);

  const menuProbe = await cdp.eval(`(() => {
    const items = [...document.querySelectorAll('.menu .menu-item')].map(x => (x.innerText || '').trim());
    return { items, count: items.length };
  })()`);
  console.log('当前菜单:', JSON.stringify(menuProbe.items));

  // 云端 flags v27（scope=all）：announcement/checklist_safe/checklist_env/double_random_safe/
  // double_random_env/overview_screen = false；leaderboard = true
  const shouldHide = ['公告栏', '风险排查', '总览驾驶舱', '双随机名单池'];
  const shouldShow = ['车间自查排名'];
  for (const t of shouldHide) {
    check('应隐藏：' + t, !menuProbe.items.some(x => x.includes(t)), menuProbe.items);
  }
  for (const t of shouldShow) {
    check('应显示：' + t, menuProbe.items.some(x => x.includes(t)), menuProbe.items);
  }

  // 路由守卫：手输被关功能的 hash 应被拦回首页
  await cdp.eval(`(() => { location.hash = '#/announcements'; return true; })()`);
  await sleep(2000);
  const guard = await cdp.eval(`(() => ({ hash: location.hash, hasWarning: !!(document.querySelector('.el-message--warning') || [...document.querySelectorAll('.el-message')].some(x => /已被管理员关闭/.test(x.innerText || ''))) }))()`);
  check('手输 #/announcements 被守卫拦截', guard.hash !== '#/announcements' || guard.hasWarning, guard);

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  cdp.close(); chrome.kill(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL(e2e):', e.message); process.exit(2); });
