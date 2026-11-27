// 问题来源判定 + 两类榜单聚合 单元测试（对齐手机端 issue_source_service.dart v3.7.54/55）
import assert from 'node:assert';
import {
  SOURCE, buildSourceContext, sourceOf, splitBySource,
  normalizeDepartmentName, periodBounds, inPeriod, trendPct,
  rankByDepartment, rankByReporter
} from '../app/js/issue_source.js';

let passed = 0, failed = 0;
function ok(name, cond) {
  if (cond) { passed++; console.log('  OK  ' + name); }
  else { failed++; console.error('  FAIL ' + name); }
}

// ---------- 测试用户（模拟线上：admin + 安环部 + 车间人员 + 同名） ----------
const users = [
  { _id: 'u-admin', name: '管理员', role: 'admin', department: '' },
  { _id: 'u-an1', name: '宋永晓', role: 'inspector', department: '安环部' },
  { _id: 'u-an2', name: '贺跃磊', role: 'inspector', department: '安全环保部' },
  { _id: 'u-c1', name: '张三', role: 'rectifier', department: '热电车间' },
  { _id: 'u-c2', name: '李四', role: 'inspector', department: '板带车间' },
  { _id: 'u-dup', name: '宋永晓', role: 'rectifier', department: '热电车间' } // 同名：一位安环一位车间
];
const ctx = buildSourceContext(users);

console.log('— 来源判定上下文 —');
ok('admin 视为安环（isSafetyEnvStaff 口径）', sourceOf({ reporterId: 'u-admin' }, ctx) === SOURCE.COMPANY);
ok('部门含「安环」→ 公司级', sourceOf({ reporterId: 'u-an1' }, ctx) === SOURCE.COMPANY);
ok('部门含「安全环保」→ 公司级', sourceOf({ reporterId: 'u-an2' }, ctx) === SOURCE.COMPANY);
ok('车间人员 → 自查', sourceOf({ reporterId: 'u-c1' }, ctx) === SOURCE.SELF);
ok('同名用户有一位安环 → 姓名兜底按安环（不漏判）', sourceOf({ reporterId: '', reporterName: '宋永晓' }, ctx) === SOURCE.COMPANY);
ok('未知姓名 → 保守自查', sourceOf({ reporterId: '', reporterName: '路人甲' }, ctx) === SOURCE.SELF);

console.log('— 判定优先级：source > reporterId > 姓名 > 自查 —');
ok('① source=company_inspection 覆盖车间 reporterId', sourceOf({ source: 'company_inspection', reporterId: 'u-c1' }, ctx) === SOURCE.COMPANY);
ok('① source=self_check 覆盖安环 reporterId', sourceOf({ source: 'self_check', reporterId: 'u-an1' }, ctx) === SOURCE.SELF);
ok('② reporterId 优先于姓名', sourceOf({ reporterId: 'u-c1', reporterName: '宋永晓' }, ctx) === SOURCE.SELF);
ok('③ 无 reporterId 时姓名兜底', sourceOf({ reporterId: '', reporterName: '贺跃磊' }, ctx) === SOURCE.COMPANY);
ok('④ 全缺 → 保守自查', sourceOf({}, ctx) === SOURCE.SELF);
ok('空上下文（用户未加载）→ 有 source 按 source，否则自查', sourceOf({ source: 'company_inspection' }, buildSourceContext([])) === SOURCE.COMPANY
  && sourceOf({ reporterId: 'x' }, buildSourceContext([])) === SOURCE.SELF);

console.log('— 互斥切分 —');
const issues = [
  { id: '1', source: 'company_inspection', status: 'closed', createdAt: '2026-11-01T01:00:00Z', reporterName: '宋永晓', department: '热电车间' },
  { id: '2', reporterId: 'u-an1', status: 'pending', createdAt: '2026-11-02T01:00:00Z', reporterName: '宋永晓', department: '板带车间' },
  { id: '3', reporterId: 'u-c1', status: 'closed', createdAt: '2026-11-03T01:00:00Z', reporterName: '张三', department: '热电车间' },
  { id: '4', status: 'processing', createdAt: '2026-11-04T01:00:00Z', reporterName: '路人甲', department: '板带' }
];
const split = splitBySource(issues, ctx);
ok('公司级 2 条（1 固化 + 2 判定）', split.companyInspections.length === 2);
ok('自查 2 条（3 + 4 保守）', split.selfChecks.length === 2);
ok('两类并集=全集（互斥不重复）', split.companyInspections.length + split.selfChecks.length === issues.length);

console.log('— 部门名归一化（对齐 workshop_ranking_screen.dart v3.7.41） —');
const standards = ['热电车间', '公辅车间', '板带车间'];
ok('精确匹配保留', normalizeDepartmentName('热电车间', standards) === '热电车间');
ok('简称前缀归并「板带」→「板带车间」', normalizeDepartmentName('板带', standards) === '板带车间');
ok('长名归并「板带车间甲班」→「板带车间」', normalizeDepartmentName('板带车间甲班', standards) === '板带车间');
ok('无匹配保留原名', normalizeDepartmentName('6', standards) === '6');
ok('空值返回空', normalizeDepartmentName('', standards) === '');

