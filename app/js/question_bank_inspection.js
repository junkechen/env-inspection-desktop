// 迎检专题题库（电脑端 v1.0.43，逐条移植手机端 v3.7.57 lib/models/training_inspection_bank.dart）
//
// 题目来源（已纳入安全培训资源）：
//  1.《2026中央安全生产考核巡查现场最常问的45个问题及答案》
//  2.《2026四季度中央安全生产考核巡查重点与企业迎检材料准备报告》
//
// 全部题目直接启用（status=enabled，module=安全），进入「题库练习」考试池；
// id = inspect_1..27 与手机端 seedItems 一致，云端同 id 覆盖（安环部确认结果优先）。
// 每题 basis 标注来源章节，便于溯源与版权标注。

import { SEED_STAMP } from './question_bank_gen_data.js';

// 条目口径与手机端 InspectionQuestion 同构：question/options/answer(下标)/basis，
// type 仅 单选/判断 两类（手机端 QuestionType.single/judge），难度全部基础。
const BANK = [
  // —— 主要负责人职责（问题01-15） ——
  { question: '《安全生产法》第二十一条规定，生产经营单位主要负责人的法定安全生产职责共有几项？',
    options: ['五项', '六项', '七项', '八项'], answer: 2,
    basis: '45问·问题01 /《安全生产法》第二十一条' },
  { question: '单位负责人接到生产安全事故报告后，应在多长时间内向事故发生地县级以上应急管理部门报告？',
    options: ['立即', '1小时内', '2小时内', '24小时内'], answer: 1,
    basis: '45问·问题09 /《安全生产法》第八十三条' },
  { question: '对本单位重大危险源，实行安全包保责任制的"三个责任人"不包括以下哪一项？',
    options: ['主要负责人', '技术负责人', '操作负责人', '后勤负责人'], answer: 3,
    basis: '45问·问题24' },
  { question: '隐患排查治理"五落实"指的是责任、措施、资金、时限和下列哪一项？',
    options: ['预案', '人员', '地点', '标准'], answer: 0,
    basis: '45问·问题19' },
  { question: '"三管三必须"是指管行业必须管安全、管业务必须管安全和下列哪一项？',
    options: ['管生产必须管安全', '管生产经营必须管安全', '管设备必须管安全', '管人员必须管安全'], answer: 1,
    basis: '45问·问题13' },
  { question: '检查组提问时，判断"谁是主要负责人"的核心标准是？',
    options: ['职务名称', '是否真正对生产经营和安全生产负全面责任', '是否持有安全资格证', '入职年限'], answer: 1,
    basis: '45问·第二章导语' },
  { question: '安全生产费用提取和使用的原则是？',
    options: ['专款专用、单独核算，不得挤占挪用', '由财务统一调度', '可用于任何经营支出', '年底结余可转为利润'], answer: 0,
    basis: '45问·问题06/28 / 财资〔2022〕136号' },
  { question: '安全与生产发生冲突时，正确的决策原则是？',
    options: ['生产优先', '安全优先，重大隐患必须停产整改', '由班组长决定', '看订单紧急程度'], answer: 1,
    basis: '45问·问题12' },

  // —— 安全管理人员（问题16-30） ——
  { question: '有限空间作业的"三句话"（正确顺序）是？',
    options: ['先检测、再通风、后作业', '先通风、再检测、后作业', '先作业、再检测、后通风', '先通风、再作业、后检测'], answer: 1,
    basis: '45问·问题23' },
  { question: '有限空间作业检测的主要指标不包括下列哪一项？',
    options: ['氧含量', '可燃气体', '有毒有害气体', '空气湿度'], answer: 3,
    basis: '45问·问题23' },
  { question: '台账时间线核对中，下列哪条逻辑关系是错误的？',
    options: ['培训不早于入职', '取证不晚于上岗', '整改完成早于排查发现', '演练不早于预案发布'], answer: 2,
    basis: '45问·问题29' },
  { question: '相关方与承包商管理的八个环节中，下列哪一项是明确禁止的？',
    options: ['资格审查', '安全协议', '以包代管', '现场监护'], answer: 2,
    basis: '45问·问题26' },
  { question: '同一作业区域有两个以上单位交叉作业时，应当如何处理？',
    options: ['各自作业互不干涉', '签订安全生产管理协议并指定专职安全管理人员检查协调', '由先进入的单位统一管理', '报消防部门备案即可'], answer: 1,
    basis: '45问·问题26' },
  { question: '变更管理的正确环节顺序是？',
    options: ['变更申请→风险评估→审批→方案交底→实施→验收→资料更新', '先实施→后补审批→再补风险分析', '口头同意即可变更', '只需更新图纸，无需培训'], answer: 0,
    basis: '45问·问题27' },

  // —— 一线员工（问题31-39） ——
  { question: '使用灭火器"四步法"的正确顺序是？',
    options: ['提起、拔销、握管、压把', '拔销、压把、提起、握管', '握管、提起、压把、拔销', '压把、拔销、握管、提起'], answer: 0,
    basis: '45问·问题33' },
  { question: '发现初期火灾时，正确的处置顺序是？',
    options: ['先扑救，扑不灭再报警', '先报警、再断电断气、再初期扑救，扑不灭立即疏散', '立即逃离，不做任何处置', '等待领导指示'], answer: 1,
    basis: '45问·问题33' },
  { question: '从业人员发现违章指挥和强令冒险作业时，正确的做法是？',
    options: ['必须服从', '有权拒绝，并立即报告', '先干了再说', '只在私下抱怨'], answer: 1,
    basis: '45问·问题34 /《安全生产法》第五十四条' },
  { question: '全国安全生产举报投诉电话是？',
    options: ['119', '120', '12350', '12345'], answer: 2,
    basis: '45问·问题39' },
  { question: '发生有限空间事故时，以下做法正确的是？',
    options: ['立即盲目下井施救', '先通风检测、佩戴防护装备、监护到位后科学施救', '多人轮流下井加快速度', '等天亮再救'], answer: 1,
    basis: '45问·问题23/35' },

  // —— 培训学时与取证（问题20/21/32） ——
  { question: '新上岗从业人员岗前安全培训，一般行业不得少于多少学时？',
    options: ['12学时', '24学时', '48学时', '72学时'], answer: 1,
    basis: '45问·问题20 /《生产经营单位安全培训规定》第十三条' },
  { question: '高危行业新上岗从业人员岗前安全培训不得少于多少学时？',
    options: ['24学时', '32学时', '48学时', '72学时'], answer: 3,
    basis: '45问·问题20' },
  { question: '特种作业人员上岗的正确要求是？',
    options: ['先上岗后考证', '持有效证件上岗并按期复审', '有师傅带就行', '证件过期不影响上岗'], answer: 1,
    basis: '45问·问题21/37' },

  // —— 判断题 ——
  { question: '判断：整改完成时间可以早于隐患排查发现时间，这样显得整改效率高。',
    options: ['正确', '错误'], answer: 1, type: '判断',
    basis: '45问·问题29' },
  { question: '判断：企业可以要求或默许安全技术服务机构出具虚假的安全评价报告。',
    options: ['正确', '错误'], answer: 1, type: '判断',
    basis: '45问·问题42 / 四季度报告·三个聚焦场景' },
  { question: '判断：检查组随机抽考时，可以按企业提供的名单指定人员参加。',
    options: ['正确', '错误'], answer: 1, type: '判断',
    basis: '45问·第一章"四不两直"' },
  { question: '判断：多业态建筑、厂中厂涉及出租分租的，必须讲清统一管理协议和防火分隔现状。',
    options: ['正确', '错误'], answer: 0, type: '判断',
    basis: '45问·问题41 / 四季度报告·重点聚集场景' },
  { question: '判断：接到举报核查时，企业可以拒绝提供材料或打击报复举报人。',
    options: ['正确', '错误'], answer: 1, type: '判断',
    basis: '45问·问题45' }
];

// 字段口径与 question_bank_gen.js qItem / 手机端 seedItems inspect 段一致：
// explain=sourceRef=basis（手机端迎检题不带「依据：」前缀）、免审启用、confirmedBy=系统种子·迎检专题
export function inspectionBankQuestions() {
  return BANK.map((q, i) => ({
    id: 'inspect_' + (i + 1),
    cloudId: '', version: 1,
    type: q.type || '单选',
    stem: q.question,
    options: q.options.slice(),
    answer: [q.answer],
    explain: q.basis,
    category: '通用',
    module: '安全',
    level: '基础',
    jobTags: [], workshopTags: [], sourceUrl: '',
    source: 'inspection_guide',
    sourceRef: q.basis,
    status: 'enabled',
    confirmedBy: '系统种子·迎检专题',
    confirmedAt: SEED_STAMP,
    createdAt: SEED_STAMP, updatedAt: SEED_STAMP,
    stats: { answered: 0, errorRate: 0 }
  }));
}
