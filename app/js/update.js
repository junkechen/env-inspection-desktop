// 更新检查（渲染进程侧逻辑）：仅检查版本并提示，不下载、不自替换。
// 弱化版：去掉"联网下载 EXE + PowerShell 静默替换自己"的行为，避免被 360 等
// 杀软误判为木马下载器/自我改写。发现新版本时仅弹窗引导用户去浏览器下载。
//
// 分发渠道（v3.7.100）：桌面端专属配置 key='app_update_desktop'
//   { version, downloadUrl, password?, notes? }
//   注意：appConfig 中通用的 key='app_update' 是安卓 APK 的发布配置（version 3.7.x），
//   桌面端绝不能读取它——否则会把 APK 版本号当成 EXE 新版本弹窗引导去下 APK（v1.0.56 事故）。
//   桌面端仅读取 app_update_desktop；缺失时回退 GitHub Release 的 version.json（桌面版本号口径）。
//   三段式 semver 比对；有新版时在系统浏览器打开 downloadUrl，用户自行下载安装。

import { api } from './api.js';

const API = window.electronAPI;

let startupChecked = false;

// 桌面端专属更新配置键名（与 appConfig 集合对齐；安卓端用 app_update）
const APP_UPDATE_KEY = 'app_update_desktop';
// 蓝奏云提取码（与设计说明一致，仅当配置缺省且为蓝奏云链接时兜底）
const BAIDUYUN_PASSWORD = '6dwc';

export function parseVersion(v) {
  const m = String(v || '').match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)] : [0, 0, 0];
}

export function isNewer(latest, current) {
  const x = parseVersion(latest), y = parseVersion(current);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i];
  }
  return false;
}

// 从云端 appConfig 读取桌面端专属更新配置 app_update_desktop
// 兼容两种结构：① 文档直接字段 {key, version, downloadUrl, password, notes, platform?}
//               ② items 数组 [{key, version, downloadUrl, password, notes}]
// 防御：若文档带 platform 字段且不是桌面端（desktop/exe/windows/win），视为非桌面配置忽略。
function isDesktopPlatform(doc) {
  if (!doc || !doc.platform) return true; // 未标平台时按 key 归属桌面
  const p = String(doc.platform).toLowerCase();
  return ['desktop', 'exe', 'windows', 'win', 'pc'].indexOf(p) >= 0;
}
async function fetchCloudAppUpdate() {
  try {
    const cfg = await api.getAppConfig();
    const doc = cfg && cfg[APP_UPDATE_KEY];
    if (!doc || !isDesktopPlatform(doc)) return null;
    // 结构②：items 数组
    let updateItem = null;
    if (doc.items) {
      const items = Array.isArray(doc.items) ? doc.items : [doc.items];
      updateItem = items.find((it) => it && it.key === APP_UPDATE_KEY) || items[0];
    }
    // 结构①：直接字段（文档层即有 version/downloadUrl）
    if (!updateItem || !updateItem.version) {
      if (doc.version) updateItem = doc;
    }
    if (!updateItem || !updateItem.version) return null;
    return {
      version: String(updateItem.version),
      downloadUrl: updateItem.downloadUrl || updateItem.url || '',
      password: updateItem.password || '',
      notes: updateItem.notes || ''
    };
  } catch (e) {
    console.warn('[update] 云端 app_update_desktop 读取失败，将回退 GitHub:', e && e.message);
    return null;
  }
}

// 拉取远端版本信息并对比。返回 { current, latest, info, hasUpdate, releasePage, error }
// info: { version, downloadUrl, password, notes }
// releasePage: 用于在浏览器打开的下载地址（优先 downloadUrl，回退 releasePage/exeUrl）
export async function fetchLatest(opts) {
  opts = opts || {};
  const current = (await API.getAppVersion()) || '0.0.0';

  // 1) 优先：云端 appConfig/app_update
  const cloud = await fetchCloudAppUpdate();
  if (cloud) {
    return {
      current,
      latest: cloud.version,
      info: cloud,
      hasUpdate: isNewer(cloud.version, current),
      releasePage: cloud.downloadUrl || ''
    };
  }

  // 2) 回退：GitHub Release version.json（仅做版本号检测）
  const cfg = await API.getUpdateConfig();
  if (!cfg || !cfg.versionUrl) return { current, error: 'no-version-url' };
  const res = await API.fetchText({ url: cfg.versionUrl, timeout: opts.timeout || 15000 });
  if (res.error) return { current, error: res.error };
  let info;
  try {
    info = JSON.parse(res.text);
  } catch (e) {
    return { current, error: 'bad-json' };
  }
  return {
    current,
    latest: info.version,
    info,
    hasUpdate: isNewer(info.version, current),
    releasePage: cfg.releasePage || info.releasePage || info.exeUrl
  };
}

// 发现新版本时弹窗引导用户前往下载页（由主进程用浏览器打开，不在程序内下载/自替换）。
export async function promptAndUpdate(result) {
  const { ElMessageBox } = window.ElementPlus || {};
  const info = result.info || {};
  const notes = info.notes ? '\n\n更新内容：' + info.notes : '';
  const passwordTip = info.password ? '\n蓝奏云提取码：' + info.password : '';
  const page = result.releasePage || info.downloadUrl || info.exeUrl;
  try {
    await ElMessageBox.confirm(
      `发现新版本 v${info.version || result.latest}（当前 v${result.current}）${passwordTip}。${notes}\n\n点击下方按钮在浏览器中打开下载页，下载新版本后关闭本程序再安装即可完成更新。`,
      '发现新版本',
      { confirmButtonText: '前往下载', cancelButtonText: '稍后', type: 'info' }
    );
    if (page) await API.openExternal(page);
  } catch (e) {
    return { skipped: true };
  }
  return { opened: true };
}

// 启动后静默检查一次（整个进程生命周期内仅一次）
export async function silentStartupCheck() {
  if (startupChecked) return;
  startupChecked = true;
  try {
    const r = await fetchLatest();
    if (!r.error && r.hasUpdate) await promptAndUpdate(r);
  } catch (e) {
    // 静默失败：网络异常、无权限等都不影响正常使用
  }
}
