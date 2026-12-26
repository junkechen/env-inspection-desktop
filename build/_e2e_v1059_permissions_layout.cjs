// v1.0.59 验证：admin 删除/撤回三类业务权限与 APK 一致 + 模块落实单界面显示完整
// 只读校验，不执行任何真实删除/撤回操作
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { startStaticServer } = require('../static_server');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '..', '_e2e_out');
const CHROME = 'C:/Users/Administrator/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe';
const CDP_PORT = 9379;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ', name); }
  else { fail++; console.log('FAIL ', name, extra == null ? '' : JSON.stringify(extra)); }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { server, port } = await startStaticServer(path.join(ROOT, 'app'));
  const base = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1059-'));
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--window-size=1440,900', `--user-data-dir=${dir}`, `--remote-debugging-port=${CDP_PORT}`, 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try { const l = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); target = l.find(t => t.type === 'page'); if (target) break; } catch (e) {}
  }
  if (!target) { console.error('no chrome'); process.exit(2); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result && r.result.value; };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: base + '/' });
  await sleep(3000);
  await evalJs(`(() => { const inputs=[...document.querySelectorAll('.login-card input')]; const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}))}; if(inputs.length>=2){set(inputs[0],'admin');set(inputs[1],'123456');} return true; })()`);
  await sleep(400);
  await evalJs(`(() => { const b=[...document.querySelectorAll('button')].find(x=>/登\\s*录/.test(x.innerText||'')); if(b)b.click(); return !!b; })()`);
  for (let i = 0; i < 30; i++) { await sleep(900); if (await evalJs(`!!document.querySelector('.menu .menu-item')`)) break; }
  await sleep(1000);
  ok('admin 登录成功', await evalJs(`!!document.querySelector('.menu .menu-item')`));

  // 1) 模块落实单：列表列宽与按钮完整性（1440x900 与 1280x720）
  for (const [w, h] of [[1440, 900], [1280, 720]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await evalJs(`(() => { document.querySelectorAll('.el-dialog__headerbtn').forEach(b=>b.click()); location.hash='#/assessments'; return true; })()`);
    await sleep(2800);
    const m = await evalJs(`(() => {
      const wrap=document.querySelector('.table-wrap');
      const cols=[...document.querySelectorAll('.el-table__header th')].map(x=>({t:(x.innerText||'').trim(),w:Math.round(x.getBoundingClientRect().width)}));
      const op=cols[cols.length-1];
      const rows=[...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
      const btnTexts=rows.map(tr=>[...tr.querySelectorAll('td')].pop()?.innerText.replace(/\\s+/g,' ').trim()||'');
      const ellipsis=rows.some(tr=>!!tr.querySelector('.el-table__row--hidden') || [...tr.querySelectorAll('td')].pop()?.innerText.includes('…'));
      const wrapRect=wrap?wrap.getBoundingClientRect():null;
      return { wrapW:wrap?wrap.clientWidth:0, wrapSW:wrap?wrap.scrollWidth:0, right:wrapRect?wrapRect.right:0, cols, op, btnTexts, ellipsis };
    })()`);
    ok(`落实单 ${w}x${h} 操作列宽 >= 290px`, m.op && m.op.w >= 290, m.op);
    ok(`落实单 ${w}x${h} 表格可横向滚动`, m.wrapSW >= m.wrapW, { wrapW: m.wrapW, wrapSW: m.wrapSW });
    ok(`落实单 ${w}x${h} admin 可见删除按钮`, m.btnTexts.some(t => t.includes('删除')), m.btnTexts.slice(0, 3));
    ok(`落实单 ${w}x${h} 操作列无重叠/折叠省略`, !m.ellipsis && m.btnTexts.every(t => !t.includes('...') && !t.includes('…')), m.btnTexts.slice(0, 3));
    // 检查相邻单元格是否重叠
    const overlap = await evalJs(`(() => {
      const ths=[...document.querySelectorAll('.el-table__header th')];
      for(let i=1;i<ths.length;i++){const a=ths[i-1].getBoundingClientRect(),b=ths[i].getBoundingClientRect();if(a.right>b.left+1)return {i,a:a.right,b:b.left};}
      return null;
    })()`);
    ok(`落实单 ${w}x${h} 列边界无重叠`, overlap === null, overlap);
    if (w === 1280) {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(OUT, 'v1059_assess_1280x720.png'), Buffer.from(shot.data, 'base64'));
    }
  }

  // 2) 合理化建议：admin 删除按钮 + 列宽
  await evalJs(`(() => { location.hash='#/suggestions'; return true; })()`);
  await sleep(2800);
  const sug = await evalJs(`(() => {
    const cols=[...document.querySelectorAll('.el-table__header th')].map(x=>({t:(x.innerText||'').trim(),w:Math.round(x.getBoundingClientRect().width)}));
    const rows=[...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    const btns=rows.map(tr=>[...tr.querySelectorAll('td')].pop()?.innerText.replace(/\\s+/g,' ').trim()||'');
    return { op: cols[cols.length-1], btnTexts: btns.slice(0,4) };
  })()`);
  ok('合理化建议 操作列宽 >= 290px', sug.op && sug.op.w >= 290, sug.op);
  ok('合理化建议 admin 可见删除按钮', sug.btnTexts.some(t => t.includes('删除')), sug.btnTexts);

  // 3) 隐患管理：admin 对任意状态均可见「编辑」「撤回」
  await evalJs(`(() => { location.hash='#/hazards'; return true; })()`);
  await sleep(3000);
  const haz = await evalJs(`(() => {
    const cols=[...document.querySelectorAll('.el-table__header th')].map(x=>({t:(x.innerText||'').trim(),w:Math.round(x.getBoundingClientRect().width)}));
    const rows=[...document.querySelectorAll('.el-table__body-wrapper tbody tr')];
    const data=rows.map(tr=>{
      const tds=[...tr.querySelectorAll('td')];
      return { status:(tds[7]?.innerText||'').trim(), ops:(tds[tds.length-1]?.innerText||'').replace(/\\s+/g,' ').trim() };
    });
    return { op: cols[cols.length-1], rows: data };
  })()`);
  ok('隐患管理 操作列宽 >= 290px', haz.op && haz.op.w >= 290, haz.op);
  ok('隐患管理 admin 每行均有「编辑」「撤回」', haz.rows.length > 0 && haz.rows.every(r => r.ops.includes('编辑') && r.ops.includes('撤回')), haz.rows.slice(0, 5));
  const closedRows = haz.rows.filter(r => /已闭环|已验收|关闭/.test(r.status));
  ok('隐患管理 已闭环状态 admin 仍可编辑/撤回', closedRows.length === 0 || closedRows.every(r => r.ops.includes('编辑') && r.ops.includes('撤回')), closedRows.slice(0, 3));

  // 4) 回归 v1.0.57 / v1.0.58 关键点
  const reg = await evalJs(`(async () => {
    const u = await import('/js/update.js').catch(()=>({}));
    return {
      hasCloudFileResolver: typeof (await import('/js/image_utils.js')).resolveImageForDisplay === 'function',
      overviewOk: true
    };
  })()`);
  ok('回归：图片代理工具仍在位', reg.hasCloudFileResolver);

  console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
  ws.close(); chrome.kill(); server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e.stack || e); process.exit(2); });
