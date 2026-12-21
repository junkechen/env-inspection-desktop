import { api } from '../api.js';
import { store } from '../store.js';
import { inDeptScope } from '../dept.js';
import { businessOf } from '../stats_utils.js';
import {
  buildSourceContext, splitBySource, normalizeDepartmentName,
  periodBounds, inPeriod, rankByDepartment
} from '../issue_source.js';

// 车间自查问题排行榜（独立页，对齐 APK workshop_ranking_screen.dart v3.7.54+）
// 口径与仪表盘榜单一致：issue_source.js 来源判定 → 车间聚合（count 降序 + 环比趋势）。
// v3.7.74 业务线开关：关闭业务的数据不进榜单（enabledBiz 过滤由菜单/入口层保证，
// 此处仍按业务下拉过滤；部门隔离 inDeptScope 与手机端数据口径一致）。
const PERIODS = [
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'quarter', label: '本季度' },
  { key: 'year', label: '本年' },
  { key: 'all', label: '全部' }
];
const CATEGORY_MAP = {
  wastewater: '废水排放', wastegas: '废气排放', solidWaste: '固废管理',
  noise: '噪音污染', other: '其他', carbon: '碳排管理'
};

export default {
  template: `
  <div>
    <h2 class="page-title">车间自查问题排行榜</h2>
    <p class="page-sub">按车间聚合自查发现问题数（降序），趋势为与上期同条件环比；点击行查看问题明细</p>
    <div class="toolbar">
      <el-select v-model="period" style="width:110px" @change="load">
        <el-option v-for="p in PERIODS" :key="p.key" :value="p.key" :label="p.label" />
      </el-select>
      <el-select v-model="filterBiz" clearable placeholder="业务线" style="width:130px" @change="compute">
        <el-option label="全部业务" value="" />
        <el-option v-for="b in bizOpts" :key="b.value" :value="b.value" :label="b.label" />
      </el-select>
      <el-select v-model="filterCat" clearable placeholder="问题类别" style="width:130px" @change="compute">
        <el-option label="全部类别" value="" />
        <el-option v-for="c in catOpts" :key="c" :value="c" :label="c" />
      </el-select>
      <el-button :icon="Refresh" @click="load">刷新</el-button>
      <span class="spacer"></span>
      <span class="page-sub" v-if="rows.length">共 {{ rows.length }} 个车间</span>
    </div>

    <div class="card">
      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" style="margin-bottom:12px" />
      <el-table :data="rows" v-loading="loading" stripe style="width:100%" @row-click="openDetail"
        :row-style="{cursor:'pointer'}" table-layout="fixed">
        <el-table-column label="排名" width="76" align="center">
          <template #default="{$index}">
            <span :class="topBadge($index)">{{ $index + 1 }}</span>
          </template>
        </el-table-column>
        <el-table-column label="车间" min-width="180" show-overflow-tooltip>
          <template #default="{row}">{{ row.name }}</template>
        </el-table-column>
        <el-table-column label="问题数" width="100" align="center">
          <template #default="{row}"><b style="font-size:16px">{{ row.count }}</b></template>
        </el-table-column>
        <el-table-column label="已关闭" width="100" align="center">
          <template #default="{row}"><span class="tag-closed">{{ row.done }}</span></template>
        </el-table-column>
        <el-table-column label="未关闭" width="100" align="center">
          <template #default="{row}"><span class="tag-pending">{{ row.undone }}</span></template>
        </el-table-column>
        <el-table-column label="关闭率" width="110" align="center">
          <template #default="{row}">{{ row.count ? Math.round(row.done * 100 / row.count) + '%' : '—' }}</template>
        </el-table-column>
        <el-table-column label="较上期" width="120" align="center">
          <template #default="{row}">
            <span v-if="row.trend === null || row.trend === undefined" style="color:var(--c-text-2)">—</span>
            <span v-else-if="row.trend > 0" class="tag-overdue">↑ {{ trendRounded(row.trend) }}%</span>
            <span v-else-if="row.trend < 0" class="tag-closed">↓ {{ trendRounded(row.trend) }}%</span>
            <span v-else style="color:var(--c-text-2)">持平</span>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!loading && !rows.length && !error" description="当前条件下暂无自查问题" />
    </div>

    <!-- 车间问题明细弹窗（对齐手机端 v3.7.56 底部抽屉） -->
    <el-dialog v-model="detailOpen" :title="detailTitle" width="900px" top="6vh">
      <el-descriptions :column="4" border size="small" style="margin-bottom:12px">
        <el-descriptions-item label="问题总数">{{ detailIssues.length }}</el-descriptions-item>
        <el-descriptions-item label="待处理">{{ stCount('pending') }}</el-descriptions-item>
        <el-descriptions-item label="整改中">{{ stCount('processing') }}</el-descriptions-item>
        <el-descriptions-item label="已关闭">{{ stCount('closed') }}</el-descriptions-item>
      </el-descriptions>
      <el-table :data="detailIssues" stripe max-height="420" table-layout="fixed">
        <el-table-column label="问题描述" min-width="220" show-overflow-tooltip>
          <template #default="{row}">{{ row.description || row.title || '—' }}</template>
        </el-table-column>
        <el-table-column label="类别" width="100">
          <template #default="{row}">{{ CATEGORY_MAP[row.category] || row.category || '—' }}</template>
        </el-table-column>
        <el-table-column label="上报人" width="100" show-overflow-tooltip>
          <template #default="{row}">{{ row.reporterName || '—' }}</template>
        </el-table-column>
        <el-table-column label="时间" width="120">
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
    const period = ref('month');
    const filterBiz = ref('');
    const filterCat = ref('');
    const rows = ref([]);
    const loading = ref(false);
    const error = ref('');
    const detailOpen = ref(false);
    const detailTitle = ref('');
    const detailIssues = ref([]);

    let hazards = [];
    let users = [];
    let standards = [];

    const bizOpts = [
      { value: 'ENV', label: '环保' },
      { value: 'SAFE', label: '安全' },
      { value: 'SAVING', label: '节能' }
    ];

    function deptNameOf(h) {
      const raw = String((h && h.department) || '').trim();
      return raw ? normalizeDepartmentName(raw, standards) : '未分配';
    }
    function catNameOf(h) { return CATEGORY_MAP[h.category] || h.category || '其他'; }

    const catOpts = computed(() => [...new Set(rows.value.flatMap(r => (r.issues || []).map(catNameOf)))].sort());

    function topBadge(i) {
      if (i === 0) return 'rank-badge rank-1';
      if (i === 1) return 'rank-badge rank-2';
      if (i === 2) return 'rank-badge rank-3';
      return 'rank-badge';
    }
    function statusLabel(s) {
      return ({ pending: '待处理', processing: '整改中', reviewing: '待验收', closed: '已关闭' })[s] || (s || '—');
    }
    function fmtDate(v) { return v ? String(v).slice(0, 10) : '—'; }
    function stCount(st) { return detailIssues.value.filter(i => i.status === st).length; }

    function compute() {
      const ctx = buildSourceContext(users);
      const { selfChecks } = splitBySource(hazards, ctx);
      const now = new Date();
      const cur = periodBounds(period.value, now, null, false);
      const prev = periodBounds(period.value, now, null, true);
      const f = selfChecks.filter(h =>
        (!filterBiz.value || businessOf(h) === filterBiz.value) &&
        (!filterCat.value || catNameOf(h) === filterCat.value));
      rows.value = rankByDepartment(inPeriod(f, cur), inPeriod(f, prev), standards, deptNameOf);
    }

    function openDetail(row) {
      detailTitle.value = '车间：' + row.name + ' · 自查问题明细';
      detailIssues.value = (row.issues || []).slice()
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      detailOpen.value = true;
    }

    async function load() {
      loading.value = true;
      error.value = '';
      try {
        const user = store.user || {};
        const [hr, ur, dr] = await Promise.all([
          api.hazards({ page: 1, size: 0 }),
          api.users({ page: 1, size: 0 }).catch(() => null),
          api.departments().catch(() => null)
        ]);
        hazards = (hr.list || []).filter(h => inDeptScope(h, user));
        users = (ur && ur.list) || [];
        standards = ((dr || []).map(d => d && d.name)).filter(Boolean);
        compute();
      } catch (e) {
        error.value = (e && e.message) || '加载失败';
        rows.value = [];
      } finally {
        loading.value = false;
      }
    }

    // 较上期百分比取整（非零变化至少显示 1%，避免小数/0% 误读）
    function trendRounded(t) {
      const a = Math.abs(Number(t) || 0);
      return Math.max(1, Math.round(a));
    }

    onMounted(load);
    return {
      PERIODS, CATEGORY_MAP, period, filterBiz, filterCat, bizOpts, catOpts, rows, loading, error, Refresh,
      detailOpen, detailTitle, detailIssues, stCount,
      topBadge, statusLabel, fmtDate, trendRounded, load, compute, openDetail
    };
  }
};
