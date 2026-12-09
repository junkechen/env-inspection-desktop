import { api } from '../api.js';
import { store } from '../store.js';
import { isAdmin } from '../permission.js';

// 双随机抽签名单池（独立页，对齐 APK double_random_pool_screen.dart）
// appConfig key='doubleRandom_pools'：
//   pools: { ENV:{members:[username...], note}, SAFE:{members, note} }
// members 存 username（云端 matchUser 兼容 username/name 双匹配）。
// ⚠️ 教训（2026-12-09）：云端网关 update 对嵌套对象是 merge —— 覆盖该结构必须由云端
// action 内部 remove+add 重建（updateDoubleRandomPools 已处理），前端只传完整 pools。
// ENV 池=环保线抽签（公司+车间）、SAFE 池=安全线（公司级）。
export default {
  template: `
  <div>
    <h2 class="page-title">双随机名单池</h2>
    <p class="page-sub">按月抽签生成检查单的候选名单（ENV=环保线 / SAFE=安全线）；成员存工号，抽中后生成双随机检查单</p>
    <div class="toolbar">
      <el-button :icon="Refresh" @click="load" :loading="loading">刷新</el-button>
      <span class="spacer"></span>
      <span class="page-sub" v-if="updatedAt">最近更新：{{ updatedAt }}<template v-if="updatedBy">（{{ updatedBy }}）</template></span>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="card" />

    <div class="card" v-loading="loading">
      <el-tabs v-model="tab">
        <el-tab-pane v-for="biz in ['ENV', 'SAFE']" :key="biz" :label="biz === 'ENV' ? '环保线（ENV）' : '安全线（SAFE）'" :name="biz">
          <div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">
            <div style="flex:1;min-width:420px">
              <el-transfer v-model="pools[biz].members" :data="userOptions" filterable
                :titles="['候选名单', '已入选 ' + biz + ' 池']"
                :button-texts="['移出', '加入']" :props="{ key: 'value', label: 'label' }"
                filter-placeholder="搜索姓名/工号" style="--el-transfer-panel-width:280px" />
              <div style="margin-top:12px;color:var(--c-text-2);font-size:13px">
                当前 {{ pools[biz].members.length }} 人。抽签由系统按月执行（lotteryMonthly），生成检查单后按检查人下发。
              </div>
            </div>
            <div style="flex:1;min-width:300px">
              <div style="margin-bottom:8px;font-weight:600">池说明（note）</div>
              <el-input v-model="pools[biz].note" type="textarea" :rows="6"
                placeholder="例如：环保线月度双随机抽签池（公司5人+车间13人），2026-12 起用" />
            </div>
          </div>
        </el-tab-pane>
      </el-tabs>
      <div style="margin-top:16px;display:flex;gap:10px">
        <el-button type="primary" :loading="saving" :disabled="!isAdminUser" @click="save">保存名单池</el-button>
        <el-alert v-if="!isAdminUser" title="仅管理员可修改名单池" type="info" :closable="false" style="padding:4px 12px" />
      </div>
    </div>
  </div>`,

  setup() {
    const { ref, reactive, computed, onMounted } = Vue;
    const { Refresh } = ElementPlusIconsVue;
    const tab = ref('ENV');
    const loading = ref(false);
    const saving = ref(false);
    const error = ref('');
    const updatedAt = ref('');
    const updatedBy = ref('');
    const userOptions = ref([]);
    const pools = reactive({
      ENV: { members: [], note: '' },
      SAFE: { members: [], note: '' }
    });

    const isAdminUser = computed(() => isAdmin(store.user));

    async function load() {
      loading.value = true;
      error.value = '';
      try {
        const [ur, cfg] = await Promise.all([
          api.usersList().catch(() => []),
          api.getDoubleRandomPools().catch(() => null)
        ]);
        userOptions.value = (ur || []).map(u => ({
          value: u.username || u.name,
          label: (u.name || u.username || '未知') + (u.username && u.username !== u.name ? '（' + u.username + '）' : '') +
            (u.department ? ' · ' + u.department : '')
        })).filter(o => o.value);
        const p = cfg && cfg.pools ? cfg.pools : {};
        pools.ENV.members = Array.isArray(p.ENV && p.ENV.members) ? p.ENV.members.slice() : [];
        pools.ENV.note = (p.ENV && p.ENV.note) || '';
        pools.SAFE.members = Array.isArray(p.SAFE && p.SAFE.members) ? p.SAFE.members.slice() : [];
        pools.SAFE.note = (p.SAFE && p.SAFE.note) || '';
        // 版本/更新人：getDoubleRandomPools 返回 pools；更新时间从 appConfig 原文档拿不到就留空
        updatedAt.value = (cfg && (cfg.updateTime || cfg.updatedAt)) || '';
        updatedBy.value = (cfg && cfg.updatedBy) || '';
      } catch (e) {
        error.value = '名单池加载失败：' + ((e && e.message) || '未知错误');
      } finally {
        loading.value = false;
      }
    }

    async function save() {
      if (!isAdminUser.value) return;
      // 空池保存需二次确认（手机端同提示口径：清空后当月抽签将无候选）
      if ((!pools.ENV.members.length && !pools.SAFE.members.length)) {
        try {
          await ElementPlus.ElMessageBox.confirm('两个名单池均为空，保存后按月抽签将没有候选人员。确认保存？', '确认', { type: 'warning' });
        } catch (e) { return; }
      }
      saving.value = true;
      try {
        const operator = store.user || {};
        await api.updateDoubleRandomPools({
          ENV: { members: pools.ENV.members.slice(), note: pools.ENV.note || '' },
          SAFE: { members: pools.SAFE.members.slice(), note: pools.SAFE.note || '' }
        }, operator);
        ElementPlus.ElMessage.success('名单池已保存');
        load();
      } catch (e) {
        ElementPlus.ElMessage.error('保存失败：' + ((e && e.message) || '未知错误'));
      } finally {
        saving.value = false;
      }
    }

    onMounted(load);
    return {
      Refresh, tab, loading, saving, error, updatedAt, updatedBy, userOptions, pools, isAdminUser, load, save
    };
  }
};
