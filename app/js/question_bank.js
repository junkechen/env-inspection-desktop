// 培训题库领域模型（与手机端 lib/models/training.dart 的 TrainingQuestionItem 同构）
//
// 设计依据：《作业票属地审批链与培训题库管理设计方案.md》§3
// 责任主体：安环部确认生效；软件自动检索生成 pending，确认后转 enabled。
// 三态：pending 待确认 / enabled 已启用 / disabled 已停用。
// 合规：《安全生产法》§25 未经培训合格不得上岗；合格线 80 分。
//
// v1.0.39（对齐手机端 v3.7.45~49）：内置题库改由 question_bank_gen.js 统一供给——
//   · 安全种子题 seed_1..15（id/题干/选项/依据与手机端 TrainingQuestion.bank 逐字一致，
//     pending 待安环部确认；旧版电脑端自拟的 seed_q01..17 已废弃，避免双端 id 分叉）；
//   · 三模块种子题 seed_jn_q_/seed_hb_q_/seed_tp_q_（各 15 道，权威源免审 enabled）；
//   · 千题级生成题 gen_jn_/gen_hb_/gen_tp_（确定性展开 3073 道，仅内存重建不持久化）。

import {
  safetySeedQuestions as _safetySeeds,
  moduleSeedQuestions as _moduleSeeds
} from './question_bank_gen.js';
import { inspectionBankQuestions as _inspectionSeeds } from './question_bank_inspection.js';

export const QUESTION_TYPES = ['单选', '多选', '判断'];
export const QUESTION_LEVELS = ['基础', '中等', '较难'];
export const QUESTION_CATEGORIES = ['通用', '动火', '受限空间', '高处', '消防', '应急', '岗位', '有限空间'];
export const QUESTION_STATUS = { pending: '待确认', enabled: '已启用', disabled: '已停用' };
export const PASS_LINE = 80;

/** 内置种子题目（安全模块，与手机端 seedItems 安全段同源同 id；默认待确认，云端同 id 覆盖） */
export function seedQuestions() {
  return _safetySeeds();
}

/** 三模块手写种子题（v3.7.45，权威源免审直接启用；手机端 detectUpdates 会推云端，电脑端同口径补缺） */
export function moduleSeedQuestions() {
  return _moduleSeeds();
}

/** 迎检专题种子题（v1.0.43 对齐手机端 v3.7.57 inspectionBank：27 题免审启用；
 *  手机端 seedVersion 11 已推云端，电脑端 detectUpdates 同口径按 id 补缺） */
export function inspectionSeedQuestions() {
  return _inspectionSeeds();
}

/** 合并内置种子、生成题与云端题目（层级与手机端 seedItems 一致：安全种子 + 三模块种子 + 迎检题 + 生成题）；
 *  云端同 id 覆盖一切（安环部确认结果优先，含对生成题的停用权） */
export function mergeQuestions(cloud, extra) {
  const byId = new Map();
  _safetySeeds().forEach((q) => byId.set(String(q.id), q));
  _moduleSeeds().forEach((q) => byId.set(String(q.id), q));
  _inspectionSeeds().forEach((q) => byId.set(String(q.id), q));
  (extra || []).forEach((q) => byId.set(String(q.id), q));
  const list = (cloud || []).filter((q) => q && !q.isDeleted);
  list.forEach((q) => byId.set(String(q.id || q._id), q));
  return [...byId.values()];
}

/** 组卷：优先已启用题目；难度按 基础60%/中等30%/较难10% 配比；同一次随机打散 */
export function drawPaper(pool, size = 15) {
  const list = (pool && pool.length) ? pool.slice() : seedQuestions();
  const shuffle = (arr) => arr.slice().sort(() => Math.random() - 0.5);
  const pick = (arr, n) => shuffle(arr).slice(0, n);
  const basic = list.filter((q) => (q.level || '基础') === '基础');
  const medium = list.filter((q) => q.level === '中等');
  const hard = list.filter((q) => q.level === '较难');
  const nb = Math.min(basic.length, Math.round(size * 0.6));
  const nm = Math.min(medium.length, Math.round(size * 0.3));
  const nh = Math.min(hard.length, Math.max(0, size - nb - nm));
  let paper = [...pick(basic, nb), ...pick(medium, nm), ...pick(hard, nh)];
  if (paper.length < size) {
    const used = new Set(paper.map((q) => q.id));
    paper = paper.concat(pick(list.filter((q) => !used.has(q.id)), size - paper.length));
  }
  return shuffle(paper).slice(0, size).map((q) => Object.assign({}, q, {
    _answer: q.type === '多选' ? [] : null,
    _ok: false
  }));
}

/** 判分：多选需选项集合完全一致 */
export function gradePaper(paper) {
  let right = 0;
  (paper || []).forEach((q) => {
    const correct = (q.answer || []).slice().map(Number).sort().join(',');
    const mine = (q._answer == null ? [] : [].concat(q._answer)).map(Number).sort().join(',');
    q._ok = correct !== '' && correct === mine;
    if (q._ok) right++;
  });
  const total = (paper || []).length || 1;
  return { score: Math.round(right / total * 100), right, total };
}

export function answerText(q) {
  return (q.answer || []).map((i) => String.fromCharCode(65 + Number(i))).join('、');
}
