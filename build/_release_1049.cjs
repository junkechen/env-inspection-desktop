// 发布 v1.0.49 Release：创建 release → 上传 EXE + version.json
// 用法：GH_TOKEN=ghp_xxx node build/_release_1049.cjs
const fs = require('fs');
const path = require('path');
const TOKEN = process.env.GH_TOKEN;
const REPO = 'junkechen/env-inspection-desktop';
const TAG = 'v1.0.49';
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

const NOTES = `修复功能开关不生效 + 页面切换全面提速。

【① 功能开关修复·重要】此前版本电脑端同步功能开关的代码有一处变量声明错误（const 重复赋值抛异常被吞掉），导致每次同步都失败、恒按「全部开启」处理——这就是开关保存成功但菜单不隐藏、与 APK 端设置不同步的根本原因。本版修复后：云端关闭的功能（公告栏/风险排查/总览驾驶舱/双随机等）菜单立即隐藏，手输网址直达也会被拦截，与 APK 端完全同步；在功能开关页保存后本端即时生效。

【② 页面切换提速】页面切换不再整页等待网络：消息/公告/台账等列表先显示本地缓存数据，后台自动刷新出新数据后界面自动更新（无需手动刷新）。

【③ 切页不再阻塞重拉】进入消息页/公告页/首页不再每次都强制重新下载全部数据（消息列表约 1.2MB），大幅减少等待；用户点「刷新」按钮仍是强制从云端取最新。

※ 从 v1.0.41 直接升级即包含 v1.0.42~49 全部改进（轻量投影、6MB 解堵、开关体系、提速）。
※ 本次改动涉及：缓存策略、消息页、公告页、首页、功能开关同步；建议尽快升级。`;

(async () => {
  let release;
  try {
    release = await api('/repos/' + REPO + '/releases', {
      method: 'POST',
      body: JSON.stringify({
        tag_name: TAG,
        target_commitish: 'master',
        name: 'v1.0.49 功能开关修复 + 页面切换提速',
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

  const root = path.join(__dirname, '..', 'dist_release_v1049');
  const assets = [
    { file: path.join(root, 'GZInspection_v1.0.49.exe'), name: 'GZInspection_v1.0.49.exe', type: 'application/octet-stream' },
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
