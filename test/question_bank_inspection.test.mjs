// 迎检专题题库 + 内嵌文档回归测试（v1.0.43，对齐手机端 v3.7.57）
// 真源 = 手机端 env_inspection_v370/lib/models/training_inspection_bank.dart，
// 测试直接解析 dart 源逐字段比对，保证双端题目逐字一致。
// 运行：npm test（node --test）
import assert from 'assert';
import fs from 'fs';
import { inspectionBankQuestions } from '../app/js/question_bank_inspection.js';
import { mergeQuestions, inspectionSeedQuestions } from '../app/js/question_bank.js';
import { generatedQuestions } from '../app/js/question_bank_gen.js';
import { INSPECTION45_HTML, INSPECTION_REPORT_HTML } from '../app/js/training_documents.js';

let pass = 0, fail = 0;
function check(name, fn) {
  return Promise.resolve().then(fn)
    .then(() => { console.log('  \u2713 ' + name); pass++; })
    .catch((e) => { console.log('  \u2717 ' + name + ' -> ' + e.message); fail++; });
}

// ---------- 解析手机端 dart 源（以实际数组为准，不依赖注释里的条数） ----------
const DART = fs.readFileSync(
  new URL('../../env_inspection_v370/lib/models/training_inspection_bank.dart', import.meta.url), 'utf8');

function dartString(block, field) {
  const m = new RegExp(field + ':\\s*\'((?:[^\'\\\\]|\\\\.)*)\'').exec(block);
  assert.ok(m, 'dart 块缺少字段 ' + field);
  return m[1];
}
function parseDartBank(src) {
  // 先截取 inspectionBank = [ 数组体，避免混入 class 定义中的构造函数块
  const arrStart = src.indexOf('inspectionBank = [');
  assert.ok(arrStart > 0, 'dart 源缺少 inspectionBank 数组');
  const blocks = src.slice(arrStart).split(/InspectionQuestion\(/).slice(1);
  return blocks.map((b) => {
    const optPart = /options:\s*\[([\s\S]*?)\]/.exec(b)[1];
    const options = [...optPart.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]);
    return {
      question: dartString(b, 'question'),
      options,
      answer: Number(/answer:\s*(\d+)/.exec(b)[1]),
      basis: dartString(b, 'basis'),
      judge: /type:\s*QuestionType\.judge/.test(b)
    };
  });
}
const dartBank = parseDartBank(DART);

console.log('迎检专题题库测试：');

await check('条数与手机端 inspectionBank 实际数组一致（' + dartBank.length + ' 条）', () => {
  assert.strictEqual(dartBank.length, 27, 'dart 源实际条数应为 27');
  assert.strictEqual(inspectionBankQuestions().length, dartBank.length);
});

await check('id 体系：inspect_1..inspect_27 连续且与手机端 seedItems 映射一致', () => {
  inspectionBankQuestions().forEach((q, i) => {
    assert.strictEqual(q.id, 'inspect_' + (i + 1));
  });
});

await check('逐字段比对：题干/选项顺序/答案/依据/题型与手机端逐字一致', () => {
  const js = inspectionBankQuestions();
  dartBank.forEach((d, i) => {
    const q = js[i];
    assert.strictEqual(q.stem, d.question, q.id + ' 题干不一致');
    assert.deepStrictEqual(q.options, d.options, q.id + ' 选项不一致');
    assert.deepStrictEqual(q.answer, [d.answer], q.id + ' 答案不一致');
    assert.strictEqual(q.explain, d.basis, q.id + ' explain 与手机端 basis 不一致');
    assert.strictEqual(q.sourceRef, d.basis, q.id + ' sourceRef 不一致');
    assert.strictEqual(q.type, d.judge ? '判断' : '单选', q.id + ' 题型不一致');
  });
});

