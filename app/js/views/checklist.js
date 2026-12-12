import { api } from '../api.js';
import { store } from '../store.js';
import { uploadFiles } from '../image_upload.js';
import { resolveImageUrl } from '../image_utils.js';

// 风险排查·按单检查（对齐 APK checklist_screen.dart v3.7.84，小程序同契约）
//   getMyCheckTasks(status, userId) → list
//   submitCheckTask({taskKey, items, status, completedBy, userId, exemptReason, signature})
//   item.result ∈ ok(正常) / issue(异常) / skip(免检)；异常 remark 必填
//   freqType: daily(日检)/weekly(每周)/biweekly(双周)/monthly(月度)/random(双随机)
//   level: red/orange/yellow/其他；businessType: SAFE/ENV
//   v1.0.52 业务线开关：checklist_safe/checklist_env + double_random_safe/double_random_env
//   v3.7.80 云端强校验：random+completed 缺 signature={url,name,role} → code:-4 拒绝；
//   异常项 items[].photos（已上传的 cloud:// URL）由云端自动转隐患（createdIssues）。
//   v3.7.84 完成单只读回显：cloud:// 照片/签字需刷新为临时 https。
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
// 检查人字段兜底链：云端 checklist_tasks 用 inspectorName（批次抽签落单人），
// 兼容 checkerName/inspector 历史字段；最后回退 completedBy（代提交人）。
function checkerOf(row) { return row.checkerName || row.inspector || row.inspectorName || row.completedBy || '—'; }
// 单据友好名（对齐 APK checklist_screen 标题规则：车间 · 频次标签）。
function taskTitle(row) {
  if (!row) return '';
  const dept = row.deptName || row.targetDeptName || '';
  const freq = FREQ_LABELS[row.freqType] || row.freqType || '';
  const name = [dept, freq].filter(Boolean).join(' · ');
  return name || row.taskKey || '—';
}
function fmtDate(v) { return v ? String(v).slice(0, 19).replace('T', ' ') : '—'; }
function issueCount(row) { return Array.isArray(row && row.items) ? row.items.filter((it) => !!it.issueId).length : 0; }
function isDone(row) { return !!row && ['completed', 'exempted', 'compensated'].indexOf(row.status) >= 0; }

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
    <p class="page-sub">排查任务执行与提交（与手机端同源；异常项拍照直传、双随机单须现场签字）</p>
    <div class="toolbar">
      <el-radio-group v-model="statusTab" @change="load">
        <el-radio-button label="pending">待检查</el-radio-button>
        <el-radio-button label="completed">已完成</el-radio-button>
        <el-radio-button label="all">全部</el-radio-button>
      </el-radio-group>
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
        <el-table-column label="单号/名称" min-width="230" show-overflow-tooltip>
          <template #default="{row}">
            <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:190px">{{ taskTitle(row) }}</div>
            <div style="font-size:12px;color:var(--c-text-2);margin-top:4px">
              编号 {{ row.taskKey || '—' }}<span v-if="issueCount(row)"> · 已报隐患 {{ issueCount(row) }} 项</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="100">
          <template #default="{row}">
            <span v-if="row.freqType === 'random'" style="color:var(--c-success)">双随机</span>
            <span v-else>{{ FREQ_LABELS[row.freqType] || row.freqType || '—' }}</span>
            <span v-if="row.isTemp" style="margin-left:6px;color:var(--c-warning);font-size:11px">临时{{ row.tempSeq }}</span>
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
            <span v-if="isDone(row)" class="tag-closed">
              {{ row.status === 'exempted' ? '已免检' : (row.status === 'compensated' ? '已补检' : '已完成') }}
            </span>
            <span v-else class="tag-pending">待检查</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="135" fixed="right">
          <template #default="{row}">
            <el-button text type="primary" @click="openTask(row)">{{ isDone(row) ? '查看详情' : '执行检查' }}</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!loading && !tasks.length && !error" description="暂无排查单" />
    </div>

    <!-- 执行检查 / 结果详情弹窗（完成单只读，与 APK 一致） -->
    <el-dialog v-model="execOpen" :title="(readonly ? '检查详情 · ' : '执行检查 · ') + (current ? taskTitle(current) : '')" width="900px" top="5vh">
      <div v-if="current">
        <el-alert v-if="readonly" type="info" :closable="false" show-icon
          title="该单已完成，内容为只读回显（与手机端一致）" style="margin-bottom:10px" />
        <el-descriptions :column="3" border size="small" style="margin-bottom:12px">
          <el-descriptions-item label="类型">
            {{ current.freqType === 'random' ? '双随机' : (FREQ_LABELS[current.freqType] || '—') }}
            <span v-if="current.isTemp">（临时第{{ current.tempSeq }}轮）</span>
          </el-descriptions-item>
          <el-descriptions-item label="业务线">{{ bizLabel(current.businessType) }}</el-descriptions-item>
          <el-descriptions-item label="等级">{{ levelTag(current.level) }}</el-descriptions-item>
          <el-descriptions-item label="检查人">{{ checkerOf(current) }}</el-descriptions-item>
          <el-descriptions-item label="批次" :span="2">
            <span v-if="current.lotteryId">批次 {{ current.lotteryId }}</span><span v-else>—</span>
          </el-descriptions-item>
        </el-descriptions>

        <div style="max-height:44vh;overflow:auto">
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
              <el-radio-group v-model="it.result" :disabled="readonly" @change="onResultChange(it)">
                <el-radio-button v-for="o in RESULT_OPTS" :key="o.value" :label="o.value">{{ o.label }}</el-radio-button>
              </el-radio-group>
            </div>
            <el-input v-if="it.result === 'issue'" v-model="it.remark" type="textarea" :rows="2"
              :readonly="readonly" :placeholder="'请填写异常说明（必填）——与手机端口径一致'" style="margin-top:8px" />
            <el-input v-else-if="it.result === 'skip'" v-model="it.remark" type="textarea" :rows="2"
              :readonly="readonly" placeholder="免检原因（选填）" style="margin-top:8px" />
            <el-alert v-if="it.result === 'issue' && !(it.remark || '').trim()" type="warning" show-icon
              :closable="false" title="异常项说明未填写，提交前请补齐" style="margin-top:6px;padding:4px 10px" />
            <span v-if="it.issueId" class="tag-reviewing" style="margin-top:6px;display:inline-block">已转隐患 {{ it.issueId }}</span>

            <!-- v1.0.53：异常项现场照片直传（对齐 APK ≤3 张、压缩 ≤50KB、cloud:// 回写） -->
            <div v-if="it.result === 'issue' || (it.photos && it.photos.length)" style="margin-top:8px">
              <div style="font-size:12px;color:var(--c-text-2);margin-bottom:4px">
                现场照片 {{ (it.photos || []).length }}/3
                <label v-if="!readonly && (it.photos || []).length < 3" style="color:var(--c-primary);cursor:pointer;margin-left:8px">
                  ＋ 拍照/选图<input type="file" accept="image/*" multiple style="display:none" @change="onItemPhotos(it, $event)" />
                </label>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <div v-for="(u, pi) in (it.photos || [])" :key="pi" style="position:relative">
                  <el-image :src="photoSrc(u)" :preview-src-list="[photoSrc(u)]" fit="cover"
                    style="width:72px;height:56px;border-radius:4px;border:1px solid var(--c-border)" />
                  <span v-if="!readonly" @click="removePhoto(it, pi)"
                    style="position:absolute;top:-6px;right:-6px;background:#f56c6c;color:#fff;border-radius:50%;width:18px;height:18px;line-height:18px;text-align:center;font-size:12px;cursor:pointer">×</span>
                </div>
              </div>
            </div>
          </div>
          <el-empty v-if="!items.length" description="该单暂无检查项" />
        </div>

        <!-- v1.0.53：双随机单现场手写签字（云端 random+completed 强校验，缺签 code:-4） -->
        <div v-if="needSig" style="margin-top:12px;padding:10px 12px;border:1px solid var(--c-border);border-radius:6px">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <span style="font-weight:600">现场签字</span>
            <span v-if="signature.url" class="tag-closed">已签 · {{ signature.name }}（{{ signature.role }}）</span>
            <span v-else class="tag-overdue">未签字（双随机单提交必需）</span>
            <el-button v-if="!readonly" size="small" type="primary" plain @click="openSig">
              {{ signature.url ? '重新签字' : '现场手写签字' }}
            </el-button>
          </div>
          <div v-if="signature.url" style="margin-top:8px">
            <el-image :src="sigSrc" fit="contain" :preview-src-list="[sigSrc]"
              style="width:220px;height:80px;border:1px solid var(--c-border);border-radius:4px;background:#fff" />
          </div>
        </div>
      </div>
      <template #footer>
        <el-button @click="execOpen = false">关闭</el-button>
        <template v-if="!readonly">
          <el-button type="warning" plain :loading="submitting" @click="submit('exempted')">本周期免检</el-button>
          <el-button type="primary" :loading="submitting" :disabled="!canSubmit" @click="submit('completed')">提交检查结果</el-button>
        </template>
      </template>
    </el-dialog>

    <!-- 签字板：canvas 手写 → 压缩上传 → signature={url,name,role} -->
    <el-dialog v-model="sigOpen" title="被查方现场手写签字" width="620px" top="10vh"
      :close-on-click-modal="false">
      <div style="font-size:13px;color:var(--c-text-2);margin-bottom:8px">
        请被查车间主任/管理员在下方手写签名，签字图随检查单留档（与手机端同契约）。
      </div>
      <canvas ref="sigCanvas" @pointerdown="sigStart" @pointermove="sigMove"
        @pointerup="sigEnd" @pointercancel="sigEnd" @pointerleave="sigEnd"
        style="width:560px;height:210px;border:1px solid var(--c-border);border-radius:6px;background:#fff;touch-action:none;cursor:crosshair"></canvas>
      <div style="display:flex;gap:12px;align-items:center;margin-top:12px">
        <span style="font-size:13px">姓名（选填）</span>
        <el-input v-model="sigName" size="small" style="width:180px" placeholder="留空按岗位名存档" />
        <span style="font-size:13px">岗位</span>
        <el-select v-model="sigRole" size="small" style="width:160px">
          <el-option label="车间主任" value="车间主任" />
          <el-option label="环保管理员" value="环保管理员" />
          <el-option label="安全员" value="安全员" />
          <el-option label="安环部" value="安环部" />
        </el-select>
        <el-button size="small" @click="clearSig">清除重写</el-button>
      </div>
      <template #footer>
        <el-button @click="sigOpen = false">取消</el-button>
        <el-button type="primary" :loading="sigSaving" :disabled="!sigHasInk" @click="confirmSig">确认签字</el-button>
      </template>
    </el-dialog>
  </div>`,

  components: {},
  setup() {
    const { ref, reactive, computed, onMounted, nextTick } = Vue;
    const { Refresh } = ElementPlusIconsVue;
    const statusTab = ref('pending');
    const typeFilter = ref('');
    const tasks = ref([]);
    const loading = ref(false);
    const error = ref('');
    const execOpen = ref(false);
    const current = ref(null);
    const items = ref([]);
    const submitting = ref(false);
    const readonly = ref(false);

    // 签字板状态
    const sigOpen = ref(false);
    const sigCanvas = ref(null);
    const sigHasInk = ref(false);
    const sigSaving = ref(false);
    const sigName = ref('');
    const sigRole = ref('车间主任');
    const signature = reactive({ url: '', name: '', role: '', at: '' });
    const sigSrc = ref('');
    const resolved = reactive({}); // cloud:// URL -> 临时 https
    let ctx = null;
    let drawing = false;

    const me = () => store.user || {};
    const userId = () => (me()._id || me().id || me().username || '');
    const myName = () => (me().name || me().username || '未知');

    const needSig = computed(() => !!(current.value && current.value.freqType === 'random'));
    // 异常说明必填 + 双随机单签字必填（与云端 code:-4 校验同源）
    const canSubmit = computed(() => items.value.every((it) => it.result !== 'issue' || (it.remark || '').trim())
      && (!needSig.value || !!(signature.url && signature.name)));

    function photoSrc(u) { return resolved[u] || u; }

    async function resolvePhotos() {
      const urls = new Set();
      (items.value || []).forEach((it) => (it.photos || []).forEach((u) => { if (u) urls.add(u); }));
      if (signature.url) urls.add(signature.url);
      const jobs = [...urls].filter((u) => String(u).startsWith('cloud://') && !resolved[u])
        .map(async (u) => { resolved[u] = await resolveImageUrl(u); });
      await Promise.all(jobs);
      sigSrc.value = signature.url ? photoSrc(signature.url) : '';
    }

    async function load() {
      loading.value = true;
      error.value = '';
      try {
        if (!Object.keys(store.featureFlags || {}).length) {
          try {
            const fr = await api.getFeatureFlags();
            store.featureFlags = fr.flags || {};
          } catch (e) { /* fail-open */ }
        }
        // 电脑端为平台管理端口径：不传 userId 返回全量（admin 全量可见双随机任务）
        let list = await api.getMyCheckTasks(statusTab.value, '');
        if (typeFilter.value) {
          list = (list || []).filter((t) => (t.freqType || '') === typeFilter.value);
        }
        list = (list || []).filter(flagAllows);
        tasks.value = (list || []).map((t) => Object.assign({}, t));
      } catch (e) {
        error.value = (e && e.message) || '加载失败';
        tasks.value = [];
      } finally {
        loading.value = false;
      }
    }

    async function openTask(row) {
      current.value = Object.assign({}, row);
      readonly.value = isDone(row);
      const raw = Array.isArray(row.items) ? row.items : [];
      items.value = raw.map((it, i) => ({
        itemId: (it.itemId || it.checkItemId || it._id || '') + (it.itemId ? '' : '_' + i),
        content: it.content || it.title || it.itemName || '',
        method: it.method || it.checkMethod || '',
        standard: it.standard || it.standardText || '',
        result: it.result === 'abnormal' ? 'issue'
          : (['issue', 'skip', 'ok'].indexOf(it.result) >= 0 ? it.result : ''),
        remark: it.remark || '',
        photos: Array.isArray(it.photos) ? it.photos.slice(0, 3) : [],
        issueId: it.issueId || ''
      }));
      const sg = row.signature || {};
      signature.url = sg.url || '';
      signature.name = sg.name || '';
      signature.role = sg.role || '';
      signature.at = sg.at || '';
      sigSrc.value = '';
      execOpen.value = true;
      try { await resolvePhotos(); } catch (e) { /* 图片解析失败不阻断查看 */ }
    }

    function onResultChange(it) { /* 仅触发 v-model 更新 */ }

    async function onItemPhotos(it, ev) {
      const files = [...(ev.target.files || [])];
      ev.target.value = '';
      if (!files.length) return;
      const left = 3 - (it.photos || []).length;
      if (left <= 0) return;
      try {
        const urls = await uploadFiles(files.slice(0, left), api, { targetKb: 50, maxFiles: left });
        if (!Array.isArray(it.photos)) it.photos = [];
        urls.forEach((u) => { if (u && it.photos.length < 3) { it.photos.push(u); resolved[u] = u; } });
        ElementPlus.ElMessage.success('照片已上传，提交时随检查项归档');
      } catch (e) {
        ElementPlus.ElMessage.error('照片上传失败：' + ((e && e.message) || '未知错误'));
      }
    }
    function removePhoto(it, pi) { if (Array.isArray(it.photos)) it.photos.splice(pi, 1); }

    // ---- 现场手写签字板 ----
    function canvasPos(ev) {
      const cv = sigCanvas.value;
      const r = cv.getBoundingClientRect();
      return { x: (ev.clientX - r.left) * cv.width / r.width, y: (ev.clientY - r.top) * cv.height / r.height };
    }
    function sigStart(ev) {
      if (!ctx) return;
      drawing = true;
      const p = canvasPos(ev);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      sigHasInk.value = true;
      ev.preventDefault();
    }
    function sigMove(ev) {
      if (!drawing || !ctx) return;
      const p = canvasPos(ev);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ev.preventDefault();
    }
    function sigEnd() { drawing = false; }
    function clearSig() {
      const cv = sigCanvas.value;
      if (!cv || !ctx) return;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      sigHasInk.value = false;
    }
    async function openSig() {
      sigName.value = signature.name && signature.name !== signature.role ? signature.name : '';
      sigRole.value = signature.role || '车间主任';
      sigHasInk.value = false;
      sigOpen.value = true;
      await nextTick();
      const cv = sigCanvas.value;
      if (!cv) return;
      cv.width = 1120;
      cv.height = 420;
      ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.strokeStyle = '#111';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
    }
    async function confirmSig() {
      if (!sigHasInk.value || !ctx || sigSaving.value) return;
      sigSaving.value = true;
      try {
        const dataUrl = sigCanvas.value.toDataURL('image/jpeg', 0.85);
        const bin = atob(dataUrl.split(',')[1]);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        const file = new File([arr], 'check_signature.jpg', { type: 'image/jpeg', lastModified: Date.now() });
        const urls = await uploadFiles([file], api, { targetKb: 60, maxFiles: 1 });
        if (!urls || !urls[0]) throw new Error('签字图片上传失败');
        const name = (sigName.value || '').trim() || sigRole.value;
        Object.assign(signature, { url: urls[0], name, role: sigRole.value, at: new Date().toISOString() });
        resolved[urls[0]] = urls[0];
        sigSrc.value = urls[0];
        sigOpen.value = false;
        ElementPlus.ElMessage.success('签字已保存');
      } catch (e) {
        ElementPlus.ElMessage.error('签字保存失败：' + ((e && e.message) || '未知错误'));
      } finally {
        sigSaving.value = false;
      }
    }

    async function submit(status) {
      if (status === 'completed' && !canSubmit.value) {
        ElementPlus.ElMessage.warning(needSig.value && !(signature.url && signature.name)
          ? '双随机单需先完成现场手写签字' : '存在异常项未填说明，请补齐后再提交');
        return;
      }
      submitting.value = true;
      try {
        const payload = {
          taskKey: current.value.taskKey,
          items: items.value.map((it) => ({
            itemId: it.itemId, content: it.content, method: it.method, standard: it.standard,
            result: it.result || 'skip', remark: it.remark || '',
            photos: Array.isArray(it.photos) ? it.photos.slice(0, 3) : []
          })),
          status,
          completedBy: myName(),
          userId: userId(),
          exemptReason: status === 'exempted' ? '本周期免检' : ''
        };
        // 云端强校验：random+completed 必须带 signature，否则 code:-4
        if (status === 'completed' && needSig.value) {
          payload.signature = {
            url: signature.url, name: signature.name, role: signature.role, at: signature.at
          };
        }
        const r = await api.submitCheckTask(payload);
        const created = (r && r.createdIssues && r.createdIssues.length) || 0;
        ElementPlus.ElMessage.success((r && r.message) || '提交成功');
        execOpen.value = false;
        await load();
        if (created) ElementPlus.ElMessage.success('已自动转入隐患报送 ' + created + ' 项');
      } catch (e) {
        ElementPlus.ElMessage.error('提交失败：' + ((e && e.message) || '未知错误'));
      } finally {
        submitting.value = false;
      }
    }

    onMounted(load);
    return {
      statusTab, typeFilter, tasks, loading, error, execOpen, current, items, submitting, readonly,
      canSubmit, needSig, sigOpen, sigCanvas, sigHasInk, sigSaving, sigName, sigRole, signature, sigSrc,
      FREQ_LABELS, RESULT_OPTS, Refresh,
      levelTag, levelClass, bizLabel, fmtDate, checkerOf, taskTitle, isDone, issueCount, photoSrc,
      load, openTask, onResultChange, onItemPhotos, removePhoto,
      sigStart, sigMove, sigEnd, clearSig, openSig, confirmSig, submit
    };
  }
};
