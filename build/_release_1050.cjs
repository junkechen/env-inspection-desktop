// 发布 v1.0.50 Release：创建 release → 上传 EXE + version.json
// 用法：GH_TOKEN=ghp_xxx node build/_release_1050.cjs
const fs = require('fs');
const path = require('path');
const TOKEN = process.env.GH_TOKEN;
const REPO = 'junkechen/env-inspection-desktop';
const TAG = 'v1.0.50';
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

const NOTES = `修复双随机名单池显示与保存问题 + 补齐双随机检查入口。

【① 名单池显示修复·重要】此前打开「双随机名单池」页恒显示空名单（数据解析错位），保存时会误把空名单写回云端——本次已因此清空安全线（SAFE）名单，云端数据已恢复（ENV 26 人 / SAFE 6 人）。本版修复后页面正确显示当前名单与最近更新时间，且加载失败时禁止保存（防止空名单覆盖）。

【② 双随机检查入口】双随机检查单的执行/总览在「风险排查」页（新增类型筛选：双随机/日常排查）；名单池页新增「查看双随机检查单」直达按钮；只要双随机或风险排查任一功能开启，「风险排查」菜单即显示，双随机批次单不再没有入口。

【③ 检查人列修复】风险排查列表此前检查人列显示为空，已修复（正确显示批次抽签落单人）。

※ 建议尽快升级；名单池如需调整请在升级后的版本操作。`;

(async () => {
  let release;
  try {
    release = await api('/repos/' + REPO + '/releases', {
      method: 'POST',
      body: JSON.stringify({
        tag_name: TAG,
        target_commitish: 'master',
        name: 'v1.0.50 双随机名单池修复 + 检查入口补齐',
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

  const root = path.join(__dirname, '..', 'dist_release_v1050');
  const assets = [
    { file: path.join(root, 'GZInspection_v1.0.50.exe'), name: 'GZInspection_v1.0.50.exe', type: 'application/octet-stream' },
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
