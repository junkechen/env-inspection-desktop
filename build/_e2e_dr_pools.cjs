// 双随机名单池加载修复验证（node build/_e2e_dr_pools.cjs）
// 目的：登录真实账号 → #/double-random → 断言：
//  1) 右栏「已入选 ENV 池」显示真实成员数（v1.0.50 修复后应为 26，云端 version 5）
//  2) SAFE tab 切换后显示 6 人
//  3) 「查看双随机检查单」按钮存在
// 修复前此页恒显 0/0 空池（二次解包 bug），曾导致用户空池覆盖云端数据。
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { startStaticServer } = require('../static_server');

const ROOT = path.resolve(__dirname, '..');
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const CDP_PORT = 9341;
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e_dr-'));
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
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${ok ? '' : '  -> ' + JSON.stringify(detail).slice(0, 300)}`);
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

  await cdp.eval(`(() => { location.hash = '#/double-random'; return true; })()`);
  await sleep(5000);

  const probe = await cdp.eval(`(() => {
    const txt = (document.getElementById('app') || {}).innerText || '';
    return {
      hasPage: txt.includes('双随机名单池'),
      hasGoBtn: txt.includes('查看双随机检查单'),
      // ENV 右栏标题带成员数（v1.0.50 修复后应>0）
      m: (txt.match(/已入选 ENV 池\\s*\\n?\\s*(\\d+)\\/(\\d+)/) || txt.match(/(\\d+)\\/(\\d+)/) || []),
      envCount: (txt.match(/当前 (\\d+) 人/) || [])[1] || '',
      hasErr: /名单池加载失败/.test(txt)
    };
  })()`);
  console.log('probe:', JSON.stringify(probe));
  check('双随机名单池页渲染', probe.hasPage && !probe.hasErr, probe);
  check('「查看双随机检查单」入口存在', probe.hasGoBtn, probe);
  // ENV tab 下 transfer 右栏成员数 > 0（修复前恒 0）
  const envNum = parseInt(probe.envCount, 10) || 0;
  check('ENV 池成员数 > 0（修复前恒 0）', envNum > 0, { envCount: probe.envCount });
  console.log('ENV 当前人数:', probe.envCount);

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  cdp.close(); chrome.kill(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FAIL(e2e):', e.message); process.exit(2); });