console.log('— 周期边界（排他 end，对齐手机端 _bounds） —');
const now = new Date(2026, 10, 16, 10, 30); // 2026-11-16 周一 10:30
const week = periodBounds('week', now);
ok('本周起点=周一 00:00', new Date(week.start).getDate() === 16 && new Date(week.start).getHours() === 0);
ok('本周终点=下周一（排他）', new Date(week.end).getDate() === 23);
const weekPrev = periodBounds('week', now, null, true);
ok('上期=上周一同长', new Date(weekPrev.start).getDate() === 9 && weekPrev.end === week.start);
const month = periodBounds('month', now);
ok('本月起点=1 日', new Date(month.start).getDate() === 1 && new Date(month.start).getMonth() === 10);
const quarter = periodBounds('quarter', now);
ok('本季度起点=10 月（Q4）', new Date(quarter.start).getMonth() === 9);
const year = periodBounds('year', now);
ok('本年起点=1 月 1 日', new Date(year.start).getMonth() === 0 && new Date(year.start).getDate() === 1);
ok('全部 → null（不设边界）', periodBounds('all', now) === null);
ok('全部上期 → null（环比恒空）', periodBounds('all', now, null, true) === null);
const custom = periodBounds('custom', now, ['2026-11-01', '2026-11-15']);
ok('自定义区间含起止日', new Date(custom.start).getDate() === 1 && new Date(custom.end).getTime() === new Date(2026, 10, 15, 23, 59, 59, 1000).getTime());
const customPrev = periodBounds('custom', now, ['2026-11-01', '2026-11-15'], true);
ok('自定义上期等长前移', customPrev.end === custom.start && (custom.end - custom.start) === (custom.start - customPrev.start));
ok('自定义缺省 → null', periodBounds('custom', now, null) === null);

console.log('— inPeriod / trendPct —');
ok('inPeriod 边界含 start 不含 end', inPeriod(
  [{ createdAt: new Date(week.start).toISOString() }, { createdAt: new Date(week.end - 1).toISOString() }, { createdAt: new Date(week.end).toISOString() }],
  week).length === 2);
ok('trendPct 增/减/无对比', trendPct(13, 10) === 30 && trendPct(8, 10) === -20 && trendPct(5, 0) === null && trendPct(5, null) === null);

console.log('— 车间维度聚合（自查榜） —');
const curIssues = [
  { status: 'closed', department: '热电', reporterName: '张三', createdAt: '2026-11-02T00:00:00Z' },
  { status: 'pending', department: '热电车间', reporterName: '张三', createdAt: '2026-11-03T00:00:00Z' },
  { status: 'processing', department: '板带车间', reporterName: '李四', createdAt: '2026-11-04T00:00:00Z' },
  { status: 'pending', department: '', reporterName: '李四', createdAt: '2026-11-05T00:00:00Z' }
];
const prevIssues = [
  { status: 'closed', department: '热电车间', createdAt: '2026-10-02T00:00:00Z' },
  { status: 'pending', department: '热电车间', createdAt: '2026-10-03T00:00:00Z' }
];
const deptRows = rankByDepartment(curIssues, prevIssues, standards);
ok('脏名「热电」归并到「热电车间」计数=2', deptRows.find(r => r.name === '热电车间')?.count === 2);
ok('空部门归「未分配」', deptRows.find(r => r.name === '未分配')?.count === 1);
ok('按数量降序', deptRows[0].name === '热电车间');
const hotRow = deptRows.find(r => r.name === '热电车间');
ok('已完成=1 / 未整改=1（closed 口径）', hotRow.done === 1 && hotRow.undone === 1);
ok('环比 = (2-2)/2 = 0%', hotRow.trend === 0);
ok('板带车间无上期数据 → trend=null', deptRows.find(r => r.name === '板带车间').trend === null);

console.log('— 检查人维度聚合（公司级 Tab1） —');
const coCur = [
  { status: 'closed', reporterName: '宋永晓' },
  { status: 'pending', reporterName: '宋永晓' },
  { status: 'closed', reporterName: '贺跃磊' },
  { status: 'pending', reporterName: '' }
];
const coPrev = [{ reporterName: '宋永晓' }, { reporterName: '宋永晓' }, { reporterName: '贺跃磊' }];
const inspRows = rankByReporter(coCur, coPrev);
ok('空名归「未知检查人」', inspRows.find(r => r.name === '未知检查人')?.count === 1);
ok('降序+并列计数正确', inspRows[0].count === 2 && inspRows[1].count === 1);
ok('宋永晓环比 = (2-2)/2 = 0%', inspRows.find(r => r.name === '宋永晓').trend === 0);
ok('贺跃磊环比 = (1-1)/1 = 0%', inspRows.find(r => r.name === '贺跃磊').trend === 0);

console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
