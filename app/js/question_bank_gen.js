// ============================================================
// 题库生成器（电脑端，v1.0.39 对齐手机端 v3.7.46~49）
// 与手机端 env_inspection_v370/lib/models/question_bank_gen.dart 逐行等价移植：
//   · LCG 确定性伪随机 _next = (seed * 48271) % 0x7FFFFFFF
//   · _shuffled 以 (seed * 2654435761) % 0x7FFFFFFF 起始的 Fisher-Yates
//   · 每张 QKp 卡展开 7 题：单选-正确项 / 单选-错误项 / 单选-不属于 /
//     情景单选 / 单选-B卷 / 判断-对 / 判断-错（+ nums 数值题，当前数据为空）
//   · id = gen_<prefix>_%04d（jn/hb/tp），同版本数据每次生成结果一致
//   · 字段口径与 TrainingQuestionItem.toJson 一致：type/category/level 为中文枚举，
//     explain='依据：'+basis，source='generated'、status='enabled'、confirmedBy='系统生成'
// 存储策略（与手机端一致）：生成题仅内存确定性重建（seedItems 幂等缓存语义），
// 不推云端、不持久化；安环部停用权保留（云端同 id 覆盖文档优先）。
// ============================================================
import {
  SEED_STAMP, GEN_STAMP,
  K_SAFETY_BANK, K_ENERGY_BANK, K_ENV_BANK, K_CARBON_BANK,
  K_ENERGY_KP, K_ENV_KP, K_CARBON_KP
} from './question_bank_gen_data.js';

export { SEED_STAMP, GEN_STAMP };

const MOD = 0x7FFFFFFF;
// (a * b) % MOD 的精确实现：拆 15 位避免中间值超 2^53（与 Dart 任意精度整数取模等价）
function modMul(a, b) {
  const ah = Math.floor(a / 32768), al = a % 32768;
  return (((ah * b) % MOD) * 32768 + al * b) % MOD;
}
// Dart QuestionBankGenerator._next
function nextSeed(seed) { return modMul(seed, 48271); }
// Dart QuestionBankGenerator._shuffled
function shuffled(list, seed) {
  const l = list.slice();
  let s = modMul(seed, 2654435761);
  for (let i = l.length - 1; i > 0; i--) {
    s = nextSeed(s);
    const j = s % (i + 1);
    const t = l[i]; l[i] = l[j]; l[j] = t;
  }
  return l;
}

// 题干模板（与手机端 _correctStems/_wrongStems/_notInStems/_sceneStems/_judgeStems 逐字一致）
const CORRECT_STEMS = [
  '根据{basis}，关于{topic}，下列说法正确的是？',
  '依据{basis}的规定，{topic}应当如何做？',
  '按照{basis}要求，下列关于{topic}的做法符合规定的是？',
  '下列关于{topic}的说法，符合{basis}规定的是？'
];
const WRONG_STEMS = [
  '根据{basis}，关于{topic}，下列说法错误的是？',
  '依据{basis}，下列关于{topic}的做法不符合规定的是？',
  '下列关于{topic}的做法中，违反{basis}规定的是？'
];
const NOT_IN_STEMS = [
  '下列{topic}相关表述中，不符合{basis}要求的是？',
  '根据{basis}，下列不属于{topic}规定要求的是？'
];
const SCENE_STEMS = [
  '某单位在{topic}方面存在困惑，依据{basis}，正确的做法是？',
  '检查中发现{topic}方面做法不一，按{basis}应当采用的是？',
  '企业拟规范{topic}相关工作，依据{basis}应执行的做法是？'
];
const JUDGE_STEMS = [
  '判断：{content}',
  '判断下列说法是否正确：{content}'
];

// 电脑端题目条目富化字段（与 question_bank.js seedQuestions 同一口径）
function qItem(o) {
  return Object.assign({
    cloudId: '', version: 1, jobTags: [], workshopTags: [], sourceUrl: '',
    stats: { answered: 0, errorRate: 0 }
  }, o);
}

