// API 封装：统一对接腾讯云 CloudBase 云函数 HTTP 网关（与 APP 同源共享数据）
//
// 协议：POST 单端点，body = { action, collection?, query?, data? }
// 返回：{ code: 0, data?: [...], user?: {...}, message? }
// 请求必须带 X-TCB-Env 头，否则云函数报 INVALID_ENV。
//
// 注意：云函数 query 接口当前为公开（无需登录即可读取，含 users 明文密码），
// 生产环境请在云函数侧加鉴权，并在网关开启 CORS（Access-Control-Allow-Origin）。
import { computeStats } from './stats_utils.js';
import { cached, invalidate, warm } from './cache.js';
import { setUser } from './store.js';
import {
  DOC_TYPE, STATUS, normalize, sortAnnouncements, filterAnnouncements,
  collectExpiredForArchive, readStats
} from './announcement.js';

// typeof 判断而非裸 window.xxx：node 下的单测会 import 本模块（见 test/*.test.mjs），
// 裸读 window 会让整条依赖链在 ModuleJob 阶段就崩，且报错信息完全指向不到真正原因。
const GW = (typeof window !== 'undefined' && window.__API_BASE__) ||
  'https://anuanbu1-1-6gjqaydwd067dbb1-1421679372.ap-shanghai.app.tcloudbase.com/api';
export const ENV = 'anuanbu1-1-6gjqaydwd067dbb1';

// 公告集合名（需在 CloudBase 控制台预先创建）
const ANN_COL = 'announcement';

// 请求超时（毫秒）：弱网/网关卡死时避免 UI 永久 loading
const REQUEST_TIMEOUT = 20000;

const TOKEN_KEY = 'gz_token';
const USER_KEY = 'gz_user';

export function getToken() { return localStorage.getItem(TOKEN_KEY); }
export function setSession(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}
export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}
export function getStoredUser() {
  try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch (e) { return null; }
}

// 底层 RPC（可指定超时）：调用云函数某个 action，带超时控制。
function buildRpc(timeout) {
  return async function (action, { collection, query, data } = {}) {
    const body = { action };
    if (collection) body.collection = collection;
    if (query) body.query = query;
    if (data) body.data = data;

    const headers = { 'Content-Type': 'application/json', 'X-TCB-Env': ENV };
    const tk = getToken();
    if (tk) headers['Authorization'] = 'Bearer ' + tk;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await fetch(GW, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    } catch (e) {
      clearTimeout(timer);
      if (e && e.name === 'AbortError') throw new Error('请求超时，请检查网络或稍后重试');
      throw new Error('网络请求失败：' + (e && e.message ? e.message : '未知错误'));
    }
    clearTimeout(timer);

    let json = {};
    try { json = await res.json(); } catch (e) { /* 返回非 JSON */ }

    if (!res.ok || json.code === undefined || json.code !== 0) {
      // aiHazard 等业务码已在云函数层给出可读 message，直接透传
      if (json && json.message) throw new Error(json.message);
      throw new Error('请求失败(' + res.status + ')');
    }
    return json;
  };
}
// 默认 20s 超时（弱网/网关卡死时避免 UI 永久 loading）
export const rpc = buildRpc(REQUEST_TIMEOUT);
// AI 识别：模型默认开启思考模式，推理可能超过 60s，单独放大到 120s（对齐 APK ai_hazard_service.dart）
export const rpcLong = buildRpc(120000);

// 角色 / 状态 中文映射（与 APP 枚举保持一致）
export const ROLE_MAP = {
  admin: '管理员', inspector: '检查员', rectifier: '整改负责人',
  supervisor: '督查员', viewer: '只读查看员'
};
export const STATUS_MAP = {
  active: '正常', disabled: '禁用',
  pending: '待处理', processing: '整改中', reviewing: '待验收', closed: '已关闭', deleted: '已删除'
};
export const CATEGORY_MAP = {
  wastewater: '废水排放', wastegas: '废气排放', solidWaste: '固废管理', noise: '噪音污染', other: '其他'
};
export const SEVERITY_MAP = {
  general: '一般', serious: '较大', critical: '重大'
};

function fmt(v) { return v == null ? '' : String(v); }

// 前端分页切片：返回当前页数据 + 总数；page/size 缺失时返回全部
function paginate(list, page, size) {
  const total = list.length;
  const p = Number(page) || 1;
  const s = Number(size) || 0;
  if (!s || s <= 0) return { list, total };
  const start = (p - 1) * s;
  return { list: list.slice(start, start + s), total };
}

// ---------- 本地缓存 ----------
// 各集合缓存时长，按"数据多久可能变一次"设定：
//   用户/部门极少变动 → 较长 TTL；隐患/消息变动较频繁 → 较短 TTL。
//   v1.0.49：cache.js 已 SWR 化（过期先渲旧值 + 后台刷新），TTL 只影响
//   后台刷新频率，不再是切页阻塞时长——大集合从 60s 放宽到 120s，
//   减少切页时的后台重拉流量（messagesList 1.19MB/次）。
const COLLECTION_TTL = {
  hazards: 2 * 60 * 1000,
  users: 5 * 60 * 1000,
  departments: 10 * 60 * 1000,
  message: 2 * 60 * 1000,
  announcement: 2 * 60 * 1000,
  suggestions: 2 * 60 * 1000,
  moduleAssessments: 60 * 1000,
  work_permits: 60 * 1000,
  training_resources: 5 * 60 * 1000,
  training_records: 60 * 1000,
  training_questions: 5 * 60 * 1000,
  // 题库包（v3.7.50）：手机端分片上传的生成题本体（gen_pkg_*）+ 清单（gen_manifest），
  // 一次全量 ≈2.6MB，5 分钟缓存与 training_questions 一致
  training_question_banks: 5 * 60 * 1000,
  // 重污染天气应急事件（v3.7.100）：安环部/admin 发布，全员可见，TTL 较短以便事件变动及时同步
  em_event: 2 * 60 * 1000
};

// 是否写入 localStorage（仅内存缓存则刷新页面即失效）。
// users 设为 false 是安全考虑：云端 query 会返回明文密码（见文件头注释），
// 若持久化到磁盘，等同于把凭据明文留在本地。users 仅 51KB / 约 340ms，
// 只做内存缓存已能覆盖主要收益（同一次会话内多处共享）。
const COLLECTION_PERSIST = {
  users: false
};

