// 发布 v1.0.51 Release：创建 release → 上传 EXE + version.json
// 用法：GH_TOKEN=ghp_xxx node build/_release_1051.cjs
const fs = require('fs');
const path = require('path');
const TOKEN = process.env.GH_TOKEN;
const REPO = 'junkechen/env-inspection-desktop';
const TAG = 'v1.0.51';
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

const NOTES = `风险排查单据名称与周期显示修复（与手机端显示一致）。

【① 单号名称修复】风险排查列表此前「单号/名称」列显示原始编号串（一长串字母数字），本次改为与手机端一致的友好名称——「车间 · 类型」格式（如：酸轧车间 · 双周、锌锭车间 · 双随机），原始编号移到第二行小字，需要核对编号时仍可查看。

【② 周期/截止列修复】周期列此前因字段错位恒显示「—」，现正确显示排查周期与截止日期（如 2026-W50 截止 2026-12-23），并带逾期标记。

【③ 状态口径补齐】已补检状态此前被误显示为「待检查」，现已正确显示。

【④ admin 全量可见】admin 账号在手机端/电脑端均可查看全部双随机排查单（此前手机端仅检查人可见自己的单，云端已同步支持）。

※ 建议使用风险排查功能的用户升级。`;

(async () => {
  let release;
  try {
    release = await api('/repos/' + REPO + '/releases', {
      method: 'POST',
      body: JSON.stringify({
        tag_name: TAG,
        target_commitish: 'master',
        name: 'v1.0.51 风险排查单据名称与周期显示修复',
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

  const root = path.join(__dirname, '..', 'dist_release_v1051');
  const assets = [
    { file: path.join(root, 'GZInspection_v1.0.51.exe'), name: 'GZInspection_v1.0.51.exe', type: 'application/octet-stream' },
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
