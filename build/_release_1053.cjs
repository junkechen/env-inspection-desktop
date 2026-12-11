// 发布 v1.0.53 Release：创建 release → 上传 EXE + version.json
// 用法：GH_TOKEN=ghp_xxx node build/_release_1052.cjs
const fs = require('fs');
const path = require('path');
const TOKEN = process.env.GH_TOKEN;
const REPO = 'junkechen/env-inspection-desktop';
const TAG = 'v1.0.53';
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

const NOTES = `对齐手机端 xuncha v3.7.80~85（共用云端，数据实时一致，无需迁移）。

【① 重要修复】双随机检查单提交此前会被云端拒绝（code:-4：缺现场签字）。本版补齐「现场手写签字」：canvas 手写 → 压缩上传 → signature={url,name,role,at} 随单提交，与手机端同契约；未签字时提交按钮禁用。

【② 异常项照片直传】检查项选「异常」后可直接拍照/选图（≤3 张、自动压缩 ≤50KB），照片随检查项归档；云端自动转隐患，提交后提示转入条数，列表显示「已报隐患 N 项」。

【③ 完成单只读回显】已完成单改为「查看详情」：照片/签字图（cloud:// 自动刷新为可访问地址）、异常说明、隐患编号只读展示，与手机端一致。

【④ 临时抽查】新增管理员菜单「临时抽查」，与手机端「我的·临时抽查」同接口：选环保/安全线 → 刷新一轮，批次号带 -T 序号，同月可反复追加、不计入月度 2 次上限；执行页临时单标记「临时N轮」。

【⑤ 不变】v1.0.52 的业务线开关数据过滤、admin 全量可见双随机任务口径保持不变。`;

(async () => {
  let release;
  try {
    release = await api('/repos/' + REPO + '/releases', {
      method: 'POST',
      body: JSON.stringify({
        tag_name: TAG,
        target_commitish: 'master',
        name: 'v1.0.53 同步手机端 APK v3.7.80~85 功能',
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

  const root = path.join(__dirname, '..', 'dist_release_v1053');
  const assets = [
    { file: path.join(root, 'GZInspection_v1.0.53.exe'), name: 'GZInspection_v1.0.53.exe', type: 'application/octet-stream' },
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
