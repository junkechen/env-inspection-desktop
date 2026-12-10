import { api, STATUS_MAP, SEVERITY_MAP, CATEGORY_MAP } from '../api.js';
import { store } from '../store.js';
import { navigate } from '../router.js';
import { isAdmin, filterMessagesByUser } from '../permission.js';
import { computeStats, businessOf } from '../stats_utils.js';
import { buildSourceContext, splitBySource, normalizeDepartmentName, periodBounds, inPeriod, rankByDepartment, rankByReporter } from '../issue_source.js';
import { businessOptions, businessLabelOf, businessesForDept } from '../business.js';
import { resolveIssuePhotos, resolveHtmlImages } from '../image_utils.js';
import { visibleAnnouncements, sanitizeHtml, matchTargetDept, CATEGORY_MAP as ANN_CATEGORY_MAP } from '../announcement.js';
import { currentDept, inDeptScope } from '../dept.js';
import { onUpdate, cachedAt } from '../cache.js';
import { fetchLatest, promptAndUpdate, silentStartupCheck } from '../update.js';

const CARD_CFG = [
  { key: 'total', label: '隐患总数', icon: '📋', color: '#00e5a0', glow: 'rgba(0,229,160,.35)' },
  { key: 'pending', label: '待处理', icon: '⏳', color: '#f59e0b', glow: 'rgba(245,158,11,.35)' },
  { key: 'processing', label: '整改中', icon: '🔧', color: '#38bdf8', glow: 'rgba(56,189,248,.35)' },
  { key: 'reviewing', label: '待验收', icon: '🔍', color: '#a78bfa', glow: 'rgba(167,139,250,.35)' },
  { key: 'closed', label: '已关闭', icon: '✅', color: '#34d399', glow: 'rgba(52,211,153,.35)' },
  { key: 'overdue', label: '已逾期', icon: '⚠️', color: '#f87171', glow: 'rgba(248,113,113,.35)' }
];

const DEPT_COLORS = ['#00e5a0', '#38bdf8', '#f59e0b', '#a78bfa', '#f87171', '#34d399', '#60a5fa', '#fb923c'];
const STATUS_COLORS = { pending: '#f59e0b', processing: '#38bdf8', reviewing: '#a78bfa', closed: '#34d399', overdue: '#f87171' };

function fmtArrow(n) {
  const v = Number(n);
  if (v > 0) return { icon: '▲', color: '#f87171', text: `增长 ${v}%` };
  if (v < 0) return { icon: '▼', color: '#34d399', text: `下降 ${Math.abs(v)}%` };
  return { icon: '−', color: 'var(--c-text-soft)', text: '持平' };
}
function isRead(row) { return row.isRead === true || row.read === true || row.status === 'read'; }
function titleOf(row) { return row.title || row.subject || row.content || '催办通知'; }
function statusClass(st) {
  if (st === 'pending') return 'tag-pending';
  if (st === 'processing') return 'tag-processing';
  if (st === 'reviewing') return 'tag-reviewing';
  if (st === 'closed') return 'tag-closed';
  return '';
}
function severityClass(sev) {
  if (sev === 'critical') return 'tag-overdue';
  if (sev === 'serious') return 'tag-pending';
  return 'tag-closed';
}
function fmtDate(v) { return v ? String(v).slice(0, 19).replace('T', ' ') : '—'; }

// v1.0.49：消息/公告已读状态的强制云端同步，每个应用会话只在首次进入首页时做一次。
// 此前每次回到首页都失效 message/announcement 缓存并阻塞重拉（messagesList 1.19MB），
// 是「页面切换每次都重新刷新数据、太慢」的直接原因之一。
// 后续回到首页依赖本地缓存 + SWR 后台刷新（后台刷新完成会经 onUpdate 自动重算）。
let dashboardForceSynced = false;

