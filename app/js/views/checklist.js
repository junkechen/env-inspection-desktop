import { api } from '../api.js';
import { store } from '../store.js';
import { isAdmin } from '../permission.js';

// 风险排查·按单检查（对齐 APK checklist_screen.dart v3.7.67+，小程序同契约）
//   getMyCheckTasks(status, userId) → list
//   status: pending(待检查) / completed(已完成) / all(全部)
//   submitCheckTask({taskKey, items, status, completedBy, userId, exemptReason})
//   item.result ∈ ok(正常) / issue(异常) / skip(免检)；异常 remark 必填
//   freqType: daily(日检)/weekly(每周)/biweekly(双周)/monthly(月度)/random(双随机)
//   level: red/orange/yellow/其他；businessType: SAFE/ENV
//   v3.7.69 业务线开关：checklist_safe/checklist_env + double_random_safe/double_random_env
//   v3.7.70 双随机单仅检查人本人可见/可提交；自检单按车间共享
const FREQ_LABELS = { daily: '日检', weekly: '每周', biweekly: '双周', monthly: '月度', random: '双随机' };
const LEVEL_LABELS = { red: '红', orange: '橙', yellow: '黄' };
const RESULT_OPTS = [
  { value: 'ok', label: '正常', type: 'success' },
  { value: 'issue', label: '异常', type: 'danger' },
  { value: 'skip', label: '免检', type: 'info' }
];
// 功能开关注册表 key → 业务线映射（与 APK feature_flags_screen 对齐）
// v1.0.52：数据层按四开关逐单过滤（flagAllows，对齐 APK _flagAllows）；
// 菜单入口仍由 checklist_any||double_random_any 聚合控制（任一开启即显示）
function levelTag(lv) { return LEVEL_LABELS[lv] || '—'; }
function levelClass(lv) {
  if (lv === 'red') return 'tag-overdue';
  if (lv === 'orange') return 'tag-reviewing';
  if (lv === 'yellow') return 'tag-pending';
  return 'tag-closed';
}
function bizLabel(bt) { return String(bt || '').toUpperCase() === 'SAFE' ? '安全线' : '环保线'; }
// 检查人字段兜底链（v1.0.50）：云端 checklist_tasks 用 inspectorName（批次抽签落单人），
// 兼容 checkerName/inspector 历史字段；最后回退 completedBy（代提交人）。
function checkerOf(row) { return row.checkerName || row.inspector || row.inspectorName || row.completedBy || '—'; }
// 单据友好名（v1.0.51，对齐 APK checklist_screen 标题规则：车间 · 频次标签）。
// 云端 checklist_tasks 无 title/name 字段，此前恒回退显示原始 taskKey 哈希串。
// random 单 deptName==targetDeptName==被查车间；例行单 deptName=任务车间、targetDeptName 为空。
function taskTitle(row) {
  if (!row) return '';
  const dept = row.deptName || row.targetDeptName || '';
  const freq = FREQ_LABELS[row.freqType] || row.freqType || '';
  const name = [dept, freq].filter(Boolean).join(' · ');
  return name || row.taskKey || '—';
}
function fmtDate(v) { return v ? String(v).slice(0, 19).replace('T', ' ') : '—'; }

