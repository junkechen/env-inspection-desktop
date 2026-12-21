import { api } from '../api.js';
import { store } from '../store.js';
import { inDeptScope } from '../dept.js';
import { businessOf } from '../stats_utils.js';
import {
  buildSourceContext, splitBySource, normalizeDepartmentName,
  periodBounds, inPeriod, rankByDepartment, rankByReporter
} from '../issue_source.js';

// 公司级检查（独立页，对齐 APK company_inspection_screen.dart）
// 数据口径：issue_source 来源判定 companyInspections 子集（安环部检查，与自查互斥）。
// Tab1 检查人排名（rankByReporter）/ Tab2 车间排名（rankByDepartment）/ Tab3 问题清单。
// 与「车间自查问题排行榜」来源互斥、不重复归类（手机端 v3.7.54+ 同口径）。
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
    <h2 class="page-title">公司级检查</h2>
    <p class="page-sub">安环部检查记录与排名（与车间自查来源互斥；点击行查看明细）</p>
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
      <span class="page-sub" v-if="issues.length">本期 {{ issues.length }} 条检查记录</span>
    </div>

    <div class="card">
      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" style="margin-bottom:12px" />
      <el-tabs v-model="tab">
        <el-tab-pane label="检查人排名" name="inspector">
          <el-table :data="inspectors" stripe @row-click="r => openDetail('检查人：' + r.name, r.issues)"
            :row-style="{cursor:'pointer'}" table-layout="fixed">
            <el-table-column label="排名" width="76" align="center">
              <template #default="{$index}"><span :class="topBadge($index)">{{ $index + 1 }}</span></template>
            </el-table-column>
            <el-table-column label="检查人" min-width="160" show-overflow-tooltip>
              <template #default="{row}">{{ row.name }}</template>
            </el-table-column>
            <el-table-column label="检查问题数" width="120" align="center">
              <template #default="{row}"><b style="font-size:16px">{{ row.count }}</b></template>
            </el-table-column>
            <el-table-column label="已关闭" width="100" align="center">
              <template #default="{row}"><span class="tag-closed">{{ row.done }}</span></template>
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
        </el-tab-pane>

        <el-tab-pane label="车间排名" name="dept">
          <el-table :data="depts" stripe @row-click="r => openDetail('车间：' + r.name, r.issues)"
            :row-style="{cursor:'pointer'}" table-layout="fixed">
            <el-table-column label="排名" width="76" align="center">
              <template #default="{$index}"><span :class="topBadge($index)">{{ $index + 1 }}</span></template>
            </el-table-column>
            <el-table-column label="车间" min-width="160" show-overflow-tooltip>
              <template #default="{row}">{{ row.name }}</template>
            </el-table-column>
            <el-table-column label="被查问题数" width="120" align="center">
              <template #default="{row}"><b style="font-size:16px">{{ row.count }}</b></template>
            </el-table-column>
            <el-table-column label="已关闭" width="100" align="center">
              <template #default="{row}"><span class="tag-closed">{{ row.done }}</span></template>
            </el-table-column>
            <el-table-column label="未关闭" width="100" align="center">
              <template #default="{row}"><span class="tag-pending">{{ row.undone }}</span></template>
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
        </el-tab-pane>

        <el-tab-pane :label="'问题清单 (' + issues.length + ')'" name="list">
          <el-table :data="issues" stripe table-layout="fixed">
            <el-table-column label="问题描述" min-width="240" show-overflow-tooltip>
              <template #default="{row}">{{ row.description || row.title || '—' }}</template>
            </el-table-column>
            <el-table-column label="车间" width="130" show-overflow-tooltip>
              <template #default="{row}">{{ deptNameOf(row) }}</template>
            </el-table-column>
            <el-table-column label="检查人" width="100" show-overflow-tooltip>
              <template #default="{row}">{{ row.reporterName || '—' }}</template>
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
            <el-table-column label="操作" width="90" fixed="right">
              <template #default="{row}">
                <el-button text type="primary" @click.stop="goHazard(row)">处理</el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
      <el-empty v-if="!loading && !issues.length && !error" description="当前条件下暂无公司级检查记录" />
    </div>

    <!-- 明细弹窗 -->
    <el-dialog v-model="detailOpen" :title="detailTitle" width="900px" top="6vh">
      <el-table :data="detailIssues" stripe max-height="460" table-layout="fixed">
        <el-table-column label="问题描述" min-width="240" show-overflow-tooltip>
          <template #default="{row}">{{ row.description || row.title || '—' }}</template>
        </el-table-column>
        <el-table-column label="车间" width="130" show-overflow-tooltip>
          <template #default="{row}">{{ deptNameOf(row) }}</template>
        </el-table-column>
        <el-table-column label="检查人" width="100" show-overflow-tooltip>
          <template #default="{row}">{{ row.reporterName || '—' }}</template>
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
    const period = ref('month');
    const filterBiz = ref('');
    const filterCat = ref('');
    const tab = ref('inspector');
    const inspectors = ref([]);
    const depts = ref([]);
    const issues = ref([]);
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
    const catOpts = computed(() => [...new Set(issues.value.map(catNameOf))].sort());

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

    function compute() {
      const ctx = buildSourceContext(users);
      const { companyInspections } = splitBySource(hazards, ctx);
      const now = new Date();
      const cur = periodBounds(period.value, now, null, false);
      const prev = periodBounds(period.value, now, null, true);
      const f = companyInspections.filter(h =>
        (!filterBiz.value || businessOf(h) === filterBiz.value) &&
        (!filterCat.value || catNameOf(h) === filterCat.value));
      const curList = inPeriod(f, cur);
      const prevList = inPeriod(f, prev);
      inspectors.value = rankByReporter(curList, prevList);
      depts.value = rankByDepartment(curList, prevList, standards, deptNameOf);
      issues.value = curList.slice().sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    }

    function openDetail(title, list) {
      detailTitle.value = title + ' · 检查明细';
      detailIssues.value = (list || []).slice()
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      detailOpen.value = true;
    }

    function goHazard(row) {
      // 跳转到隐患管理并定位（复用全局路由 query 约定；无约定则仅切换页面）
      try {
        if (typeof window.__gotoHazards === 'function') window.__gotoHazards(row);
        else ElementPlus.ElMessage.info('请在「隐患管理」页处理该问题');
      } catch (e) { /* 忽略 */ }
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
      PERIODS, CATEGORY_MAP, period, filterBiz, filterCat, bizOpts, catOpts, tab,
      inspectors, depts, issues, loading, error, Refresh,
      detailOpen, detailTitle, detailIssues,
      deptNameOf, topBadge, statusLabel, fmtDate, trendRounded, load, compute, openDetail, goHazard
    };
  }
};
