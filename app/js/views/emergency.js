import { api, rpc } from '../api.js';
import { store } from '../store.js';
import { isSafetyEnvStaff } from '../permission.js';

// 重污染天气应急（独立页，对齐 APK emergency_screens.dart 六大块）
//   1) 公示牌档案 em_profile        —— 应急公示牌信息查看
//   2) 红头文件 em_doc + 签收回执 em_receipt —— 文件列表 + 各车间签收状态
//   3) 管控措施 em_measures + 打卡 em_checkin —— 措施清单 + 打卡记录
//   4) 车辆异常上报 em_vehicle_report —— 拍照上报台账
//   5) 应急协议 em_contract         —— 协议台账
//   6) 减排量看板 em_reduction_daily —— 只读日报看板
//   7) 应急事件 em_event（v3.7.100）   —— 安环部/admin 新建/编辑/删除，全员可见
// 电脑端定位：台账查看/管理（签收手写、拍照打卡为移动端现场动作，不在此执行）。
// 离线补传：移动端离线数据落本地队列后补传，台账以云端为准。
const EM_COLLECTIONS = {
  event: 'em_event',
  profile: 'em_profile',
  doc: 'em_doc',
  receipt: 'em_receipt',
  measures: 'em_measures',
  checkin: 'em_checkin',
  vehicle: 'em_vehicle_report',
  contract: 'em_contract',
  reduction: 'em_reduction_daily',
  photo: 'em_photo'
};

async function listAll(col) {
  const r = await rpc('query', { collection: col, query: {} });
  return r.data || [];
}