await check('字段口径：enabled 免审/安全模块/基础难度/inspection_guide 来源/种子确认人', () => {
  for (const q of inspectionBankQuestions()) {
    assert.strictEqual(q.status, 'enabled', q.id + ' 应直接启用');
    assert.strictEqual(q.module, '安全', q.id + ' 应归属安全模块');
    assert.strictEqual(q.level, '基础', q.id + ' 难度应为基础');
    assert.strictEqual(q.category, '通用', q.id + ' 分类应为通用');
    assert.strictEqual(q.source, 'inspection_guide', q.id + ' source 口径');
    assert.strictEqual(q.confirmedBy, '系统种子·迎检专题', q.id + ' confirmedBy 口径');
    assert.strictEqual(q.version, 1);
    assert.ok(q.answer[0] >= 0 && q.answer[0] < q.options.length, q.id + ' 答案越界');
    if (q.type === '判断') assert.deepStrictEqual(q.options, ['正确', '错误']);
  }
  const types = {};
  inspectionBankQuestions().forEach((q) => { types[q.type] = (types[q.type] || 0) + 1; });
  assert.deepStrictEqual(types, { '单选': 22, '判断': 5 });
});

await check('考试池接入：27 条全部进入安全模块启用池（手机端「进入测试与成绩考试池」等价口径）', () => {
  const enabledSafety = mergeQuestions([], [])
    .filter((q) => q.status === 'enabled' && q.module === '安全');
  const inspectIds = enabledSafety.filter((q) => String(q.id).startsWith('inspect_')).map((q) => q.id);
  assert.strictEqual(inspectIds.length, 27, '安全模块启用池应含全部 27 条迎检题');
  assert.strictEqual(inspectIds[0], 'inspect_1');
});

await check('云端同 id 覆盖：安环部确认结果优先于内置迎检题', () => {
  const cloud = [{ id: 'inspect_1', stem: '云端版题干', status: 'disabled', module: '安全' }];
  const merged = mergeQuestions(cloud, generatedQuestions());
  const hit = merged.find((q) => q.id === 'inspect_1');
  assert.strictEqual(hit.stem, '云端版题干');
  assert.strictEqual(hit.status, 'disabled');
});

await check('mergeQuestions 总量：安全种子15 + 三模块种子45 + 迎检27 + 生成3073 = 3160', () => {
  assert.strictEqual(mergeQuestions([], generatedQuestions()).length, 3160);
  assert.strictEqual(inspectionSeedQuestions().length, 27, 'inspectionSeedQuestions 导出供 detectUpdates 补缺');
});

// ---------- 内嵌文档（对齐手机端 training_documents.dart） ----------
console.log('迎检内嵌文档测试：');

await check('两份 HTML 常量完整（DOCTYPE 开头、</html> 结尾、体量与手机端相当）', () => {
  for (const [name, html] of [['45问手册', INSPECTION45_HTML], ['四季度报告', INSPECTION_REPORT_HTML]]) {
    assert.ok(html.startsWith('<!DOCTYPE html>'), name + ' 应以 DOCTYPE 开头');
    assert.ok(html.trimEnd().endsWith('</html>'), name + ' 应以 </html> 结尾');
    assert.ok(html.length > 10000, name + ' 内容体量异常（' + html.length + ' 字符）');
    assert.ok(html.includes('<meta charset="utf-8"'), name + ' 应保留 charset 声明');
  }
  assert.ok(INSPECTION45_HTML.includes('45个问题'), '45问手册应含标题关键词');
  assert.ok(INSPECTION_REPORT_HTML.includes('四季度'), '四季度报告应含标题关键词');
});

await check('与手机端 training_documents.dart 提取内容逐字一致', () => {
  const src = fs.readFileSync(
    new URL('../../env_inspection_v370/lib/models/training_documents.dart', import.meta.url), 'utf8');
  const extract = (name) => {
    const m = new RegExp('const String ' + name + ' = "((?:[^"\\\\]|\\\\.)*)";', 's').exec(src);
    assert.ok(m, 'dart 缺少常量 ' + name);
    return JSON.parse('"' + m[1].replace(/\\\$/g, '$') + '"');
  };
  assert.strictEqual(INSPECTION45_HTML, extract('kInspection45Html'));
  assert.strictEqual(INSPECTION_REPORT_HTML, extract('kInspectionReportHtml'));
});

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
