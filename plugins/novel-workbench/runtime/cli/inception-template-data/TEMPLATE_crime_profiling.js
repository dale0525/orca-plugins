// Staging preset — family D · D3 crime_profiling. Full depth.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_crime_profiling = {
  id: 'crime_profiling',
  title: '刑侦侧写 / 连环命案',
  tagline: '侧写报告就是钓饵 · 每一版都有人先读过',
  depth: 'full',
  genreMain: '悬疑',
  genreTags: '侧写天赋, 犯罪心理, 连环命案, 双重反转, 智商在线, 独行侠, 极致压迫',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同样是刑侦追凶，这套的战场是主角自己写的报告：凶手能读到每一版侧写，主角必须故意写错一份，再从对方的规避方向里把人钓出来。',
  selling_points: ['每份侧写都写明依据的行为证据', '主角主动写错报告来做局', '凶手按报告反向修正手法', '每次误判都当场复盘错在哪一步'],
  reader_promises: [
    '每一条指向凶手的物证都在案发当章被读者看到过，作者不会在解谜章才补写',
    '主角的每一条侧写结论都同时给出依据的行为证据条目，结论与依据一起出现',
    '每卷至少有一次侧写被证伪，并写明错在哪一步推理',
    '关键线索必然前置，不靠临时引入新设定结案',
  ],
  taboo: [
    '用「凶手其实有双重人格」临时解释他前后行为不一致',
    '让法医或技术科在最后一章才发现早该发现的关键证据',
    '把被害人写成只为推动剧情而存在的工具人',
    '让主角凭直觉锁定凶手，却不给出任何可复核的行为证据',
  ],
  strategic_spine: '把侧写报告本身当成战场：先用可公开的部分把行为证据链条摆到台面上，再故意投放一版写错的侧写，从凶手规避的方向反推他的身份与信息来源；全书以报告版本号推进，每卷都要收回一次上一版的错。',
  premise: '[诱因] 第三具尸体的摆放方式与前两案截然不同，却用了同一个只有警方才知道的现场细节 → [主角] 市局行为分析组侧写师秦砚 → [当下欲望] 在下一个满月之前锁定凶手，阻止第四起命案 → [特有策略] 把每一版侧写报告当成可控的钓饵，故意写错一版投放给内部人，再从对方的规避方向反推其身份 → [核心阻力] 能调阅全部卷宗与侧写报告、按报告逐条修正手法的内部复核人 → [失败代价] 第四具尸体就是他为了做局而写进报告里的那名证人。',
  audience: '喜欢线索公平、看重推理可复核性、不满足于天才直觉破案的刑侦悬疑读者',
  grandHook: {
    title: '第一份侧写报告是谁退回的',
    description: '退回批注只有一行「写得太准了」，笔迹与三年前那宗已结案卷宗的批注完全相同——而写批注的人当时已经下葬。',
  },
  protagonist: {
    id: 'qin_yan',
    name: '秦砚',
    role: '市局行为分析组侧写师 / 前犯罪学讲师',
    capabilities: ['行为证据侧写', '现场行为重建', '跨案作案手法比对'],
    aliases: ['秦老师', '写报告的那个'],
    personality: ['对结论负责到偏执', '不轻易共情但记得住每个死者的名字', '讨厌没有依据的直觉'],
    appearance: '熨得平整的深色衬衫，随身一只磨破角的卷宗提袋，右手小指因旧伤无法完全伸直',
    speech_style: '说结论必带依据，习惯用「第一、第二」分条',
  },
  starterItem: {
    name: '沉默者档案',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['按作案手法对未破命案做横向对照', '逐案记录现场的行为特征条目'],
    constraints: ['只收录已归档的公开卷宗信息，无法凭空补出卷宗里没有的细节'],
    description: '牛皮纸封面的活页本，扉页写着十二个被害人的名字，每个名字后面留着一行空白——他说那一行留给凶手。',
  },
  starterArt: {
    name: '行为证据侧写法',
    tier: 'yellow',
    cost: ['每次做高精度侧写需要连续四十小时不眠，此后两天判断力显著下降'],
    counter: ['现场被伪造或污染时，侧写会自信地指向错误方向'],
    description: '从作案选择反推人格结构的技艺：管住什么、留下什么、绕开什么，三种取舍合起来就是一张脸。',
  },
  volumePlan: [
    {
      title: '第一卷 第三具尸体',
      narrative_goal: '确认三起案件的关联，并发现自己去年的侧写报告被内部人逐条读过',
      ending_hook: '第四起案件的预告被寄到了行为分析组的内部邮箱',
      climax_promise: '用一份故意写错方向的简报逼凶手改动他原本固定的手法',
      climax_stakes: '赢则锁定凶手的信息来源层级，输则那名证人在满月之前被杀',
      climax_range: '12-16',
    },
    {
      title: '第二卷 错误的那一版',
      narrative_goal: '主动放出一版写错的侧写，把凶手从暗处引出来一次',
      ending_hook: '错误版本里唯一正确的那句话，被对方圈了出来',
      climax_promise: '在废弃厂区用错误侧写留下的空档截住凶手',
      climax_stakes: '赢则拿到凶手留在现场的一处痕迹，输则负责布控的两名同事殉职',
      climax_range: '30-36',
    },
    {
      title: '第三卷 卷宗室的夜晚',
      narrative_goal: '排查有权限接触报告的内部人，把范围缩到三个人',
      ending_hook: '三人中有一人的值班记录，恰好与三起案件的案发夜完全错开',
      climax_promise: '在卷宗室当场对质，逼出内部人第一次说谎',
      climax_stakes: '赢则内部人的身份暴露，输则秦砚被停职并交出全部卷宗',
      climax_range: '52-60',
    },
    {
      title: '第四卷 已结案的人',
      narrative_goal: '重开三年前那宗已结案的旧案，追查写批注的人到底是谁',
      ending_hook: '旧案结案报告的署名一栏，被人用同一种笔迹改过一次',
      climax_promise: '在听证会上公开旧案卷宗与笔迹比对结果',
      climax_stakes: '赢则旧案重启、内鬼失去保护伞，输则旧案被永久封存、证人全部改口',
      climax_range: '74-84',
    },
    {
      title: '第五卷 第四起',
      narrative_goal: '在满月前一夜完成最后一次侧写，把凶手从自己人里拽出来',
      ending_hook: '凶手的作案动机指向秦砚十二年前讲的第一堂课上的一句话',
      climax_promise: '用一份故意留了错字的侧写，把凶手引到唯一没有出口的现场',
      climax_stakes: '赢则连环案终结、十二个名字补上最后一行，输则第四具尸体是他自己',
      climax_range: '98-108',
    },
  ],
  firstChapter: {
    title: '第一章 三具尸体的同一个细节',
    follow_goal: '让读者在第一章看见侧写是怎么从行为证据里长出来的，并在章末意识到凶手的知识来源就在警队内部',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_crime_profiling)
