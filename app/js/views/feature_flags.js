import { api } from '../api.js';
import { store } from '../store.js';
import { isAdmin } from '../permission.js';

// 功能开关中心（独立页，对齐 APK feature_flags_screen.dart）
// appConfig key='feature_flags'：flags: { <key>: {enabled, scope, roles, users} }
//   scope ∈ all(全员) | roles(按角色) | users(按白名单)
// kFeatureRegistry（APK v3.7.70 全部有消费点）：
//   hazards_report 隐患上报名单 / announcement 公告 / leaderboard 排名
//   checklist_safe checklist_env 风险排查业务线 / double_random_safe double_random_env 双随机业务线
//   stats_screen 总览统计 / overview_screen 总览驾驶舱 —— v3.7.74 数据口径+入口双管
// ⚠️ 口径：enabled=false 对所有人隐藏（含 admin 无豁免，admin 从管理界面重开）。
const REGISTRY = [
  { key: 'hazards_report', name: '隐患上报名单', desc: '上报入口白名单（scope=users 时生效）' },
  { key: 'announcement', name: '公告栏', desc: '公告模块总开关' },
  { key: 'leaderboard', name: '排行榜', desc: '车间排名/排行榜入口与数据' },
  { key: 'checklist_safe', name: '风险排查·安全线', desc: '按单检查（安全业务线）' },
  { key: 'checklist_env', name: '风险排查·环保线', desc: '按单检查（环保业务线）' },
  { key: 'double_random_safe', name: '双随机·安全线', desc: '双随机抽签（安全业务线）' },
  { key: 'double_random_env', name: '双随机·环保线', desc: '双随机抽签（环保业务线）' },
  { key: 'stats_screen', name: '统计页', desc: '统计模块（数据口径+入口双管）' },
  { key: 'overview_screen', name: '总览驾驶舱', desc: '总览页（数据口径+入口双管）' }
];
const ROLE_OPTS = [
  { value: 'admin', label: '管理员' },
  { value: 'inspector', label: '检查员' },
  { value: 'rectifier', label: '整改负责人' },
  { value: 'supervisor', label: '督查员' },
  { value: 'viewer', label: '只读查看员' }
];

