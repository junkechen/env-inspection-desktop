// 问题来源判定 + 两类榜单聚合（纯函数模块，可单测）
// 对齐手机端 lib/services/issue_source_service.dart（v3.7.54 新增 / v3.7.55 加固）：
//   把全部问题互斥地切分为两类榜单口径——
//     1) 公司级检查：上报人属于安环部（部门名含「安环 / 安全环保」或 admin）；
//     2) 车间自查：其余人员上报的问题。
//
// 判定优先级（与手机端一致）：
//   ① 问题自带 source 字段（录入时固化）——最准，抗人员变动；
//   ② reporterId 关联用户表 _id（防改名/重名误伤）；
//   ③ reporterName 姓名兜底（老数据兼容，同名用户只要有一位安环按安环处理）；
//   ④ 均无法判定 → 保守归为车间自查，不擅自造数。
//
// 同时移植 workshop_ranking_screen.dart 的部门名归一化（v3.7.41）：
//   历史脏名/简称（如「板带」）归并到部门标准名（「板带车间」）；
//   无匹配保留原名，不强行归类。

import { isSafetyEnvStaff } from './permission.js';

export const SOURCE = {
  SELF: 'self_check',
  COMPANY: 'company_inspection'
};

// ---------- 来源判定上下文 ----------

// 由用户列表构造「ID→是否安环」「姓名→是否安环」两张索引。
// 安环口径与 permission.isSafetyEnvStaff（即手机端 mgmt_permission）同源：
// admin / 部门名含「安环 / 安全环保」。
export function buildSourceContext(users) {
  const byId = new Map();
  const byName = new Map();
  for (const u of (Array.isArray(users) ? users : [])) {
    const isAn = isSafetyEnvStaff(u);
    const id = String((u && (u._id || u.id)) || '').trim();
    const name = String((u && u.name) || '').trim();
    // 同名用户：只要有一位安环就按安环处理，避免漏判；精确判定优先走 ID
    if (id) byId.set(id, isAn);
    if (name) byName.set(name, (byName.get(name) || false) || isAn);
  }
  return { byId, byName };
}

// 判定单条问题的来源（优先级见文件头注释）
export function sourceOf(issue, ctx) {
  if (!issue) return SOURCE.SELF;
  const c = ctx || { byId: new Map(), byName: new Map() };
  // ① 录入时固化的来源字段
  const src = String(issue.source || '').trim();
  if (src === SOURCE.COMPANY) return SOURCE.COMPANY;
  if (src === SOURCE.SELF) return SOURCE.SELF;
  // ② 上报人 ID → 用户表
  const rid = String(issue.reporterId || '').trim();
  if (rid && c.byId.has(rid)) return c.byId.get(rid) ? SOURCE.COMPANY : SOURCE.SELF;
  // ③ 姓名兜底
  const rname = String(issue.reporterName || '').trim();
  if (rname && c.byName.has(rname)) return c.byName.get(rname) ? SOURCE.COMPANY : SOURCE.SELF;
  // ④ 保守计入车间自查
  return SOURCE.SELF;
}

// 切分互斥子集
export function splitBySource(issues, ctx) {
  const list = Array.isArray(issues) ? issues : [];
  const selfChecks = [];
  const companyInspections = [];
  for (const i of list) {
    (sourceOf(i, ctx) === SOURCE.COMPANY ? companyInspections : selfChecks).push(i);
  }
  return { selfChecks, companyInspections };
}

// ---------- 部门名归一化（对齐 workshop_ranking_screen.dart） ----------

export function normalizeDepartmentName(raw, standards) {
  const name = String(raw || '').trim();
  const set = Array.isArray(standards) ? standards : [];
  if (!name || !set.length) return name;
  if (set.includes(name)) return name; // 精确匹配（含父分组名）
  let best = null;
  let bestLen = 0;
  for (const s of set) {
    const std = String(s || '');
    if (!std) continue;
    // 互为前缀（「板带」→「板带车间」、「板带车间甲班」→「板带车间」）
    if ((std.startsWith(name) || name.startsWith(std)) && std.length > bestLen) {
      const shorter = name.length < std.length ? name : std;
      if (shorter.length >= 2) {
        best = std;
        bestLen = std.length;
      }
    }
  }
  return best || name;
}

// ---------- 周期边界（排他 end，对齐手机端 _bounds） ----------

