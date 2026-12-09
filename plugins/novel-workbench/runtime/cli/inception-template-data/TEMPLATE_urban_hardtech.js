// Staging preset — family G · urban_hardtech.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// contract 深度：不含 grandHook / protagonist / starterItem / starterArt / volumePlan。
// 家族注记（硬核科技家族）：技术要具体到原理、良率与成本，钱要具体到来源、
// 用途与剩余时间；不得用系统或外挂直接给出成熟配方。
const TEMPLATE_urban_hardtech = {
  id: 'urban_hardtech',
  title: '硬核科技 / 学霸创业',
  tagline: '固态电解质 · 中试线 · 两年对赌',
  depth: 'contract',
  genreMain: '都市',
  genreTags: '商战, 硬核考据, 智商在线, 群像伙伴',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同类创业文靠系统发配方，这套靠公开论文里的失效数据反推工艺窗口——钱从哪来、烧到哪一步，全写清楚。',
  selling_points: [
    '每一项技术都写清原理、良率与单瓦时成本',
    '融资、对赌与专利封锁全部带具体条款和数字',
    '主角赢在实验记录本而不是灵光一现',
    '对手用专利和验证通道卡人，不搞人身威胁',
  ],
  reader_promises: [
    '每次技术推进都给出可核对的实验条件与良率变化',
    '每一笔钱都写明来源、用途与账面剩余时间',
    '专利与合同里的每一条苛刻条款都会在后文以具体冲突兑现',
  ],
  taboo: [
    '用系统或外挂直接给出成熟配方',
    '把同行写成只会抄袭的无脑反派',
    '让融资靠一次饭局上的贵人点头就解决',
  ],
  strategic_spine: '以博士三年级生手上的固态电解质配方为起点，用公开失效数据反推工艺窗口，靠最小试产批量换车企验证机会，在专利封锁与对赌期限之间把中试线做成第一条能上车的产线。',
  premise: '[诱因] 课题组唯一的在研项目被导师带走，实验室只剩一台借来的电镜和半柜子废片 → [主角] 材料学博士三年级生陆铮 → [当下欲望] 用自己那版固态电解质配方在两年内跑通一条能量产的中试线 → [特有策略] 拿公开论文里的失效数据反推配方与烧结窗口，再用最小试产批量去换车企的装车验证机会 → [核心阻力] 三家同行已把电解质核心专利连同车企的独家验证通道一起锁死 → [失败代价] 中试线烧完全部融资仍不达标，就要按对赌条款把配方以违约价抵给专利方。',
  audience: '喜欢看具体技术细节、融资条款与实验室管理，对「凭灵感顿悟」不耐烦的都市创业文读者',
  firstChapter: {
    title: '第一章 被搬空的实验室',
    follow_goal: '让读者在第一章就看清楚主角手上是什么配方、缺多少钱，并且想看他拿什么换到第一次装车验证机会',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_urban_hardtech)