// ===== v1.0.52 数据层业务线开关过滤（对齐 APK checklist_screen _flagAllows v3.7.69） =====
// 求值口径与 app.js flagEnabled 一致：未配置=开启（fail-open）；enabled=false 全局关
//（含 admin 无豁免）；roles/users 按当前用户命中。例行单看 checklist_safe/env，
// 双随机单看 double_random_safe/env（节能/碳排归环保线，与 APK 同）。
function flagOn(key) {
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
function flagAllows(t) {
  const bt = String(t.businessType || '').toUpperCase();
  const isRandom = t.freqType === 'random';
  if (isRandom) return bt === 'SAFE' ? flagOn('double_random_safe') : flagOn('double_random_env');
  return bt === 'SAFE' ? flagOn('checklist_safe') : flagOn('checklist_env');
}

export default {
  template: `
  <div>
    <h2 class="page-title">风险排查 · 按单检查</h2>
    <p class="page-sub">排查任务执行与提交（与手机端同源；异常项须填说明）</p>
    <div class="toolbar">
      <el-radio-group v-model="statusTab" @change="load">
        <el-radio-button label="pending">待检查</el-radio-button>
        <el-radio-button label="completed">已完成</el-radio-button>
        <el-radio-button label="all">全部</el-radio-button>
      </el-radio-group>
      <!-- v1.0.50：类型筛选——双随机抽签生成的检查单在此查看与执行 -->
      <el-select v-model="typeFilter" style="width:130px" @change="load">
        <el-option label="全部类型" value="" />
        <el-option label="双随机" value="random" />
        <el-option label="日常排查" value="daily" />
      </el-select>
      <el-button :icon="Refresh" @click="load">刷新</el-button>
      <span class="spacer"></span>
      <span class="page-sub" v-if="tasks.length">共 {{ tasks.length }} 单</span>
    </div>

    <div class="card">
      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" style="margin-bottom:12px" />
      <el-table :data="tasks" v-loading="loading" stripe style="width:100%" table-layout="fixed">
        <el-table-column label="单号/名称" min-width="200" show-overflow-tooltip>
          <template #default="{row}">
            <div style="font-weight:600">{{ taskTitle(row) }}</div>
            <div style="font-size:12px;color:var(--c-text-2)">编号 {{ row.taskKey || '—' }}</div>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="110">
          <template #default="{row}">
            <span class="tag-closed" v-if="row.freqType === 'random'">双随机</span>
            <span v-else>{{ FREQ_LABELS[row.freqType] || row.freqType || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="业务线" width="90">
          <template #default="{row}">{{ bizLabel(row.businessType) }}</template>
        </el-table-column>
        <el-table-column label="等级" width="70">
          <template #default="{row}"><span :class="levelClass(row.level)">{{ levelTag(row.level) }}</span></template>
        </el-table-column>
        <el-table-column label="检查人" width="100" show-overflow-tooltip>
          <template #default="{row}">{{ checkerOf(row) }}</template>
        </el-table-column>
        <el-table-column label="批次" width="140" show-overflow-tooltip>
          <template #default="{row}">
            <span v-if="row.lotteryId">批次 {{ row.lotteryId }}</span>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column label="周期/截止" width="150">
          <template #default="{row}">
            <div>{{ row.periodKey || '—' }}</div>
            <div style="font-size:12px;color:var(--c-text-2)">
              截止 {{ (row.dueDate || '—').slice(0, 10) }}<span v-if="row._overdue" class="tag-overdue" style="margin-left:6px">已逾期</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{row}">
            <span v-if="row.status === 'completed' || row.status === 'exempted' || row.status === 'compensated'" class="tag-closed">
              {{ row.status === 'exempted' ? '已免检' : (row.status === 'compensated' ? '已补检' : '已完成') }}
            </span>
            <span v-else class="tag-pending">待检查</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="120" fixed="right">
          <template #default="{row}">
            <el-button text type="primary" @click="openTask(row)">执行检查</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!loading && !tasks.length && !error" description="暂无排查单" />
    </div>

    <!-- 执行检查弹窗 -->
    <el-dialog v-model="execOpen" :title="'执行检查 · ' + (current ? taskTitle(current) : '')" width="860px" top="6vh">
      <div v-if="current">
        <el-descriptions :column="3" border size="small" style="margin-bottom:12px">
          <el-descriptions-item label="类型">
            {{ current.freqType === 'random' ? '双随机' : (FREQ_LABELS[current.freqType] || '—') }}
          </el-descriptions-item>
          <el-descriptions-item label="业务线">{{ bizLabel(current.businessType) }}</el-descriptions-item>
          <el-descriptions-item label="等级">{{ levelTag(current.level) }}</el-descriptions-item>
          <el-descriptions-item label="检查人">{{ checkerOf(current) }}</el-descriptions-item>
          <el-descriptions-item label="批次" :span="2">
            <span v-if="current.lotteryId">批次 {{ current.lotteryId }}</span><span v-else>—</span>
          </el-descriptions-item>
        </el-descriptions>

        <div style="max-height:46vh;overflow:auto">
          <div v-for="(it, idx) in items" :key="it.itemId || idx" class="check-item">
            <div style="display:flex;align-items:flex-start;gap:10px">
              <div style="flex:1">
                <div style="font-weight:600">{{ idx + 1 }}. {{ it.content || it.title || it.itemName || '检查项' }}</div>
                <div style="font-size:12px;color:var(--c-text-2)" v-if="it.standard || it.method">
                  <template v-if="it.method">方法：{{ it.method }}</template>
                  <template v-if="it.standard && it.method"> ｜ </template>
                  <template v-if="it.standard">标准：{{ it.standard }}</template>
                </div>
              </div>
              <el-radio-group v-model="it.result" @change="onResultChange(it)">
                <el-radio-button v-for="o in RESULT_OPTS" :key="o.value" :label="o.value">{{ o.label }}</el-radio-button>
              </el-radio-group>
            </div>
            <el-input v-if="it.result === 'issue'" v-model="it.remark" type="textarea" :rows="2"
              :placeholder="'请填写异常说明（必填）——与手机端口径一致'" style="margin-top:8px" />
            <el-input v-else-if="it.result === 'skip'" v-model="it.remark" type="textarea" :rows="2"
              placeholder="免检原因（选填）" style="margin-top:8px" />
            <el-alert v-if="it.result === 'issue' && !(it.remark || '').trim()" type="warning" show-icon
              :closable="false" title="异常项说明未填写，提交前请补齐" style="margin-top:6px;padding:4px 10px" />
          </div>
          <el-empty v-if="!items.length" description="该单暂无检查项" />
        </div>
      </div>
      <template #footer>
        <el-button @click="execOpen = false">取消</el-button>
        <el-button type="warning" plain :loading="submitting" @click="submit('exempted')">本周期免检</el-button>
        <el-button type="primary" :loading="submitting" :disabled="!canSubmit" @click="submit('completed')">提交检查结果</el-button>
      </template>
    </el-dialog>
  </div>`,

  components: {},
  setup() {
    const { ref, reactive, computed, onMounted } = Vue;
    const { Refresh } = ElementPlusIconsVue;
    const statusTab = ref('pending');
    const typeFilter = ref(''); // v1.0.50：''=全部 / random=双随机 / daily=日常排查
    const tasks = ref([]);
    const loading = ref(false);
    const error = ref('');
    const execOpen = ref(false);
    const current = ref(null);
    const items = ref([]);
    const submitting = ref(false);

    const me = () => store.user || {};
    const userId = () => (me()._id || me().id || me().username || '');
    const myName = () => (me().name || me().username || '未知');

    // 异常项说明必填（与 APK 校验口径一致）
    const canSubmit = computed(() => items.value.every((it) => it.result !== 'issue' || (it.remark || '').trim()));

    async function load() {
      loading.value = true;
      error.value = '';
      try {
        // v1.0.52：flags 未就绪时先同步一次（首次进页可能早于 app.js 60s DSM），
        // 失败不阻断（store.featureFlags 保持空 → flagOn fail-open 全显，不误藏单据）
        if (!Object.keys(store.featureFlags || {}).length) {
          try {
            const fr = await api.getFeatureFlags();
            store.featureFlags = fr.flags || {};
          } catch (e) { /* fail-open */ }
        }
        // 电脑端为平台管理端口径：不传 userId 返回全量（与云端"未传=全量"兼容），
        // 仅"双随机单"按检查人过滤，保证执行人只看得到自己的随机单
        let list = await api.getMyCheckTasks(statusTab.value, '');
        // v1.0.50：类型筛选（前端过滤，双随机单 freqType='random'）
        if (typeFilter.value) {
          list = (list || []).filter((t) => (t.freqType || '') === typeFilter.value);
        }
        // v1.0.52：数据层按业务线开关过滤（对齐 APK——checklist_env 关闭后
        // 环保例行单不再显示，仅剩开启的双随机单；菜单入口由 _any 聚合控制不变）
        list = (list || []).filter(flagAllows);
        tasks.value = (list || []).map((t) => Object.assign({}, t));
      } catch (e) {
        error.value = (e && e.message) || '加载失败';
        tasks.value = [];
      } finally {
        loading.value = false;
      }
    }

    function openTask(row) {
      current.value = Object.assign({}, row);
      // items 可能来自 task.items（小程序/APK 同结构）或 task.itemsText
      const raw = Array.isArray(row.items) ? row.items : [];
      items.value = raw.map((it, i) => ({
        itemId: (it.itemId || it.checkItemId || it._id || '') + (it.itemId ? '' : '_' + i),
        content: it.content || it.title || it.itemName || '',
        method: it.method || it.checkMethod || '',
        standard: it.standard || it.standardText || '',
        result: it.result === 'issue' || it.result === 'skip' || it.result === 'ok' ? it.result : '',
        remark: it.remark || ''
      }));
      execOpen.value = true;
    }

    function onResultChange(it) { /* 仅触发 v-model 更新 */ }

    async function submit(status) {
      if (status === 'completed' && !canSubmit.value) {
        ElementPlus.ElMessage.warning('存在异常项未填说明，请补齐后再提交');
        return;
      }
      submitting.value = true;
      try {
        const r = await api.submitCheckTask({
          taskKey: current.value.taskKey,
          items: items.value.map((it) => ({
            itemId: it.itemId, content: it.content, method: it.method, standard: it.standard,
            result: it.result || 'skip', remark: it.remark || ''
          })),
          status,
          completedBy: myName(),
          userId: userId(),
          exemptReason: status === 'exempted' ? '本周期免检' : ''
        });
        ElementPlus.ElMessage.success((r && r.message) || '提交成功');
        execOpen.value = false;
        load();
      } catch (e) {
        ElementPlus.ElMessage.error('提交失败：' + ((e && e.message) || '未知错误'));
      } finally {
        submitting.value = false;
      }
    }

    onMounted(load);
    return {
      statusTab, typeFilter, tasks, loading, error, execOpen, current, items, submitting, canSubmit,
      FREQ_LABELS, RESULT_OPTS, Refresh,
      levelTag, levelClass, bizLabel, fmtDate, checkerOf, taskTitle, load, openTask, onResultChange, submit
    };
  }
};