// periodKey：all / week / month / quarter / year / custom
// customRange：['YYYY-MM-DD','YYYY-MM-DD']（仪表盘自定义区间）
// previous=true 返回上一期；「全部」与自定义的上期口径：
//   全部 → 恒空（返回 null，环比显示「—」）；自定义 → 按等长时长前移。
// 返回 { start, end }（毫秒，[start, end) 排他）或 null（不设边界）。
export function periodBounds(periodKey, now = new Date(), customRange = null, previous = false) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let cur = null;
  if (periodKey === 'week') {
    const dow = today.getDay(); // 0=周日
    const monday = new Date(today);
    monday.setDate(monday.getDate() - (dow === 0 ? 6 : dow - 1)); // 本周一 00:00
    const end = new Date(monday);
    end.setDate(end.getDate() + 7);
    cur = { start: monday.getTime(), end: end.getTime() };
  } else if (periodKey === 'month') {
    const s = new Date(now.getFullYear(), now.getMonth(), 1);
    const e = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    cur = { start: s.getTime(), end: e.getTime() };
  } else if (periodKey === 'quarter') {
    const qsm = Math.floor(now.getMonth() / 3) * 3; // 0-based 季度首月
    const s = new Date(now.getFullYear(), qsm, 1);
    const e = new Date(now.getFullYear(), qsm + 3, 1);
    cur = { start: s.getTime(), end: e.getTime() };
  } else if (periodKey === 'year') {
    const s = new Date(now.getFullYear(), 0, 1);
    const e = new Date(now.getFullYear() + 1, 0, 1);
    cur = { start: s.getTime(), end: e.getTime() };
  } else if (periodKey === 'custom') {
    if (customRange && customRange.length === 2 && customRange[0] && customRange[1]) {
      const s = new Date(customRange[0]);
      s.setHours(0, 0, 0, 0);
      const e = new Date(customRange[1]);
      e.setHours(23, 59, 59, 999);
      e.setMilliseconds(e.getMilliseconds() + 1); // 转排他
      cur = { start: s.getTime(), end: e.getTime() };
    }
  }
  // all / 自定义缺省 → 不设边界
  if (!cur) return null;
  if (!previous) return cur;
  if (periodKey === 'all') return null; // 「全部」无上期，环比恒空
  const duration = cur.end - cur.start;
  return { start: cur.start - duration, end: cur.start };
}

// 期间过滤：t ∈ [start, end)
export function inPeriod(list, bounds) {
  const arr = Array.isArray(list) ? list : [];
  if (!bounds) return arr.slice();
  return arr.filter(h => {
    const t = new Date((h && h.createdAt) || 0).getTime();
    return t >= bounds.start && t < bounds.end;
  });
}

// ---------- 环比与排名聚合 ----------

// 环比变化率（%）：上期无数据（null/0）返回 null（显示「—」）
export function trendPct(current, previous) {
  const prev = Number(previous);
  if (!prev || prev <= 0) return null;
  const cur = Number(current) || 0;
  return (cur - prev) / prev * 100;
}

const UNASSIGNED = '未分配';

// 车间维度聚合：{ name, issues, count, done, undone, trend } 按 count 降序。
// 部门名按 standards 归一化（与手机端同口径）；trend 基于同维度上期数量。
export function rankByDepartment(issues, prevIssues, standards, deptOfFn = null) {
  const deptOf = deptOfFn || ((h) => normalizeDepartmentName((h && h.department) || '', standards) || UNASSIGNED);
  const map = new Map();
  for (const i of (Array.isArray(issues) ? issues : [])) {
    const key = deptOf(i);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(i);
  }
  const prevMap = new Map();
  for (const i of (Array.isArray(prevIssues) ? prevIssues : [])) {
    const key = deptOf(i);
    prevMap.set(key, (prevMap.get(key) || 0) + 1);
  }
  const rows = [];
  for (const [name, items] of map) {
    const done = items.filter(i => i.status === 'closed').length;
    rows.push({
      name,
      issues: items,
      count: items.length,
      done,
      undone: items.length - done,
      trend: trendPct(items.length, prevMap.get(name))
    });
  }
  rows.sort((a, b) => b.count - a.count);
  return rows;
}

// 检查人维度聚合（公司级检查 Tab1）：按 reporterName 统计，空名归「未知检查人」。
// { name, issues, count, done, trend } 按 count 降序。
export function rankByReporter(issues, prevIssues) {
  const nameOf = (h) => {
    const n = String((h && h.reporterName) || '').trim();
    return n || '未知检查人';
  };
  const map = new Map();
  for (const i of (Array.isArray(issues) ? issues : [])) {
    const key = nameOf(i);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(i);
  }
  const prevMap = new Map();
  for (const i of (Array.isArray(prevIssues) ? prevIssues : [])) {
    const key = nameOf(i);
    prevMap.set(key, (prevMap.get(key) || 0) + 1);
  }
  const rows = [];
  for (const [name, items] of map) {
    const done = items.filter(i => i.status === 'closed').length;
    rows.push({
      name,
      issues: items,
      count: items.length,
      done,
      trend: trendPct(items.length, prevMap.get(name))
    });
  }
  rows.sort((a, b) => b.count - a.count);
  return rows;
}
