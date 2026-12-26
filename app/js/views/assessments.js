import { api, STATUS_MAP, SEVERITY_MAP } from '../api.js';
import { store } from '../store.js';
import { uploadFiles } from '../image_upload.js';
import { createImageResolver, resolveImageForDisplay } from '../image_utils.js';
import {
  isAdmin, isSafetyEnvStaff, canViewAssessment, canCreateAssessment, canSignAssessment,
  canFillCorrective, canReviewAssessment, canRejectAssessment, canResubmitFeedback
} from '../permission.js';
import { currentDept } from '../dept.js';
import { deptOf } from '../business.js';
import { showExportResult } from '../export_utils.js';

// 模块考核落实单：严格对齐 APK（module_assessment.dart v3.7.42）与纸质模板
//   status 六态：待确认(issued) → 已确认(confirmed) → 整改中(rectifying)
//              → 提交反馈 → 待审核(pendingReview) → 通过 = 已闭环(closed)
//                                          → 驳回 = 已驳回(rejected) →（重新反馈，round+1）待审核
//   nature：一般不符合 / 严重不符合
//   可见性：安环部 或 被审核人 或 审核员本人
//   v3.7.42 闭环字段：feedbackRound / feedbackAttachments / rejectionAttachments /
//     rejectionReasonType / resubmitDeadline / actionHistory / version
//   驳回说明仅存于 actionHistory.content（无独立 rejectionNote 字段，与手机端一致）
const BASIS_OPTS = ['GB/T19001-2000 idt ISO9001:2000', '冠洲股份管理模块考核评价标准', '公司、部门制度流程类文件规定', '管理体系程序/文件'];
const CATEGORY_OPTS = ['安全管理', '环保管理', '节能管理', '工艺管理', '设备管理', '现场管理', '台账记录', '其他'];
const STATUS_OPTS = [
  { value: '待确认', label: '待确认' },
  { value: '已确认', label: '已确认' },
  { value: '整改中', label: '整改中' },
  { value: '待审核', label: '待审核' },
  { value: '已驳回', label: '已驳回' },
  { value: '已闭环', label: '已闭环' }
];
// 驳回原因预置分类（对齐 kAssessmentRejectionReasons）
const REJECTION_REASONS = [
  '原因分析不充分，未触及根本原因',
  '纠正措施不可行 / 无针对性',
  '完成情况证据不足（需补图片/记录）',
  '措施与不符合项不匹配',
  '反馈内容填错 / 非本单内容',
  '其他（须在说明中补充）'
];
// 操作流水类型 → 展示名（对齐 AssessmentActionRecord.type）
const ACTION_LABELS = {
  sign: '签字确认', feedback: '提交反馈', feedback_draft: '保存草稿',
  reject: '驳回反馈', resubmit: '重新反馈', approve: '审核通过'
};

function statusClass(st) {
  if (st === '已闭环') return 'tag-closed';
  if (st === '已驳回') return 'tag-rejected';
  if (st === '已确认') return 'tag-pending';
  if (st === '整改中') return 'tag-processing';
  return 'tag-reviewing'; // 待确认 / 待审核
}
function fmtDate(v) { return v ? String(v).slice(0, 19).replace('T', ' ') : '—'; }
function myName() { const u = store.user || {}; return u.name || u.username || ''; }
// 操作人角色标签（对齐手机端 _roleLabel）
function roleLabel(u, a) {
  if (isSafetyEnvStaff(u)) return '安环部';
  if ((u.name || '') === (a && a.auditor)) return '审核员';
  if ((u.name || '') === (a && a.auditedPerson)) return '车间';
  return u.roleName || u.role || '';
}
// 构建操作流水（字段与 AssessmentActionRecord.toJson 一致）
function buildAction(type, u, a, opts) {
  const o = opts || {};
  return {
    actionId: 'act_' + Date.now() + String(Math.floor(Math.random() * 1000)).padStart(3, '0'),
    type,
    operatorId: (u && (u._id || u.id)) || '',
    operatorName: o.operatorName || (u && (u.name || u.username)) || '',
    operatorRole: roleLabel(u, a),
    operatorDept: (u && u.department) || '',
    timestamp: new Date().toISOString(),
    node: o.node || '',
    fromStatus: o.from || null,
    toStatus: o.to || null,
    content: o.content || '',
    reasonType: o.reasonType || '',
    attachments: o.attachments || [],
    round: o.round != null ? o.round : (Number(a && a.feedbackRound) || 0),
    statusChanged: !!o.statusChanged
  };
}