export default {
  template: `
  <div>
    <h2 class="page-title">重污染天气应急</h2>
    <p class="page-sub">应急台账中心（公示牌 / 红头文件签收 / 措施打卡 / 车辆上报 / 协议 / 减排看板）；现场签收与拍照打卡请在手机端操作</p>
    <div class="toolbar">
      <el-button :icon="Refresh" @click="load" :loading="loading">刷新</el-button>
      <el-button v-if="canManageEmEvent" type="primary" :icon="Plus" @click="openEmEventCreate">新建应急事件</el-button>
      <span class="spacer"></span>
      <span class="page-sub" v-if="!loading">文件 {{ docs.length }} · 措施 {{ measures.length }} · 打卡 {{ checkins.length }} · 车辆上报 {{ vehicles.length }} · 事件 {{ events.length }}</span>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="card" />

    <el-tabs v-model="tab" class="card" v-loading="loading">
      <!-- 0) 应急事件（平台推送镜像，主线：事件→措施→签收） -->
      <el-tab-pane :label="'应急事件 (' + events.length + ')'" name="event">
        <el-table :data="eventRows" stripe table-layout="fixed">
          <el-table-column label="事件名称" min-width="220" show-overflow-tooltip>
            <template #default="{row}">{{ row.name || row.title || row.eventName || '—' }}</template>
          </el-table-column>
          <el-table-column label="预警等级" width="110">
            <template #default="{row}">{{ levelLabel(row.level) }}</template>
          </el-table-column>
          <el-table-column label="响应状态" width="110">
            <template #default="{row}">{{ row.status || row.responseStatus || '—' }}</template>
          </el-table-column>
          <el-table-column label="起始时间" width="150">
            <template #default="{row}">{{ fmtTs(row.startAt || row.startTime || row.createdAt) }}</template>
          </el-table-column>
          <el-table-column label="结束时间" width="150">
            <template #default="{row}">{{ fmtTs(row.endAt || row.endTime) }}</template>
          </el-table-column>
          <el-table-column label="说明" min-width="180" show-overflow-tooltip>
            <template #default="{row}">{{ row.remark || row.description || '—' }}</template>
          </el-table-column>
          <el-table-column label="操作" width="220" fixed="right" v-if="canManageEmEvent">
            <template #default="{row}">
              <el-button text type="info" :icon="Edit" size="small" @click="openEmEventEdit(row)">编辑</el-button>
              <el-button text type="danger" :icon="Delete" size="small" @click="removeEmEvent(row)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !events.length" description="暂无应急事件（由平台推送）" />
      </el-tab-pane>

      <!-- 1) 减排量看板 -->
      <el-tab-pane label="减排量看板" name="reduction">
        <el-table :data="reductionRows" stripe table-layout="fixed">
          <el-table-column label="日期" min-width="110">
            <template #default="{row}">{{ row.date || row.day || fmtTs(row.createdAt) }}</template>
          </el-table-column>
          <el-table-column label="管控等级" width="110">
            <template #default="{row}">{{ levelLabel(row.level) }}</template>
          </el-table-column>
          <el-table-column label="限产/停产量" min-width="140">
            <template #default="{row}">{{ row.productionCut || row.cutAmount || '—' }}</template>
          </el-table-column>
          <el-table-column label="减排 kg" width="120" align="center">
            <template #default="{row}"><b style="color:#0f9d58">{{ row.reductionKg ?? row.reduction ?? '—' }}</b></template>
          </el-table-column>
          <el-table-column label="减排率" width="110" align="center">
            <template #default="{row}">{{ row.reductionRate ?? (row.reductionPct != null ? row.reductionPct + '%' : '—') }}</template>
          </el-table-column>
          <el-table-column label="备注" min-width="160" show-overflow-tooltip>
            <template #default="{row}">{{ row.remark || row.note || '—' }}</template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !reductionRows.length" description="暂无减排日报（移动端打卡/上报后自动生成）" />
      </el-tab-pane>

      <!-- 2) 红头文件签收 -->
      <el-tab-pane :label="'红头文件 (' + docs.length + ')'" name="doc">
        <el-table :data="docRows" stripe table-layout="fixed">
          <el-table-column label="文件标题" min-width="220" show-overflow-tooltip>
            <template #default="{row}">{{ row.title || row.name || '—' }}</template>
          </el-table-column>
          <el-table-column label="发文字号" width="150" show-overflow-tooltip>
            <template #default="{row}">{{ row.docNo || row.number || '—' }}</template>
          </el-table-column>
          <el-table-column label="发布时间" width="120">
            <template #default="{row}">{{ fmtTs(row.publishAt || row.createdAt) }}</template>
          </el-table-column>
          <el-table-column label="签收进度" min-width="180">
            <template #default="{row}">
              <el-progress :percentage="receiptPct(row)" :stroke-width="12"
                :color="receiptPct(row) >= 100 ? '#10b981' : '#e6a23c'" :format="() => row._signed + '/' + row._total" />
            </template>
          </el-table-column>
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{row}">
              <el-button text type="primary" @click="openDocReceipts(row)">签收详情</el-button>
            </template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !docs.length" description="暂无红头文件（由安环部在移动端/后台发布）" />
      </el-tab-pane>

      <!-- 3) 措施落实打卡 -->
      <el-tab-pane :label="'措施打卡 (' + checkins.length + ')'" name="checkin">
        <el-table :data="checkinRows" stripe table-layout="fixed">
          <el-table-column label="措施内容" min-width="240" show-overflow-tooltip>
            <template #default="{row}">{{ row.measure || row.content || row.measureName || '—' }}</template>
          </el-table-column>
          <el-table-column label="打卡人" width="110" show-overflow-tooltip>
            <template #default="{row}">{{ row.userName || row.checkinBy || row.operator || '—' }}</template>
          </el-table-column>
          <el-table-column label="部门" width="130" show-overflow-tooltip>
            <template #default="{row}">{{ row.department || row.deptName || '—' }}</template>
          </el-table-column>
          <el-table-column label="打卡时间" width="150">
            <template #default="{row}">{{ fmtTs(row.checkinAt || row.createdAt) }}</template>
          </el-table-column>
          <el-table-column label="位置" min-width="160" show-overflow-tooltip>
            <template #default="{row}">{{ row.location || row.address || '—' }}</template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !checkinRows.length" description="暂无打卡记录" />
      </el-tab-pane>

      <!-- 4) 车辆异常上报 -->
      <el-tab-pane :label="'车辆上报 (' + vehicles.length + ')'" name="vehicle">
        <el-table :data="vehicleRows" stripe table-layout="fixed">
          <el-table-column label="车牌号" width="130">
            <template #default="{row}">{{ row.plateNo || row.plate || '—' }}</template>
          </el-table-column>
          <el-table-column label="异常类型" width="130">
            <template #default="{row}">{{ row.reportType || row.type || '—' }}</template>
          </el-table-column>
          <el-table-column label="描述" min-width="220" show-overflow-tooltip>
            <template #default="{row}">{{ row.description || row.remark || '—' }}</template>
          </el-table-column>
          <el-table-column label="上报人" width="110" show-overflow-tooltip>
            <template #default="{row}">{{ row.userName || row.reporter || '—' }}</template>
          </el-table-column>
          <el-table-column label="时间" width="150">
            <template #default="{row}">{{ fmtTs(row.createdAt) }}</template>
          </el-table-column>
          <el-table-column label="照片" width="90" align="center">
            <template #default="{row}">
              <el-button v-if="row.photoUrl || row.photo" text type="primary" @click="openPhoto(row)">查看</el-button>
              <span v-else style="color:var(--c-text-2)">—</span>
            </template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !vehicleRows.length" description="暂无车辆异常上报" />
      </el-tab-pane>

      <!-- 5) 公示牌档案 -->
      <el-tab-pane :label="'公示牌档案 (' + profiles.length + ')'" name="profile">
        <el-table :data="profiles" stripe table-layout="fixed">
          <el-table-column label="公示牌名称" min-width="200" show-overflow-tooltip>
            <template #default="{row}">{{ row.name || row.title || '—' }}</template>
          </el-table-column>
          <el-table-column label="预警等级" width="110">
            <template #default="{row}">{{ levelLabel(row.level) }}</template>
          </el-table-column>
          <el-table-column label="责任单位" min-width="150" show-overflow-tooltip>
            <template #default="{row}">{{ row.orgName || row.company || row.department || '—' }}</template>
          </el-table-column>
          <el-table-column label="更新时间" width="150">
            <template #default="{row}">{{ fmtTs(row.updatedAt || row.createdAt) }}</template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !profiles.length" description="暂无公示牌档案" />
      </el-tab-pane>

      <!-- 6) 应急协议 -->
      <el-tab-pane :label="'应急协议 (' + contracts.length + ')'" name="contract">
        <el-table :data="contracts" stripe table-layout="fixed">
          <el-table-column label="协议名称" min-width="220" show-overflow-tooltip>
            <template #default="{row}">{{ row.name || row.title || '—' }}</template>
          </el-table-column>
          <el-table-column label="签约对象" min-width="160" show-overflow-tooltip>
            <template #default="{row}">{{ row.party || row.partner || '—' }}</template>
          </el-table-column>
          <el-table-column label="有效期至" width="130">
            <template #default="{row}">{{ row.expireAt ? fmtTs(row.expireAt) : '—' }}</template>
          </el-table-column>
          <el-table-column label="附件" width="90" align="center">
            <template #default="{row}">
              <el-button v-if="row.fileUrl || row.url" text type="primary" @click="openPhoto(row)">查看</el-button>
              <span v-else style="color:var(--c-text-2)">—</span>
            </template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !contracts.length" description="暂无应急协议" />
      </el-tab-pane>

      <!-- 7) 照片索引（打卡/上报照片的 cloud:// fileID 索引，与 APK em_photo 同契约） -->
      <el-tab-pane :label="'照片索引 (' + photos.length + ')'" name="photo">
        <el-table :data="photos" stripe table-layout="fixed">
          <el-table-column label="业务类型" width="160">
            <template #default="{row}">{{ row.bizType || '—' }}</template>
          </el-table-column>
          <el-table-column label="关联记录" width="200" show-overflow-tooltip>
            <template #default="{row}">{{ row.bizId || '—' }}</template>
          </el-table-column>
          <el-table-column label="事件" width="180" show-overflow-tooltip>
            <template #default="{row}">{{ row.eventId || '—' }}</template>
          </el-table-column>
          <el-table-column label="上传人" width="110" show-overflow-tooltip>
            <template #default="{row}">{{ row.createdBy || '—' }}</template>
          </el-table-column>
          <el-table-column label="时间" width="150">
            <template #default="{row}">{{ fmtTs(row.updatedAt || row.createdAt) }}</template>
          </el-table-column>
          <el-table-column label="照片" width="90" align="center">
            <template #default="{row}">
              <el-button v-if="row.fileID || row.fileId" text type="primary" @click="openPhoto(row)">查看</el-button>
              <span v-else style="color:var(--c-text-2)">—</span>
            </template>
          </el-table-column>
        </el-table>
        <el-empty v-if="!loading && !photos.length" description="暂无照片索引（移动端打卡/上报后自动生成）" />
      </el-tab-pane>
    </el-tabs>

    <!-- 文件签收详情弹窗 -->
    <el-dialog v-model="receiptOpen" :title="'签收详情 · ' + (currentDoc && (currentDoc.title || '文件'))" width="720px">
      <el-descriptions :column="2" border size="small" style="margin-bottom:12px">
        <el-descriptions-item label="文件标题">{{ currentDoc && (currentDoc.title || '—') }}</el-descriptions-item>
        <el-descriptions-item label="发文字号">{{ currentDoc && (currentDoc.docNo || '—') }}</el-descriptions-item>
        <el-descriptions-item label="已签收">{{ currentDoc && currentDoc._signed }} / {{ currentDoc && currentDoc._total }}</el-descriptions-item>
        <el-descriptions-item label="签收率">{{ currentDoc ? receiptPct(currentDoc) + '%' : '—' }}</el-descriptions-item>
      </el-descriptions>
      <el-table :data="receiptList" stripe max-height="380" table-layout="fixed">
        <el-table-column label="签收人" width="120" show-overflow-tooltip>
          <template #default="{row}">{{ row.userName || row.signedBy || row.operator || '—' }}</template>
        </el-table-column>
        <el-table-column label="部门" width="140" show-overflow-tooltip>
          <template #default="{row}">{{ row.department || row.deptName || '—' }}</template>
        </el-table-column>
        <el-table-column label="签收时间" width="160">
          <template #default="{row}">{{ fmtTs(row.signedAt || row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="签字" min-width="140">
          <template #default="{row}">
            <el-button v-if="row.signUrl || row.signImage" text type="primary" @click="openPhoto(row)">查看签字</el-button>
            <span v-else style="color:var(--c-text-2)">文字签收</span>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!receiptList.length" description="该文件暂无签收回执" />
    </el-dialog>

    <!-- 图片预览 -->
    <el-dialog v-model="photoOpen" title="图片查看" width="640px">
      <img v-if="photoUrl" :src="photoUrl" style="width:100%;border-radius:8px" alt="图片" />
    </el-dialog>

    <!-- 应急事件新建/编辑（v3.7.100，仅 安环部/admin） -->
    <el-dialog v-model="emEventVisible" :title="emEventEditId ? '编辑应急事件' : '新建应急事件'" width="640px" :close-on-click-modal="false">
      <el-form :model="emEventForm" label-width="100px">
        <el-form-item label="事件名称" required>
          <el-input v-model="emEventForm.title" placeholder="如：重污染天气黄色预警" />
        </el-form-item>
        <el-form-item label="预警等级" required>
          <el-select v-model="emEventForm.level" style="width:100%">
            <el-option label="Ⅲ级" value="Ⅲ" />
            <el-option label="Ⅱ级" value="Ⅱ" />
            <el-option label="Ⅰ级" value="Ⅰ" />
          </el-select>
        </el-form-item>
        <el-form-item label="企业" required>
          <el-select v-model="emEventForm.enterpriseId" style="width:100%">
            <el-option label="冠洲股份（6）" value="6" />
            <el-option label="鼎鑫公司（7）" value="7" />
          </el-select>
        </el-form-item>
        <el-form-item label="发文字号">
          <el-input v-model="emEventForm.govDocNo" placeholder="如：环应急[2026]XX号" />
        </el-form-item>
        <el-form-item label="开始时间" required>
          <el-date-picker v-model="emEventForm.startTime" type="datetime" value-format="YYYY-MM-DDTHH:mm:ss" style="width:100%" />
        </el-form-item>
        <el-form-item label="状态" required>
          <el-select v-model="emEventForm.status" style="width:100%">
            <el-option label="已下发" value="issued" />
            <el-option label="草稿" value="draft" />
          </el-select>
        </el-form-item>
        <el-form-item label="通告内容">
          <el-input v-model="emEventForm.notice" type="textarea" :rows="4" placeholder="应急通告主要内容" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="emEventVisible=false">取消</el-button>
        <el-button type="primary" :loading="emEventSaving" @click="saveEmEvent">{{ emEventEditId ? '保存修改' : '新建' }}</el-button>
      </template>
    </el-dialog>
  </div>`,

  setup() {
    const { ref, computed, onMounted } = Vue;
    const { Refresh, Plus, Edit, Delete } = ElementPlusIconsVue;
    const { emEvents, createEmEvent, updateEmEvent, deleteEmEvent } = api;
    const { getFileUrl } = api;
    const me = computed(() => store.user || {});
    const canManageEmEvent = computed(() => isSafetyEnvStaff(me.value) || (me.value && me.value.role === 'admin'));
    const tab = ref('event');
    const loading = ref(false);
    const error = ref('');
    const events = ref([]);
    const profiles = ref([]);
    const docs = ref([]);
    const measures = ref([]);
    const checkins = ref([]);
    const vehicles = ref([]);
    const contracts = ref([]);
    const reductions = ref([]);
    const receipts = ref([]);
    const photos = ref([]);
    const receiptOpen = ref(false);
    const currentDoc = ref(null);
    const receiptList = ref([]);
    const photoOpen = ref(false);
    const photoUrl = ref('');

    // 应急事件新建/编辑状态（v3.7.100）
    const emEventVisible = ref(false);
    const emEventEditId = ref('');
    const emEventSaving = ref(false);
    const emEventForm = ref({
      title: '', level: 'Ⅲ', enterpriseId: 6, govDocNo: '', startTime: '', status: 'issued', notice: ''
    });

    function levelLabel(lv) {
      const s = String(lv || '').trim();
      if (/红|red/i.test(s)) return '红色预警';
      if (/橙|orange/i.test(s)) return '橙色预警';
      if (/黄|yellow/i.test(s)) return '黄色预警';
      return s || '—';
    }
    function fmtTs(v) {
      if (!v) return '—';
      const s = String(v);
      return s.length >= 10 ? s.slice(0, s.indexOf('T') > 0 ? 16 : 10).replace('T', ' ') : s;
    }

    // 每份文件的签收回执按 docId 关联（与 APK emergency_service.docId 口径一致）
    const docRows = computed(() => docs.value.map(d => {
      const rs = receipts.value.filter(r =>
        (r.docId || r.doc_id || r.docKey) === (d._id || d.docId || d.key));
      return Object.assign(d, { _signed: rs.length, _total: (d.requireDepts || d.requireCount || 0) || rs.length });
    }));
    const checkinRows = computed(() => checkins.value);
    const vehicleRows = computed(() => vehicles.value);
    const reductionRows = computed(() => reductions.value.slice().sort((a, b) =>
      String(b.date || b.createdAt || '') < String(a.date || a.createdAt || '') ? -1 : 1));
    const eventRows = computed(() => events.value.slice().sort((a, b) =>
      String(b.startAt || b.createdAt || '') < String(a.startAt || a.createdAt || '') ? -1 : 1));

    function receiptPct(row) {
      if (!row || !row._total) return row && row._signed ? 100 : 0;
      return Math.min(100, Math.round(row._signed * 100 / row._total));
    }

    async function openDocReceipts(row) {
      currentDoc.value = row;
      receiptList.value = receipts.value.filter(r =>
        (r.docId || r.doc_id || r.docKey) === (row._id || row.docId || row.key));
      receiptOpen.value = true;
    }

    async function openPhoto(row) {
      const raw = row.photoUrl || row.photo || row.signUrl || row.signImage || row.fileUrl || row.url
        || row.fileID || row.fileId || '';
      if (!raw) return;
      try {
        if (/^cloud:\/\//.test(raw)) {
          photoUrl.value = await getFileUrl(raw);
        } else {
          photoUrl.value = raw;
        }
        photoOpen.value = true;
      } catch (e) {
        ElementPlus.ElMessage.error('图片地址解析失败：' + ((e && e.message) || ''));
      }
    }

    async function load() {
      loading.value = true;
      error.value = '';
      try {
        const [ev, p, d, m, c, v, ct, rd, rs, ph] = await Promise.all([
          listAll(EM_COLLECTIONS.event).catch(() => []),
          listAll(EM_COLLECTIONS.profile).catch(() => []),
          listAll(EM_COLLECTIONS.doc).catch(() => []),
          listAll(EM_COLLECTIONS.measures).catch(() => []),
          listAll(EM_COLLECTIONS.checkin).catch(() => []),
          listAll(EM_COLLECTIONS.vehicle).catch(() => []),
          listAll(EM_COLLECTIONS.contract).catch(() => []),
          listAll(EM_COLLECTIONS.reduction).catch(() => []),
          listAll(EM_COLLECTIONS.receipt).catch(() => []),
          listAll(EM_COLLECTIONS.photo).catch(() => [])
        ]);
        events.value = ev;
        profiles.value = p;
        docs.value = d;
        measures.value = m;
        checkins.value = c;
        vehicles.value = v;
        contracts.value = ct;
        reductions.value = rd;
        receipts.value = rs;
        photos.value = ph;
      } catch (e) {
        error.value = '应急台账加载失败：' + ((e && e.message) || '未知错误');
      } finally {
        loading.value = false;
      }
    }

    // ---------- 应急事件 CRUD（v3.7.100） ----------
    function openEmEventCreate() {
      emEventEditId.value = '';
      emEventForm.value = { title: '', level: 'Ⅲ', enterpriseId: 6, govDocNo: '', startTime: '', status: 'issued', notice: '' };
      emEventVisible.value = true;
    }
    function openEmEventEdit(row) {
      emEventEditId.value = row._id || row.id || '';
      emEventForm.value = {
        title: row.title || '',
        level: row.level || 'Ⅲ',
        enterpriseId: row.enterpriseId != null ? Number(row.enterpriseId) : 6,
        govDocNo: row.govDocNo || '',
        startTime: row.startTime || '',
        status: row.status || 'issued',
        notice: row.notice || ''
      };
      emEventVisible.value = true;
    }
    async function saveEmEvent() {
      const f = emEventForm.value;
      if (!f.title || !f.level || !f.enterpriseId || !f.startTime || !f.status) {
        ElementPlus.ElMessage.warning('请填写事件名称、预警等级、企业、开始时间和状态');
        return;
      }
      emEventSaving.value = true;
      try {
        if (emEventEditId.value) {
          await updateEmEvent(emEventEditId.value, f);
          ElementPlus.ElMessage.success('应急事件已更新');
        } else {
          await createEmEvent(f);
          ElementPlus.ElMessage.success('应急事件已新建');
        }
        emEventVisible.value = false;
        await load();
      } catch (e) {
        ElementPlus.ElMessage.error(e && e.message ? e.message : '保存失败');
      } finally {
        emEventSaving.value = false;
      }
    }
    async function removeEmEvent(row) {
      try {
        await ElementPlus.ElMessageBox.confirm('确定删除应急事件「' + (row.title || '无标题') + '」？删除后不可恢复。', '删除确认', {
          confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning'
        });
      } catch (e) { return; }
      try {
        await deleteEmEvent(row._id || row.id);
        ElementPlus.ElMessage.success('应急事件已删除');
        await load();
      } catch (e) {
        ElementPlus.ElMessage.error(e && e.message ? e.message : '删除失败');
      }
    }

    onMounted(load);
    return {
      Refresh, Plus, Edit, Delete, tab, loading, error, canManageEmEvent,
      events, profiles, docs, measures, checkins, vehicles, contracts, reductions, receipts, photos,
      docRows, checkinRows, vehicleRows, reductionRows, eventRows,
      receiptOpen, currentDoc, receiptList, receiptPct, openDocReceipts,
      photoOpen, photoUrl, openPhoto,
      emEventVisible, emEventEditId, emEventSaving, emEventForm,
      openEmEventCreate, openEmEventEdit, saveEmEvent, removeEmEvent,
      levelLabel, fmtTs, load
    };
  }
};
