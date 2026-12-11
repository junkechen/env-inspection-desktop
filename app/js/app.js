import { api } from './api.js';
import { store, logout, toggleSidebar, closeSidebar } from './store.js';
import { route, navigate, topPath, back } from './router.js';
import { canManageUsers, canManageConfig, isSafetyEnvStaff } from './permission.js';
import { businessInfos, businessShortLabel } from './business.js';
import { loadConfig } from './config_store.js';
import Login from './views/login.js';
import { currentDept, deptInfo, availableDepts, switchDept } from './dept.js';
import Dashboard from './views/dashboard.js';
import Hazards from './views/hazards.js';
import Users from './views/users.js';
import Departments from './views/departments.js';
import Messages from './views/messages.js';
import Announcements from './views/announcements.js';
import Config from './views/config.js';
import Suggestions from './views/suggestions.js';
import AiHazard from './views/ai_hazard.js';
import Assessments from './views/assessments.js';
import WorkPermits from './views/work_permits.js';
import Trainings from './views/trainings.js';
// v1.0.45 新增：对齐 APK v3.7.76 的 7 个模块
import Checklist from './views/checklist.js';
import Overview from './views/overview.js';
import Ranking from './views/ranking.js';
import CompanyInspection from './views/company_inspection.js';
import Emergency from './views/emergency.js';
import FeatureFlags from './views/feature_flags.js';
import DoubleRandom from './views/double_random.js';
import TempLottery from './views/temp_lottery.js';

const { createApp, computed, watch, onMounted, ref } = Vue;

const menus = [
  { path: '/', title: '仪表盘', icon: 'Odometer' },
  // 公告栏（对齐 APK：功能开关 announcement 总开关，关闭即全员隐藏含 admin）
  { path: '/announcements', title: '公告栏', icon: 'Notification', flag: 'announcement' },
  { path: '/hazards', title: '隐患管理', icon: 'Warning' },
  // 仅管理员可见（权限漏洞修复：此前普通用户也能进用户管理改人/审批）
  { path: '/users', title: '用户管理', icon: 'User', adminOnly: true },
  // 部门管理对齐手机端 v3.7.40：仅管理员可见（层级树维护涉及全局组织结构）
  { path: '/departments', title: '部门/车间', icon: 'OfficeBuilding', adminOnly: true },
  { path: '/messages', title: '消息催办', icon: 'Bell' },
  // 日常管理模块（对齐 APK v3.7.16+）：合理化建议 / AI 隐患识别 / 模块考核落实单
  { path: '/suggestions', title: '合理化建议', icon: 'ChatDotRound' },
  { path: '/ai-hazard', title: 'AI 隐患识别', icon: 'MagicStick' },
  // 模块考核落实单：仅安环部（含管理员）可见入口；被审核人本人通过详情可见数据
  { path: '/assessments', title: '模块考核落实单', icon: 'Files', safetyEnvOnly: true },
  // 作业票签批（动火/密闭空间/高空）与安全教育培训：对齐 APK「我的」模块，全员可见
  { path: '/work-permits', title: '作业票签批', icon: 'Tickets' },
  { path: '/trainings', title: '安全教育培训', icon: 'Reading' },
  // 业务类型 / 隐患类别字典维护 —— 仅管理员，字典新增后还要回用户管理赋权
  { path: '/config', title: '配置管理', icon: 'Setting', adminOnly: true },
  // ===== v1.0.45 新增：对齐 APK v3.7.76 =====
  // 风险排查·按单检查（检查人可见；按功能开关 checklist_safe/checklist_env 控制业务线，
  // 两条线全关 → 菜单隐藏；v1.0.47 起电脑端跟随开关；
  // v1.0.50：双随机检查单（freqType=random）承载在本页，故 checklist 或 double_random
  // 任一线开启即显示，否则双随机批次单在电脑端无执行界面）
  { path: '/checklist', title: '风险排查', icon: 'Finished', flag: 'checklist_any||double_random_any' },
  // 总览驾驶舱（对齐 overview_screen：首页数据概览）
  { path: '/overview', title: '总览驾驶舱', icon: 'DataBoard', flag: 'overview_screen' },
  // 车间自查问题排行榜（对齐 workshop_ranking_screen v3.7.54+）
  { path: '/ranking', title: '车间自查排名', icon: 'Trophy', flag: 'leaderboard' },
  // 公司级检查排名/清单（对齐 company_inspection_screen v3.7.54+）
  { path: '/company-inspection', title: '公司级检查', icon: 'Aim', safetyEnvOnly: true },
  // 重污染天气应急（对齐 emergency_screens：签收/打卡/车辆上报 + 减排看板）
  { path: '/emergency', title: '重污染应急', icon: 'Sunny' },
  // 双随机抽签名单池（仅管理员，对齐 double_random_pool_screen；两条业务线全关 → 菜单隐藏）
  { path: '/double-random', title: '双随机名单池', icon: 'Grid', adminOnly: true, flag: 'double_random_any' },
  // 临时双随机抽查刷新（对齐 APK v3.7.85 我的·临时抽查，仅管理员）
  { path: '/temp-lottery', title: '临时抽查', icon: 'RefreshRight', adminOnly: true, flag: 'double_random_any' },
  // 功能开关（仅管理员，对齐 feature_flags_screen）
  { path: '/feature-flags', title: '功能开关', icon: 'Switch', adminOnly: true }
];