// 稳定序列化：保证"内容相同但键顺序不同"的查询生成同一个缓存键。
// 注意不能用 JSON.stringify 的 replacer 数组，它会把嵌套键（如 $in）一并过滤掉。
function stableKey(query) {
  if (!query || typeof query !== 'object') return '{}';
  const walk = (v) => {
    if (Array.isArray(v)) return '[' + v.map(walk).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + walk(v[k])).join(',') + '}';
    }
    return JSON.stringify(v);
  };
  return walk(query);
}

// 集合缓存键：集合名 + 稳定序列化后的查询条件
import { currentDept } from './dept.js';

/**
 * 缓存键 —— 必须带科室维度。
 *
 * 原实现是 'col:' + collection + ':' + stableKey(query)。隐患查询恰好是空 query
 * （pc 端 queryCollection('hazards') 全量拉取），于是键恒为 'col:hazards:{}'，
 * 且 TTL 60s + localStorage 持久化。**加上科室切换后，两个科室会共用同一条缓存**：
 * 环保用户切到安全科，60 秒内看到的仍是环保的旧数据，关掉软件重开也一样。
 *
 * 这类"看起来隔离了、实际是脏数据"的问题极难排查 —— 服务端返回正确、
 * 前端代码也没写错，但屏幕上就是另一个科室的数据。所以缓存键从最底层就带上科室。
 */
function collectionKey(collection, query) {
  return 'col:' + currentDept() + ':' + collection + ':' + stableKey(query);
}

/** 某集合在当前科室下的缓存前缀（失效/取更新时间用） */
export function cachePrefix(collection) {
  return 'col:' + currentDept() + ':' + (collection || '');
}

// 统一查询入口：同一集合 + 同一查询在 TTL 内只发一次网络请求。
// 这是本次提速的关键——修复前仪表盘首屏会把 message（1.4MB / 约 1.7 秒）
// 全量拉取三次（stats 内一次、api.messages 一次、启动取未读数一次），
// 三者拿的其实是同一份数据；现在它们共享同一份缓存。
function queryCollection(collection, query = {}, opts = {}) {
  return cached(collectionKey(collection, query), async () => {
    const r = await rpc('query', { collection, query });
    return r.data || [];
  }, Object.assign({
    ttl: COLLECTION_TTL[collection] || 60000,
    persist: COLLECTION_PERSIST[collection] !== false
  }, opts));
}

// 台账列表数据源（v1.0.46）：云端 hazardsList 标量投影（19 标量字段，title 截 60/description 截 90，
// 不含 photos 等大字段）。替代全量 queryCollection('hazards')：1227 条实测 1.75MB→0.61MB（省 65%），
// 数据增长后远离网关 6MB 单响应上限（12-02 曾因此整页报红）。与手机端/小程序共用同一 action。
// 缓存键前缀仍为 col:DEPT:hazards，写操作后 invalidate(cachePrefix('hazards')) 一并失效。
function hazardsListAll() {
  return cached(collectionKey('hazardsList', {}), async () => {
    const r = await rpc('hazardsList', {});
    return r.data || [];
  }, { ttl: COLLECTION_TTL.hazards || 60000, persist: COLLECTION_PERSIST.hazards !== false });
}

// hazards/hazardsFull 共用的过滤 + 排序（保持原 api.hazards 口径：状态/部门/类别/等级/关键词 + 创建时间倒序）
function filterSortHazards(all, params) {
  const kw = (params.keyword || '').trim();
  const list = (all || []).filter((h) => {
    if (h.status === 'deleted' || h.isDeleted) return false;
    if (params.status && params.status !== 'all' && h.status !== params.status) return false;
    if (params.department && h.department !== params.department) return false;
    if (params.category && h.category !== params.category) return false;
    if (params.severity && h.severity !== params.severity) return false;
    if (kw && !(fmt(h.title).includes(kw) || fmt(h.description).includes(kw) || fmt(h.location).includes(kw) ||
      fmt(h.department).includes(kw) || fmt(h.assigneeName).includes(kw))) return false;
    return true;
  });
  // 默认按创建时间倒序
  return [...list].sort((a, b) => fmt(b.createdAt).localeCompare(fmt(a.createdAt)));
}

// 消息列表数据源（v1.0.47）：云端 messagesList 标量投影（剔除 issueData 隐患快照等大字段，
// content 截 160）。全量 query{collection:'message'} 实测 4507 条≈6.0MB 已超网关 6MB 上限
// （FUNCTIONS_INVOCATION_FAILED 以 HTTP 400 返回 → 仪表盘五路并行整体失败 → 全界面无数据）。
// isRead 标量保留，未读数/已读标记逻辑不变；写操作（已读/催办）后既有前缀失效照常覆盖。
function messagesListAll() {
  return cached(collectionKey('messageList', {}), async () => {
    const r = await rpc('messagesList', {});
    return r.data || [];
  }, { ttl: COLLECTION_TTL.message || 60000, persist: COLLECTION_PERSIST.message !== false });
}

// 公告集合未创建时，云端 add 返回 -10「添加失败，未返回ID」。
// 这个原始提示对使用者毫无指引，这里翻译成可执行的排查建议。
function annAddHint(e) {
  const msg = (e && e.message) || '';
  if (/未返回ID|添加失败/.test(msg)) {
    return new Error('保存失败：云端 announcement 集合尚未创建。请管理员在腾讯云 CloudBase 控制台 → 数据库中新建 announcement 集合后重试。');
  }
  return e;
}

