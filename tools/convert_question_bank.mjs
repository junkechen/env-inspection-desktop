// 题库数据转换器（一次性工具，数据更新后可重跑）：
//   dart 源 → 电脑端 app/js/question_bank_gen_data.js
//
// 输入（只读，不修改手机端工程）：
//   env_inspection_v370/lib/models/training.dart          → TrainingQuestion.bank / bankEnergy / bankEnv / bankCarbon
//   env_inspection_v370/lib/models/question_bank_gen.dart → QKp 卡 kEnergyKp / kEnvKp / kCarbonKp
// 输出：
//   app/js/question_bank_gen_data.js（纯数据字面量，中文串 JSON.stringify 转义，绝不手改）
//
// 用法：node tools/convert_question_bank.mjs  （在 env_inspection_desktop 目录下执行）
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(here, '..');
const mobileModels = path.resolve(desktopRoot, '..', 'env_inspection_v370', 'lib', 'models');

// ---------- 极简 Dart 字面量解析 ----------
function skipWs(src, p) {
  while (p < src.length && /\s/.test(src[p])) p++;
  return p;
}
// 解析单引号字符串（处理 \' \\ \n 转义）
function readString(src, p) {
  if (src[p] !== "'") throw new Error('期望字符串，实际: ' + src.slice(p, p + 40));
  p++;
  let out = '';
  while (p < src.length) {
    const c = src[p];
    if (c === '\\') {
      const n = src[p + 1];
      out += n === 'n' ? '\n' : n;
      p += 2;
      continue;
    }
    if (c === "'") return { v: out, p: p + 1 };
    out += c;
    p++;
  }
  throw new Error('未闭合字符串');
}
// 解析一个值：字符串 / 数字 / 列表（含嵌套列表）/ 命名参数标签
function readValue(src, p) {
  p = skipWs(src, p);
  const c = src[p];
  if (c === "'") { const r = readString(src, p); return { kind: 'string', v: r.v, p: r.p }; }
  if (c === '[') {
    p++;
    const items = [];
    let nested = false;
    while (true) {
      p = skipWs(src, p);
      if (src[p] === ']') return { kind: nested ? 'list2' : 'list', v: items, p: p + 1 };
      if (src[p] === ',') { p++; continue; }
      if (src[p] === '[') { const r = readValue(src, p); items.push(r.v); nested = true; p = r.p; continue; }
      const r = readString(src, p);
      items.push(r.v);
      p = r.p;
    }
  }
  if (/[0-9-]/.test(c)) {
    let j = p;
    if (src[j] === '-') j++;
    while (j < src.length && /[0-9]/.test(src[j])) j++;
    return { kind: 'number', v: parseInt(src.slice(p, j), 10), p: j };
  }
  const nm = /^([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(src.slice(p, p + 80));
  if (nm) return { kind: 'named', v: nm[1], p: p + nm[0].length };
  throw new Error('无法解析的值: ' + src.slice(p, p + 60));
}
// 解析 body 中所有 `Name(...)` 调用，返回参数数组（命名参数折叠为对象）
function parseCalls(body, name) {
  const calls = [];
  let i = 0;
  while (true) {
    const at = body.indexOf(name + '(', i);
    if (at < 0) break;
    let p = at + name.length + 1; // 指向 '(' 后
    const args = {};
    const pos = [];
    let lastNamed = null;
    while (true) {
      p = skipWs(body, p);
      if (body[p] === ')') { p++; break; }
      if (body[p] === ',') { p++; continue; }
      const r = readValue(body, p);
      p = r.p;
      if (r.kind === 'named') { lastNamed = r.v; continue; }
      if (lastNamed) { args[lastNamed] = r.v; lastNamed = null; }
      else pos.push(r.v);
    }
    calls.push({ args, pos, end: p });
    i = p;
  }
  return calls;
}
// 截取 `const List<X> NAME = [` 与其后第一个 `\n];` 之间内容
function extractArrayBody(src, varName) {
  const head = `const List<QKp> ${varName} = [`;
  const head2 = `static const List<TrainingQuestion> ${varName} = [`;
  let at = src.indexOf(head);
  if (at < 0) at = src.indexOf(head2);
  if (at < 0) throw new Error('找不到数组 ' + varName);
  const start = src.indexOf('[', at) + 1;
  // 结尾可能是顶格 `];` 或带缩进 `  ];`；嵌套列表闭合必带逗号（`],`），不会误匹配
  const endRe = /\n\s*\];/g;
  endRe.lastIndex = start;
  const m = endRe.exec(src);
  if (!m) throw new Error('找不到数组 ' + varName + ' 结尾');
  const end = m.index;
  return src.slice(start, end);
}

// ---------- 读取手机端源码 ----------
const genSrc = fs.readFileSync(path.join(mobileModels, 'question_bank_gen.dart'), 'utf8');
const trainSrc = fs.readFileSync(path.join(mobileModels, 'training.dart'), 'utf8');

const qkp = {};
for (const name of ['kEnergyKp', 'kEnvKp', 'kCarbonKp']) {
  const calls = parseCalls(extractArrayBody(genSrc, name), 'QKp');
  qkp[name] = calls.map((c) => ({
    topic: c.pos[0], basis: c.pos[1], fact: c.pos[2], traps: c.pos[3] || [], nums: c.pos[4] || []
  }));
}
const banks = {};
for (const name of ['bank', 'bankEnergy', 'bankEnv', 'bankCarbon']) {
  const calls = parseCalls(extractArrayBody(trainSrc, name), 'TrainingQuestion');
  banks[name] = calls.map((c) => ({
    question: c.args.question, options: c.args.options || [], answer: c.args.answer, basis: c.args.basis
  }));
}

// ---------- 校验 ----------
for (const [k, v] of Object.entries(qkp)) {
  v.forEach((c, i) => {
    if (!c.topic || !c.basis || !c.fact) throw new Error(`${k}[${i}] 缺 topic/basis/fact`);
    if (!Array.isArray(c.traps) || c.traps.length < 2) throw new Error(`${k}[${i}] traps 少于 2 条`);
  });
}
for (const [k, v] of Object.entries(banks)) {
  v.forEach((q, i) => {
    if (!q.question || !q.basis || typeof q.answer !== 'number') throw new Error(`${k}[${i}] 字段缺失`);
    if (!Array.isArray(q.options) || q.options.length < 2) throw new Error(`${k}[${i}] options 缺失`);
    if (q.answer < 0 || q.answer >= q.options.length) throw new Error(`${k}[${i}] answer 越界`);
  });
}

// ---------- 生成 JS 数据文件 ----------
const J = (x) => JSON.stringify(x, null, 0);
function kpLines(list) {
  return list.map((c) => '  { topic: ' + J(c.topic) + ', basis: ' + J(c.basis) + ', fact: ' + J(c.fact) +
    ', traps: ' + J(c.traps) + ', nums: ' + J(c.nums) + ' }').join(',\n');
}
function bankLines(list) {
  return list.map((q) => '  { question: ' + J(q.question) + ', options: ' + J(q.options) +
    ', answer: ' + q.answer + ', basis: ' + J(q.basis) + ' }').join(',\n');
}

const counts = {
  energyKp: qkp.kEnergyKp.length, envKp: qkp.kEnvKp.length, carbonKp: qkp.kCarbonKp.length,
  bank: banks.bank.length, bankEnergy: banks.bankEnergy.length,
  bankEnv: banks.bankEnv.length, bankCarbon: banks.bankCarbon.length
};

const out = `// ============================================================
// 本文件由 tools/convert_question_bank.mjs 从手机端 Dart 源生成，禁止手改。
// 数据源（手机端 ${'${'}版本${'}'} v3.7.49）：
//   env_inspection_v370/lib/models/question_bank_gen.dart（QKp 知识点卡）
//   env_inspection_v370/lib/models/training.dart（TrainingQuestion 种子 bank）
// 重新生成：cd env_inspection_desktop && node tools/convert_question_bank.mjs
// ============================================================

// 手机端时间戳口径：seedItems 用 DateTime(2026, 11, 14)、生成题用 DateTime(2026, 11, 20)
// （Dart DateTime.toIso8601String() 输出，本地零点、无 Z 后缀，与手机端逐字一致）
export const SEED_STAMP = '2026-11-14T00:00:00.000';
export const GEN_STAMP = '2026-11-20T00:00:00.000';

// 安全模块种子题（TrainingQuestion.bank，${counts.bank} 道；id 由 seedItems 规则生成 seed_1..${counts.bank}）
export const K_SAFETY_BANK = [
${bankLines(banks.bank)}
];

// 节能模块种子题（TrainingQuestion.bankEnergy，v3.7.45，${counts.bankEnergy} 道）
export const K_ENERGY_BANK = [
${bankLines(banks.bankEnergy)}
];

// 环保模块种子题（TrainingQuestion.bankEnv，v3.7.45，${counts.bankEnv} 道）
export const K_ENV_BANK = [
${bankLines(banks.bankEnv)}
];

// 碳排放模块种子题（TrainingQuestion.bankCarbon，v3.7.45，${counts.bankCarbon} 道）
export const K_CARBON_BANK = [
${bankLines(banks.bankCarbon)}
];

// 节能模块知识点卡（${counts.energyKp} 张，每张展开 7 题 → ${counts.energyKp * 7} 题）
export const K_ENERGY_KP = [
${kpLines(qkp.kEnergyKp)}
];

// 环保模块知识点卡（${counts.envKp} 张，每张展开 7 题 → ${counts.envKp * 7} 题）
export const K_ENV_KP = [
${kpLines(qkp.kEnvKp)}
];

// 碳排放模块知识点卡（${counts.carbonKp} 张，每张展开 7 题 → ${counts.carbonKp * 7} 题）
export const K_CARBON_KP = [
${kpLines(qkp.kCarbonKp)}
];
`;

const outPath = path.join(desktopRoot, 'app', 'js', 'question_bank_gen_data.js');
fs.writeFileSync(outPath, out, 'utf8');
console.log('已生成 ' + outPath);
console.log('卡数: 节能 %d / 环保 %d / 碳排 %d（每卡 7 题）', counts.energyKp, counts.envKp, counts.carbonKp);
console.log('种子: 安全 %d / 节能 %d / 环保 %d / 碳排 %d', counts.bank, counts.bankEnergy, counts.bankEnv, counts.bankCarbon);
console.log('预期生成题: %d + %d + %d = %d',
  counts.energyKp * 7, counts.envKp * 7, counts.carbonKp * 7,
  (counts.energyKp + counts.envKp + counts.carbonKp) * 7);