export default {
  template: `
  <div>
    <!-- 标题 -->
    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:18px">
      <div>
        <h2 class="page-title neon-title">数据概览</h2>
        <p class="page-sub">整体态势 · 趋势分析 · 车间排名 · 数据来自云端与移动端同源</p>
      </div>
      <div style="display:flex;align-items:center;gap:10px">
        <div style="color:var(--c-text-soft);font-size:12px">
          数据更新于 {{ dataUpdatedAt || '加载中…' }} · {{ nowText }}
        </div>
        <el-button size="small" :loading="checking" @click="manualCheck">检查更新</el-button>
      </div>
    </div>

    <!-- 预警条 -->
    <div v-if="s.alerts && s.alerts.length" style="margin-bottom:16px;display:flex;flex-direction:column;gap:10px">
      <div v-for="(a,i) in s.alerts" :key="i" class="card" :style="{ borderLeft:'4px solid '+(a.level==='danger'?'#f87171':a.level==='warning'?'#f59e0b':'#38bdf8'), padding:'12px 16px', display:'flex', alignItems:'center', gap:'10px' }">
        <span style="font-size:18px">{{ a.level==='danger'?'🚨':a.level==='warning'?'⚠️':'ℹ️' }}</span>
        <span style="color:#fff;font-weight:500">{{ a.text }}</span>
      </div>
    </div>

    <!-- 公告栏（默认收起，点击标题展开；置顶优先，普通用户只见已发布且未过期） -->
    <div class="card section" style="border-top:2px solid var(--c-accent);margin-bottom:18px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 style="margin:0;cursor:pointer;user-select:none" @click="annExpanded = !annExpanded">📢 公告栏 <span style="font-size:12px;color:var(--c-text-soft)">{{ annExpanded ? '（点击收起）' : '（共 ' + announcements.length + ' 条，点击展开）' }}</span></h3>
        <el-button text type="primary" @click="navigate('/announcements')">查看全部</el-button>
      </div>
      <template v-if="annExpanded">
      <div v-if="!announcements.length" style="color:var(--c-text-soft);text-align:center;padding:18px 0">
        暂无公告
      </div>
      <div v-else class="ann-board">
        <div v-for="a in announcements" :key="a._id" class="ann-board-item" @click="openAnnouncement(a)">
          <span v-if="a.pinned" class="ann-pin-badge">置顶</span>
          <span v-if="!(annRead[a._id] && annRead[a._id].read)" class="ann-unread-dot" title="未读"></span>
          <span class="ann-board-title">{{ a.title || '(无标题)' }}</span>
          <span class="ann-board-cat">{{ ANN_CATEGORY_MAP[a.category] || '其他' }}</span>
          <span class="ann-board-time">{{ fmtDate(a.publishedAt || a.createdAt) }}</span>
        </div>
      </div>
      </template>
    </div>

    <!-- 业务切换（归属多个业务的账号显示；单业务自动采用不显示） -->
    <div v-if="bizList.length > 1" class="card section" style="display:flex;align-items:center;gap:14px;padding:10px 16px;margin-bottom:16px">
      <span style="color:var(--c-text-soft);font-size:13px">业务范围</span>
      <el-radio-group v-model="filterBiz" size="small" @change="applyBiz">
        <el-radio-button v-for="b in bizList" :key="b.code" :label="b.code">{{ b.name }}</el-radio-button>
      </el-radio-group>
      <span style="color:var(--c-text-soft);font-size:12px">当前：{{ businessLabelOf(filterBiz) }}</span>
    </div>

    <!-- 统计周期（自定义时间范围：全部 / 本周 / 本月 / 本季度 / 本年 / 自定义起止日期） -->
    <div class="card section" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:10px 16px;margin-bottom:16px">
      <span style="color:var(--c-text-soft);font-size:13px">统计周期</span>
      <el-radio-group v-model="timeRange" size="small" @change="applyTime">
        <el-radio-button label="all">全部</el-radio-button>
        <el-radio-button label="week">本周</el-radio-button>
        <el-radio-button label="month">本月</el-radio-button>
        <el-radio-button label="quarter">本季度</el-radio-button>
        <el-radio-button label="year">本年</el-radio-button>
        <el-radio-button label="custom">自定义</el-radio-button>
      </el-radio-group>
      <el-date-picker
        v-if="timeRange === 'custom'"
        v-model="customRange"
        type="daterange"
        size="small"
        value-format="YYYY-MM-DD"
        range-separator="至"
        start-placeholder="开始日期"
        end-placeholder="结束日期"
        :clearable="false"
        @change="applyTime"
        style="width:240px" />
      <span v-if="timeRange !== 'all'" style="color:var(--c-accent);font-size:12px">已按「{{ timeLabel }}」筛选</span>
    </div>

    <!-- 顶部 6 张数据卡片 -->
    <div class="stat-grid">
      <div v-for="c in cards" :key="c.key" class="stat-card" :style="{ borderColor: c.glow.replace('.35','.25'), cursor:'pointer' }" @click="goToHazards(c.key)" title="点击查看对应问题">
        <div class="ic" :style="{ background: 'linear-gradient(135deg,'+c.glow.replace('.35','.15')+','+c.glow.replace('.35','.05')+'),'+c.color, color:'#fff', boxShadow:'0 0 18px '+c.glow }">{{ c.icon }}</div>
        <div>
          <div class="num" :style="{ color: c.color, textShadow:'0 0 18px '+c.glow }">{{ s.counts[c.key] }}</div>
          <div class="lbl">{{ c.label }}</div>
        </div>
      </div>
    </div>

    <!-- 周月对比卡片 -->
    <div class="card section" style="border-top:2px solid var(--c-primary)">
      <h3 style="margin:0 0 14px">周/月趋势对比</h3>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:14px">
        <div class="card" style="background:rgba(15,23,42,.6);padding:14px">
          <div style="color:var(--c-text-soft);font-size:12px">本周新增</div>
          <div style="font-size:22px;font-weight:700;color:#fff;margin:4px 0">{{ s.comparison?.thisWeek?.created || 0 }}</div>
          <div style="font-size:12px;display:flex;align-items:center;gap:4px" :style="{color: fmtArrow(s.comparison?.mom).color}">
            <span>{{ fmtArrow(s.comparison?.mom).icon }}</span><span>{{ fmtArrow(s.comparison?.mom).text }}</span>
          </div>
        </div>
        <div class="card" style="background:rgba(15,23,42,.6);padding:14px">
          <div style="color:var(--c-text-soft);font-size:12px">上周新增</div>
          <div style="font-size:22px;font-weight:700;color:#fff;margin:4px 0">{{ s.comparison?.lastWeek?.created || 0 }}</div>
          <div style="font-size:12px;color:var(--c-text-soft)">环比基准</div>
        </div>
        <div class="card" style="background:rgba(15,23,42,.6);padding:14px">
          <div style="color:var(--c-text-soft);font-size:12px">本月新增</div>
          <div style="font-size:22px;font-weight:700;color:#fff;margin:4px 0">{{ s.comparison?.thisMonth?.created || 0 }}</div>
          <div style="font-size:12px;display:flex;align-items:center;gap:4px" :style="{color: fmtArrow(s.comparison?.yoy).color}">
            <span>{{ fmtArrow(s.comparison?.yoy).icon }}</span><span>{{ fmtArrow(s.comparison?.yoy).text }}</span>
          </div>
        </div>
        <div class="card" style="background:rgba(15,23,42,.6);padding:14px">
          <div style="color:var(--c-text-soft);font-size:12px">上月新增</div>
          <div style="font-size:22px;font-weight:700;color:#fff;margin:4px 0">{{ s.comparison?.lastMonth?.created || 0 }}</div>
          <div style="font-size:12px;color:var(--c-text-soft)">同比基准</div>
        </div>
      </div>
    </div>

    <!-- 趋势 + 等级分布 -->
    <div style="display:grid;grid-template-columns:2fr 1fr;gap:18px;margin-bottom:18px">
      <div class="card" style="border-top:2px solid var(--c-primary)">
        <h3 style="margin:0 0 12px">近 30 天隐患趋势（新增 / 闭环）</h3>
        <div ref="trendEl" style="height:300px"></div>
      </div>
      <div class="card" style="border-top:2px solid var(--c-purple)">
        <h3 style="margin:0 0 12px">隐患等级分布</h3>
        <div ref="severityEl" style="height:300px"></div>
      </div>
    </div>

    <!-- 部门柱状 + 状态分布 -->
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-bottom:18px">
      <div class="card" style="border-top:2px solid var(--c-warning)">
        <h3 style="margin:0 0 12px">各部门隐患数量</h3>
        <div ref="barEl" style="height:280px"></div>
      </div>
      <div class="card" style="border-top:2px solid var(--c-success)">
        <h3 style="margin:0 0 12px">状态分布</h3>
        <div ref="pieEl" style="height:280px"></div>
      </div>
    </div>

    <!-- 车间自查问题排行榜（v3.7.54 口径收紧：仅车间自查，来源判定见 issue_source.js；点击行查看详情） -->
    <div class="card section" style="border-top:2px solid var(--c-success);margin-bottom:18px;min-width:0">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;flex-wrap:wrap;gap:8px">
        <h3 style="margin:0">车间自查问题排行榜（点击行查看详情）</h3>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <el-select v-model="selfRankDept" size="small" clearable placeholder="全部车间" style="width:150px" @change="computeRankings">
            <el-option v-for="d in s.selfOptDepts" :key="d" :label="d" :value="d" />
          </el-select>
          <el-select v-model="selfRankCat" size="small" clearable placeholder="全部类型" style="width:130px" @change="computeRankings">
            <el-option v-for="c in s.selfOptCats" :key="c" :label="c" :value="c" />
          </el-select>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:4px;margin-bottom:10px;color:var(--c-text-soft);font-size:12px">
        <span>ℹ️</span><span>仅统计车间自查发现的问题 · 共 {{ s.selfRanking.length }} 个车间 · 随上方统计周期联动</span>
      </div>
      <div class="table-wrap">
        <el-table :data="s.selfRanking" stripe empty-text="所选条件下暂无自查问题" @row-click="openSelfDept" style="cursor:pointer">
        <el-table-column label="排名" width="70">
          <template #default="{ $index }">
            <span :style="{ color: DEPT_COLORS[$index % DEPT_COLORS.length], fontWeight: 700 }">{{ $index + 1 }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="name" label="车间/部门" min-width="160" />
        <el-table-column label="自查数" width="90">
          <template #default="{ row }"><span style="font-weight:700;color:#fff">{{ row.count }}</span></template>
        </el-table-column>
        <el-table-column label="已完成" width="90">
          <template #default="{ row }"><span style="color:#34d399">{{ row.done }}</span></template>
        </el-table-column>
        <el-table-column label="未整改" width="90">
          <template #default="{ row }"><span style="color:#f59e0b">{{ row.undone }}</span></template>
        </el-table-column>
        <el-table-column label="整改进度" width="150">
          <template #default="{ row }">
            <div style="font-size:12px">{{ row.count ? ((row.done / row.count) * 100).toFixed(1) : 0 }}%</div>
            <div style="height:4px;background:rgba(255,255,255,.1);border-radius:2px;margin-top:4px"><div :style="{ width: (row.count ? (row.done / row.count * 100) : 0) + '%', background: '#34d399', height: '100%', borderRadius: '2px' }"></div></div>
          </template>
        </el-table-column>
        <el-table-column label="环比" width="110">
          <template #default="{ row }">
            <span v-if="row.trend == null" style="color:var(--c-text-soft)">— 无对比</span>
            <span v-else :style="{ color: fmtArrow(Math.round(row.trend)).color, fontWeight: 600, fontSize: '12px' }">{{ fmtArrow(Math.round(row.trend)).icon }} {{ fmtArrow(Math.round(row.trend)).text }}</span>
          </template>
        </el-table-column>
      </el-table>
      </div>
    </div>

    <!-- 公司级检查排名 / 清单（v3.7.54 新增：仅安环部检查，与自查榜来源互斥；v3.7.56 点击交互） -->
    <div class="card section" style="border-top:2px solid #60a5fa;margin-bottom:18px;min-width:0">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;flex-wrap:wrap;gap:8px">
        <h3 style="margin:0">公司级检查排名 / 清单</h3>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <el-select v-model="coRankDept" size="small" clearable placeholder="全部车间" style="width:150px" @change="computeRankings">
            <el-option v-for="d in s.coOptDepts" :key="d" :label="d" :value="d" />
          </el-select>
          <el-select v-model="coRankCat" size="small" clearable placeholder="全部类型" style="width:130px" @change="computeRankings">
            <el-option v-for="c in s.coOptCats" :key="c" :label="c" :value="c" />
          </el-select>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:4px;margin-bottom:10px;color:var(--c-text-soft);font-size:12px">
        <span>ℹ️</span><span>仅统计安环部人员（含管理员）检查发现的问题 · {{ s.coIssuesCount }} 条 · 随上方统计周期联动</span>
      </div>
      <el-tabs v-model="coTab">
        <el-tab-pane label="检查人排名">
          <el-table :data="s.coInspectors" stripe empty-text="所选条件下暂无检查记录" @row-click="openInspector" style="cursor:pointer">
            <el-table-column label="排名" width="70">
              <template #default="{ $index }"><span style="color:#60a5fa;font-weight:700">{{ $index + 1 }}</span></template>
            </el-table-column>
            <el-table-column prop="name" label="检查人" min-width="120" />
            <el-table-column label="发现数" width="90">
              <template #default="{ row }"><span style="font-weight:700;color:#60a5fa">{{ row.count }}</span></template>
            </el-table-column>
            <el-table-column label="已闭环" width="90">
              <template #default="{ row }"><span style="color:#34d399">{{ row.done }}</span></template>
            </el-table-column>
            <el-table-column label="对比最多" width="170">
              <template #default="{ row }">
                <div style="height:5px;background:rgba(255,255,255,.1);border-radius:3px;overflow:hidden">
                  <div :style="{ width: (s.coInspectors[0] && s.coInspectors[0].count ? row.count / s.coInspectors[0].count * 100 : 0) + '%', background: '#60a5fa', height: '100%', borderRadius: '3px' }"></div>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="环比" width="110">
              <template #default="{ row }">
                <span v-if="row.trend == null" style="color:var(--c-text-soft)">—</span>
                <span v-else :style="{ color: fmtArrow(Math.round(row.trend)).color, fontWeight: 600, fontSize: '12px' }">{{ fmtArrow(Math.round(row.trend)).icon }} {{ fmtArrow(Math.round(row.trend)).text }}</span>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
        <el-tab-pane label="车间排名">
          <el-table :data="s.coDepts" stripe empty-text="所选条件下暂无检查记录" @row-click="openCoDept" style="cursor:pointer">
            <el-table-column label="排名" width="70">
              <template #default="{ $index }"><span style="color:#a78bfa;font-weight:700">{{ $index + 1 }}</span></template>
            </el-table-column>
            <el-table-column prop="name" label="被检车间" min-width="140" />
            <el-table-column label="隐患数" width="100">
              <template #default="{ row }"><span style="font-weight:700;color:#a78bfa">{{ row.count }} 条</span></template>
            </el-table-column>
            <el-table-column label="占比" width="90">
              <template #default="{ row }"><span style="color:var(--c-text-soft)">{{ s.coIssuesCount ? (row.count / s.coIssuesCount * 100).toFixed(1) : 0 }}%</span></template>
            </el-table-column>
            <el-table-column label="对比最多" width="170">
              <template #default="{ row }">
                <div style="height:5px;background:rgba(255,255,255,.1);border-radius:3px;overflow:hidden">
                  <div :style="{ width: (s.coDepts[0] && s.coDepts[0].count ? row.count / s.coDepts[0].count * 100 : 0) + '%', background: '#a78bfa', height: '100%', borderRadius: '3px' }"></div>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="环比" width="110">
              <template #default="{ row }">
                <span v-if="row.trend == null" style="color:var(--c-text-soft)">—</span>
                <span v-else :style="{ color: fmtArrow(Math.round(row.trend)).color, fontWeight: 600, fontSize: '12px' }">{{ fmtArrow(Math.round(row.trend)).icon }} {{ fmtArrow(Math.round(row.trend)).text }}</span>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
        <el-tab-pane label="问题清单">
          <el-table :data="s.coIssues" stripe max-height="360" empty-text="所选条件下暂无检查记录" @row-click="openIssueDetail" style="cursor:pointer">
            <el-table-column label="检查日期" width="100">
              <template #default="{ row }">{{ (row.createdAt || '').slice(0, 10) || '—' }}</template>
            </el-table-column>
            <el-table-column label="检查人" width="90">
              <template #default="{ row }">{{ row.reporterName || '—' }}</template>
            </el-table-column>
            <el-table-column label="被检车间" width="120" show-overflow-tooltip>
              <template #default="{ row }">{{ deptNameOf(row) }}</template>
            </el-table-column>
            <el-table-column label="隐患描述" min-width="200" show-overflow-tooltip>
              <template #default="{ row }">{{ row.description || row.title || '—' }}</template>
            </el-table-column>
            <el-table-column label="风险等级" width="90">
              <template #default="{ row }"><span :class="severityClass(row.severity)">{{ SEVERITY_MAP[row.severity] || '一般' }}</span></template>
            </el-table-column>
            <el-table-column label="责任部门" width="110" show-overflow-tooltip>
              <template #default="{ row }">{{ row.assigneeName || '—' }}</template>
            </el-table-column>
            <el-table-column label="整改状态" width="90">
              <template #default="{ row }"><span :class="statusClass(row.status)">{{ STATUS_MAP[row.status] || row.status }}</span></template>
            </el-table-column>
            <el-table-column label="完成时间" width="150">
              <template #default="{ row }">{{ row.closedAt ? fmtDate(row.closedAt) : '—' }}</template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </div>

    <!-- 问题类型 + 重复问题 -->
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-bottom:18px">
      <div class="card" style="border-top:2px solid #f472b6;display:flex;flex-direction:column">
        <h3 style="margin:0 0 12px">问题类型分布</h3>
        <!-- flex:1 撑满卡片剩余高度：右侧「重复问题分析」列表较长会拉高整行，
             图表容器随之变高并垂直居中，避免固定 280px 顶部堆积、下方大片空白 -->
        <div ref="categoryEl" style="flex:1;min-height:280px"></div>
      </div>
      <div class="card" style="border-top:2px solid #fb923c">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <h3 style="margin:0">重复问题分析</h3>
          <span style="color:var(--c-text-soft);font-size:12px">同一位置出现多次</span>
        </div>
        <div v-if="!s.repeatLocations || !s.repeatLocations.length" style="color:var(--c-text-soft);text-align:center;padding:40px 0">
          暂无重复问题，各区域检查效果良好
        </div>
        <div v-else style="display:flex;flex-direction:column;gap:10px">
          <div v-for="(loc,i) in s.repeatLocations" :key="i" style="padding:10px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.25);border-radius:8px">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <div style="display:flex;align-items:center;gap:8px">
                <span style="color:#f59e0b">📍</span>
                <span style="color:#fff;font-weight:500">{{ loc.name }}</span>
              </div>
              <span style="color:#f59e0b;font-weight:700;font-size:13px">{{ loc.value }} 次</span>
            </div>
            <div style="height:5px;background:rgba(255,255,255,.08);border-radius:3px;margin-top:8px">
              <div :style="{ width: (loc.value / s.repeatLocations[0].value * 100) + '%', background: '#f59e0b', height: '100%', borderRadius: '3px' }"></div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 整改进度分析 -->
    <div class="card section" style="border-top:2px solid #38bdf8;margin-bottom:18px">
      <h3 style="margin:0 0 14px">整改进度分析</h3>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
        <div class="progress-stack" style="flex:1;height:24px;border-radius:6px;overflow:hidden;display:flex;min-width:0">
          <div v-if="s.counts.pending" :style="{ flex: s.counts.pending, background: STATUS_COLORS.pending }"></div>
          <div v-if="s.counts.processing" :style="{ flex: s.counts.processing, background: STATUS_COLORS.processing }"></div>
          <div v-if="s.counts.reviewing" :style="{ flex: s.counts.reviewing, background: STATUS_COLORS.reviewing }"></div>
          <div v-if="s.counts.closed" :style="{ flex: s.counts.closed, background: STATUS_COLORS.closed }"></div>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:16px;font-size:13px">
        <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:#f59e0b"></span>待处理 {{ s.counts.pending }}</div>
        <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:#38bdf8"></span>整改中 {{ s.counts.processing }}</div>
        <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:#a78bfa"></span>待验收 {{ s.counts.reviewing }}</div>
        <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:#34d399"></span>已关闭 {{ s.counts.closed }}</div>
      </div>
    </div>

    <!-- 最新催办消息 -->
    <div class="card section" style="border-top:2px solid var(--c-accent)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <h3 style="margin:0">最新催办消息</h3>
        <el-button text type="primary" @click="navigate('/messages')">查看全部</el-button>
      </div>
      <el-table :data="messages" size="small" empty-text="暂无消息" style="--el-table-bg-color:transparent">
        <el-table-column label="标题" min-width="160" show-overflow-tooltip>
          <template #default="{row}">{{ titleOf(row) }}</template>
        </el-table-column>
        <el-table-column label="状态" width="80">
          <template #default="{row}">
            <span :class="isRead(row) ? 'tag-closed' : 'tag-overdue'">{{ isRead(row) ? '已读' : '未读' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="80">
          <template #default="{row}">
            <el-button text type="primary" @click="openMsg(row)">详情</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 公告预览（首页快速查看，标记已读） -->
    <el-dialog v-model="annVisible" width="720px" top="8vh">
      <template #header>
        <div style="display:flex;align-items:center;gap:8px">
          <span v-if="annDetail && annDetail.pinned" class="ann-pin-badge">置顶</span>
          <span style="font-weight:600">{{ (annDetail && annDetail.title) || '公告详情' }}</span>
        </div>
      </template>
      <div v-if="annDetail" class="ann-detail">
        <div class="ann-detail-meta">
          <span>{{ ANN_CATEGORY_MAP[annDetail.category] || '其他' }}</span>
          <span>发布人：{{ annDetail.authorName || '—' }}</span>
          <span>发布时间：{{ fmtDate(annDetail.publishedAt || annDetail.createdAt) }}</span>
        </div>
        <div class="ann-detail-body" v-html="annHtml"></div>
      </div>
      <template #footer>
        <el-button @click="annVisible=false">关 闭</el-button>
        <el-button type="primary" @click="navigate('/announcements')">前往公告栏</el-button>
      </template>
    </el-dialog>

    <!-- 车间详情弹窗 -->
    <el-dialog v-model="deptVisible" width="960px" destroy-on-close top="5vh">
      <template #header>
        <div style="display:flex;align-items:center;gap:10px">
          <span class="back-inline" @click="deptVisible=false" title="返回"><ArrowLeft style="width:16px;height:16px" /></span>
          <span style="font-weight:600">{{ deptTitle }}</span>
        </div>
      </template>
      <div v-if="deptData">
        <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:14px">
          <div class="card" style="padding:10px;text-align:center"><div style="font-size:18px;font-weight:700;color:#fff">{{ deptData.total }}</div><div style="font-size:12px;color:var(--c-text-soft)">总数</div></div>
          <div class="card" style="padding:10px;text-align:center"><div style="font-size:18px;font-weight:700;color:#f59e0b">{{ deptData.pending }}</div><div style="font-size:12px;color:var(--c-text-soft)">待处理</div></div>
          <div class="card" style="padding:10px;text-align:center"><div style="font-size:18px;font-weight:700;color:#38bdf8">{{ deptData.processing }}</div><div style="font-size:12px;color:var(--c-text-soft)">整改中</div></div>
          <div class="card" style="padding:10px;text-align:center"><div style="font-size:18px;font-weight:700;color:#a78bfa">{{ deptData.reviewing }}</div><div style="font-size:12px;color:var(--c-text-soft)">待验收</div></div>
          <div class="card" style="padding:10px;text-align:center"><div style="font-size:18px;font-weight:700;color:#34d399">{{ deptData.closed }}</div><div style="font-size:12px;color:var(--c-text-soft)">已关闭</div></div>
        </div>
        <div style="color:var(--c-text-soft);font-size:12px;margin-bottom:8px">该车间/部门下各状态占比</div>
        <div style="height:6px;border-radius:3px;overflow:hidden;display:flex;margin-bottom:16px">
          <div :style="{ flex: deptData.pending, background: STATUS_COLORS.pending }"></div>
          <div :style="{ flex: deptData.processing, background: STATUS_COLORS.processing }"></div>
          <div :style="{ flex: deptData.reviewing, background: STATUS_COLORS.reviewing }"></div>
          <div :style="{ flex: deptData.closed, background: STATUS_COLORS.closed }"></div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <h3 style="margin:0;color:#fff">具体问题清单</h3>
          <div style="display:flex;gap:8px">
            <el-radio-group v-model="deptStatus" size="small" @change="loadDeptIssues">
              <el-radio-button label="">全部</el-radio-button>
              <el-radio-button label="pending">待处理</el-radio-button>
              <el-radio-button label="processing">整改中</el-radio-button>
              <el-radio-button label="reviewing">待验收</el-radio-button>
              <el-radio-button label="closed">已关闭</el-radio-button>
            </el-radio-group>
          </div>
        </div>
        <el-table :data="deptIssues" v-loading="deptLoading" size="small" stripe max-height="360" empty-text="暂无问题">
          <el-table-column label="编号" width="130"><template #default="{row}">{{ row.id || row._id }}</template></el-table-column>
          <el-table-column label="标题" min-width="150" show-overflow-tooltip><template #default="{row}">{{ row.title || row.description?.slice(0,20) }}</template></el-table-column>
          <el-table-column prop="category" label="类别" width="85" />
          <el-table-column label="等级" width="75"><template #default="{row}"><span :class="severityClass(row.severity)">{{ SEVERITY_MAP[row.severity] || '一般' }}</span></template></el-table-column>
          <el-table-column label="状态" width="75"><template #default="{row}"><span :class="statusClass(row.status)">{{ STATUS_MAP[row.status] || row.status }}</span></template></el-table-column>
          <el-table-column label="位置" min-width="130" show-overflow-tooltip><template #default="{row}">{{ row.location || '—' }}</template></el-table-column>
          <el-table-column label="整改期限" width="100"><template #default="{row}">{{ (row.dueDate||row.deadline||'').slice(0,10) || '—' }}</template></el-table-column>
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{row}">
              <el-button text type="primary" :icon="View" @click="openIssueDetail(row)">详情</el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>
      <template #footer>
        <el-button @click="deptVisible=false">返 回</el-button>
      </template>
    </el-dialog>

    <!-- 问题详情（仪表盘内快速预览） -->
    <el-dialog v-model="issueVisible" width="720px" top="6vh" :close-on-click-modal="false">
      <template #header>
        <div style="display:flex;align-items:center;gap:10px">
          <span class="back-inline" @click="issueVisible=false" title="返回"><ArrowLeft style="width:16px;height:16px" /></span>
          <span style="font-weight:600">问题详情</span>
        </div>
      </template>
      <div v-if="issueDetail" style="max-height:68vh;overflow:auto;padding-right:6px">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="编号" :span="2">{{ issueDetail.id || issueDetail._id }}</el-descriptions-item>
          <el-descriptions-item label="标题" :span="2">{{ issueDetail.title || '—' }}</el-descriptions-item>
          <el-descriptions-item label="类别">{{ issueDetail.category }}</el-descriptions-item>
          <el-descriptions-item label="等级"><span :class="severityClass(issueDetail.severity)">{{ SEVERITY_MAP[issueDetail.severity] || '一般' }}</span></el-descriptions-item>
          <el-descriptions-item label="部门">{{ issueDetail.department }}</el-descriptions-item>
          <el-descriptions-item label="责任人">{{ issueDetail.assigneeName }}</el-descriptions-item>
          <el-descriptions-item label="位置">{{ issueDetail.location || '—' }}</el-descriptions-item>
          <el-descriptions-item label="状态"><span :class="statusClass(issueDetail.status)">{{ STATUS_MAP[issueDetail.status] || issueDetail.status }}</span></el-descriptions-item>
          <el-descriptions-item label="整改期限">{{ (issueDetail.dueDate||issueDetail.deadline||'').slice(0,10) || '—' }}</el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ fmtDate(issueDetail.createdAt) }}</el-descriptions-item>
        </el-descriptions>
        <h3 style="margin:14px 0 8px;color:#fff">描述</h3>
        <div style="color:var(--c-text-soft);font-size:13px;line-height:1.6">{{ issueDetail.description || '—' }}</div>

        <h3 style="margin:14px 0 8px;color:#fff">现场照片</h3>
        <div v-if="issueDetail.photos && issueDetail.photos.length" style="display:flex;gap:8px;flex-wrap:wrap">
          <el-image v-for="(img,i) in issueDetail.photos" :key="i" :src="img" :preview-src-list="issueDetail.photos" style="width:90px;height:90px;border-radius:8px;border:1px solid var(--c-border)" fit="cover" />
        </div>
        <span v-else style="color:var(--c-text-soft);font-size:13px">暂无图片</span>

        <h3 style="margin:14px 0 8px;color:#fff">整改后照片</h3>
        <div v-if="issueDetail.rectificationPhotos && issueDetail.rectificationPhotos.length" style="display:flex;gap:8px;flex-wrap:wrap">
          <el-image v-for="(img,i) in issueDetail.rectificationPhotos" :key="i" :src="img" :preview-src-list="issueDetail.rectificationPhotos" style="width:90px;height:90px;border-radius:8px;border:1px solid var(--c-border)" fit="cover" />
        </div>
        <span v-else style="color:var(--c-text-soft);font-size:13px">暂无整改图片</span>
      </div>
      <template #footer>
        <el-button @click="issueVisible=false"><ArrowLeft style="width:14px;height:14px;margin-right:4px" />返 回</el-button>
        <el-button type="primary" @click="goToHazards(issueDetail)">前往隐患页处理</el-button>
      </template>
    </el-dialog>
  </div>`,
  setup() {
    const { ref, reactive, computed, onMounted, onBeforeUnmount, nextTick, watch } = Vue;
    const { ElMessage } = ElementPlus;
    const { View, ArrowLeft } = ElementPlusIconsVue;

    const s = reactive({
      counts: { total: 0, pending: 0, processing: 0, reviewing: 0, closed: 0, overdue: 0 },
      byDepartment: [], byDepartmentDetail: [], bySeverity: {},
      byCategory: [], repeatLocations: [], trend: [],
      comparison: {}, alerts: [],
      // 两类榜单（v3.7.54 同步）：selfRanking=车间自查排行榜；co*=公司级检查排名
      selfRanking: [], selfOptDepts: [], selfOptCats: [],
      coInspectors: [], coDepts: [], coIssues: [], coOptDepts: [], coOptCats: [], coIssuesCount: 0
    });
    const messages = ref([]);
    // 业务范围：先按当前科室取可见业务（科室隔离：SAFE=AQ，SAVING/ENV=JN），
    // 再与账号 businessTypes 取交集。右上角切换科室会整页 reload，
    // 每次挂载都按新科室重算，默认取第一个可见业务 —— 修复「切换科室后仪表盘仍显示原业务」
    // 业务范围：随「当前科室」与「登录用户的业务权限」响应式变化。
    // 此前是 setup 时一次性初始化的普通 ref，导致管理员在后台调整某账号业务权限后，
    // 必须重新登录才能看到新业务。改为 computed，并监听 store.user 变化自动重算。
    // 兜底分支（账号未被显式赋权且 UNAUTH_MODE=strict）时用「字典里全部启用业务」，
    // 走动态 businessOptions()，管理员新增的业务会立刻出现。
    const bizList = computed(() => {
      const bs = businessesForDept(currentDept(), store.user);
      return bs.length ? bs : businessOptions().map(o => ({ code: o.value, name: o.label }));
    });
    const filterBiz = ref(bizList.value[0] ? bizList.value[0].code : 'SAFE');
    // 账号业务权限或科室变化时，业务范围随之变化：保证当前选中项仍在范围内，并重算统计
    watch([bizList, () => store.user], () => {
      const codes = bizList.value.map(b => b.code);
      if (!codes.includes(filterBiz.value)) filterBiz.value = codes[0] || 'SAFE';
      applyBiz();
    });
    let allHazards = [];
    function bizFiltered() { return allHazards.filter(h => businessOf(h) === filterBiz.value); }

    // 统计周期：根据所选范围计算 [起始, 结束] 时间戳。
    // 「全部」返回 null，表示不做时间过滤（与旧版行为一致）。
    // 自然周期口径，对齐手机端 stats_screen._currentPeriodBounds()（v3.7.39+）：
    // 本周=本周一 00:00 起、本月=本月 1 日 00:00 起、本季度=季度首月 1 日、本年=1 月 1 日。
    // 手机端 end 为排他边界（>=start && <end）；此处沿用闭区间过滤（t<=hi），
    // 故 hi 取「排他 end - 1ms」，两端口径过滤结果一致。
    const timeRange = ref('all');
    const customRange = ref([]);
    const timeLabel = ref('');
    let currentRange = null;
    function computeRange() {
      const now = new Date();
      if (timeRange.value === 'all') { currentRange = null; timeLabel.value = ''; return; }
      const startOfDay = () => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d; };
      // 由排他结束边界换算闭区间上界
      const closedEnd = (exclusiveEnd) => new Date(exclusiveEnd.getTime() - 1);
      if (timeRange.value === 'week') {
        const s = startOfDay();
        const dow = s.getDay(); // 0=周日
        s.setDate(s.getDate() - (dow === 0 ? 6 : dow - 1)); // 本周一 00:00
        const e = new Date(s); e.setDate(e.getDate() + 7);   // 下周一（排他）
        currentRange = [s, closedEnd(e)];
        timeLabel.value = '本周（周一至今）';
        return;
      }
      if (timeRange.value === 'month') {
        const s = new Date(now.getFullYear(), now.getMonth(), 1);
        const e = new Date(now.getFullYear(), now.getMonth() + 1, 1); // 下月 1 日（排他）
        currentRange = [s, closedEnd(e)];
        timeLabel.value = '本月（' + (now.getMonth() + 1) + ' 月 1 日至今）';
        return;
      }
      if (timeRange.value === 'quarter') {
        const qIdx = Math.floor(now.getMonth() / 3); // 0-based：第 1~4 季度 → 0~3
        const s = new Date(now.getFullYear(), qIdx * 3, 1);
        const e = new Date(now.getFullYear(), qIdx * 3 + 3, 1); // 下季度首日（排他）
        currentRange = [s, closedEnd(e)];
        timeLabel.value = '本季度（第 ' + (qIdx + 1) + ' 季度）';
        return;
      }
      if (timeRange.value === 'year') {
        const s = new Date(now.getFullYear(), 0, 1);
        const e = new Date(now.getFullYear() + 1, 0, 1); // 明年 1 月 1 日（排他）
        currentRange = [s, closedEnd(e)];
        timeLabel.value = '本年（' + now.getFullYear() + ' 年）';
        return;
      }
      if (timeRange.value === 'custom') {
        if (customRange.value && customRange.value.length === 2) {
          const s = new Date(customRange.value[0]); s.setHours(0, 0, 0, 0);
          const e = new Date(customRange.value[1]); e.setHours(23, 59, 59, 999);
          currentRange = [s, e]; timeLabel.value = customRange.value[0] + ' ~ ' + customRange.value[1]; return;
        }
        currentRange = null; timeLabel.value = ''; return;
      }
      currentRange = null; timeLabel.value = '';
    }
    function timeFiltered(list) {
      if (!currentRange) return list;
      const lo = currentRange[0].getTime(), hi = currentRange[1].getTime();
      return list.filter(h => { const t = new Date(h.createdAt || 0).getTime(); return t >= lo && t <= hi; });
    }

    // ---------- 两类榜单（v3.7.54~56 同步：车间自查排行榜 + 公司级检查排名） ----------
    // 来源判定与聚合逻辑在 issue_source.js（对齐手机端 issue_source_service.dart）：
    //   source 字段 > reporterId > 姓名兜底 > 保守自查；两类子集互斥、不重复归类。
    // 榜单周期与顶部「统计周期」联动（对齐手机端 v3.7.55 initialPeriod）；
    // 趋势用相同车间/类型条件下上一期的数据（手机端 _bounds(previous) 口径）。
    let allUsers = [];
    let deptStandards = [];
    const selfRankDept = ref('');
    const selfRankCat = ref('');
    const coRankDept = ref('');
    const coRankCat = ref('');
    const coTab = ref('inspector');
    function deptNameOf(h) {
      const raw = String((h && h.department) || '').trim();
      return raw ? normalizeDepartmentName(raw, deptStandards) : '未分配';
    }
    function catNameOf(h) {
      return CATEGORY_MAP[h.category] || h.category || '其他';
    }
    function computeRankings() {
      const ctx = buildSourceContext(allUsers);
      const split = splitBySource(bizFiltered(), ctx);
      const now = new Date();
      const cur = periodBounds(timeRange.value, now, customRange.value, false);
      const prev = periodBounds(timeRange.value, now, customRange.value, true);
      // 车间/类型筛选在期间分组之前套用；上期同条件（对齐手机端 filtered() 口径）
      const fSelf = split.selfChecks.filter(h =>
        (!selfRankDept.value || deptNameOf(h) === selfRankDept.value) &&
        (!selfRankCat.value || catNameOf(h) === selfRankCat.value));
      const fCo = split.companyInspections.filter(h =>
        (!coRankDept.value || deptNameOf(h) === coRankDept.value) &&
        (!coRankCat.value || catNameOf(h) === coRankCat.value));
      const curSelf = inPeriod(fSelf, cur);
      const prevSelf = inPeriod(fSelf, prev);
      const curCo = inPeriod(fCo, cur);
      const prevCo = inPeriod(fCo, prev);
      // 选项基于全期子集（归一化后去重），与手机端候选项口径一致
      s.selfOptDepts = [...new Set(split.selfChecks.map(deptNameOf))].sort();
      s.selfOptCats = [...new Set(split.selfChecks.map(catNameOf))].sort();
      s.coOptDepts = [...new Set(split.companyInspections.map(deptNameOf))].sort();
      s.coOptCats = [...new Set(split.companyInspections.map(catNameOf))].sort();
      s.selfRanking = rankByDepartment(curSelf, prevSelf, deptStandards, deptNameOf);
      s.coInspectors = rankByReporter(curCo, prevCo);
      s.coDepts = rankByDepartment(curCo, prevCo, deptStandards, deptNameOf);
      s.coIssues = curCo.slice().sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      s.coIssuesCount = curCo.length;
    }
    // 排名行点击 → 复用车间详情弹窗列出该组问题（对齐手机端 v3.7.56 底部抽屉交互）
    function openRankDetail(title, issues) {
      const counts = { pending: 0, processing: 0, reviewing: 0, closed: 0 };
      (issues || []).forEach(i => { if (counts[i.status] !== undefined) counts[i.status]++; });
      deptData.value = { name: title, total: (issues || []).length, rankIssues: issues || [], ...counts };
      deptTitle.value = title;
      deptStatus.value = '';
      deptVisible.value = true;
      loadDeptIssues();
    }
    function openSelfDept(row) { openRankDetail('车间：' + row.name + '（自查）', row.issues); }
    function openInspector(row) { openRankDetail('检查人：' + row.name, row.issues); }
    function openCoDept(row) { openRankDetail('车间：' + row.name, row.issues); }
    // 业务 + 时间双重过滤后重算统计。
    // 周/月对比卡片与 30 天趋势图始终基于「全业务全时间」口径（其本身已是固定窗口），
    // 仅卡片计数、部门/等级/类型/重复问题等主指标随所选周期缩放，避免对比/趋势失真。
    function applyBiz() {
      computeRange();
      const base = bizFiltered();
      const full = computeStats(base);
      const ranged = computeStats(timeFiltered(base));
      Object.assign(s, ranged, { comparison: full.comparison, trend: full.trend });
      computeRankings();
      scheduleRender();
    }
    function applyTime() { applyBiz(); }
    const chartEl = ref(null);
    const pieEl = ref(null);
    const trendEl = ref(null);
    const severityEl = ref(null);
    const barEl = ref(null);
    const categoryEl = ref(null);
    let chart = null, pie = null, trend = null, severity = null, bar = null, category = null;
    const nowText = ref('');
    // 自动更新
    const checking = ref(false);
    async function manualCheck() {
      if (checking.value) return;
      checking.value = true;
      try {
        const r = await fetchLatest();
        if (r.error) { ElMessage.warning('检查更新失败：' + r.error); return; }
        if (r.hasUpdate) { await promptAndUpdate(r); }
        else { ElMessage.success('已是最新版本 v' + r.current); }
      } catch (e) {
        ElMessage.error('检查更新出错：' + (e && e.message));
      } finally {
        checking.value = false;
      }
    }
    // 数据实际取回的时刻（与 nowText 区分：本地缓存会先渲染旧数据，
    // 再后台刷新，因此把更新时间显式告知用户，避免误以为是实时数据）
    const dataUpdatedAt = ref('');

    // 弹窗
    const deptVisible = ref(false);
    const deptData = ref(null);
    const deptTitle = ref('');
    const deptIssues = ref([]);
    const deptStatus = ref('');
    const deptLoading = ref(false);
    const issueVisible = ref(false);
    const issueDetail = ref(null);
    // 公告栏
    const announcements = ref([]);
    const annExpanded = ref(false); // 默认收起，点击标题展开
    const annRead = ref({});
    const annVisible = ref(false);
    const annDetail = ref(null);
    const annHtml = ref('');

    // 返回按钮处理：弹窗打开时优先关闭弹窗
    function closeTopDialog() {
      if (annVisible.value) { annVisible.value = false; return true; }
      if (issueVisible.value) { issueVisible.value = false; return true; }
      if (deptVisible.value) { deptVisible.value = false; return true; }
      return false;
    }
    watch([issueVisible, deptVisible, annVisible], (vals) => {
      store.backHandler = vals.some(v => v) ? closeTopDialog : null;
    });

    async function load(forceSync = false) {
      try {
        nowText.value = new Date().toLocaleString('zh-CN', { hour12: false });
        // 仅在「本会话首次进入首页」时强制与云端同步消息/公告已读状态，
        // 保证手机端已读后回到电脑端立即跟随；之后再回首页不再阻塞重拉，
        // 依赖缓存 + SWR 后台刷新（完成后 onUpdate 自动重算，见下方订阅）。
        if (forceSync) {
          api.refreshCache('message');
          api.refreshCache('announcement');
        }
        const user = store.user;
        // 五路数据并行请求：首屏/刷新耗时从 5× 网络往返降为 1×。
        // 全量隐患一次取回，按当前业务过滤后再聚合（管理员与普通用户同路径）。
        // users + departments 供两类榜单使用（来源判定索引 + 部门名归一化标准）。
        // 统计口径与手机端统计页对齐：只按业务过滤，不做「上报人/整改人」角色过滤
        // （业务→科室映射已保证数据隔离：SAFE=AQ，SAVING/ENV=JN）。
        const [hr, m, annR, ur, dr] = await Promise.all([
          api.hazards({ page: 1, size: 0 }),
          // v1.0.47：messages 必须兜底——它一失败整个 Promise.all 全 Reject，
          // 五路数据全部丢弃 → 首页全空（message 曾超网关 6MB 上限引发过全界面无数据）
          api.messages({}).catch(e => { console.warn('[dashboard] messages 加载失败:', e && e.message); return null; }),
          api.announcements({ includeExpired: true }),
          api.users({ page: 1, size: 0 }).catch(e => { console.warn('[dashboard] users 加载失败:', e && e.message); return null; }),
          api.departments().catch(e => { console.warn('[dashboard] departments 加载失败:', e && e.message); return null; })
        ]);
        // 科室硬隔离：云函数返回全量，必须按「用户授权科室范围」（users.deptCodes，
        // 见 dept.js inDeptScope）收口。不用 currentDept 徽章判定 —— 否则徽章在 JN
        // 时安全业务 tab 恒为空（v1.0.24 回归）；单科室用户依旧看不到跨科室数据。
        allHazards = (hr.list || []).filter((h) => inDeptScope(h, user));
        // 榜单支撑数据：用户全量（来源判定）+ 部门标准名（脏名/简称归一化）
        allUsers = (ur && ur.list) || [];
        deptStandards = ((dr || []).map(d => d && d.name)).filter(Boolean);
        applyBiz();
        store.unread = s.unreadMessages || 0;
        const visible = filterMessagesByUser(user, (m && m.list) || []);
        messages.value = visible.slice(0, 6);
        // 未读：管理员沿用 api.stats 的口径（全部消息未读数）；普通用户按可见消息
        if (isAdmin(user)) store.unread = ((m && m.list) || []).filter(x => x.isRead === false).length;
        else store.unread = visible.filter(x => x.isRead !== true).length;
        await loadAnnouncements(user, annR);
        // 取缓存中数据的真实取数时刻，而不是本次渲染时刻：
        // 冷启动会先渲染磁盘上的旧数据，若显示渲染时刻会把陈旧数据说成"刚更新"
        const ts = cachedAt('col:');
        dataUpdatedAt.value = ts
          ? new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
          : '';
        await nextTick();
        scheduleRender();
      } catch (e) {
        console.error('[dashboard] load failed:', e);
        ElMessage.error('仪表盘数据加载失败：' + e.message);
      }
    }

    function loadDeptIssues() {
      if (!deptData.value) return;
      // 榜单行打开（rankIssues）：用聚合时固化的分组清单（已含来源/周期/车间/类型筛选口径）；
      // 旧路径（顶部数据卡片占比跳入等）：按车间实时过滤（业务→科室已保证隔离）
      let all = deptData.value.rankIssues
        ? deptData.value.rankIssues.slice()
        : bizFiltered().filter(h => (h.department || '') === deptData.value.name);
      if (deptStatus.value) all = all.filter(h => h.status === deptStatus.value);
      deptIssues.value = all;
    }

    // 首页公告：只取前 5 条作预览。
    // 权限过滤必须放在前端——云端 query 不过滤公告，普通用户能看到草稿。
    async function loadAnnouncements(user, r) {
      try {
        if (!r) r = await api.announcements({ includeExpired: true });
        const visible = visibleAnnouncements(user, r.list || [], Date.now())
          .filter(a => matchTargetDept(a, currentDept()));
        announcements.value = visible.slice(0, 5);
        const ids = announcements.value.map(a => a._id);
        annRead.value = ids.length ? await api.announcementStats(ids, user) : {};
      } catch (e) {
        // 公告集合可能尚未在云端创建，此时不应拖垮整个仪表盘
        console.warn('[dashboard] 公告加载失败:', e && e.message);
        announcements.value = [];
        annRead.value = {};
      }
    }

    async function openAnnouncement(a) {
      annDetail.value = a;
      annHtml.value = await resolveHtmlImages(sanitizeHtml(a.content));
      annVisible.value = true;
      try {
        const added = await api.markAnnouncementRead(a._id, store.user);
        if (added) {
          const prev = annRead.value[a._id] || { views: 0, read: false };
          annRead.value[a._id] = { views: prev.views + 1, read: true };
        }
      } catch (e) {
        console.warn('[dashboard] 标记已读失败:', e && e.message);
      }
    }

    function openDept(row) {
      deptData.value = row;
      deptTitle.value = '车间/部门：' + row.name;
      deptStatus.value = '';
      deptVisible.value = true;
      loadDeptIssues();
    }

    async function openIssueDetail(row) {
      try {
        const h = await api.getHazard(row._id);
        const issue = h || row;
        await resolveIssuePhotos(issue);
        issueDetail.value = issue;
        issueVisible.value = true;
      } catch (e) {
        ElMessage.error('加载详情失败：' + e.message);
      }
    }

    // 仪表盘「详情」：跳转到催办页并自动打开对应详情，避免只弹 toast 看不到完整内容
    function openMsg(row) {
      store.pendingMessageId = row._id;
      navigate('/messages');
    }

    function goToHazards(keyOrIssue) {
      let filter;
      if (typeof keyOrIssue === 'string') {
        if (keyOrIssue === 'overdue') filter = { overdue: true };
        else if (keyOrIssue) filter = { status: keyOrIssue };
        else filter = {};
      } else if (keyOrIssue && typeof keyOrIssue === 'object') {
        issueVisible.value = false;
        deptVisible.value = false;
        const issue = keyOrIssue;
        filter = {
          status: issue.status || '',
          department: issue.department || '',
          keyword: issue.title || ''
        };
      } else {
        filter = {};
      }
      store.pendingHazardFilter = filter;
      navigate('/hazards');
    }

    // 防抖渲染：连续多次刷新（业务切换 / 后台 SWR 合并）只重绘一次；
    // 同时把 5 个 ECharts 的初始化延后到下一帧之后，避免阻塞首屏渲染。
    let renderTimer = null;
    function scheduleRender() {
      if (renderTimer) return;
      renderTimer = setTimeout(() => {
        renderTimer = null;
        render();
      }, 120);
    }

    function render() {
      if (trendEl.value && !trend) trend = echarts.init(trendEl.value, 'dark', { renderer: 'canvas' });
      if (severityEl.value && !severity) severity = echarts.init(severityEl.value, 'dark', { renderer: 'canvas' });
      if (barEl.value && !bar) bar = echarts.init(barEl.value, 'dark', { renderer: 'canvas' });
      if (pieEl.value && !pie) pie = echarts.init(pieEl.value, 'dark', { renderer: 'canvas' });
      if (categoryEl.value && !category) category = echarts.init(categoryEl.value, 'dark', { renderer: 'canvas' });

      const commonAxis = {
        axisLabel: { color: '#e5e7eb' },
        axisLine: { lineStyle: { color: 'var(--c-border)' } },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,.12)' } }
      };

      // 趋势（30 天）
      if (trend) trend.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', backgroundColor: 'rgba(11,18,32,.95)', borderColor: 'var(--c-border)', textStyle: { color: '#fff' } },
        legend: { textStyle: { color: '#e5e7eb' }, top: 0 },
        grid: { left: 40, right: 20, top: 36, bottom: 40 },
        xAxis: { type: 'category', data: s.trend.map(x => x.date.slice(5)), axisLabel: { color: '#e5e7eb', interval: 3 }, axisLine: { lineStyle: { color: 'var(--c-border)' } } },
        yAxis: { type: 'value', minInterval: 1, ...commonAxis },
        series: [
          { name: '新增', type: 'line', smooth: true, data: s.trend.map(x => x.created), itemStyle: { color: '#00e5a0' }, lineStyle: { width: 3, shadowColor: 'rgba(0,229,160,.5)', shadowBlur: 12 }, areaStyle: { color: new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:'rgba(0,229,160,.35)'},{offset:1,color:'rgba(0,229,160,.02)'}]) } },
          { name: '闭环', type: 'line', smooth: true, data: s.trend.map(x => x.closed), itemStyle: { color: '#38bdf8' }, lineStyle: { width: 2, type: 'dashed' } }
        ]
      }, false);

      // 等级分布
      if (severity) severity.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'item', backgroundColor: 'rgba(11,18,32,.95)', borderColor: 'var(--c-border)', textStyle: { color: '#fff' } },
        legend: { bottom: 0, textStyle: { color: '#e5e7eb' } },
        series: [{
          type: 'pie', radius: ['0%', '60%'], center: ['50%', '45%'],
          itemStyle: { borderRadius: 6, borderColor: 'var(--c-bg)', borderWidth: 2 },
          label: { color: '#fff' },
          data: [
            { name: SEVERITY_MAP.general, value: s.bySeverity.general || 0, itemStyle: { color: '#34d399' } },
            { name: SEVERITY_MAP.serious, value: s.bySeverity.serious || 0, itemStyle: { color: '#f59e0b' } },
            { name: SEVERITY_MAP.critical, value: s.bySeverity.critical || 0, itemStyle: { color: '#f87171' } }
          ]
        }]
      }, false);

      // 部门柱状
      if (bar) bar.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', backgroundColor: 'rgba(11,18,32,.95)', borderColor: 'var(--c-border)', textStyle: { color: '#fff' } },
        grid: { left: 50, right: 20, top: 20, bottom: 50 },
        xAxis: { type: 'category', data: s.byDepartment.map(d => d.name), axisLabel: { interval: 0, rotate: 30, color: '#e5e7eb', fontSize: 11, hideOverlap: true }, axisLine: { lineStyle: { color: 'var(--c-border)' } } },
        yAxis: { type: 'value', minInterval: 1, ...commonAxis },
        series: [{ type: 'bar', data: s.byDepartment.map(d => d.value), itemStyle: { color: new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:'#f59e0b'},{offset:1,color:'#b45309'}]), borderRadius: [4,4,0,0] }, label: { show: true, position: 'top', color: '#fff' } }]
      }, false);

      // 状态分布
      if (pie) pie.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'item', backgroundColor: 'rgba(11,18,32,.95)', borderColor: 'var(--c-border)', textStyle: { color: '#fff' } },
        legend: { bottom: 0, textStyle: { color: '#e5e7eb' } },
        series: [{
          type: 'pie', radius: ['42%', '66%'], center: ['50%', '45%'],
          itemStyle: { borderRadius: 6, borderColor: 'var(--c-bg)', borderWidth: 2 },
          label: { color: '#fff' },
          data: [
            { name: STATUS_MAP.pending, value: s.counts.pending, itemStyle: { color: '#f59e0b' } },
            { name: STATUS_MAP.processing, value: s.counts.processing, itemStyle: { color: '#38bdf8' } },
            { name: STATUS_MAP.reviewing, value: s.counts.reviewing, itemStyle: { color: '#a78bfa' } },
            { name: STATUS_MAP.closed, value: s.counts.closed, itemStyle: { color: '#34d399' } }
          ]
        }]
      }, false);

      // 问题类型（外部引导标签 + 底部图例，保持原版样式）
      if (category) category.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'item', backgroundColor: 'rgba(11,18,32,.95)', borderColor: 'var(--c-border)', textStyle: { color: '#fff' }, formatter: '{b}：{c} 项（{d}%）' },
        legend: { bottom: 0, icon: 'roundRect', itemWidth: 14, itemHeight: 10, textStyle: { color: '#e5e7eb' } },
        series: [{
          type: 'pie', radius: ['40%', '68%'], center: ['50%', '44%'],
          itemStyle: { borderRadius: 6, borderColor: 'var(--c-bg)', borderWidth: 2 },
          label: { color: '#fff', formatter: '{b}' },
          labelLine: { lineStyle: { color: '#9ca3af' } },
          data: (s.byCategory || []).map((c, i) => ({ name: c.name, value: c.value, itemStyle: { color: DEPT_COLORS[i % DEPT_COLORS.length] } }))
        }]
      }, false);

      // chartEl 与 pieEl 是旧 dashboard 用的，这里已并到 trend/pie，置空保留引用避免影响
      chartEl.value = null; pieEl.value = null;
    }

    function onResize() {
      trend && trend.resize(); severity && severity.resize(); bar && bar.resize();
      pie && pie.resize(); category && category.resize();
    }
    window.addEventListener('resize', onResize);

    // 缓存后台刷新完成后自动刷新界面（SWR 的第二步）。
    // 多个集合会先后刷新完成，这里做防抖合并成一次渲染，避免图表反复重绘。
    // 不会产生死循环：刷新成功后数据变为"新鲜"，下次 load 不会再触发后台刷新；
    // 后台刷新失败时不会通知（保留旧值），因此也不会循环。
    let reloadTimer = null;
    const offUpdate = onUpdate(() => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { load(false); }, 300);
    });

    // 卡片高度会随右侧「重复问题分析」列表长度变化（grid 拉伸），
    // 用 ResizeObserver 监听图表容器尺寸，变化时让 ECharts 重排，避免图偏上或溢出
    let catRO = null;
    onMounted(() => {
      load(!dashboardForceSynced); // v1.0.49：本会话仅首次强制同步，之后走缓存+SWR
      dashboardForceSynced = true;
      silentStartupCheck();
      if (window.ResizeObserver && categoryEl.value) {
        catRO = new ResizeObserver(() => { category && category.resize(); });
        catRO.observe(categoryEl.value);
      }
    });
    onBeforeUnmount(() => {
      if (catRO) { catRO.disconnect(); catRO = null; }
      window.removeEventListener('resize', onResize);
      offUpdate();
      clearTimeout(reloadTimer);
      trend && trend.dispose(); severity && severity.dispose(); bar && bar.dispose();
      pie && pie.dispose(); category && category.dispose();
      if (chart) chart.dispose(); if (pie) pie.dispose();
    });
    return {
      s, cards: CARD_CFG, messages,
      // 业务切换
      bizList, filterBiz, applyBiz, businessLabelOf,
      // 统计周期
      timeRange, customRange, timeLabel, applyTime,
      // 两类榜单（车间自查排行榜 + 公司级检查排名）
      selfRankDept, selfRankCat, coRankDept, coRankCat, coTab,
      computeRankings, deptNameOf, openSelfDept, openInspector, openCoDept,
      // 公告栏
      announcements, annExpanded, annRead, annVisible, annDetail, annHtml, openAnnouncement, ANN_CATEGORY_MAP,
      trendEl, severityEl, barEl, pieEl, categoryEl,
      // 弹窗状态
      deptVisible, deptData, deptTitle, deptIssues, deptStatus, deptLoading,
      issueVisible, issueDetail,
      // 工具
      DEPT_COLORS, STATUS_COLORS, STATUS_MAP, SEVERITY_MAP,
      navigate, goToHazards, loadDeptIssues, openDept, openIssueDetail, openMsg,
      titleOf, isRead, fmtArrow, statusClass, severityClass, fmtDate,
      View, ArrowLeft, nowText, dataUpdatedAt, checking, manualCheck
    };
  }
};