const viewMap = {
  '/': Dashboard,
  '/announcements': Announcements,
  '/hazards': Hazards,
  '/users': Users,
  '/departments': Departments,
  // 统计分析已合并到仪表盘（/statistics 自动回退到 /）
  '/messages': Messages,
  '/suggestions': Suggestions,
  '/ai-hazard': AiHazard,
  '/assessments': Assessments,
  '/work-permits': WorkPermits,
  '/trainings': Trainings,
  '/config': Config,
  // ===== v1.0.45 新增 =====
  '/checklist': Checklist,
  '/overview': Overview,
  '/ranking': Ranking,
  '/company-inspection': CompanyInspection,
  '/emergency': Emergency,
  '/double-random': DoubleRandom,
  '/temp-lottery': TempLottery,
  '/feature-flags': FeatureFlags
};

// ===== v1.0.47 功能开关求值（对齐 APK hasFeature 口径） =====
// flags: { <key>: {enabled, scope, roles, users} }；未配置 = 开启（fail-open，不锁界面）；
// enabled=false 对所有人隐藏（含 admin 无豁免，与 APK 一致，admin 从功能开关页重开）。
// scope: all(全员) | roles(按角色) | users(按白名单，username 或 name 命中即算)。
// 特殊键 '<base>_any'：base_safe / base_env 任一开启即算开启（业务线聚合入口）。
function flagEnabled(key) {
  // v1.0.50：支持 'a||b' 多键 OR（双随机检查单承载在风险排查页，checklist 或
  // double_random 任一线开启都需要该入口，否则批次单无执行界面）
  if (key && key.includes('||')) return key.split('||').some((k) => flagEnabled(k.trim()));
  if (key && key.endsWith('_any')) {
    const base = key.slice(0, -4);
    return flagEnabled(base + '_safe') || flagEnabled(base + '_env');
  }
  const def = (store.featureFlags || {})[key];
  if (!def) return true;
  if (def.enabled === false) return false;
  const scope = def.scope || 'all';
  if (scope === 'all') return true;
  const u = store.user || {};
  if (scope === 'roles') return (def.roles || []).indexOf(u.role) >= 0;
  if (scope === 'users') {
    const list = def.users || [];
    return list.indexOf(u.username || '') >= 0 || list.indexOf(u.name || '') >= 0;
  }
  return true;
}

const ErrorBox = {
  props: ['title', 'detail'],
  emits: ['back'],
  template: `
    <div style="padding:40px;text-align:center;color:#f87171;background:var(--c-bg);min-height:100vh">
      <h2>{{ title || '页面加载失败' }}</h2>
      <pre style="text-align:left;background:var(--c-surface);color:var(--c-text);border:1px solid var(--c-border);padding:16px;border-radius:8px;overflow:auto">{{ detail }}</pre>
      <div style="margin-top:16px;display:flex;justify-content:center;gap:12px">
        <el-button @click="goBack">返回首页</el-button>
        <el-button type="primary" @click="reload">刷新重试</el-button>
      </div>
    </div>`,
  methods: {
    reload() { location.reload(); },
    goBack() { this.$emit('back'); }
  }
};