export default {
  template: `
  <div>
    <h2 class="page-title">功能开关</h2>
    <p class="page-sub">按功能粒度控制 App/小程序/电脑端入口与数据口径（与手机端 feature_flags 同契约）；关闭即全员隐藏（含管理员，无豁免）</p>
    <div class="toolbar">
      <el-button :icon="Refresh" @click="load" :loading="loading">刷新</el-button>
      <span class="spacer"></span>
      <span class="page-sub" v-if="version">版本 v{{ version }}<template v-if="updatedBy"> · {{ updatedBy }}</template></span>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="card" />

    <div class="card" v-loading="loading">
      <el-table :data="rows" stripe table-layout="fixed">
        <el-table-column label="功能" width="170" show-overflow-tooltip>
          <template #default="{row}">
            <div style="font-weight:600">{{ row.name }}</div>
            <div style="font-size:12px;color:var(--c-text-2)">{{ row.key }}</div>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="200" show-overflow-tooltip>
          <template #default="{row}">{{ row.desc }}</template>
        </el-table-column>
        <el-table-column label="启用" width="90" align="center">
          <template #default="{row}">
            <el-switch v-model="row.enabled" :disabled="!isAdminUser" active-color="#10b981" />
          </template>
        </el-table-column>
        <el-table-column label="生效范围" width="170" show-overflow-tooltip>
          <template #default="{row}">
            <el-select v-model="row.scope" :disabled="!isAdminUser || !row.enabled" size="small" style="width:100%">
              <el-option value="all" label="全员" />
              <el-option value="roles" label="按角色" />
              <el-option value="users" label="按白名单" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="角色 / 白名单" min-width="240" show-overflow-tooltip>
          <template #default="{row}">
            <el-select v-if="row.scope === 'roles'" v-model="row.roles" multiple collapse-tags
              :disabled="!isAdminUser" size="small" placeholder="选择角色" style="width:100%">
              <el-option v-for="r in ROLE_OPTS" :key="r.value" :value="r.value" :label="r.label" />
            </el-select>
            <el-select v-else-if="row.scope === 'users'" v-model="row.users" multiple filterable collapse-tags
              :disabled="!isAdminUser" size="small" placeholder="选择人员" style="width:100%">
              <el-option v-for="u in userOptions" :key="u.value" :value="u.value" :label="u.label" />
            </el-select>
            <span v-else style="color:var(--c-text-2)">全员生效</span>
          </template>
        </el-table-column>
      </el-table>

      <el-alert type="warning" show-icon :closable="false" style="margin-top:14px"
        title="提示：关闭业务线开关（checklist_*/double_random_*）后，统计页与总览驾驶舱会同步隐藏该业务数据（数据口径+入口双管）；首页台账与消息通知有意不过滤，避免漏整改。" />

      <div style="margin-top:16px;display:flex;gap:10px">
        <el-button type="primary" :loading="saving" :disabled="!isAdminUser || !dirty" @click="save">保存全部开关</el-button>
        <el-button :disabled="!isAdminUser || !dirty" @click="load">放弃修改</el-button>
        <el-alert v-if="!isAdminUser" title="仅管理员可修改功能开关" type="info" :closable="false" style="padding:4px 12px" />
      </div>
    </div>
  </div>`,

  setup() {
    const { ref, computed, onMounted } = Vue;
    const { Refresh } = ElementPlusIconsVue;
    const loading = ref(false);
    const saving = ref(false);
    const error = ref('');
    const version = ref(0);
    const updatedBy = ref('');
    const userOptions = ref([]);
    const rows = ref([]);
    const savedSnapshot = ref('');

    const isAdminUser = computed(() => isAdmin(store.user));
    const dirty = computed(() => snapshot() !== savedSnapshot.value);

    function snapshot() {
      return JSON.stringify(rows.value.map(r => [r.key, r.enabled, r.scope, r.roles, r.users]));
    }

    function buildRows(flags) {
      return REGISTRY.map(reg => {
        const f = (flags && flags[reg.key]) || {};
        const scope = ['all', 'roles', 'users'].includes(f.scope) ? f.scope : 'all';
        return Object.assign({}, reg, {
          enabled: !!f.enabled,
          scope,
          roles: Array.isArray(f.roles) ? f.roles.slice() : [],
          users: Array.isArray(f.users) ? f.users.slice() : []
        });
      });
    }

    async function load() {
      loading.value = true;
      error.value = '';
      try {
        const [ur, cfg] = await Promise.all([
          api.usersList().catch(() => []),
          api.getFeatureFlags().catch(() => ({ flags: {} }))
        ]);
        userOptions.value = (ur || []).map(u => ({
          value: u.username || u.name,
          label: (u.name || u.username || '未知') + (u.department ? ' · ' + u.department : '')
        })).filter(o => o.value);
        rows.value = buildRows(cfg.flags || {});
        version.value = cfg.version || 0;
        updatedBy.value = cfg.updatedBy || '';
        savedSnapshot.value = snapshot();
      } catch (e) {
        error.value = '功能开关加载失败：' + ((e && e.message) || '未知错误');
      } finally {
        loading.value = false;
      }
    }

    async function save() {
      if (!isAdminUser.value) return;
      const offAll = rows.value.every(r => !r.enabled);
      if (offAll) {
        try {
          await ElementPlus.ElMessageBox.confirm('所有功能开关均已关闭，全员（含管理员）将看不到对应入口。确认保存？', '确认', { type: 'warning' });
        } catch (e) { return; }
      }
      saving.value = true;
      try {
        const operator = store.user || {};
        const flags = {};
        for (const r of rows.value) {
          flags[r.key] = {
            enabled: !!r.enabled,
            scope: r.scope || 'all',
            roles: (r.roles || []).slice(),
            users: (r.users || []).slice()
          };
        }
        await api.updateFeatureFlags(flags, operator);
        // v1.0.47：本端即时生效——保存成功后立刻刷新本机开关表，菜单/入口跟随，无需重启
        try { store.featureFlags = flags; } catch (e) { /* 理论不抛 */ }
        ElementPlus.ElMessage.success('功能开关已保存，本端即时生效，其他端拉取配置后生效');
        load();
      } catch (e) {
        ElementPlus.ElMessage.error('保存失败：' + ((e && e.message) || '未知错误'));
      } finally {
        saving.value = false;
      }
    }

    onMounted(load);
    return {
      Refresh, ROLE_OPTS, loading, saving, error, version, updatedBy,
      rows, userOptions, isAdminUser, dirty, load, save
    };
  }
};