export const api = {
  // ---------- 认证 ----------
  login: async (username, password) => {
    // 云端 login action 同时支持按 username 或 name 匹配，
    // 这里两个都带上，用户输账号或姓名都能登录。
    const r = await rpc('login', { query: { username, name: username, password } });
    return { token: 'cb_' + Date.now(), user: r.user };
  },
  me: () => getStoredUser(),

  // 从云端重新拉取「当前登录用户」的最新资料（业务权限 businessTypes、科室、角色等），
  // 并即时写回 store.user 与本地持久化。管理员在后台调整某账号权限后，
  // 该账号无需重新登录即可拿到新增业务。
  refreshMe: async () => {
    const cur = getStoredUser();
    if (!cur) return null;
    // 先强制失效 users 缓存，确保拿到后台最新权限（updateUser 已 invalidate，但跨端/同机其他会话改动需主动刷）
    try { await api.refreshCache('users'); } catch (e) { /* 忽略 */ }
    let list;
    try { list = await queryCollection('users'); } catch (e) { return null; }
    const found = (list || []).find(u =>
      (cur._id && String(u._id) === String(cur._id)) ||
      (cur.id && String(u.id) === String(cur.id)) ||
      (cur.username && u.username === cur.username) ||
      (cur.name && u.name === cur.name)
    );
    if (found) {
      setUser(found);
      try { localStorage.setItem(USER_KEY, JSON.stringify(found)); } catch (e) { /* 忽略 */ }
    }
    return found || null;
  },

  // ---------- 用户 ----------
  users: async (params = {}) => {
    const all = await queryCollection('users');
    let list = all.filter(u => u.status !== 'deleted');
    // 状态筛选（active/pending/disabled）；此前漏了这段，下拉选什么都返回全部
    if (params.status && params.status !== 'all') {
      list = list.filter(u => (u.status || 'active') === params.status);
    }
    const kw = (params.keyword || '').trim();
    if (kw) {
      list = list.filter(u =>
        fmt(u.name).includes(kw) || fmt(u.username).includes(kw) || fmt(u.phone).includes(kw) || fmt(u.department).includes(kw));
    }
    // 按姓名拼音/字母排序
    list = [...list].sort((a, b) => fmt(a.name).localeCompare(fmt(b.name), 'zh'));
    return paginate(list, params.page, params.size);
  },
  // 写操作后失效对应集合的缓存，否则界面会继续显示改前的数据
  createUser: async (u) => {
    const r = await rpc('add', { collection: 'users', data: u });
    invalidate(cachePrefix('users'));
    return r;
  },
  updateUser: async (id, u) => {
    const r = await rpc('update', { collection: 'users', query: { _id: id }, data: u });
    invalidate(cachePrefix('users'));
    return r;
  },
  deleteUser: async (id) => {
    // 软删除：云端无 delete action，标记 status='deleted'（列表已过滤该状态），
    // 之前误写为 'disabled'，界面上看起来只是「禁用」而不是删除。
    // 同时置 isActive=false 并随机化密码，防止该账号再从 APP 端登录。
    const r = await rpc('update', { collection: 'users', query: { _id: id }, data: { status: 'deleted', isDeleted: true, isActive: false, password: 'Deleted_' + Date.now() } });
    invalidate(cachePrefix('users'));
    return r;
  },
  resetPassword: async (id) => {
    const r = await rpc('update', { collection: 'users', query: { _id: id }, data: { password: '123456' } });
    invalidate(cachePrefix('users'));
    return r;
  },

  // ---------- 动态字典配置（appConfig 集合） ----------
  /**
   * 读取全部配置文档，按 key 索引：{ business_types: {...}, issue_categories: {...} }
   *
   * 集合不需要预先在控制台创建：云函数首次 add 会自建；读取时集合不存在会
   * 返回空列表而不是报错，config_store 会自动回退内置字典并尝试播种。
   */
  getAppConfig: async () => {
    let all = [];
    try {
      all = await queryCollection('appConfig');
    } catch (e) {
      // 集合不存在 / 网关异常：视为「尚未配置」，由上层走内置兜底
      console.warn('[api] appConfig 读取失败，将使用内置字典:', e && e.message);
      return {};
    }
    const map = {};
    (all || []).forEach((d) => { if (d && d.key) map[d.key] = d; });
    return map;
  },
  /**
   * 保存某类配置（upsert）。operator 为当前操作者，会随文档落盘用于问责。
   *
   * 权限说明：这里只是「数据访问层」的入口，真正的边界在云函数
   * （index.js 的 requireAdminForConfig）——前端可以被绕过，云端必须校验。
   * 前端仍做一次判断，目的是立刻给出可读原因，而不是发出注定失败的请求。
   */
  saveAppConfig: async (key, items, operator) => {
    let all = [];
    try { all = await queryCollection('appConfig'); } catch (e) { all = []; }
    const doc = (all || []).find((d) => d && d.key === key);
    const payload = {
      key,
      items,
      updateBy: (operator && (operator.username || operator.name)) || '',
      updateTime: new Date().toISOString(),
      version: ((doc && Number(doc.version)) || 0) + 1,
      // 云函数侧的身份凭据（会被完后剔除，不落库）。当前电脑端用的是本地伪 token，
      // 云端核不到身份，所以显式带上操作者账号，由服务端回表核对该账号是否仍在管理员状态。
      __operator: {
        username: (operator && operator.username) || '',
        name: (operator && operator.name) || '',
        role: (operator && operator.role) || ''
      }
    };
    let r;
    if (doc && doc._id) {
      r = await rpc('update', { collection: 'appConfig', query: { _id: doc._id }, data: payload });
    } else {
      r = await rpc('add', { collection: 'appConfig', data: payload });
    }
    invalidate(cachePrefix('appConfig'));
    return r;
  },

  // ---------- 部门 ----------
  // 数据契约对齐手机端 department_manage_screen.dart（v3.7.40+）：
  //   { name, parentId(父部门 _id，空/缺省=根), sort, status('active'/'deleted'),
  //     createdAt, updatedAt }
  // 旧数据无 parentId 视为根部门；排序 sort 升序、同名按名称。
  departments: async () => {
    const all = await queryCollection('departments');
    // 软删口径：status==='deleted'（手机端口径）；兼容旧桌面端写入的 isDeleted 标记
    return all.filter(d => d.status !== 'deleted' && !d.isDeleted);
  },
  createDept: async (d) => {
    const r = await rpc('add', { collection: 'departments', data: d });
    invalidate(cachePrefix('departments'));
    return r;
  },
  updateDept: async (id, d) => {
    const r = await rpc('update', { collection: 'departments', query: { _id: id }, data: d });
    invalidate(cachePrefix('departments'));
    return r;
  },
  // 软删字段对齐手机端：status='deleted'（此前用 isDeleted，手机端只认 status，会导致
  // 桌面端删除的部门在手机端仍显示），并回写 updatedAt
  deleteDept: async (id) => {
    const r = await rpc('update', { collection: 'departments', query: { _id: id }, data: { status: 'deleted', updatedAt: new Date().toISOString() } });
    invalidate(cachePrefix('departments'));
    return r;
  },
  // 部门改名联动（对齐手机端 v3.7.41 renameDepartment）：把 hazards 集合中
  // department==oldName 的历史问题批量更新为 newName，保证统计口径一致。
  // 优先 updateMany 一次改完；云端未部署时降级逐条 update。返回更新条数。
  syncDeptRename: async (oldName, newName) => {
    if (!oldName || oldName === newName) return 0;
    // v1.0.46：只按 department 找 _id，标量投影足够（顺带省一次 1.75MB 全量拉取）
    const all = await hazardsListAll();
    const ids = (all || []).filter(h => (h.department || '') === oldName).map(h => h._id);
    if (!ids.length) return 0;
    try {
      await rpc('updateMany', { collection: 'hazards', query: { _id: { $in: ids } }, data: { department: newName } });
      invalidate(cachePrefix('hazards'));
      return ids.length;
    } catch (e) {
      if (e && e.message && /unknown|未知|updateMany/i.test(e.message)) {
        let n = 0;
        const batch = 10;
        for (let i = 0; i < ids.length; i += batch) {
          const chunk = ids.slice(i, i + batch);
          await Promise.all(chunk.map(id =>
            rpc('update', { collection: 'hazards', query: { _id: id }, data: { department: newName } }).then(() => { n++; }).catch(() => {})
          ));
        }
        invalidate(cachePrefix('hazards'));
        return n;
      }
      throw e;
    }
  },

  // ---------- 隐患 ----------
  // v1.0.46：列表数据源切云端 hazardsList 标量投影（见 hazardsListAll 注释）——
  // 列表/仪表盘/排名/总览只消费标量字段，投影完全覆盖；详情/导出走全量（getHazard/hazardsFull）。
  hazards: async (params = {}) => {
    const all = await hazardsListAll();
    return paginate(filterSortHazards(all, params), params.page, params.size);
  },
  // v1.0.46 新增：全量台账（含 photos/完整 description/updatedAt 等），供导出等需要大字段的场景
  hazardsFull: async (params = {}) => {
    const all = await queryCollection('hazards');
    return paginate(filterSortHazards(all, params), params.page, params.size);
  },
  createHazard: async (h) => {
    const r = await rpc('add', { collection: 'hazards', data: h });
    invalidate(cachePrefix('hazards'));
    return r;
  },
  updateHazard: async (id, h) => {
    const r = await rpc('update', { collection: 'hazards', query: { _id: id }, data: h });
    invalidate(cachePrefix('hazards'));
    return r;
  },
  // 详情（v1.0.46）：改单条按需拉取（query{_id} 实测约 2KB，含 photos/updatedAt/验收意见全字段），
  // 不再连带全量集合；仍走缓存（key 含 _id），写操作后随 hazards 前缀一并失效
  getHazard: async (id) => {
    if (!id) return null;
    const rows = await cached(collectionKey('hazards', { _id: id }), async () => {
      const r = await rpc('query', { collection: 'hazards', query: { _id: id } });
      return r.data || [];
    });
    return (rows && rows[0]) || null;
  },
  remindHazard: async (id, content) => {
    const r = await rpc('sendReminder', { data: { issueId: id, content } });
    // 催办会新增消息，消息列表需刷新
    invalidate(cachePrefix('message'));
    return r;
  },

  // ---------- 消息 ----------
  // 云端集合名是 message（单数，实测 908 条），APP 用的也是它。
  // 此前误写为 messages（复数，实为 0 条空集合），导致消息列表全空。
  // 未读字段是 isRead(boolean)，不是 read/status。
  messages: async (params = {}) => {
    // v1.0.47：数据源切云端 messagesList 标量投影（见 messagesListAll 注释）
    const all = await messagesListAll();
    let list = all.slice();
    if (params.read === 'false' || params.read === false) {
      list = list.filter(m => m.isRead !== true);
    } else if (params.read === 'true' || params.read === true) {
      list = list.filter(m => m.isRead === true);
    }
    list = list.sort((a, b) => fmt(b.createdAt || b._createTime).localeCompare(fmt(a.createdAt || a._createTime)));
    const unread = all.filter(m => m.isRead === false).length;
    return Object.assign(paginate(list, params.page, params.size), { unread });
  },
  readMessage: async (id) => {
    const r = await rpc('update', { collection: 'message', query: { _id: id }, data: { isRead: true } });
    invalidate(cachePrefix('message'));
    return r;
  },
  readAllMessages: async (ids, onProgress) => {
    const list = Array.isArray(ids) ? ids : [];
    if (!list.length) return true;
    // 优先尝试云端 updateMany（一次改多条）；若云端未部署则降级为逐条 update
    try {
      await rpc('updateMany', { collection: 'message', query: { _id: { $in: list } }, data: { isRead: true } });
      invalidate(cachePrefix('message'));
      return true;
    } catch (e) {
      if (e && e.message && /unknown|未知|updateMany/i.test(e.message)) {
        // 降级：10 条并发逐条更新，避免一次发 700+ 请求把窗口卡死
        const batch = 10;
        for (let i = 0; i < list.length; i += batch) {
          const chunk = list.slice(i, i + batch);
          await Promise.all(chunk.map(id =>
            rpc('update', { collection: 'message', query: { _id: id }, data: { isRead: true } }).catch(() => null)
          ));
          if (typeof onProgress === 'function') onProgress(Math.min(i + batch, list.length), list.length);
        }
        invalidate(cachePrefix('message'));
        return true;
      }
      throw e;
    }
  },

  // ---------- 统计 ----------
  // 云函数无 stats action，前端计算；聚合逻辑在 stats_utils.computeStats。
  // 三个集合查询全部走缓存，与列表页/启动未读数共享同一份数据，
  // 因此仪表盘不会重复拉取（修复前 message 会被重复拉取三次）。
  stats: async () => {
    const [hazardsAll, usersAll, messages] = await Promise.all([
      queryCollection('hazards'),
      queryCollection('users'),
      queryCollection('message')
    ]);
    const hazards = hazardsAll.filter((h) => h.status !== 'deleted' && !h.isDeleted);
    const users = usersAll.filter(u => u.status !== 'deleted');

    const s = computeStats(hazards);

    return {
      ...s,
      unreadMessages: messages.filter(m => m.isRead === false).length,
      userCount: users.length
    };
  },

  // ---------- 公告 ----------
  // 存储说明（实测约束，勿改）：
  //  · 单集合 announcement，docType 区分 announcement / read / audit，
  //    这样只需在控制台建 1 个集合即可，不必再建「已读表」「日志表」。
  //  · 集合必须先在 CloudBase 控制台创建，否则 add 返回 -10「添加失败，未返回ID」。
  //  · 云端无 remove 动作 → 删除一律软删除（isDeleted）。
  //  · 云端无 updateMany → 批量只能逐条。
  //  · query 支持服务端字段过滤与 $in（已实测）→ 按 docType 过滤，避免把基数更大的
  //    read/audit 文档一起拉回来。
  announcements: async (params = {}) => {
    const all = await queryCollection(ANN_COL, { docType: DOC_TYPE.ANN });
    let list = all.filter((a) => a.isDeleted !== true).map(normalize);
    list = sortAnnouncements(filterAnnouncements(list, params, Date.now()));
    return paginate(list, params.page, params.size);
  },
  getAnnouncement: async (id) => {
    const all = await queryCollection(ANN_COL, { docType: DOC_TYPE.ANN });
    const d = all.find((x) => String(x._id) === String(id));
    return d ? normalize(d) : null;
  },
  createAnnouncement: async (a) => {
    let r;
    try {
      r = await rpc('add', { collection: ANN_COL, data: Object.assign({ docType: DOC_TYPE.ANN }, a) });
    } catch (e) {
      throw annAddHint(e);
    }
    invalidate(cachePrefix(ANN_COL));
    // 云端 add 通常不回传 _id（实测该云函数如此），能拿到就返回，拿不到返回空串，
    // 由调用方决定是否需要补写关联数据（如审计日志）。
    const d = r && r.data;
    return String((r && (r.id || r._id || r.insertedId)) || (d && (d.id || d._id || d.insertedId)) || '');
  },
  updateAnnouncement: async (id, a) => {
    const r = await rpc('update', { collection: ANN_COL, query: { _id: id }, data: a });
    invalidate(cachePrefix(ANN_COL));
    return r;
  },
  // 软删除：云端无 remove 动作，只能置标记
  deleteAnnouncement: async (id, who) => {
    const r = await rpc('update', {
      collection: ANN_COL, query: { _id: id },
      data: { isDeleted: true, deletedAt: new Date().toISOString(), deletedBy: who || '' }
    });
    invalidate(cachePrefix(ANN_COL));
    return r;
  },

  // 已读：一条 (公告, 用户) 对应一个 read 文档。
  // 相比在公告文档上维护 readBy 数组，这里用「新增文档」而非「读改写」，
  // 避免多人同时阅读时互相覆盖导致已读丢失。
  announcementReads: async (ids) => {
    const list = Array.isArray(ids) ? ids : [];
    if (!list.length) return [];
    const r = await rpc('query', { collection: ANN_COL, query: { docType: DOC_TYPE.READ, announcementId: { $in: list } } });
    return r.data || [];
  },
  markAnnouncementRead: async (id, user) => {
    const uid = user ? String(user._id || user.id || user.username || '') : '';
    if (!uid) return false;
    const r = await rpc('query', { collection: ANN_COL, query: { docType: DOC_TYPE.READ, announcementId: id, userId: uid } });
    if ((r.data || []).length) return false; // 已读过则不重复计数
    try {
      await rpc('add', {
        collection: ANN_COL,
        data: {
          docType: DOC_TYPE.READ, announcementId: id, userId: uid,
          userName: (user && (user.name || user.username)) || '',
          readAt: new Date().toISOString()
        }
      });
    } catch (e) { throw annAddHint(e); }
    return true;
  },
  // 批量统计：一次 $in 查询取回这批公告的全部已读文档，再本地聚合出阅读量与本人已读
  announcementStats: async (ids, user) => {
    const reads = await api.announcementReads(ids);
    const uid = user ? String(user._id || user.id || user.username || '') : '';
    const map = {};
    (Array.isArray(ids) ? ids : []).forEach((id) => { map[id] = readStats(reads, id, uid); });
    return map;
  },

  // 审计日志
  announcementAudits: async (announcementId) => {
    const r = await rpc('query', { collection: ANN_COL, query: { docType: DOC_TYPE.AUDIT, announcementId } });
    return (r.data || []).sort((a, b) => fmt(b.createdAt).localeCompare(fmt(a.createdAt)));
  },
  writeAnnouncementAudit: async (announcementId, action, user, detail) => {
    try {
      return await rpc('add', {
        collection: ANN_COL,
        data: {
          docType: DOC_TYPE.AUDIT, announcementId, action,
          operatorId: user ? String(user._id || user.id || user.username || '') : '',
          operatorName: user ? (user.name || user.username || '') : '',
          detail: detail || '', createdAt: new Date().toISOString()
        }
      });
    } catch (e) { throw annAddHint(e); }
  },

  // 过期自动归档：逐条写回（云端无 updateMany）；归档同时取消置顶，避免占位
  archiveExpiredAnnouncements: async (list, user) => {
    const expired = collectExpiredForArchive(list, Date.now());
    if (!expired.length) return 0;
    for (const a of expired) {
      await rpc('update', {
        collection: ANN_COL, query: { _id: a._id },
        data: { status: STATUS.ARCHIVED, archivedAt: new Date().toISOString(), pinned: false }
      }).catch(() => null);
      await api.writeAnnouncementAudit(a._id, 'archive', user,
        '到达过期时间，系统自动归档：' + (a.title || '')).catch(() => null);
    }
    invalidate(cachePrefix(ANN_COL));
    return expired.length;
  },

  // ---------- 上传 ----------
  upload: (fileName, fileData) => rpc('uploadImage', { data: { fileName, fileData } }),

  // ---------- 云存储文件 URL 刷新 ----------
  // cloud:// 格式的 fileID 无法被浏览器直接加载，必须刷新为临时 HTTPS URL（与 APK 一致）
  getFileUrl: async (filePath, maxAge = 60 * 60 * 24 * 30) => {
    const r = await rpc('getFileUrl', { data: { filePath, maxAge } });
    return r.url || '';
  },

  // ---------- AI 隐患识别（action: aiHazard，独立 120s 超时） ----------
  // 与 APK ai_hazard_service.dart 同协议：POST {action:'aiHazard', data:{images:[base64...], location?, note?}}
  // 网关对请求体大小限制约 100KB（单张 base64 必须 ≤ ~75KB），故桌面端同样强制最多 1 张。
  aiHazard: async (images, { location, note } = {}) => {
    const data = { images };
    if (location && location.trim()) data.location = location.trim();
    if (note && note.trim()) data.note = note.trim();
    const r = await rpcLong('aiHazard', { data });
    // 云函数返回 { code:0, analysis:{...}, raw? }
    if (r.analysis && typeof r.analysis === 'object') return { analysis: r.analysis, raw: r.raw || '' };
    if (r.raw) return { analysis: null, raw: r.raw };
    return { analysis: null, raw: '' };
  },

  // ---------- 合理化建议（集合 suggestions） ----------
  // 软删除：列表统一过滤 isDeleted。可见性：全员可读；评审组/管理决议走权限层。
  suggestions: async (params = {}) => {
    const all = await queryCollection('suggestions');
    const kw = (params.keyword || '').trim();
    let list = (all || []).filter((s) => !s.isDeleted && s.status !== 'deleted');
    if (params.status && params.status !== 'all') list = list.filter((s) => s.status === params.status);
    if (params.category && params.category !== 'all') list = list.filter((s) => (s.category || '').indexOf(params.category) >= 0);
    if (kw) list = list.filter((s) => (s.title || '').indexOf(kw) >= 0 || (s.name || '').indexOf(kw) >= 0 || (s.department || '').indexOf(kw) >= 0 || (s.proposal || '').indexOf(kw) >= 0);
    list = [...list].sort((a, b) => fmt(b.createdAt || '').localeCompare(fmt(a.createdAt || '')));
    return paginate(list, params.page, params.size);
  },
  createSuggestion: async (s) => {
    const r = await rpc('add', { collection: 'suggestions', data: s });
    invalidate(cachePrefix('suggestions'));
    return r;
  },
  updateSuggestion: async (id, s) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const r = await rpc('update', { collection: 'suggestions', query: q, data: s });
    invalidate(cachePrefix('suggestions'));
    return r;
  },
  deleteSuggestion: async (id) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const r = await rpc('update', { collection: 'suggestions', query: q, data: { isDeleted: true, deletedAt: new Date().toISOString() } });
    invalidate(cachePrefix('suggestions'));
    return r;
  },

  // ---------- 重污染天气应急事件（集合 em_event，v3.7.100） ----------
  // 权限：安环部/admin 可新建/编辑/删除；全员可见（事件由平台推送，桌面端仅做台账管理）
  // 字段：title, level(Ⅲ/Ⅱ/Ⅰ), enterpriseId(数字：冠洲6/鼎鑫7), govDocNo, startTime, notice, status(issued/draft)
  emEvents: async (params = {}) => {
    const all = await queryCollection('em_event');
    const kw = (params.keyword || '').trim();
    let list = (all || []).filter((e) => !e.isDeleted && e.status !== 'deleted');
    if (params.status && params.status !== 'all') list = list.filter((e) => e.status === params.status);
    if (params.level && params.level !== 'all') list = list.filter((e) => e.level === params.level);
    if (kw) list = list.filter((e) =>
      (e.title || '').indexOf(kw) >= 0 || (e.govDocNo || '').indexOf(kw) >= 0 || (e.notice || '').indexOf(kw) >= 0);
    list = [...list].sort((a, b) => fmt(b.startTime || b.createdAt || '').localeCompare(fmt(a.startTime || a.createdAt || '')));
    return paginate(list, params.page, params.size);
  },
  createEmEvent: async (e) => {
    const payload = Object.assign({
      title: e.title || '',
      level: e.level || 'Ⅲ',
      enterpriseId: e.enterpriseId || 0,
      govDocNo: e.govDocNo || '',
      startTime: e.startTime || new Date().toISOString(),
      notice: e.notice || '',
      status: e.status || 'issued',
      isDeleted: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    const r = await rpc('add', { collection: 'em_event', data: payload });
    invalidate(cachePrefix('em_event'));
    return r;
  },
  updateEmEvent: async (id, e) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const payload = Object.assign({
      title: e.title || '',
      level: e.level || 'Ⅲ',
      enterpriseId: e.enterpriseId || 0,
      govDocNo: e.govDocNo || '',
      startTime: e.startTime || '',
      notice: e.notice || '',
      status: e.status || 'issued',
      updatedAt: new Date().toISOString()
    });
    const r = await rpc('update', { collection: 'em_event', query: q, data: payload });
    invalidate(cachePrefix('em_event'));
    return r;
  },
  deleteEmEvent: async (id) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const r = await rpc('update', {
      collection: 'em_event', query: q,
      data: { isDeleted: true, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    });
    invalidate(cachePrefix('em_event'));
    return r;
  },

  // ---------- 模块考核落实单（集合 moduleAssessments） ----------
  // 可见性过滤在服务端已收窄（非安环部只拉自己为被审核人的单子）；
  // 内存侧再按 canViewAssessment 兜底（同机换号/越权残留）。
  assessments: async (params = {}) => {
    const all = await queryCollection('moduleAssessments');
    const kw = (params.keyword || '').trim();
    let list = (all || []).filter((a) => !a.isDeleted && a.status !== 'deleted');
    if (params.status && params.status !== 'all') list = list.filter((a) => a.status === params.status);
    if (params.category && params.category !== 'all') list = list.filter((a) => (a.category || '') === params.category);
    if (kw) list = list.filter((a) => (a.reportNo || '').indexOf(kw) >= 0 || (a.auditedDept || '').indexOf(kw) >= 0 || (a.auditedPerson || '').indexOf(kw) >= 0);
    list = [...list].sort((a, b) => fmt(b.createdAt || '').localeCompare(fmt(a.createdAt || '')));
    return paginate(list, params.page, params.size);
  },
  createAssessment: async (a) => {
    const r = await rpc('add', { collection: 'moduleAssessments', data: a });
    invalidate(cachePrefix('moduleAssessments'));
    return r;
  },
  updateAssessment: async (id, a) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const r = await rpc('update', { collection: 'moduleAssessments', query: q, data: a });
    invalidate(cachePrefix('moduleAssessments'));
    return r;
  },

  // ---------- 作业票签批（集合 work_permits） ----------
  // 与设计文档对齐：移动端 / 电脑端读写同一集合，数据天然一致。
  // 类型中文同移动端 permitTypeName；状态中文同 permitStatusName。
  workPermits: async (params = {}) => {
    const all = await queryCollection('work_permits');
    const kw = (params.keyword || '').trim();
    let list = (all || []).filter((p) => !p.isDeleted && p.status !== 'deleted');
    if (params.type && params.type !== 'all') list = list.filter((p) => (p.permitType || '') === params.type);
    if (params.status && params.status !== 'all') list = list.filter((p) => (p.status || '') === params.status);
    if (params.workshop && params.workshop !== 'all') list = list.filter((p) => (p.workshop || '') === params.workshop);
    if (kw) list = list.filter((p) =>
      (p.title || '').indexOf(kw) >= 0 || (p.applicantName || '').indexOf(kw) >= 0 ||
      (p.location || '').indexOf(kw) >= 0 || (p.workshop || '').indexOf(kw) >= 0 ||
      String(p.id || p._id || '').indexOf(kw) >= 0);
    list = [...list].sort((a, b) => fmt(b.createdAt || '').localeCompare(fmt(a.createdAt || '')));
    return paginate(list, params.page, params.size);
  },
  createWorkPermit: async (p) => {
    const r = await rpc('add', { collection: 'work_permits', data: p });
    invalidate(cachePrefix('work_permits'));
    return r;
  },
  updateWorkPermit: async (id, p) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const r = await rpc('update', { collection: 'work_permits', query: q, data: p });
    invalidate(cachePrefix('work_permits'));
    return r;
  },
  deleteWorkPermit: async (id) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const r = await rpc('update', {
      collection: 'work_permits',
      query: q,
      data: { isDeleted: true, deletedAt: new Date().toISOString() }
    });
    invalidate(cachePrefix('work_permits'));
    return r;
  },

  // ---------- 培训资源（集合 training_resources） ----------
  // 轻量化：仅存元数据 + 外链（政府权威源）/ 云端 URL（内部课件），媒体不落地本地。
  trainingResources: async (params = {}) => {
    const all = await queryCollection('training_resources');
    const kw = (params.keyword || '').trim();
    let list = (all || []).filter((r) => r.status !== 'deleted' && !r.isDeleted);
    if (params.category && params.category !== 'all') list = list.filter((r) => (r.category || '') === params.category);
    if (params.source && params.source !== 'all') list = list.filter((r) => (r.source || '') === params.source);
    if (kw) list = list.filter((r) => (r.title || '').indexOf(kw) >= 0 || (r.summary || '').indexOf(kw) >= 0);
    list = [...list].sort((a, b) => fmt(b.createdAt || '').localeCompare(fmt(a.createdAt || '')));
    return paginate(list, params.page, params.size);
  },
  createTrainingResource: async (r) => {
    const d = await rpc('add', { collection: 'training_resources', data: r });
    invalidate(cachePrefix('training_resources'));
    return d;
  },
  updateTrainingResource: async (id, r) => {
    const q = id.length > 24 ? { id } : { _id: id };
    const d = await rpc('update', { collection: 'training_resources', query: q, data: r });
    invalidate(cachePrefix('training_resources'));
    return d;
  },

  // ---------- 培训记录（集合 training_records） ----------
  // 一人一档明细：学习时长 / 考试成绩 / 竞赛得分（3号令 §22 如实记录）。
  trainingRecords: async (params = {}) => {
    const all = await queryCollection('training_records');
    const kw = (params.keyword || '').trim();
    let list = (all || []).filter((r) => r.status !== 'deleted' && !r.isDeleted);
    if (params.type && params.type !== 'all') list = list.filter((r) => (r.type || '') === params.type);
    if (params.person && params.person.trim()) list = list.filter((r) => (r.personName || '').indexOf(params.person.trim()) >= 0);
    if (params.dept && params.dept !== 'all') list = list.filter((r) => (r.deptCode || '') === params.dept);
    if (kw) list = list.filter((r) =>
      (r.personName || '').indexOf(kw) >= 0 || (r.content || '').indexOf(kw) >= 0 || (r.deptCode || '').indexOf(kw) >= 0);
    list = [...list].sort((a, b) => fmt(b.at || '').localeCompare(fmt(a.at || '')));
    return paginate(list, params.page, params.size);
  },
  createTrainingRecord: async (r) => {
    const d = await rpc('add', { collection: 'training_records', data: r });
    invalidate(cachePrefix('training_records'));
    return d;
  },

  // ---------- 培训题库（集合 training_questions，双端共用） ----------
  // 三态：pending 待确认 / enabled 已启用 / disabled 已停用；安环部确认后生效。
  // 字段与手机端 TrainingQuestionItem 一致：id/type/stem/options/answer/explain/
  // category/level/source/sourceRef/status/confirmedBy/confirmedAt/updatedAt。
  trainingQuestions: async (params = {}) => {
    const all = await queryCollection('training_questions');
    // v3.7.50：合并题库包（手机端分片上传的生成题本体，training_question_banks）。
    // 包内题与本地生成器同 id（gen_*），mergeQuestions 云端优先 → 手机端推送的
    // 确认/停用结果（training_questions 同 id 覆盖）仍最权威；包缺失/无网时
    // 本地生成器兜底，行为与 v1.0.39 一致。
    let pkgItems = [];
    try {
      const pkgs = await queryCollection('training_question_banks');
      (pkgs || []).forEach((p) => {
        if (p && !p.isDeleted && p.id && String(p.id).startsWith('gen_pkg_') && Array.isArray(p.items)) {
          pkgItems = pkgItems.concat(p.items);
        }
      });
    } catch (_) { /* 题库包缺失时静默，走本地生成器兜底 */ }
    const kw = (params.keyword || '').trim();
    let list = (all || []).concat(pkgItems).filter((q) => !q.isDeleted);
    if (params.status && params.status !== 'all') list = list.filter((q) => (q.status || '') === params.status);
    if (params.category && params.category !== 'all') list = list.filter((q) => (q.category || '') === params.category);
    if (params.type && params.type !== 'all') list = list.filter((q) => (q.type || '') === params.type);
    if (kw) list = list.filter((q) =>
      (q.stem || '').indexOf(kw) >= 0 || (q.explain || '').indexOf(kw) >= 0 || (q.sourceRef || '').indexOf(kw) >= 0);
    list = [...list].sort((a, b) => fmt(b.updatedAt || '').localeCompare(fmt(a.updatedAt || '')));
    return paginate(list, params.page, params.size);
  },
  createTrainingQuestion: async (q) => {
    const d = await rpc('add', { collection: 'training_questions', data: q });
    invalidate(cachePrefix('training_questions'));
    return d;
  },
  updateTrainingQuestion: async (id, q) => {
    const key = String(id).length > 24 ? { _id: id } : { id };
    const d = await rpc('update', { collection: 'training_questions', query: key, data: q });
    invalidate(cachePrefix('training_questions'));
    return d;
  },

  // ---------- 缓存 ----------
  // 后台预热：登录后把各集合提前取回，之后切换页面/打开弹窗即可即时渲染。
  // 不 await、失败静默，绝不阻塞登录流程。
  // v1.0.48：预热切轻量投影源——原来预热全量 hazards(1.75MB)+全量 message(3.51MB)，
  // 每次登录后台狂拉 ~6MB 挤占带宽（首屏/页面切换被抢慢），且全量源现在只有导出在用。
  // 改为预热列表页真实消费的 hazardsList(0.61MB)/messagesList(1.19MB) 缓存键。
  warmCache: () => {
    hazardsListAll().catch(() => null);
    messagesListAll().catch(() => null);
    const jobs = [
      ['users', {}],
      ['departments', {}],
      [ANN_COL, { docType: DOC_TYPE.ANN }],
      ['suggestions', { isDeleted: { $ne: true } }],
      ['moduleAssessments', { isDeleted: { $ne: true } }],
      ['work_permits', { isDeleted: { $ne: true } }],
      ['training_resources', { isDeleted: { $ne: true } }],
      ['training_records', { isDeleted: { $ne: true } }],
      ['training_questions', { isDeleted: { $ne: true } }],
      ['em_event', { isDeleted: { $ne: true } }]
    ];
    for (const [collection, query] of jobs) {
      warm(collectionKey(collection, query), async () => {
        const r = await rpc('query', { collection, query });
        return r.data || [];
      }, {
        ttl: COLLECTION_TTL[collection] || 60000,
        persist: COLLECTION_PERSIST[collection] !== false
      });
    }
  },
  // 强制刷新指定集合（各页面刷新按钮可用）；不传参则刷新全部集合缓存
  // 注意前缀必须带科室（cachePrefix），否则命中不到实际键值
  refreshCache: (collection) => invalidate(cachePrefix(collection)),
  // 清空本应用写入的全部本地缓存
  clearCache: () => invalidate(''),

  // ==================== v1.0.45 新增：对齐 APK v3.7.76 ====================
  // 以下 6 个模块为电脑端补齐手机端功能：风险排查 / 功能开关 / 双随机池 / 用户轻量投影
  // （重污染应急台账复用通用 query/add，无需新 action）

  /**
   * 用户轻量投影（v3.7.69 云端 usersList）：仅返回无密码字段的用户列表。
   * 用途：双随机池成员选择、用户管理数据源。不传参 = 全量（平台管理端口径）。
   */
  usersList: async () => {
    const r = await rpc('usersList', {});
    return r.data || [];
  },

  /**
   * 风险排查·按单检查（APK checklist_screen.dart v3.7.84，小程序同契约）。
   * getMyCheckTasks(data:{status, userId}) → {code,list}
   *   status: pending(待检查) | completed(已完成) | all(全部)
   *   传 userId：双随机单仅检查人本人可见/可提交（v3.7.70）；不传=平台管理端全量口径
   * submitCheckTask(data:{taskKey, items, status, completedBy, userId, exemptReason, signature})
   *   item.result ∈ ok(正常)/issue(异常)/skip(免检)；异常 remark 必填；
   *   items[].photos 为已上传 cloud:// URL（异常项由云端自动转隐患）；
   *   random+completed 必须带 signature={url,name,role}，否则云端 code:-4 拒绝
   */
  getMyCheckTasks: async (status, userId) => {
    const r = await rpc('getMyCheckTasks', { data: { status, userId } });
    return r.list || [];
  },
  submitCheckTask: async (payload) => {
    const r = await rpc('submitCheckTask', { data: payload });
    return r;
  },

  /**
   * 临时双随机抽查（APK v3.7.85 temp_lottery_screen.dart，云端 action 已部署）。
   * refreshTempLottery data:{biz:'ENV'|'SAFE', operator:'admin用户名', month?}
   *   → {code, batchId, seq, month, biz, status, tasks, skipped, message}
   * 权限：admin 或 supervisor+JN；临时轮次不计入月度上限，批次号带 -T{seq}。
   */
  refreshTempLottery: async (biz, operator) => {
    const r = await rpc('refreshTempLottery', { data: { biz, operator } });
    invalidate(cachePrefix('lottery_batches'));
    return r;
  },

  /**
   * 功能开关（appConfig key='feature_flags'，与 APK feature_flags_screen 同契约）。
   * 文档结构：{ key:'feature_flags', flags:{ <key>:{enabled,scope,roles,users} }, version, updatedBy }
   * scope ∈ all(全员) | roles(按角色) | users(按白名单)
   */
  getFeatureFlags: async () => {
    // ⚠️ v1.0.49 修复：此前 `const all = []` 后又 `all = await ...` 重新赋值，
    // 每次调用必抛 TypeError（Assignment to constant variable）并被 catch 吞掉，
    // 恒返回空 flags → fail-open 全部放行 → 功能开关在桌面端从未生效过
    //（保存提示成功但 60s 后同步回空配置，菜单全显，与 APK 不同步）。
    let all = [];
    try { all = await queryCollection('appConfig'); } catch (e) { return { flags: {}, version: 0, updatedBy: '' }; }
    const doc = (all || []).find((d) => d && d.key === 'feature_flags');
    if (!doc) return { flags: {}, version: 0, updatedBy: '' };
    return { flags: doc.flags || {}, version: doc.version || 0, updatedBy: doc.updatedBy || '' };
  },
  updateFeatureFlags: async (flags, operator) => {
    const payload = {
      key: 'feature_flags',
      flags,
      updateBy: (operator && (operator.username || operator.name)) || '',
      updateTime: new Date().toISOString(),
      // v1.0.48：同时带 operator（云端 APK 通道读它）与 __operator（历史载荷），双通道保兼容
      operator: (operator && operator.username) || '',
      __operator: {
        username: (operator && operator.username) || '',
        name: (operator && operator.name) || '',
        role: (operator && operator.role) || ''
      }
    };
    // 无 _id 时由云端自动建档（updateFeatureFlags 是 upsert action）
    const r = await rpc('updateFeatureFlags', { data: payload });
    invalidate(cachePrefix('appConfig'));
    return r;
  },

  /**
   * 双随机抽签名单池（appConfig key='doubleRandom_pools'，与 APK 同契约）。
   * pools: { ENV:{members:[username...], note}, SAFE:{members, note} }
   * members 存 username（云端 matchUser 兼容 username/name 双匹配）
   */
  getDoubleRandomPools: async () => {
    // 云端返回：{code, pools:{ENV:{members,note},SAFE:{...}}, version, updatedBy, updatedAt}
    // ⚠️ v1.0.50 修复：此前本函数只 return r.pools（=池本身），而视图 double_random.js
    // 按 cfg.pools/cfg.updatedAt 二次解包 → 恒 undefined → 页面恒显空池；
    // 用户在空池上重新勾选保存会把 SAFE 池清空（整文档重建）。现返回完整信息，
    // 视图层 cfg.pools 解析正好对齐。
    const r = await rpc('getDoubleRandomPools', { data: {} });
    return {
      pools: (r && r.pools) || null,
      version: (r && r.version) || 0,
      updatedBy: (r && r.updatedBy) || '',
      updatedAt: (r && r.updatedAt) || ''
    };
  },
  updateDoubleRandomPools: async (pools, operator) => {
    const r = await rpc('updateDoubleRandomPools', {
      data: {
        pools,
        operator: (operator && (operator.username || operator.name)) || ''
      }
    });
    return r;
  }
};