// Dart generate()：生成一个模块的完整题库
function generate(module, prefix, kps, stamp) {
  // 模块陷阱池：干扰项不足时按确定性轮转借用其他卡的错误表述
  const trapPool = [];
  const factPool = []; // v3.7.51：正确表述池——否定式题干（错误的是/不符合）的干扰项须为正确表述
  for (const k of kps) { trapPool.push(...k.traps); factPool.push(k.fact); }
  const items = [];
  let seq = 0;
  const nTemplates = CORRECT_STEMS.length;
  const add = (type, stem, options, answer, basis, level) => {
    seq++;
    items.push(qItem({
      id: 'gen_' + prefix + '_' + String(seq).padStart(4, '0'),
      type, stem, options, answer,
      explain: '依据：' + basis,
      module, category: '通用', level,
      source: 'generated', sourceRef: basis, status: 'enabled',
      confirmedBy: '系统生成', confirmedAt: stamp, createdAt: stamp, updatedAt: stamp
    }));
  };
  // Dart borrow(slot)：trapPool[(ci * 7 + slot * 13) % trapPool.length]
  const borrow = (ci, slot) => trapPool[(ci * 7 + slot * 13) % trapPool.length];
  // v3.7.51 borrowFact：借其他卡的正确表述（否定式题干干扰项），避免与本题 fact 重复
  const borrowFact = (ci, slot, fact) => {
    let idx = (ci * 11 + slot * 17) % factPool.length;
    if (factPool[idx] === fact) idx = (idx + 1) % factPool.length;
    return factPool[idx];
  };

  for (let ci = 0; ci < kps.length; ci++) {
    const k = kps[ci];
    if (!k.fact || !k.traps.length) continue;
    // Dart replaceFirst 只替换首处；模板中 {basis}/{topic} 各出现一次，语义一致
    const fill = (t) => String(t).replace('{basis}', k.basis).replace('{topic}', k.topic);
    const cs = fill(CORRECT_STEMS[ci % nTemplates]);
    const ws = fill(WRONG_STEMS[ci % WRONG_STEMS.length]);
    const ns = fill(NOT_IN_STEMS[ci % NOT_IN_STEMS.length]);
    const ss = fill(SCENE_STEMS[ci % SCENE_STEMS.length]);
    const js1 = JUDGE_STEMS[ci % JUDGE_STEMS.length].replace('{content}', k.fact);
    const js2 = JUDGE_STEMS[(ci + 1) % JUDGE_STEMS.length].replace('{content}', k.traps[0]);
    const T = k.traps;

    // 1) 单选-正确项（fact 为正确答案，乱序）
    const o1 = shuffled([k.fact, T[0], T.length > 1 ? T[1] : borrow(ci, 1),
      T.length > 2 ? T[2] : borrow(ci, 2)], ci + 1);
    add('单选', cs, o1, [o1.indexOf(k.fact)], k.basis, '基础');

    // 2) 单选-错误项（v3.7.51 修复：否定式问法，唯一错误表述 T[0] 为答案，
    //    其余 3 项均为正确表述——原实现答案标反且 3 错 1 对多解）
    const o2 = shuffled([T[0], k.fact, borrowFact(ci, 3, k.fact),
      borrowFact(ci, 4, k.fact)], ci + 2);
    add('单选', ws, o2, [o2.indexOf(T[0])], k.basis, '中等');

    // 3) 单选-不属于（v3.7.51 修复：干扰项改为正确表述，消除「多个不符合」歧义）
    const o3 = shuffled([T[0], k.fact, borrowFact(ci, 5, k.fact), borrowFact(ci, 6, k.fact)], ci + 3);
    add('单选', ns, o3, [o3.indexOf(T[0])], k.basis, '中等');

    // 4) 情景单选
    const o4 = shuffled([k.fact, T.length > 1 ? T[1] : borrow(ci, 7), T[0], borrow(ci, 8)], ci + 4);
    add('单选', ss, o4, [o4.indexOf(k.fact)], k.basis, '基础');

    // 4b) 单选-正确项 B 卷（换模板换乱序，干扰项取不同借用）
    const bs = fill(CORRECT_STEMS[(ci + 2) % nTemplates]);
    const o4b = shuffled([k.fact, borrow(ci, 9), borrow(ci, 10), borrow(ci, 11)], ci + 9);
    add('单选', bs, o4b, [o4b.indexOf(k.fact)], k.basis, '基础');

    // 5/6) 判断题（对、错各一道；选项固定 ['正确','错误']）
    add('判断', js1, ['正确', '错误'], [0], k.basis, '基础');
    add('判断', js2, ['正确', '错误'], [1], k.basis, '基础');

    // 7+) 数值题（每组参数一道，选项乱序；当前数据卡无 nums，保留以对齐手机端）
    (k.nums || []).forEach((num, ni) => {
      if (num.length < 5) return;
      const stem = '根据' + k.basis + '，' + k.topic + '——' + num[0] + '？';
      const o5 = shuffled([num[1], num[2], num[3], num[4]], ci * 10 + ni + 5);
      add('单选', stem, o5, [o5.indexOf(num[1])], k.basis, '较难');
    });
  }
  return items;
}

