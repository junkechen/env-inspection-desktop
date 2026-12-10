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

  // 动态拉取云端 flags + 当前用户资料，在 Node 侧按桌面端同口径（含 roles/users scope）推导期望
  const GW = 'https://anuanbu1-1-6gjqaydwd067dbb1-1421679372.ap-shanghai.app.tcloudbase.com/api';
  const ENV_ID = 'anuanbu1-1-6gjqaydwd067dbb1';
  const post = (body) => fetch(GW, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TCB-Env': ENV_ID },
    body: JSON.stringify(body)
  }).then((r) => r.json());
  const fr = await post({ action: 'query', collection: 'appConfig', query: { key: 'feature_flags' } });
  const flags = (((fr.data || [])[0] || {}).flags) || {};
  const ur = await post({ action: 'usersList', data: {} });
  const me = (ur.data || []).find((u) => u.name === '邴景国' || u.username === '邴景国') || {};
  const ME = { username: me.username || '', name: me.name || '', role: me.role || '' };
  console.log('登录用户角色推导:', JSON.stringify(ME));
  const enabled = (k) => {
    if (k && k.includes('||')) return k.split('||').some(enabled);
    if (k && k.endsWith('_any')) return enabled(k.slice(0, -4) + '_safe') || enabled(k.slice(0, -4) + '_env');
    const def = flags[k];
    if (!def) return true; // fail-open
    if (def.enabled === false) return false;
    const scope = def.scope || 'all';
    if (scope === 'all') return true;
    if (scope === 'roles') return (def.roles || []).indexOf(ME.role) >= 0;
    if (scope === 'users') {
      const list = def.users || [];
      return list.indexOf(ME.username) >= 0 || list.indexOf(ME.name) >= 0;
    }
    return true;
  };
  // 与 app.js menus 的 flag 标注一致
  const flagMap = { '公告栏': 'announcement', '风险排查': 'checklist_any||double_random_any', '总览驾驶舱': 'overview_screen', '车间自查排名': 'leaderboard', '双随机名单池': 'double_random_any' };
  for (const [title, key] of Object.entries(flagMap)) {
    const want = enabled(key);
    const got = menuProbe.items.some(x => x.includes(title));
    check((want ? '应显示：' : '应隐藏：') + title, want === got, { want, got, items: menuProbe.items });
  }

  // 路由守卫：任选一个应隐藏的 flag 页手输直达，应被拦回首页
  const blockedMenu = Object.entries(flagMap).find(([title, key]) => !enabled(key));
  if (blockedMenu) {
    const hashPath = { '公告栏': '#/announcements', '风险排查': '#/checklist', '总览驾驶舱': '#/overview', '车间自查排名': '#/ranking', '双随机名单池': '#/double-random' }[blockedMenu[0]];
    await cdp.eval(`(() => { location.hash = '${hashPath}'; return true; })()`);
    await sleep(2000);
    const guard = await cdp.eval(`(() => ({ hash: location.hash, hasWarning: !!(document.querySelector('.el-message--warning') || [...document.querySelectorAll('.el-message')].some(x => /已被管理员关闭/.test(x.innerText || ''))) }))()`);
    check('手输 ' + hashPath + ' 被守卫拦截', guard.hash !== hashPath || guard.hasWarning, guard);
  } else {
    console.log('INFO  当前无被隐藏的 flag 菜单，跳过守卫用例');
  }

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  cdp.close(); chrome.kill(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL(e2e):', e.message); process.exit(2); });
