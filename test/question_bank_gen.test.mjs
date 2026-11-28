// 题库生成器与题库合并回归测试（v1.0.39，对齐手机端 v3.7.46~49）
// 运行：npm test（node --test）
import assert from 'assert';
import {
  safetySeedQuestions, moduleSeedQuestions, generatedQuestions, resetGeneratedCache
} from '../app/js/question_bank_gen.js';
import { mergeQuestions, drawPaper, gradePaper, seedQuestions } from '../app/js/question_bank.js';

let pass = 0, fail = 0;
function check(name, fn) {
  return Promise.resolve().then(fn)
    .then(() => { console.log('  \u2713 ' + name); pass++; })
    .catch((e) => { console.log('  \u2717 ' + name + ' -> ' + e.message); fail++; });
}

console.log('题库生成器测试：');

await check('生成题总量 3073（节能1064/环保1001/碳排1008，+种子后与文档口径1079/1016/1023吻合）', () => {
  const gen = generatedQuestions();
  assert.strictEqual(gen.length, 3073);
  const byMod = {};
  gen.forEach((q) => { byMod[q.module] = (byMod[q.module] || 0) + 1; });
  assert.deepStrictEqual(byMod, { '节能': 1064, '环保': 1001, '碳排放': 1008 });
  assert.strictEqual(safetySeedQuestions().length, 15);
  assert.strictEqual(moduleSeedQuestions().length, 45);
});

await check('确定性：缓存重建后逐字段一致（id/题干/选项顺序/答案稳定）', () => {
  const a = generatedQuestions();
  resetGeneratedCache();
  const b = generatedQuestions();
  assert.deepStrictEqual(b, a);
});

await check('id 体系：gen_<prefix>_%04d 全局唯一且分段连续', () => {
  const gen = generatedQuestions();
  const ids = new Set(gen.map((q) => q.id));
  assert.strictEqual(ids.size, gen.length);
  assert.strictEqual(gen[0].id, 'gen_jn_0001');
  assert.strictEqual(gen[1063].id, 'gen_jn_1064');
  assert.strictEqual(gen[1064].id, 'gen_hb_0001');
  assert.strictEqual(gen[3072].id, 'gen_tp_1008');
});

await check('字段口径：source/status/confirmedBy/category/explain/题型/难度与手机端序列化一致', () => {
  for (const q of generatedQuestions()) {
    assert.strictEqual(q.source, 'generated');
    assert.strictEqual(q.status, 'enabled');
    assert.strictEqual(q.confirmedBy, '系统生成');
    assert.strictEqual(q.category, '通用');
    assert.ok(q.explain.startsWith('依据：'), q.id + ' explain 应带「依据：」前缀');
    assert.strictEqual(q.sourceRef, q.explain.slice(3)); // 「依据：」3 字符前缀
    assert.ok(['单选', '判断'].includes(q.type), q.id + ' 题型异常');
    assert.ok(['基础', '中等', '较难'].includes(q.level), q.id + ' 难度异常');
    assert.strictEqual(q.answer.length, 1);
    assert.ok(q.answer[0] >= 0 && q.answer[0] < q.options.length, q.id + ' 答案越界');
    if (q.type === '判断') assert.deepStrictEqual(q.options, ['正确', '错误']);
  }
});

await check('每卡 7 题族结构：5 单选 + 2 判断，难度轮换与判断对/错固定', () => {
  const fam = generatedQuestions().slice(0, 7);
  assert.deepStrictEqual(fam.map((q) => q.type), ['单选', '单选', '单选', '单选', '单选', '判断', '判断']);
  assert.deepStrictEqual(fam.map((q) => q.level), ['基础', '中等', '中等', '基础', '基础', '基础', '基础']);
  assert.deepStrictEqual(fam[5].answer, [0]); // 判断-对（fact 为真）
  assert.deepStrictEqual(fam[6].answer, [1]); // 判断-错（trap 为假）
  assert.ok(fam[5].stem.startsWith('判断'));
  assert.ok(fam[6].stem.startsWith('判断'));
});

await check('安全种子题：id seed_1..15、单选、pending 待确认（与手机端 bank 逐字一致）', () => {
  const seeds = safetySeedQuestions();
  assert.strictEqual(seeds[0].id, 'seed_1');
  assert.strictEqual(seeds[0].stem, '未经安全生产教育和培训合格的从业人员，是否可以上岗作业？');
  assert.deepStrictEqual(seeds[0].answer, [1]);
  assert.strictEqual(seeds[0].status, 'pending');
  assert.strictEqual(seeds[0].type, '单选');
  assert.strictEqual(seeds[14].id, 'seed_15');
  assert.strictEqual(seedQuestions()[0].id, 'seed_1');
});

await check('三模块种子题：id seed_jn_q_1..、enabled 免审、confirmedBy=系统种子', () => {
  const seeds = moduleSeedQuestions();
  assert.strictEqual(seeds.length, 45);
  assert.strictEqual(seeds[0].id, 'seed_jn_q_1');
  assert.strictEqual(seeds[0].module, '节能');
  assert.strictEqual(seeds[0].status, 'enabled');
  assert.strictEqual(seeds[0].confirmedBy, '系统种子');
  assert.strictEqual(seeds[15].id, 'seed_hb_q_1');
  assert.strictEqual(seeds[30].id, 'seed_tp_q_1');
});

await check('合并层级：云端同 id 覆盖生成题（安环部停用权保留），种子/生成题互不串味', () => {
  const gen = generatedQuestions();
  const merged = mergeQuestions([{ id: 'gen_jn_0001', status: 'disabled', stem: '云端停用' }], gen);
  // v1.0.43：合并层级增加迎检专题题（inspect_1..27）
  assert.strictEqual(merged.length, 15 + 45 + 27 + 3073);
  const hit = merged.find((q) => q.id === 'gen_jn_0001');
  assert.strictEqual(hit.status, 'disabled');
  assert.ok(!merged.some((q) => q.module === '节能' && q.id.startsWith('seed_') && !q.id.startsWith('seed_jn')));
  assert.strictEqual(merged.filter((q) => q.id.startsWith('seed_jn')).length, 15);
});

await check('组卷兜底：节能生成池出卷 15 题全部本模块（防串味），判分结构完整', () => {
  const pool = generatedQuestions().filter((q) => q.module === '节能');
  const paper = drawPaper(pool, 15);
  assert.strictEqual(paper.length, 15);
  paper.forEach((q) => assert.strictEqual(q.module, '节能'));
  const g = gradePaper(paper);
  assert.strictEqual(g.total, 15);
});

await check('模块回退池（examPoolFor 底层等价）：安全回退=15 种子+27 迎检题，三模块回退=种子+生成题', () => {
  // 无启用题时：回退池 = mergeQuestions([], generated).filter(module)
  // v1.0.43：安全回退池含迎检专题题 27 道（免审 enabled）
  const fallback = (m) => mergeQuestions([], generatedQuestions()).filter((q) => q.module === m);
  assert.strictEqual(fallback('安全').length, 15 + 27);
  assert.strictEqual(fallback('节能').length, 1079);
  assert.strictEqual(fallback('环保').length, 1016);
  assert.strictEqual(fallback('碳排放').length, 1023);
});

console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
