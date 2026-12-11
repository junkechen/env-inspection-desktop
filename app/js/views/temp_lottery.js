import { api } from '../api.js';
import { store } from '../store.js';
import { isAdmin } from '../permission.js';
import { navigate } from '../router.js';

// 临时双随机抽查刷新（对齐 APK v3.7.85 temp_lottery_screen.dart）
// 云端 action refreshTempLottery data:{biz:'ENV'|'SAFE', operator:'admin用户名', month?}
//   → {code, batchId, seq, month, biz, status, tasks, skipped, message}
// 规则：完全复用月度池与分层抽签/回避本车间；临时轮次不计入「每人每月 2 次」上限；
// 批次号 LB-{月}-T{seq}-{biz}、taskKey 带 -T{seq}-{biz}，可同月反复追加。
// 注意：写操作会真实生成任务单 + 待办消息 + 公示草稿，界面做二次确认防误触。
export default {
  template: `
  <div>
    <h2 class="page-title">临时双随机抽查</h2>
    <p class="page-sub">admin 自主追加一轮抽查（与手机端「我的 · 临时抽查」同契约，数据实时同源）</p>

    <div class="card" style="max-width:820px">
      <el-alert type="info" :closable="false" show-icon style="margin-bottom:14px">
        <template #title>说明</template>
        <template #default>
          <div style="line-height:1.8;font-size:13px">
            默认双随机每月自动抽一次。若本月需要追加抽查，可在此手动刷新一轮临时抽查：<br />
            · 检查人池、对象车间、分层抽查规则与月度双随机完全一致<br />
            · 临时轮次不计入「每人每月 2 次」上限（独立计算）<br />
            · 生成的任务单与月度单同等对待：需现场签字、按规则可见、自动公示草稿<br />
            · 每轮生成独立批次（批次号带 -T 序号），可多次刷新
          </div>
        </template>
      </el-alert>

      <div style="font-weight:600;margin-bottom:8px">选择业务线</div>
      <el-radio-group v-model="biz" :disabled="busy" style="margin-bottom:22px">
        <el-radio-button label="ENV">环保线</el-radio-button>
        <el-radio-button label="SAFE">安全线</el-radio-button>
      </el-radio-group>
      <div>
        <el-button type="primary" :icon="RefreshRight" :loading="busy" :disabled="!adminUser"
          @click="onRefresh">{{ busy ? '正在抽取…' : '刷新一轮临时抽查（' + bizLabel + '）' }}</el-button>
        <el-button plain @click="goChecklist">查看检查单</el-button>
        <span v-if="!adminUser" style="margin-left:10px;color:var(--c-text-2);font-size:13px">仅管理员可刷新临时抽查</span>
      </div>

      <el-alert v-if="result" :title="result" :type="resultOk ? 'success' : 'error'"
        show-icon :closable="false" style="margin-top:20px;white-space:pre-line" />
      <div v-if="resultOk" style="margin-top:10px;font-size:12px;color:var(--c-text-2)">
        生成后：检查人会在消息里收到「临时抽查互查待办」，可在「风险排查 · 按单检查」中看到新任务单（标记为「临时N轮」）。
      </div>
    </div>
  </div>`,

  setup() {
    const { ref, computed } = Vue;
    const { RefreshRight } = ElementPlusIconsVue;
    const biz = ref('ENV');
    const busy = ref(false);
    const result = ref('');
    const resultOk = ref(false);
    const adminUser = computed(() => isAdmin(store.user));
    const bizLabel = computed(() => (biz.value === 'ENV' ? '环保线' : '安全线'));
    const operator = () => (store.user || {}).username || '';

    async function onRefresh() {
      if (!adminUser.value || busy.value) return;
      try {
        await ElementPlus.ElMessageBox.confirm(
          '将按当前名单池真实生成一轮临时抽查任务单、待办消息与公示草稿。确认继续？',
          '临时抽查刷新', { type: 'warning', confirmButtonText: '确认刷新', cancelButtonText: '取消' }
        );
      } catch (e) { return; }
      busy.value = true;
      result.value = '';
      try {
        const r = await api.refreshTempLottery(biz.value, operator());
        resultOk.value = r && r.code === 0;
        result.value = resultOk.value
          ? '✅ ' + (r.message || '临时抽查已生成') + '\n批次：' + (r.batchId || '-') +
            '\n第 ' + (r.seq ?? '-') + ' 轮 · ' + bizLabel.value + '\n生成任务：' + (r.tasks ?? '-') + ' 张'
          : '❌ ' + ((r && r.message) || '刷新失败（' + ((r && r.code) ?? '?') + '）');
      } catch (e) {
        resultOk.value = false;
        result.value = '❌ 请求异常：' + ((e && e.message) || '未知错误');
      } finally {
        busy.value = false;
      }
    }
    function goChecklist() { navigate('/checklist'); }

    return { biz, busy, result, resultOk, adminUser, bizLabel, RefreshRight, onRefresh, goChecklist };
  }
};
