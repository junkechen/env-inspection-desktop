// 金标准一致性验证：电脑端 JS 移植版 vs 手机端 Dart 原生运行结果
//   1) dart ../env_inspection_v370/lib/models/_ref_dump.dart > tools/dart_ref_dump.json
//   2) node tools/verify_question_bank.mjs
// 比对维度：id / version / type / stem / options（含顺序）/ answer / explain /
//           module / category / level / source / sourceRef / status /
//           confirmedBy / confirmedAt / createdAt / updatedAt 逐字段全量 diff。
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { safetySeedQuestions, moduleSeedQuestions, generatedQuestions } from '../app/js/question_bank_gen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dart = JSON.parse(fs.readFileSync(path.join(here, 'dart_ref_dump.json'), 'utf8'));

// 手机端 seedItems 组成顺序：安全(15) + 三模块种子(45) + 生成题(3073)
const jsItems = [...safetySeedQuestions(), ...moduleSeedQuestions(), ...generatedQuestions()];

const CORE = ['id', 'version', 'type', 'stem', 'options', 'answer', 'explain', 'module',
  'category', 'level', 'source', 'sourceRef', 'status', 'confirmedBy', 'confirmedAt',
  'createdAt', 'updatedAt'];

let mismatch = 0;
const samples = [];
const n = Math.max(dart.items.length, jsItems.length);
const dartById = new Map(dart.items.map((i) => [i.id, i]));
const seen = new Set();
for (const j of jsItems) {
  if (seen.has(j.id)) { mismatch++; samples.push(`JS 重复 id: ${j.id}`); continue; }
  seen.add(j.id);
  const d = dartById.get(j.id);
  if (!d) { mismatch++; if (samples.length < 10) samples.push(`JS 多出 id: ${j.id}`); continue; }
  for (const f of CORE) {
    const dv = JSON.stringify(d[f] ?? null);
    const jv = JSON.stringify(j[f] ?? null);
    if (dv !== jv) {
      mismatch++;
      if (samples.length < 10) samples.push(`${j.id}.${f}: dart=${dv} js=${jv}`);
      break;
    }
  }
}
for (const d of dart.items) {
  if (!seen.has(d.id)) { mismatch++; if (samples.length < 10) samples.push(`Dart 多出 id: ${d.id}`); }
}

const jsByMod = {};
jsItems.forEach((i) => { jsByMod[i.module] = (jsByMod[i.module] || 0) + 1; });
console.log('Dart 题数:', dart.count, ' JS 题数:', jsItems.length);
console.log('JS 模块分布:', JSON.stringify(jsByMod));
console.log('逐字段不一致条数:', mismatch);
samples.forEach((s) => console.log('  - ' + s));
if (mismatch === 0 && dart.count === jsItems.length) {
  console.log('✅ JS 移植版与手机端 Dart 原生生成结果逐字段完全一致（' + jsItems.length + ' 题）');
  process.exit(0);
}
console.log('❌ 存在不一致');
process.exit(1);
