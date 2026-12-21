import { api } from '../api.js';
import { store } from '../store.js';
import { inDeptScope } from '../dept.js';
import { businessOf } from '../stats_utils.js';
import { businessOptions } from '../business.js';

// 总览驾驶舱（独立页，对齐 APK overview_screen.dart）
// KPI：待处理/整改中/待验收/已关闭/隐患总数 + 生态健康度 + 业务分类分布。
// v3.7.74 口径：按业务线下拉过滤（默认全部）；部门隔离 inDeptScope 与手机端一致。
// 年份筛选：从过滤后的数据取年份（已关业务年份不出现，与手机端一致）。
const CATEGORY_MAP = {
  wastewater: '废水排放', wastegas: '废气排放', solidWaste: '固废管理',
  noise: '噪音污染', other: '其他', carbon: '碳排管理'
};
const STATUS_DEFS = [
  { key: 'pending', label: '待处理', desc: '新上报待指派' },
  { key: 'processing', label: '整改中', desc: '责任人处理中' },
  { key: 'reviewing', label: '待验收', desc: '整改已提交' },
  { key: 'closed', label: '已关闭', desc: '验收通过闭环' }
];

export default {
  template: `
  <div>
    <h2 class="page-title">总览 · 驾驶舱</h2>
    <p class="page-sub">生态驾驶舱 · 数据来源云端实时（与手机端总览同源同口径）</p>
    <div class="toolbar">
      <el-select v-model="year" style="width:110px" @change="compute">
        <el-option v-for="y in yearOpts" :key="y" :value="y" :label="y" />
      </el-select>
      <el-select v-model="filterBiz" clearable placeholder="业务线" style="width:130px" @change="compute">
        <el-option label="全部业务" value="" />
        <el-option v-for="b in bizOpts" :key="b.value" :value="b.value" :label="b.label" />
      </el-select>
      <el-button :icon="Refresh" @click="load">刷新</el-button>
    </div>

    <!-- 生态健康度 hero（绿色驾驶舱，对齐手机端 0xFF10B981） -->
    <div class="card ov-hero" v-loading="loading">
      <div class="ov-hero-left">
        <div class="ov-hero-title">生态驾驶舱</div>
        <div class="ov-hero-sub">{{ yearLabel }} · 隐患 {{ issues.length }} 条</div>
      </div>
      <div class="ov-hero-center">
        <el-progress type="dashboard" :percentage="health" :width="150" :stroke-width="14"
          :color="healthColor" :format="() => health + '%'" />
      </div>
      <div class="ov-hero-right">
        <div class="ov-hero-kv"><span>未闭环</span><b>{{ openCount }}</b></div>
        <div class="ov-hero-kv"><span>严重隐患</span><b :style="criticalCount ? 'color:#e64545' : ''">{{ criticalCount }}</b></div>
      </div>
    </div>

    <!-- KPI 五卡 -->
    <div class="ov-kpis">
      <div v-for="d in STATUS_DEFS" :key="d.key" class="card ov-kpi" @click="openStatus(d.key)">
        <div class="ov-kpi-num" :class="'st-' + d.key">{{ stCount(d.key) }}</div>
        <div class="ov-kpi-label">{{ d.label }}</div>
        <div class="ov-kpi-desc">{{ d.desc }}</div>
      </div>
      <div class="card ov-kpi" @click="openStatus('')">
        <div class="ov-kpi-num st-total">{{ issues.length }}</div>
        <div class="ov-kpi-label">隐患总数</div>
        <div class="ov-kpi-desc">累计记录</div>
      </div>
    </div>

    <!-- 业务分类分布 -->
    <div class="card">
      <h3 style="margin:0 0 12px">业务分类分布</h3>
      <el-table :data="catRows" stripe table-layout="fixed" @row-click="r => openCat(r.name)"
        :row-style="{cursor:'pointer'}">
        <el-table-column label="类别" min-width="160" show-overflow-tooltip>
          <template #default="{row}">{{ row.name }}</template>
        </el-table-column>
        <el-table-column label="数量" width="110" align="center">
          <template #default="{row}"><b>{{ row.count }}</b></template>
        </el-table-column>
        <el-table-column label="占比">
          <template #default="{row}">
            <el-progress :percentage="row.pct" :stroke-width="12"
              :color="row.pct > 40 ? '#e6a23c' : '#10b981'" :format="() => row.pct + '%'" />
          </template>
        </el-table-column>
        <el-table-column label="未闭环" width="110" align="center">
          <template #default="{row}"><span class="tag-pending" v-if="row.open">{{ row.open }}</span><span v-else style="color:var(--c-text-2)">0</span></template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!loading && !catRows.length" description="当前条件下暂无隐患数据" />
    </div>

    <!-- 状态/类别明细弹窗 -->
    <el-dialog v-model="detailOpen" :title="detailTitle" width="900px" top="6vh">
      <el-table :data="detailIssues" stripe max-height="460" table-layout="fixed">
        <el-table-column label="问题描述" min-width="240" show-overflow-tooltip>
          <template #default="{row}">{{ row.description || row.title || '—' }}</template>
        </el-table-column>
        <el-table-column label="车间" width="130" show-overflow-tooltip>
          <template #default="{row}">{{ row.department || '未分配' }}</template>
        </el-table-column>
        <el-table-column label="类别" width="100">
          <template #default="{row}">{{ CATEGORY_MAP[row.category] || row.category || '—' }}</template>
        </el-table-column>
        <el-table-column label="时间" width="110">
          <template #default="{row}">{{ fmtDate(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{row}">{{ statusLabel(row.status) }}</template>
        </el-table-column>
      </el-table>
    </el-dialog>
  </div>`,

  setup() {
    const { ref, computed, onMounted } = Vue;
    const { Refresh } = ElementPlusIconsVue;
    const year = ref('全部');
    const filterBiz = ref('');
    const loading = ref(false);
    const detailOpen = ref(false);
    const detailTitle = ref('');
    const detailIssues = ref([]);
    // 必须用 ref：否则 load() 里赋值不会触发 issues/yearOpts 等 computed 重算，
    // 首次渲染时缓存空数组 → 页面恒 0 条（v1.0.56 总览驾驶舱无数据根因）。
    const hazards = ref([]);
    let yearAll = ['全部'];

    const STATUS_DEFS_REF = STATUS_DEFS;
    const bizOpts = businessOptions().length ? businessOptions() : [
      { value: 'ENV', label: '环保' }, { value: 'SAFE', label: '安全' }, { value: 'SAVING', label: '节能' }
    ];

    const issues = computed(() => {
      let list = hazards.value;
      if (filterBiz.value) list = list.filter(h => businessOf(h) === filterBiz.value);
      if (year.value !== '全部') {
        const y = parseInt(year.value, 10);
        if (!isNaN(y)) {
          list = list.filter(h => {
            const t = h.createdAt ? new Date(h.createdAt) : null;
            return t && t.getFullYear() === y;
          });
        }
      }
      return list;
    });

    const yearOpts = computed(() => {
      // 年份候选基于业务过滤后的全量（不含年份筛选），已关业务年份不出现
      let list = filterBiz.value ? hazards.value.filter(h => businessOf(h) === filterBiz.value) : hazards.value;
      const ys = [...new Set(list.map(h => (h.createdAt ? new Date(h.createdAt) : null))
        .filter(t => t && !isNaN(t)).map(t => String(t.getFullYear())))].sort().reverse();
      return ['全部'].concat(ys);
    });
    const yearLabel = computed(() => year.value === '全部' ? '全部年份' : year.value + ' 年度');

    const openCount = computed(() => issues.value.filter(h => h.status !== 'closed').length);
    const criticalCount = computed(() => issues.value.filter(h => h.severity === 'critical').length);
    const health = computed(() => {
      const total = issues.value.length;
      if (!total) return 100;
      const closed = issues.value.filter(h => h.status === 'closed').length;
      const reviewing = issues.value.filter(h => h.status === 'reviewing').length;
      return Math.round((closed + reviewing * 0.5) * 100 / total);
    });
    const healthColor = computed(() => {
      if (health.value >= 80) return '#10b981';
      if (health.value >= 50) return '#e6a23c';
      return '#e64545';
    });

    const catRows = computed(() => {
      const map = new Map();
      for (const h of issues.value) {
        const name = CATEGORY_MAP[h.category] || h.category || '其他';
        if (!map.has(name)) map.set(name, { name, count: 0, open: 0 });
        const r = map.get(name);
        r.count++;
        if (h.status !== 'closed') r.open++;
      }
      const total = issues.value.length || 1;
      return [...map.values()]
        .map(r => Object.assign(r, { pct: Math.round(r.count * 100 / total) }))
        .sort((a, b) => b.count - a.count);
    });

    function stCount(st) {
      if (!st) return issues.value.length;
      return issues.value.filter(h => h.status === st).length;
    }
    function statusLabel(s) {
      return ({ pending: '待处理', processing: '整改中', reviewing: '待验收', closed: '已关闭' })[s] || (s || '—');
    }
    function fmtDate(v) { return v ? String(v).slice(0, 10) : '—'; }

    function show(title, list) {
      detailTitle.value = title;
      detailIssues.value = list.slice().sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      detailOpen.value = true;
    }
    function openStatus(st) {
      const label = st ? (STATUS_DEFS.find(d => d.key === st) || {}).label : '隐患总数';
      show(label + ' · 明细', st ? issues.value.filter(h => h.status === st) : issues.value);
    }
    function openCat(catName) {
      show('类别：' + catName + ' · 明细',
        issues.value.filter(h => (CATEGORY_MAP[h.category] || h.category || '其他') === catName));
    }

    async function load() {
      loading.value = true;
      try {
        const user = store.user || {};
        const hr = await api.hazards({ page: 1, size: 0 });
        hazards.value = (hr.list || []).filter(h => inDeptScope(h, user));
        compute();
      } catch (e) {
        ElementPlus.ElMessage.error('加载失败：' + ((e && e.message) || '未知错误'));
        hazards.value = [];
      } finally {
        loading.value = false;
      }
    }
    function compute() { /* issues/年份为 computed 自动更新 */ }

    onMounted(load);
    return {
      STATUS_DEFS: STATUS_DEFS_REF, year, yearOpts, yearLabel, filterBiz, bizOpts, Refresh, loading,
      issues, openCount, criticalCount, health, healthColor, catRows,
      CATEGORY_MAP, detailOpen, detailTitle, detailIssues,
      stCount, statusLabel, fmtDate, openStatus, openCat, load, compute
    };
  }
};