// Dart _inferCategory：根据法规依据文本粗分类目（种子题自动归类用）
export function inferCategory(basis) {
  const b = String(basis || '');
  if (b.indexOf('动火') >= 0 || b.indexOf('GB 30871') >= 0) return '动火';
  if (b.indexOf('受限空间') >= 0) return '有限空间';
  if (b.indexOf('高处') >= 0) return '高处';
  if (b.indexOf('特种作业') >= 0) return '岗位';
  return '通用';
}

// 手机端 seedItems 之安全段：TrainingQuestion.bank → id seed_1..15，
// 单选/基础/pending（维持安环部确认流程），confirmedBy/confirmedAt 为空
export function safetySeedQuestions() {
  return K_SAFETY_BANK.map((q, i) => qItem({
    id: 'seed_' + (i + 1), type: '单选', stem: q.question,
    options: q.options.slice(), answer: [q.answer],
    explain: q.basis, module: '安全', category: inferCategory(q.basis), level: '基础',
    source: 'seed', sourceRef: q.basis, status: 'pending',
    confirmedBy: '', confirmedAt: null,
    createdAt: SEED_STAMP, updatedAt: SEED_STAMP
  }));
}

// 手机端 seedItems 之三模块段（v3.7.45）：id seed_jn_q_/seed_hb_q_/seed_tp_q_，
// 权威法规题免审直接启用（confirmedBy='系统种子'，安环部仍可停用）
const MODULE_BANKS = [
  ['节能', 'seed_jn_q_', K_ENERGY_BANK],
  ['环保', 'seed_hb_q_', K_ENV_BANK],
  ['碳排放', 'seed_tp_q_', K_CARBON_BANK]
];
export function moduleSeedQuestions() {
  const out = [];
  for (const [module, prefix, bank] of MODULE_BANKS) {
    bank.forEach((q, i) => out.push(qItem({
      id: prefix + (i + 1), type: '单选', stem: q.question,
      options: q.options.slice(), answer: [q.answer],
      explain: q.basis, module, category: '通用', level: '基础',
      source: 'seed', sourceRef: q.basis, status: 'enabled',
      confirmedBy: '系统种子', confirmedAt: SEED_STAMP,
      createdAt: SEED_STAMP, updatedAt: SEED_STAMP
    })));
  }
  return out;
}

// 生成题（seedItems 幂等缓存语义：数据为版本内常量，首次生成后复用）
let _genCache = null;
export function generatedQuestions() {
  if (_genCache) return _genCache;
  _genCache = [
    ...generate('节能', 'jn', K_ENERGY_KP, GEN_STAMP),
    ...generate('环保', 'hb', K_ENV_KP, GEN_STAMP),
    ...generate('碳排放', 'tp', K_CARBON_KP, GEN_STAMP)
  ];
  return _genCache;
}
// 测试辅助：强制下次重建（验证确定性）
export function resetGeneratedCache() { _genCache = null; }