const App = {
  template: `
    <error-box v-if="fatalError" :title="fatalError.title" :detail="fatalError.detail" @back="go('/')" />
    <component :is="Login" v-else-if="!store.user || route.path === '/login'" />
    <div v-else class="layout">
      <aside class="sidebar" :class="{ open: store.sidebarOpen }">
        <div class="brand"><span class="logo">🌿</span><span>GZ环保巡查</span></div>
        <nav class="menu">
          <div v-for="m in visibleMenus" :key="m.path" class="menu-item"
               :class="{ active: topPath(route.path) === m.path }" @click="go(m.path)">
            <span class="ico"><component :is="iconOf(m.icon)" /></span><span>{{ m.title }}</span>
          </div>
        </nav>
      </aside>
      <div class="overlay" :class="{ show: store.sidebarOpen }" @click="closeSidebar"></div>
      <div class="main">
        <header class="topbar">
          <span class="hamburger" @click="toggleSidebar">☰</span>
          <span v-if="route.path !== '/'" class="back-btn" @click="onBack" title="返回上一级"><ArrowLeft style="width:16px;height:16px" /></span>
          <span class="crumb">{{ title }}</span>
          <span class="spacer"></span>
          <!-- 多科室用户：显示科室切换器；单科室用户：显示本人业务类型徽章（纯展示） -->
          <el-dropdown v-if="canSwitchDept" trigger="click" @command="onSwitchDept">
            <span class="dept-badge" :style="{ background: dept.color }" :title="dept.name">
              <span>{{ dept.icon }}</span><span>{{ dept.short }}</span>
            </span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="d in myDepts" :key="d.code" :command="d.code" :disabled="d.code === dept.code">
                  {{ d.icon }} {{ d.name }}<span v-if="d.code === dept.code">（当前）</span>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <span v-else class="dept-badge static" :style="{ background: bizColor }" :title="bizTitle">
            <span>{{ bizIcon }}</span><span>{{ bizLabel }}</span>
          </span>
          <span class="bell" @click="go('/messages')" title="消息催办">🔔<span v-if="store.unread" class="dot">{{ store.unread }}</span></span>
          <el-dropdown @command="onCmd">
            <span class="user"><span class="avatar">{{ initial }}</span><span>{{ store.user && store.user.name }}</span></span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="logout">退出登录</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </header>
        <main class="content">
          <component :is="currentView" />
        </main>
      </div>
    </div>`,
  setup() {
    const fatalError = ref(null);
    const currentView = computed(() => viewMap[topPath(route.path)] || Dashboard);
    const title = computed(() => {
      const m = menus.find((x) => x.path === topPath(route.path));
      return m ? m.title : 'GZ环保巡查管理系统';
    });
    const initial = computed(() => ((store.user && store.user.name) || '?').slice(0, 1));
    // 菜单按角色过滤：adminOnly 项（用户管理/配置）只对管理员显示；
    // safetyEnvOnly 项（模块考核落实单）只对安环部（含管理员）显示；
    // v1.0.47：flag 项（公告栏/风险排查/总览/排名/双随机）跟随功能开关，关闭即隐藏（含 admin）
    const visibleMenus = computed(() => menus.filter((m) =>
      (!m.adminOnly || canManageUsers(store.user)) &&
      (!m.safetyEnvOnly || isSafetyEnvStaff(store.user)) &&
      (!m.flag || flagEnabled(m.flag))
    ));
    // 只在确实归属多个科室时才给切换入口 —— 单人单科室的用户不该看到选择器
    const myDepts = computed(() => availableDepts(store.user).map(deptInfo));
    const canSwitchDept = computed(() => myDepts.value.length > 1);
    // currentDept() 读 localStorage，本身不响应；切换成功后由 reload 兜底刷新界面
    const dept = computed(() => deptInfo(currentDept()));
    // 单科室用户右上角显示「业务类型」徽章（跟随 users.businessTypes，编辑用户后重新登录生效）
    const biz = computed(() => businessInfos(store.user));
    const bizLabel = computed(() => businessShortLabel(store.user));
    const bizColor = computed(() => (biz.value.length ? biz.value[0].color : '#64748b'));
    const bizIcon = computed(() => (biz.value.length ? biz.value[0].icon : '🏷'));
    const bizTitle = computed(() => (biz.value.length ? biz.value.map((b) => b.name).join(' / ') : '未分配业务类型（管理员可在用户管理中设置）'));

    async function onSwitchDept(code) {
      if (code === currentDept()) return;
      try {
        await ElementPlus.ElMessageBox.confirm(
          `切换到「${deptInfo(code).name}」后，当前页面未提交的内容会丢失，且需要重新加载数据。确定切换吗？`,
          '切换科室',
          { type: 'warning', confirmButtonText: '确定切换', cancelButtonText: '取消' }
        );
      } catch (e) {
        return; // 用户取消
      }
      if (!switchDept(code)) return;
      // 必须清缓存：缓存键虽已带科室前缀，但业务集合在切换后需要按新科室重新取
      api.clearCache();
      navigate('/');
      location.reload();
    }
    function iconOf(name) {
      const comp = ElementPlusIconsVue && ElementPlusIconsVue[name];
      if (!comp) console.warn('[app] 菜单图标不存在:', name);
      return comp;
    }
    function go(p) { navigate(p); closeSidebar(); }
    function onBack() {
      console.log('[app] back clicked, current=', route.path);
      // 如果当前视图注册了返回处理器（如关闭弹窗），优先交给它处理
      if (typeof store.backHandler === 'function' && store.backHandler()) {
        return;
      }
      back();
    }
    function onCmd(c) { if (c === 'logout') logout(); }

    watch(() => route.path, (p) => {
      console.log('[app] route.path =', p, 'user=', store.user ? store.user.username : null);
      if (store.user && p === '/login') navigate('/');
      // 路由守卫：非管理员直达 /users 时拦回首页（菜单已隐藏，这里防手输地址）
      if (store.user && topPath(p) === '/users' && !canManageUsers(store.user)) {
        ElementPlus.ElMessage.warning('用户管理仅限管理员使用');
        navigate('/');
      }
      // 配置管理同理：业务类型/隐患类别字典的维护仅管理员。
      // （views/config.js 里还有一层 allowed 守卫，这是第二道）
      if (store.user && topPath(p) === '/config' && !canManageConfig(store.user)) {
        ElementPlus.ElMessage.warning('配置管理仅限管理员使用');
        navigate('/');
      }
      // 部门管理对齐手机端：仅管理员（菜单已隐藏，这里防手输地址）
      if (store.user && topPath(p) === '/departments' && !canManageUsers(store.user)) {
        ElementPlus.ElMessage.warning('部门管理仅限管理员使用');
        navigate('/');
      }
      // 功能开关守卫（v1.0.47）：被关功能的菜单已隐藏，这里防手输地址直达
      const md = menus.find((x) => x.path === topPath(p));
      if (store.user && md && md.flag && !flagEnabled(md.flag)) {
        ElementPlus.ElMessage.warning('「' + md.title + '」已被管理员关闭');
        navigate('/');
      }
    });
    onMounted(async () => {
      console.log('[app] mounted. user=', store.user ? store.user.username : null, 'route=', route.path);
      if (store.user) {
        // 后台预热各集合：之后进入仪表盘/列表页可直接命中本地缓存，无需等待网络。
        // 不 await、失败静默，绝不阻塞首屏。
        api.warmCache();
        // 登录提速（对齐手机端 v3.7.40 并行化）：未读消息 / 最新权限 / 字典三项互不依赖，
        // 全部并行发出，任一失败只影响自身（各页面自动用内置字典兜底），绝不阻塞首屏。
        // 此前 unread 拉取被 await，串行阻塞了 syncConfig，弱网下登录后首屏明显变慢。
        syncCurrentUser();
        syncConfig();
        syncFeatureFlags();
        api.messages({ read: 'false' })
          .then((r) => { store.unread = r.unread; console.log('[app] unread messages:', r.unread); })
          .catch((e) => console.error('[app] 拉取未读消息失败:', e.message));
      } else if (route.path !== '/login') {
        navigate('/login');
      }
    });

    // 后台调整当前账号权限（业务类型等）后，无需重新登录即可生效：
    // 进入应用、窗口获得焦点、以及每 60 秒，从云端重新拉取当前用户资料并写回 store.user。
    // 仪表盘/隐患页的业务范围均为响应式，会自动跟随重算。
    let userSyncTimer = null;
    async function syncCurrentUser() {
      if (!store.user) return;
      try { await api.refreshMe(); console.log('[app] 已同步当前用户最新权限'); }
      catch (e) { console.warn('[app] 同步当前用户失败:', e && e.message); }
    }
    // 动态字典同步：业务类型/隐患类别属于低频变更，与账号权限同频 DSM（60 秒）。
    // 加载失败不影响任何功能 —— config_store 会自动回退内置字典（内置兜底优先于报错）。
    let configTimer = null;
    async function syncConfig() {
      if (!store.user) return;
      try { await loadConfig(true); } catch (e) { console.warn('[app] 同步配置字典失败（沿用内置字典）:', e && e.message); }
    }
    // 功能开关同步（v1.0.47）：与字典同频 DSM（60 秒）；失败保持上次配置（fail-open 不锁界面）。
    // 功能开关页保存后也会立即刷新本表，菜单/入口即时跟随，无需重启。
    let flagsTimer = null;
    async function syncFeatureFlags() {
      if (!store.user) return;
      try {
        const r = await api.getFeatureFlags();
        store.featureFlags = r.flags || {};
        console.log('[app] 功能开关已同步:', Object.keys(store.featureFlags).length, '项');
      } catch (e) { console.warn('[app] 同步功能开关失败（沿用上次配置）:', e && e.message); }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', () => { syncCurrentUser(); syncConfig(); syncFeatureFlags(); });
      userSyncTimer = setInterval(() => syncCurrentUser(), 60 * 1000);
      configTimer = setInterval(() => syncConfig(), 60 * 1000);
      flagsTimer = setInterval(() => syncFeatureFlags(), 60 * 1000);
    }

    // 登录成功（store.user 由 null 变为用户）时同样预热，
    // 否则本次会话第一个页面仍要等网络。
    watch(() => store.user, (u) => { if (u) { api.warmCache(); syncFeatureFlags(); } });

    window.__setFatalError = (title, detail) => { fatalError.value = { title, detail }; };

    return {
      Login, store, route, menus, visibleMenus, currentView, title, initial, fatalError, topPath,
      iconOf, go, onBack, onCmd, toggleSidebar, closeSidebar,
      dept, myDepts, canSwitchDept, onSwitchDept,
      bizLabel, bizColor, bizIcon, bizTitle,
      ArrowLeft: ElementPlusIconsVue.ArrowLeft
    };
  }
};

const app = createApp(App);
app.config.errorHandler = (err, vm, info) => {
  console.error('[Vue error]', err, info);
  if (window.__setFatalError) window.__setFatalError('渲染出错', err && (err.stack || err.message) ? (err.stack || err.message) : String(err));
};
app.config.warnHandler = (msg) => { console.warn('[Vue warn]', msg); };
window.onerror = (msg, url, line, col, err) => {
  console.error('[window.onerror]', msg, url, line, col, err);
};
window.addEventListener('unhandledrejection', (e) => {
  console.error('[unhandledrejection]', e.reason);
});

try { app.use(ElementPlus, { locale: (window.ElementPlusLocaleZhCn || {}) }); } catch (e) { app.use(ElementPlus); }
app.component('ErrorBox', ErrorBox);
if (typeof ElementPlusIconsVue !== 'undefined') {
  for (const [k, comp] of Object.entries(ElementPlusIconsVue)) app.component(k, comp);
} else {
  console.error('[app] ElementPlusIconsVue 未加载，图标将不可用');
}
app.mount('#app');
console.log('[app] mount done');
