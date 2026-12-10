// 发布 v1.0.52 Release：创建 release → 上传 EXE + version.json
// 用法：GH_TOKEN=ghp_xxx node build/_release_1052.cjs
const fs = require('fs');
const path = require('path');
const TOKEN = process.env.GH_TOKEN;
const REPO = 'junkechen/env-inspection-desktop';
const TAG = 'v1.0.52';
const API = 'https://api.github.com';

if (!TOKEN) { console.error('缺少 GH_TOKEN 环境变量'); process.exit(1); }

async function api(url, opts = {}) {
  const res = await fetch(API + url, Object.assign({
    headers: {
      'Authorization': 'Bearer ' + TOKEN,
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'release-script',
      'Content-Type': 'application/json'
    }
  }, opts));
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (e) {}
  if (!res.ok) throw new Error(res.status + ' ' + text.slice(0, 300));
  return json;
}

const NOTES = `风险排查数据层跟随功能开关（与手机端口径一致）。

【① 数据过滤修复】此前「风险排查-环保」关闭后，页面仍显示环保车间的例行排查单（日检/双周/月度）。本版起列表数据按功能开关逐单过滤，与手机端一致：例行单跟随「风险排查-安全/环保」开关，双随机单跟随「双随机-安全/环保」开关。例如仅开「双随机-环保」时，页面只显示环保线双随机检查单，被关闭业务线的单据不再出现。

【② 菜单入口】逻辑不变：风险排查与双随机任一开启即显示「风险排查」菜单。

【③ 显示优化】截止日期显示 2026-12-31T23:59:59 → 2026-12-31。

※ 开关调整后如页面未即时变化，点「刷新」或等待约 1 分钟自动同步。`;

(async () => {
  let release;
  try {
    release = await api('/repos/' + REPO + '/releases', {
      method: 'POST',
      body: JSON.stringify({
        tag_name: TAG,
        target_commitish: 'master',
        name: 'v1.0.52 风险排查数据层跟随功能开关',
        body: NOTES
      })
    });
    console.log('release created:', release.id);
  } catch (e) {
    if (/already_exists/.test(e.message)) {
      release = await api('/repos/' + REPO + '/releases/tags/' + TAG);
      console.log('release exists:', release.id);
    } else { throw e; }
  }

  const root = path.join(__dirname, '..', 'dist_release_v1052');
  const assets = [
    { file: path.join(root, 'GZInspection_v1.0.52.exe'), name: 'GZInspection_v1.0.52.exe', type: 'application/octet-stream' },
    { file: path.join(__dirname, '..', 'version.json'), name: 'version.json', type: 'application/json' }
  ];
  for (const a of assets) {
    if (!fs.existsSync(a.file)) { console.error('缺少文件:', a.file); process.exit(1); }
    const existing = (release.assets || []).find(x => x.name === a.name);
    if (existing) {
      await api('/repos/' + REPO + '/releases/assets/' + existing.id, { method: 'DELETE' });
      console.log('deleted old asset:', a.name);
    }
    const up = await fetch('https://uploads.github.com/repos/' + REPO + '/releases/' + release.id + '/assets?name=' + encodeURIComponent(a.name), {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + TOKEN,
        'Content-Type': a.type,
        'Content-Length': fs.statSync(a.file).size,
        'User-Agent': 'release-script'
      },
      body: fs.createReadStream(a.file),
      duplex: 'half'
    });
    const t = await up.text();
    if (!up.ok) throw new Error('upload ' + a.name + ' failed: ' + up.status + ' ' + t.slice(0, 300));
    console.log('uploaded:', a.name, JSON.parse(t).state);
  }
  console.log('DONE');
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