export default {
  template: `
  <div>
    <h2 class="page-title neon-title">模块考核落实单</h2>
    <p class="page-sub">管理模块不符合项报告与纠正措施流转 · 签字确认 · 反馈审核（通过/驳回）· 与移动端同源</p>

    <div class="toolbar">
      <el-input v-model="kw" placeholder="编号/受审核部门/受审核人" clearable style="width:260px" @keyup.enter="search" />
      <el-select v-model="filterStatus" placeholder="状态" clearable style="width:130px">
        <el-option v-for="o in STATUS_OPTS" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
      <el-select v-model="filterCategory" placeholder="归纳分类" clearable style="width:140px">
        <el-option v-for="c in CATEGORY_OPTS" :key="c" :label="c" :value="c" />
      </el-select>
      <el-button type="primary" :icon="Search" @click="search">查询</el-button>
      <el-button :icon="Refresh" @click="reset">重置</el-button>
      <span class="spacer"></span>
      <el-button v-if="canCreateAssessment(me)" type="success" :icon="Plus" @click="openCreate">下发落实单</el-button>
      <el-button type="warning" :icon="Printer" :loading="exporting" @click="exportPdf">导出PDF</el-button>
      <el-button type="warning" :icon="Download" :loading="exporting" @click="exportExcel">导出Excel</el-button>
    </div>

    <div class="card" style="min-width:0">
      <div class="table-wrap">
      <el-table :data="list" v-loading="loading" size="default" stripe class="table-col-width" style="min-width:1120px">
        <el-table-column label="编号" width="140"><template #default="{row}">{{ row.reportNo || row._id }}</template></el-table-column>
        <el-table-column prop="auditedDept" label="受审核部门" width="100" show-overflow-tooltip />
        <el-table-column prop="auditedPerson" label="受审核人" width="80" />
        <el-table-column prop="auditor" label="审核员" width="80" />
        <el-table-column prop="category" label="归纳分类" width="90" />
        <el-table-column label="性质" width="80"><template #default="{row}">{{ row.nature || '一般不符合' }}</template></el-table-column>
        <el-table-column label="状态" width="80"><template #default="{row}"><span :class="statusClass(row.status)">{{ row.status || '待确认' }}</span></template></el-table-column>
        <el-table-column label="轮次" width="45" align="center"><template #default="{row}">{{ row.feedbackRound || 0 }}</template></el-table-column>
        <el-table-column label="创建时间" width="120"><template #default="{row}">{{ fmtDate(row.createdAt) }}</template></el-table-column>
        <el-table-column label="操作" width="300">
          <template #default="{row}">
            <el-button text type="primary" :icon="View" @click="openDetail(row)">详情</el-button>
            <el-button v-if="canSignAssessment(me,row)" text type="success" :icon="EditPen" @click="openSign(row)">签字确认</el-button>
            <el-button v-if="canFillCorrective(me,row) && (row.status==='已确认'||row.status==='整改中')" text type="warning" :icon="Edit" @click="openCorrective(row)">纠正措施</el-button>
            <el-button v-if="canResubmitFeedback(me,row)" text type="warning" :icon="RefreshRight" @click="openResubmit(row)">重新反馈</el-button>
            <el-button v-if="canReviewAssessment(me,row)" text type="danger" :icon="CircleCheck" @click="openReview(row)">审核</el-button>
            <el-button v-if="isAdmin(me)" text type="info" :icon="Edit" @click="openEdit(row)">修改</el-button>
            <el-button v-if="isAdmin(me)" text type="danger" :icon="Delete" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      </div>
      <div style="margin-top:14px;display:flex;justify-content:flex-end;align-items:center;gap:12px">
        <el-pagination background layout="total, sizes, prev, pager, next, jumper" :total="total" :page-size="size" :page-sizes="[10,20,50,100]" :current-page="page" @current-change="onPage" @size-change="onSize" />
      </div>
    </div>

    <!-- 详情：报告单 + 纠正措施表 + 操作记录 -->
    <el-dialog v-model="detailVisible" width="880px" top="4vh" :close-on-click-modal="false">
      <template #header>
        <div style="display:flex;align-items:center;gap:10px">
          <span class="back-inline" @click="detailVisible=false" title="返回"><ArrowLeft style="width:16px;height:16px" /></span>
          <span style="font-weight:600">落实单详情 · {{ current && (current.reportNo||current._id) }}</span>
        </div>
      </template>
      <div v-if="current" style="max-height:72vh;overflow:auto;padding-right:6px">
        <h3 style="color:#fff;margin:4px 0 10px">一、管理模块检查不符合项报告单</h3>
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="受审核部门">{{ current.auditedDept }}</el-descriptions-item>
          <el-descriptions-item label="受审核人">{{ current.auditedPerson }}</el-descriptions-item>
          <el-descriptions-item label="审核员">{{ current.auditor }}</el-descriptions-item>
          <el-descriptions-item label="其他参与人员">{{ current.participants || '—' }}</el-descriptions-item>
          <el-descriptions-item label="性质">{{ current.nature || '一般不符合' }}</el-descriptions-item>
          <el-descriptions-item label="请于 N 日内反馈">{{ current.feedbackDays || 7 }} 天</el-descriptions-item>
          <el-descriptions-item label="归纳分类">{{ current.category || '其他' }}</el-descriptions-item>
          <el-descriptions-item label="审核依据">{{ (current.basis||[]).join('、') || '—' }}<span v-if="current.basisOther">（其他：{{ current.basisOther }}）</span></el-descriptions-item>
        </el-descriptions>
        <div style="margin:10px 0 16px">
          <b style="color:#fff">不符合项陈述：</b>
          <div style="color:var(--c-text-soft);font-size:13px;line-height:1.6;white-space:pre-wrap;margin-top:4px">{{ current.statement || '—' }}</div>
        </div>
        <div class="card" style="padding:12px;margin-bottom:16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <span>受审核部门认可意见：<b :style="{color: current.accepted==null?'var(--c-text-soft)':(current.accepted?'#34d399':'#f87171')}">{{ current.accepted==null?'待签':(current.accepted?'同意':'不同意') }}</b></span>
          <span v-if="current.acceptSignatureName">签字人：{{ current.acceptSignatureName }}</span>
          <span v-if="current.acceptSignedAt">签字时间：{{ fmtDate(current.acceptSignedAt) }}</span>
          <el-image v-if="current.acceptSignatureUrl" :src="imgSrc(current.acceptSignatureUrl)" style="width:120px;height:60px;object-fit:contain;border:1px solid var(--c-border);border-radius:6px;background:#fff" />
          <span v-if="canSignAssessment(me,current)"><el-button size="small" type="success" :icon="EditPen" @click="openSign(current)">签字确认</el-button></span>
        </div>

        <h3 style="color:#fff;margin:4px 0 10px">二、管理模块纠正措施表<span style="font-size:12px;color:var(--c-text-soft);margin-left:10px">当前第 {{ current.feedbackRound || 0 }} 轮反馈 · 状态：{{ current.status || '待确认' }}</span></h3>
        <el-descriptions :column="1" border size="small">
          <el-descriptions-item label="不符合项原因分析">{{ current.causeAnalysis || '—' }}</el-descriptions-item>
          <el-descriptions-item label="纠正措施">{{ current.correctiveActions || '—' }}</el-descriptions-item>
          <el-descriptions-item label="纠正措施完成情况">{{ current.completionStatus || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="(current.feedbackAttachments||[]).length" label="反馈附件">
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <el-image v-for="(u,i) in current.feedbackAttachments" :key="i" :src="imgSrc(u)" :preview-src-list="(current.feedbackAttachments||[]).map(imgSrc)" :initial-index="i" style="width:56px;height:56px;object-fit:cover;border-radius:4px;border:1px solid var(--c-border)" />
            </div>
          </el-descriptions-item>
          <el-descriptions-item label="审核员意见">{{ current.auditorOpinion || '—' }}</el-descriptions-item>
          <el-descriptions-item v-if="current.rejectionReasonType" label="最新驳回原因">
            <span style="color:#f87171">{{ current.rejectionReasonType }}</span>
          </el-descriptions-item>
          <el-descriptions-item v-if="(current.rejectionAttachments||[]).length" label="驳回附件">
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <el-image v-for="(u,i) in current.rejectionAttachments" :key="i" :src="imgSrc(u)" :preview-src-list="(current.rejectionAttachments||[]).map(imgSrc)" :initial-index="i" style="width:56px;height:56px;object-fit:cover;border-radius:4px;border:1px solid var(--c-border)" />
            </div>
          </el-descriptions-item>
          <el-descriptions-item v-if="current.resubmitDeadline" label="重新反馈期限">{{ fmtDate(current.resubmitDeadline) }}</el-descriptions-item>
          <el-descriptions-item v-if="current.correctiveFilledBy" label="填写人/时间">{{ current.correctiveFilledBy }} · {{ fmtDate(current.correctiveFilledAt) }}</el-descriptions-item>
        </el-descriptions>
        <div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap">
          <el-button v-if="canFillCorrective(me,current) && (current.status==='已确认'||current.status==='整改中')" type="warning" :icon="Edit" @click="openCorrective(current)">填写纠正措施</el-button>
          <el-button v-if="canResubmitFeedback(me,current)" type="warning" :icon="RefreshRight" @click="openResubmit(current)">重新反馈</el-button>
          <el-button v-if="canReviewAssessment(me,current)" type="danger" :icon="CircleCheck" @click="openReview(current)">审核（通过 / 驳回）</el-button>
          <el-button :icon="Printer" @click="exportPdfOne(current)">导出本单PDF</el-button>
        </div>

        <h3 style="color:#fff;margin:18px 0 10px">三、操作记录</h3>
        <el-timeline v-if="(current.actionHistory||[]).length" style="padding-left:6px">
          <el-timeline-item v-for="(h,i) in current.actionHistory" :key="h.actionId || i"
                            :timestamp="fmtDate(h.timestamp)" :type="timelineType(h.type)" placement="top">
            <div style="color:#fff;font-size:13px">
              <b>{{ actionLabel(h.type) }}</b>
              <span v-if="h.round != null" style="color:var(--c-text-soft)"> · 第 {{ h.round }} 轮</span>
              <span v-if="h.statusChanged && h.fromStatus && h.toStatus" style="color:var(--c-text-soft)">（{{ h.fromStatus }} → {{ h.toStatus }}）</span>
            </div>
            <div style="color:var(--c-text-soft);font-size:12px;margin-top:2px">
              {{ h.operatorName || '—' }}<span v-if="h.operatorRole">（{{ h.operatorRole }}）</span><span v-if="h.reasonType" style="color:#fbbf24"> · 驳回原因：{{ h.reasonType }}</span>
            </div>
            <div v-if="h.content" style="color:var(--c-text-soft);font-size:12px;white-space:pre-wrap;margin-top:2px;line-height:1.5">{{ h.content }}</div>
            <div v-if="(h.attachments||[]).length" style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap">
              <el-image v-for="(u,j) in h.attachments" :key="j" :src="imgSrc(u)" :preview-src-list="(h.attachments||[]).map(imgSrc)" :initial-index="j" style="width:54px;height:54px;object-fit:cover;border-radius:4px;border:1px solid var(--c-border)" />
            </div>
          </el-timeline-item>
        </el-timeline>
        <div v-else style="color:var(--c-text-soft);font-size:12px">暂无操作记录（历史单据未记录流水，后续操作自动补记）</div>
      </div>
      <template #footer>
        <el-button @click="detailVisible=false"><ArrowLeft style="width:14px;height:14px;margin-right:4px" />返 回</el-button>
      </template>
    </el-dialog>

    <!-- 签字确认 -->
    <el-dialog v-model="signVisible" title="受审核部门认可签字" width="520px" :close-on-click-modal="false">
      <el-form label-width="100px">
        <el-form-item label="认可意见" required>
          <el-radio-group v-model="signForm.accepted"><el-radio-button :label="true">同意</el-radio-button><el-radio-button :label="false">不同意</el-radio-button></el-radio-group>
        </el-form-item>
        <el-form-item label="签字人"><el-input v-model="signForm.name" /></el-form-item>
        <el-form-item label="签字图片">
          <input type="file" accept="image/*" @change="onSignUpload" :disabled="uploading" />
          <div v-if="uploading" style="color:var(--c-text-soft);font-size:12px;margin-top:4px">上传中...</div>
          <el-image v-if="signForm.url" :src="imgSrc(signForm.url)" style="width:160px;height:80px;object-fit:contain;border:1px solid var(--c-border);border-radius:6px;background:#fff" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="signVisible=false">取消</el-button>
        <el-button type="success" :loading="saving" @click="submitSign">确认签字</el-button>
      </template>
    </el-dialog>

    <!-- 纠正措施（保存草稿 / 提交反馈）与重新反馈共用 -->
    <el-dialog v-model="fbVisible" :title="fbMode==='resubmit' ? ('重新反馈（第 ' + ((current && current.feedbackRound || 0) + 1) + ' 轮）') : '填写纠正措施'" width="640px" :close-on-click-modal="false">
      <el-alert v-if="fbMode==='resubmit' && current && current.rejectionReasonType" type="warning" :closable="false" style="margin-bottom:12px"
                :title="'驳回原因：' + current.rejectionReasonType" :description="lastRejectionNote" />
      <el-form label-width="120px">
        <el-form-item label="原因分析" required><el-input v-model="fbForm.causeAnalysis" type="textarea" :rows="3" placeholder="不少于5个字" /></el-form-item>
        <el-form-item label="纠正措施" required><el-input v-model="fbForm.correctiveActions" type="textarea" :rows="3" placeholder="不少于5个字" /></el-form-item>
        <el-form-item label="完成情况" required><el-input v-model="fbForm.completionStatus" type="textarea" :rows="2" placeholder="提交反馈时必填" /></el-form-item>
        <el-form-item label="反馈附件">
          <input type="file" multiple accept="image/*" @change="onFbUpload" :disabled="uploading" />
          <div v-if="uploading" style="color:var(--c-text-soft);font-size:12px;margin-top:4px">上传中...</div>
          <div v-if="fbForm.attachments.length" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
            <el-image v-for="(u,i) in fbForm.attachments" :key="i" :src="imgSrc(u)" :preview-src-list="fbForm.attachments.map(imgSrc)" :initial-index="i" style="width:56px;height:56px;object-fit:cover;border-radius:4px;border:1px solid var(--c-border)" />
          </div>
        </el-form-item>
        <el-form-item v-if="fbMode==='draft'" label="审核员意见"><el-input v-model="fbForm.auditorOpinion" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="fbVisible=false">取消</el-button>
        <el-button v-if="fbMode==='draft'" :loading="saving" @click="submitFeedback(false)">保存草稿</el-button>
        <el-button type="primary" :loading="saving" @click="submitFeedback(true)">
          {{ fbMode==='resubmit' ? '提交重新反馈' : '提交反馈（进入待审核）' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 审核（通过闭环 / 驳回反馈） -->
    <el-dialog v-model="reviewVisible" title="审核反馈" width="560px" :close-on-click-modal="false">
      <el-form label-width="110px">
        <el-form-item label="审核结论" required>
          <el-radio-group v-model="reviewForm.approve">
            <el-radio-button :label="true">通过闭环</el-radio-button>
            <el-radio-button :label="false">驳回反馈</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <template v-if="reviewForm.approve">
          <el-form-item label="审核员意见"><el-input v-model="reviewForm.opinion" type="textarea" :rows="3" placeholder="可空" /></el-form-item>
        </template>
        <template v-else>
          <el-form-item label="驳回原因" required>
            <el-select v-model="reviewForm.reasonType" placeholder="请选择驳回原因分类" style="width:100%">
              <el-option v-for="r in REJECTION_REASONS" :key="r" :label="r" :value="r" />
            </el-select>
          </el-form-item>
          <el-form-item label="驳回说明" required>
            <el-input v-model="reviewForm.note" type="textarea" :rows="3" maxlength="500" show-word-limit placeholder="不少于10个字；选「其他」必须在此补充说明" />
            <div style="font-size:12px;color:var(--c-text-soft);margin-top:2px">已输入 {{ (reviewForm.note||'').length }} 字（至少 10 字）</div>
          </el-form-item>
          <el-form-item label="佐证附件">
            <input type="file" multiple accept="image/*" @change="onRejectUpload" :disabled="uploading" />
            <div v-if="uploading" style="color:var(--c-text-soft);font-size:12px;margin-top:4px">上传中...</div>
            <div v-if="reviewForm.attachments.length" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
              <el-image v-for="(u,i) in reviewForm.attachments" :key="i" :src="imgSrc(u)" :preview-src-list="reviewForm.attachments.map(imgSrc)" :initial-index="i" style="width:56px;height:56px;object-fit:cover;border-radius:4px;border:1px solid var(--c-border)" />
            </div>
            <div style="font-size:12px;color:var(--c-text-soft)">驳回原因为「证据不足」类时必须上传佐证附件</div>
          </el-form-item>
          <el-form-item label="重新反馈期限">
            <el-date-picker v-model="reviewForm.deadline" type="date" value-format="YYYY-MM-DD" placeholder="可空，留空沿用原反馈期限" style="width:100%" />
          </el-form-item>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="reviewVisible=false">取消</el-button>
        <el-button v-if="reviewForm.approve" type="success" :loading="saving" @click="submitReview(true)">确认通过并闭环</el-button>
        <el-button v-else type="danger" :loading="saving" @click="submitReview(false)">确认驳回</el-button>
      </template>
    </el-dialog>

    <!-- 下发落实单 -->
    <el-dialog v-model="createVisible" :title="editId ? '修改落实单' : '下发落实单'" width="640px" :close-on-click-modal="false">
      <el-form :model="form" label-width="130px">
        <el-form-item label="落实单编号"><el-input v-model="form.reportNo" placeholder="自动生成，可修改" /></el-form-item>
        <el-form-item label="受审核部门" required><el-input v-model="form.auditedDept" /></el-form-item>
        <el-form-item label="受审核人" required><el-input v-model="form.auditedPerson" /></el-form-item>
        <el-form-item label="审核员" required><el-input v-model="form.auditor" /></el-form-item>
        <el-form-item label="其他参与人员"><el-input v-model="form.participants" /></el-form-item>
        <el-form-item label="不符合性质" required><el-select v-model="form.nature" style="width:100%"><el-option label="一般不符合" value="一般不符合" /><el-option label="严重不符合" value="严重不符合" /></el-select></el-form-item>
        <el-form-item label="审核依据" required>
          <el-select v-model="form.basis" multiple style="width:100%"><el-option v-for="b in BASIS_OPTS" :key="b" :label="b" :value="b" /></el-select>
        </el-form-item>
        <el-form-item label="其他依据"><el-input v-model="form.basisOther" /></el-form-item>
        <el-form-item label="归纳分类" required><el-select v-model="form.category" style="width:100%"><el-option v-for="c in CATEGORY_OPTS" :key="c" :label="c" :value="c" /></el-select></el-form-item>
        <el-form-item label="请于 N 日内反馈"><el-input-number v-model="form.feedbackDays" :min="1" :max="60" /></el-form-item>
        <el-form-item label="不符合项陈述" required><el-input v-model="form.statement" type="textarea" :rows="4" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible=false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">{{ editId ? '保存修改' : '下发' }}</el-button>
      </template>
    </el-dialog>
  </div>`,
  setup() {
    const { ref, reactive, onMounted, watch, computed } = Vue;
    const { ElMessage } = ElementPlus;
    const { Search, Refresh, RefreshRight, Plus, View, Printer, Download, ArrowLeft, Edit, Delete, EditPen, CircleCheck } = ElementPlusIconsVue;

    const me = computed(() => store.user || {});
    const list = ref([]);
    const total = ref(0);
    const page = ref(1);
    const size = ref(10);
    const loading = ref(false);
    const kw = ref('');
    const filterStatus = ref('');
    const filterCategory = ref('');
    const exporting = ref(false);
    const uploading = ref(false);
    const saving = ref(false);
    // v1.0.58：图片字段存的是 cloud:// fileID，渲染前需换成临时 https（否则 el-image 显示「加载失败」）
    const { imgSrc, ensureResolved } = createImageResolver();
    function collectAssessmentImgs(a) {
      if (!a) return [];
      const urls = [];
      if (a.acceptSignatureUrl) urls.push(a.acceptSignatureUrl);
      ['feedbackAttachments', 'rejectionAttachments'].forEach(k => { if (Array.isArray(a[k])) urls.push(...a[k]); });
      (Array.isArray(a.actionHistory) ? a.actionHistory : []).forEach(h => { if (h && Array.isArray(h.attachments)) urls.push(...h.attachments); });
      return urls;
    }

    const detailVisible = ref(false);
    const current = ref(null);
    const signVisible = ref(false);
    const signForm = reactive({ accepted: true, name: '', url: '' });
    // 纠正措施/反馈弹窗：fbMode = draft（草稿+提交） | resubmit（已驳回重新反馈）
    const fbVisible = ref(false);
    const fbMode = ref('draft');
    const fbForm = reactive({ causeAnalysis: '', correctiveActions: '', completionStatus: '', auditorOpinion: '', attachments: [] });
    const reviewVisible = ref(false);
    const reviewForm = reactive({ approve: true, opinion: '', reasonType: '', note: '', attachments: [], deadline: '' });
    const createVisible = ref(false);
    const editId = ref('');
    const form = reactive({
      reportNo: '', auditedDept: '', auditedPerson: '', auditor: '', participants: '',
      nature: '一般不符合', basis: [], basisOther: '', category: '其他', feedbackDays: 7, statement: ''
    });

    // 详情弹窗里展示最近一条驳回流水内容（驳回说明仅存于 actionHistory.content）
    const lastRejectionNote = computed(() => {
      const hist = (current.value && current.value.actionHistory) || [];
      const r = [...hist].reverse().find(x => x.type === 'reject');
      return r ? (r.content || '—') : '';
    });

    function closeTopDialog() {
      if (detailVisible.value) { detailVisible.value = false; return true; }
      if (signVisible.value) { signVisible.value = false; return true; }
      if (fbVisible.value) { fbVisible.value = false; return true; }
      if (reviewVisible.value) { reviewVisible.value = false; return true; }
      if (createVisible.value) { createVisible.value = false; return true; }
      return false;
    }
    watch([detailVisible, signVisible, fbVisible, reviewVisible, createVisible], (vals) => {
      store.backHandler = vals.some(v => v) ? closeTopDialog : null;
    });

    async function load() {
      loading.value = true;
      try {
        const r = await api.assessments({ status: filterStatus.value, category: filterCategory.value, keyword: kw.value, page: 1, size: 0 });
        let all = (r.list || []).filter(a => canViewAssessment(me.value, a)); // 客户端兜底可见性
        const start = (page.value - 1) * size.value;
        list.value = all.slice(start, start + size.value);
        total.value = all.length;
      } finally { loading.value = false; }
    }
    function search() { page.value = 1; load(); }
    function onSize(v) { size.value = v; page.value = 1; load(); }
    function onPage(p) { page.value = p; load(); }
    function reset() {
      kw.value = ''; filterStatus.value = ''; filterCategory.value = '';
      api.refreshCache('moduleAssessments');
      search();
    }

    async function openDetail(row) {
      const r = await api.assessments({});
      current.value = (r.list || []).find(x => (x._id || x.id) === (row._id || row.id)) || row;
      await ensureResolved(collectAssessmentImgs(current.value));
      detailVisible.value = true;
    }

    // ---------- 签字确认（写 sign 流水，对齐手机端 sign()） ----------
    function openSign(row) {
      current.value = row;
      signForm.accepted = true;
      signForm.name = myName();
      signForm.url = '';
      signVisible.value = true;
    }
    async function onSignUpload(e) {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      uploading.value = true;
      try {
        const urls = await uploadFiles(files, api, { targetKb: 60, maxFiles: 1 });
        signForm.url = urls[0] || '';
        await ensureResolved(urls);
        ElMessage.success('签字图片已上传');
      } catch (err) { ElMessage.error(err.message); }
      finally { uploading.value = false; e.target.value = ''; }
    }
    async function submitSign() {
      saving.value = true;
      try {
        const row = current.value;
        const id = row._id || row.id;
        const now = new Date().toISOString();
        const from = row.status || '待确认';
        const hist = Array.isArray(row.actionHistory) ? row.actionHistory.slice() : [];
        const update = {
          accepted: signForm.accepted,
          acceptSignatureName: signForm.name,
          acceptSignatureUrl: signForm.url || '',
          acceptSignedAt: now,
          status: '已确认',
          actionHistory: [...hist, buildAction('sign', me.value, row, {
            operatorName: signForm.name,
            node: '已确认', from, to: '已确认',
            content: signForm.accepted ? '签字确认：同意' : '签字确认：不同意',
            attachments: signForm.url ? [signForm.url] : [],
            round: Number(row.feedbackRound) || 0, statusChanged: true
          })],
          updatedAt: now
        };
        await api.updateAssessment(id, update);
        signVisible.value = false;
        ElMessage.success('签字已确认');
        load();
      } catch (e) { ElMessage.error(e.message); }
      finally { saving.value = false; }
    }

    // ---------- 纠正措施：草稿 / 提交反馈 / 重新反馈（对齐 saveCorrective + resubmitFeedback） ----------
    function openCorrective(row) {
      current.value = row;
      fbMode.value = 'draft';
      Object.assign(fbForm, {
        causeAnalysis: row.causeAnalysis || '', correctiveActions: row.correctiveActions || '',
        completionStatus: row.completionStatus || '', auditorOpinion: row.auditorOpinion || '',
        attachments: Array.isArray(row.feedbackAttachments) ? row.feedbackAttachments.slice() : []
      });
      ensureResolved(fbForm.attachments);
      fbVisible.value = true;
    }
    function openResubmit(row) {
      current.value = row;
      fbMode.value = 'resubmit';
      Object.assign(fbForm, {
        causeAnalysis: row.causeAnalysis || '', correctiveActions: row.correctiveActions || '',
        completionStatus: row.completionStatus || '', auditorOpinion: row.auditorOpinion || '',
        attachments: []
      });
      fbVisible.value = true;
    }
    async function onFbUpload(e) {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      uploading.value = true;
      try {
        const urls = await uploadFiles(files, api, { targetKb: 60, maxFiles: 9 });
        fbForm.attachments = [...fbForm.attachments, ...urls].slice(0, 9);
        await ensureResolved(urls);
        ElMessage.success('附件已上传');
      } catch (err) { ElMessage.error(err.message); }
      finally { uploading.value = false; e.target.value = ''; }
    }
    async function submitFeedback(submit) {
      const row = current.value;
      if (!row) return;
      const cause = (fbForm.causeAnalysis || '').trim();
      const actions = (fbForm.correctiveActions || '').trim();
      const completion = (fbForm.completionStatus || '').trim();
      if (submit && (cause.length < 5 || actions.length < 5 || !completion)) {
        ElMessage.warning('请完整填写原因分析、纠正措施（各不少于5字）与完成情况');
        return;
      }
      const resubmit = fbMode.value === 'resubmit';
      if (submit && resubmit && !canResubmitFeedback(me.value, row)) { ElMessage.error('仅被审核人本人可在已驳回状态下重新反馈'); return; }
      if (submit && !resubmit && !(row.status === '已确认' || row.status === '整改中')) { ElMessage.error('仅已确认/整改中状态可提交反馈'); return; }
      saving.value = true;
      try {
        const id = row._id || row.id;
        const now = new Date().toISOString();
        const hist = Array.isArray(row.actionHistory) ? row.actionHistory.slice() : [];
        const content = '原因分析：' + cause + '；纠正措施：' + actions + '；完成情况：' + completion;
        let update;
        if (!submit) {
          // 草稿：状态仅当完成情况非空时进入整改中；写 feedback_draft 流水（不改状态）
          update = {
            causeAnalysis: cause, correctiveActions: actions, completionStatus: completion,
            auditorOpinion: fbForm.auditorOpinion || '',
            correctiveFilledBy: myName(), correctiveFilledAt: now,
            status: completion ? '整改中' : (row.status || '待确认'),
            actionHistory: [...hist, buildAction('feedback_draft', me.value, row, {
              node: row.status || '待确认', content,
              round: Number(row.feedbackRound) || 0, statusChanged: false
            })],
            updatedAt: now
          };
        } else {
          const nextRound = (Number(row.feedbackRound) || 0) + 1;
          update = {
            causeAnalysis: cause, correctiveActions: actions, completionStatus: completion,
            correctiveFilledBy: myName(), correctiveFilledAt: now,
            feedbackAttachments: fbForm.attachments.length ? fbForm.attachments.slice() : (Array.isArray(row.feedbackAttachments) ? row.feedbackAttachments : []),
            feedbackRound: nextRound,
            status: '待审核',
            actionHistory: [...hist, buildAction(resubmit ? 'resubmit' : 'feedback', me.value, row, {
              node: '待审核', from: resubmit ? '已驳回' : (row.status || '已确认'), to: '待审核',
              content: resubmit ? ('针对驳回意见重新反馈：' + cause + '；' + actions + '；' + completion) : content,
              attachments: fbForm.attachments.slice(),
              round: nextRound, statusChanged: true
            })],
            updatedAt: now
          };
        }
        await api.updateAssessment(id, update);
        fbVisible.value = false;
        ElMessage.success(!submit ? '草稿已保存' : (resubmit ? '已重新提交，等待审核' : '反馈已提交，进入待审核'));
        load();
      } catch (e) { ElMessage.error(e.message); }
      finally { saving.value = false; }
    }

    // ---------- 审核：通过闭环 / 驳回（对齐 _review，v3.7.42 意见可空） ----------
    function openReview(row) {
      current.value = row;
      reviewForm.approve = true;
      reviewForm.opinion = row.auditorOpinion || '';
      reviewForm.reasonType = '';
      reviewForm.note = '';
      reviewForm.attachments = [];
      reviewForm.deadline = '';
      reviewVisible.value = true;
    }
    async function onRejectUpload(e) {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      uploading.value = true;
      try {
        const urls = await uploadFiles(files, api, { targetKb: 60, maxFiles: 9 });
        reviewForm.attachments = [...reviewForm.attachments, ...urls].slice(0, 9);
        await ensureResolved(urls);
        ElMessage.success('附件已上传');
      } catch (err) { ElMessage.error(err.message); }
      finally { uploading.value = false; e.target.value = ''; }
    }
    async function submitReview(approve) {
      const row = current.value;
      if (!row) return;
      if (approve && !canReviewAssessment(me.value, row)) { ElMessage.error('仅安环部/审核员可在待审核状态通过闭环'); return; }
      if (!approve && !canRejectAssessment(me.value, row)) { ElMessage.error('仅安环部/审核员可在待审核状态驳回'); return; }
      const hist = Array.isArray(row.actionHistory) ? row.actionHistory.slice() : [];
      const now = new Date().toISOString();
      let update;
      if (approve) {
        update = {
          auditorOpinion: (reviewForm.opinion || '').trim(),
          rejectionReasonType: '', rejectionAttachments: [], resubmitDeadline: null,
          status: '已闭环',
          actionHistory: [...hist, buildAction('approve', me.value, row, {
            node: '已闭环', from: '待审核', to: '已闭环',
            content: (reviewForm.opinion || '').trim(),
            round: Number(row.feedbackRound) || 0, statusChanged: true
          })],
          updatedAt: now
        };
      } else {
        const reason = (reviewForm.reasonType || '').trim();
        const note = (reviewForm.note || '').trim();
        if (!reason) { ElMessage.warning('请选择驳回原因分类'); return; }
        if (note.length < 10) { ElMessage.warning('驳回说明不得少于10个字'); return; }
        if ((reason.indexOf('证据') >= 0 || reason.indexOf('附件') >= 0) && !reviewForm.attachments.length) {
          ElMessage.warning('该类驳回须上传佐证附件'); return;
        }
        update = {
          rejectionReasonType: reason,
          rejectionAttachments: reviewForm.attachments.slice(),
          resubmitDeadline: reviewForm.deadline ? new Date(reviewForm.deadline).toISOString() : null,
          status: '已驳回',
          actionHistory: [...hist, buildAction('reject', me.value, row, {
            node: '已驳回', from: '待审核', to: '已驳回',
            content: note, reasonType: reason, attachments: reviewForm.attachments.slice(),
            round: Number(row.feedbackRound) || 0, statusChanged: true
          })],
          updatedAt: now
        };
      }
      saving.value = true;
      try {
        await api.updateAssessment(row._id || row.id, update);
        reviewVisible.value = false;
        ElMessage.success(approve ? '已通过并闭环' : '已驳回，等待重新反馈');
        load();
      } catch (e) { ElMessage.error(e.message); }
      finally { saving.value = false; }
    }

    function openCreate() {
      const u = store.user || {};
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      const datePart = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
      editId.value = '';
      form.reportNo = 'MK-' + datePart + '-' + String(Math.floor(Math.random() * 900) + 100);
      form.auditedDept = ''; form.auditedPerson = ''; form.auditor = u.name || u.username || '';
      form.participants = ''; form.nature = '一般不符合'; form.basis = []; form.basisOther = '';
      form.category = '其他'; form.feedbackDays = 7; form.statement = '';
      createVisible.value = true;
    }
    function openEdit(row) {
      editId.value = row._id || row.id || '';
      form.reportNo = row.reportNo || '';
      form.auditedDept = row.auditedDept || '';
      form.auditedPerson = row.auditedPerson || '';
      form.auditor = row.auditor || '';
      form.participants = row.participants || '';
      form.basis = Array.isArray(row.basis) ? [...row.basis] : [];
      form.basisOther = row.basisOther || '';
      form.nature = row.nature || '一般不符合';
      form.category = row.category || '其他';
      form.feedbackDays = Number(row.feedbackDays || 7);
      form.statement = row.statement || '';
      createVisible.value = true;
    }
    async function save() {
      if (!form.auditedDept || !form.auditedPerson || !form.auditor || !form.statement) { ElMessage.warning('请填写受审核部门、受审核人、审核员和不符合项陈述'); return; }
      if (!form.basis.length) { ElMessage.warning('请至少选择一项审核依据'); return; }
      saving.value = true;
      try {
        const u = store.user || {};
        const now = new Date().toISOString();
        const fd = new Date(now); fd.setDate(fd.getDate() + (form.feedbackDays || 7));
        const base = {
          reportNo: form.reportNo,
          auditedDept: form.auditedDept,
          auditedPerson: form.auditedPerson,
          auditor: form.auditor,
          participants: form.participants,
          basis: form.basis,
          basisOther: form.basisOther,
          nature: form.nature,
          statement: form.statement,
          feedbackDays: form.feedbackDays,
          category: form.category,
          updatedAt: now
        };
        if (editId.value) {
          await api.updateAssessment(editId.value, base);
          ElMessage.success('落实单已修改');
        } else {
          await api.createAssessment({
            ...base,
            feedbackDeadline: fd.toISOString(),
            status: '待确认',
            accepted: null,
            acceptSignatureName: '',
            acceptSignatureUrl: '',
            acceptSignedAt: null,
            causeAnalysis: '', correctiveActions: '', completionStatus: '', auditorOpinion: '',
            correctiveFilledBy: '', correctiveFilledAt: null,
            // v3.7.42 闭环字段默认值（与手机端 toJson 序列化对齐）
            feedbackRound: 0,
            feedbackAttachments: [],
            rejectionAttachments: [],
            rejectionReasonType: '',
            resubmitDeadline: null,
            actionHistory: [],
            version: 1,
            createdById: u._id || '', createdByName: u.name || u.username || '',
            deptCode: deptOf(currentDept() || 'ENV') || 'JN',
            createdAt: now
          });
          ElMessage.success('落实单已下发');
        }
        createVisible.value = false;
        load();
      } catch (e) { ElMessage.error(e.message); }
      finally { saving.value = false; }
    }
    async function remove(row) {
      try {
        await ElementPlus.ElMessageBox.confirm('删除后将移除（软删除，可在云端恢复）。确定删除吗？', '删除落实单', { type: 'warning', confirmButtonText: '确定删除', cancelButtonText: '取消' });
      } catch (e) { return; }
      saving.value = true;
      try {
        await api.updateAssessment(row._id || row.id, {
          isDeleted: true,
          deletedAt: new Date().toISOString(),
          deletedBy: (store.user && (store.user.name || store.user.username)) || '',
          updatedAt: new Date().toISOString()
        });
        ElMessage.success('落实单已删除');
        load();
      } catch (e) { ElMessage.error(e.message); }
      finally { saving.value = false; }
    }

    // ---------- 展示辅助 ----------
    function actionLabel(t) { return ACTION_LABELS[t] || (t || '操作'); }
    function timelineType(t) {
      if (t === 'approve' || t === 'sign') return 'success';
      if (t === 'reject') return 'danger';
      if (t === 'feedback' || t === 'resubmit') return 'primary';
      return 'info';
    }

    // ---------- 导出 PDF（纸质模板 + 闭环信息 + 操作记录） ----------
    function buildAssessmentPdf(a) {
      const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const row = (k, v) => `<tr><td class="k">${esc(k)}</td><td colspan="3">${esc(v)}</td></tr>`;
      const acceptedText = a.accepted == null ? '待签' : (a.accepted ? '同意' : '不同意');
      const sigImg = a.acceptSignatureUrl ? `<img src="${esc(a.acceptSignatureUrl)}" style="height:48px" />` : (a.acceptSignatureName || '');
      // v3.7.42 闭环信息
      let closeRows = '';
      closeRows += row('反馈轮次', '第 ' + (a.feedbackRound || 0) + ' 轮');
      if (a.rejectionReasonType) closeRows += row('最新驳回原因', a.rejectionReasonType);
      if ((a.rejectionAttachments || []).length) closeRows += row('驳回附件', a.rejectionAttachments.join('　'));
      if (a.resubmitDeadline) closeRows += row('重新反馈期限', String(a.resubmitDeadline).slice(0, 10));
      // 操作记录（actionHistory）
      let histHtml = '';
      const hist = Array.isArray(a.actionHistory) ? a.actionHistory : [];
      if (hist.length) {
        const rows = hist.map(h => `<tr><td style="width:130px">${esc(fmtDate(h.timestamp))}</td><td style="width:80px">${esc(ACTION_LABELS[h.type] || h.type)}</td><td style="width:120px">${esc(h.operatorName || '')}${h.operatorRole ? '（' + esc(h.operatorRole) + '）' : ''}</td><td>${esc(h.content || '')}${h.reasonType ? '［驳回原因：' + esc(h.reasonType) + '］' : ''}${(h.attachments || []).length ? '［附件' + h.attachments.length + '张］' : ''}</td></tr>`).join('');
        histHtml = `<div class="title2">操作记录</div>
        <table><tr><th style="width:130px">时间</th><th style="width:80px">动作</th><th style="width:120px">操作人</th><th>内容</th></tr>${rows}</table>`;
      }
      return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8" /><style>
        *{box-sizing:border-box} body{font-family:"Microsoft YaHei","SimSun",sans-serif;color:#1f2d28;margin:18px;font-size:13px}
        h1{font-size:18px;text-align:center;border-bottom:3px solid #1f8a4c;padding-bottom:8px}
        .sub{text-align:center;color:#666;margin:6px 0 14px}
        table{border-collapse:collapse;width:100%;margin-bottom:16px} td,th{border:1px solid #333;padding:6px 8px;vertical-align:top}
        td.k{background:#eef6f0;font-weight:bold;width:140px} .title2{font-size:15px;font-weight:bold;margin:10px 0 6px;border-left:4px solid #1f8a4c;padding-left:8px}
      </style></head><body>
        <h1>管理模块检查不符合项报告单</h1>
        <div class="sub">编号：${esc(a.reportNo)}　｜　归纳分类：${esc(a.category)}　｜　状态：${esc(a.status || '待确认')}　｜　第 ${a.feedbackRound || 0} 轮反馈</div>
        <table>
          ${row('受审核部门', a.auditedDept)} ${row('受审核人', a.auditedPerson)}
          ${row('审核员', a.auditor)} ${row('其他参与人员', a.participants)}
          ${row('不符合性质', a.nature)} ${row('请于 N 日内反馈', (a.feedbackDays || 7) + ' 天')}
          ${row('审核依据', (a.basis || []).join('、') + (a.basisOther ? '（其他：' + a.basisOther + '）' : ''))}
          <tr><td class="k">不符合项陈述</td><td colspan="3">${esc(a.statement)}</td></tr>
          <tr><td class="k">受审核部门认可意见</td><td>${esc(acceptedText)}</td><td class="k">签字</td><td>${sigImg}</td></tr>
        </table>
        <div class="title2">管理模块纠正措施表</div>
        <table>
          <tr><td class="k">不符合项原因分析</td><td colspan="3">${esc(a.causeAnalysis)}</td></tr>
          <tr><td class="k">纠正措施</td><td colspan="3">${esc(a.correctiveActions)}</td></tr>
          <tr><td class="k">纠正措施完成情况</td><td colspan="3">${esc(a.completionStatus)}</td></tr>
          <tr><td class="k">审核员意见</td><td colspan="3">${esc(a.auditorOpinion)}</td></tr>
          ${closeRows}
          <tr><td class="k">填写人/时间</td><td colspan="3">${esc(a.correctiveFilledBy || '') + ' ' + esc((a.correctiveFilledAt || '').slice(0,10))}</td></tr>
        </table>
        ${histHtml}
      </body></html>`;
    }
    // v1.0.58：导出 PDF 前把签字图（cloud:// 或 https）解析为可内嵌的 data URL，否则 PDF 里签字裂图
    async function withResolvedSignature(a) {
      if (!a || !a.acceptSignatureUrl) return a;
      const u = await resolveImageForDisplay(a.acceptSignatureUrl);
      return Object.assign({}, a, { acceptSignatureUrl: u });
    }
    async function exportPdfOne(a) {
      if (!window.electronAPI) { ElMessage.error('本地导出能力不可用'); return; }
      exporting.value = true;
      try {
        const html = buildAssessmentPdf(await withResolvedSignature(a));
        const defaultName = '落实单_' + (a.reportNo || 'MK') + '.pdf';
        const res = await window.electronAPI.exportPdf({ defaultName, html });
        await showExportResult(res, { defaultName, html, summary: '模块考核落实单 PDF 已生成（报告单 + 纠正措施表 + 操作记录）。' });
      } catch (e) { ElMessage.error(e.message); }
      finally { exporting.value = false; }
    }
    async function exportPdf() {
      if (!window.electronAPI) { ElMessage.error('本地导出能力不可用'); return; }
      exporting.value = true;
      try {
        const r = await api.assessments({ status: filterStatus.value, category: filterCategory.value, keyword: kw.value, page: 1, size: 0 });
        const all = (r.list || []).filter(a => canViewAssessment(me.value, a));
        if (!all.length) { ElMessage.warning('当前筛选无数据可导出'); return; }
        const html = (await Promise.all(all.map(withResolvedSignature))).map(buildAssessmentPdf).join('<div style="page-break-before:always"></div>');
        const defaultName = '模块考核落实单_' + ts() + '.pdf';
        const res = await window.electronAPI.exportPdf({ defaultName, html });
        await showExportResult(res, { defaultName, html, summary: '已导出 ' + all.length + ' 张落实单 PDF（每张含报告单 + 纠正措施表 + 操作记录）。' });
      } catch (e) { ElMessage.error(e.message); }
      finally { exporting.value = false; }
    }
    async function exportExcel() {
      if (!window.XLSX) { ElMessage.error('Excel 组件未加载，请重启客户端'); return; }
      if (!window.electronAPI) { ElMessage.error('本地导出能力不可用'); return; }
      exporting.value = true;
      try {
        const r = await api.assessments({ status: filterStatus.value, category: filterCategory.value, keyword: kw.value, page: 1, size: 0 });
        const all = (r.list || []).filter(a => canViewAssessment(me.value, a));
        if (!all.length) { ElMessage.warning('当前筛选无数据可导出'); return; }
        const headers = ['编号', '受审核部门', '受审核人', '审核员', '归纳分类', '性质', '状态', '反馈轮次', '最新驳回原因', '认可意见', '创建时间'];
        const rows = all.map(x => [x.reportNo || x._id, x.auditedDept, x.auditedPerson, x.auditor, x.category, x.nature || '一般不符合', x.status || '待确认', x.feedbackRound || 0, x.rejectionReasonType || '', (x.accepted == null ? '待签' : (x.accepted ? '同意' : '不同意')), (x.createdAt || '').slice(0, 10)]);
        const ws = window.XLSX.utils.aoa_to_sheet([headers, ...rows]);
        const wb = window.XLSX.utils.book_new();
        window.XLSX.utils.book_append_sheet(wb, ws, '模块考核落实单');
        const b64 = window.XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
        const res = await window.electronAPI.saveXlsxEnhanced({ defaultName: '模块考核落实单_' + ts() + '.xlsx', buffer: b64, plan: {} });
        await showExportResult(res, { onSaveAs: () => exportExcel(), summary: '模块考核落实单 Excel 台账已生成。' });
      } catch (e) { ElMessage.error(e.message || '导出失败'); }
      finally { exporting.value = false; }
    }
    function ts() {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    }

    onMounted(load);

    return {
      BASIS_OPTS, CATEGORY_OPTS, STATUS_OPTS, REJECTION_REASONS,
      list, total, page, size, loading, kw, filterStatus, filterCategory,
      exporting, uploading, saving, me,
      canCreateAssessment, canSignAssessment, canFillCorrective, canReviewAssessment,
      canResubmitFeedback, isAdmin, isSafetyEnvStaff,
      detailVisible, current, signVisible, signForm,
      fbVisible, fbMode, fbForm, reviewVisible, reviewForm, createVisible, editId, form,
      lastRejectionNote,
      search, reset, onPage, onSize, openDetail, openSign, onSignUpload, submitSign,
      imgSrc,
      openCorrective, openResubmit, onFbUpload, submitFeedback,
      openReview, onRejectUpload, submitReview,
      openCreate, openEdit, save, remove, exportPdf, exportPdfOne, exportExcel,
      statusClass, fmtDate, actionLabel, timelineType,
      Search, Refresh, RefreshRight, Plus, View, Printer, Download, ArrowLeft, Edit, Delete, EditPen, CircleCheck, STATUS_MAP, SEVERITY_MAP
    };
  }
};
