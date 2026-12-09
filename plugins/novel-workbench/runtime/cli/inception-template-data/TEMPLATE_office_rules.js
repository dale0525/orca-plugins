// Staging preset — family D · D5 office_rules. Contract depth, short.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only. Contract depth carries no
// grandHook / protagonist / starterItem / starterArt / volumePlan.
const TEMPLATE_office_rules = {
  id: 'office_rules',
  title: '公司怪谈 / 职场规则流',
  tagline: '员工手册即规则 · 走完流程就能活到发薪日',
  depth: 'contract',
  genreMain: '无限流·规则怪谈',
  genreTags: '规则怪谈, 死亡惩罚, 苟道流, 智商在线, 群像伙伴, 极致压迫',
  targetScale: 'short',
  batch: 2,
  differentiator: '同样写规则怪谈，这套的对抗工具是公司流程本身：主角靠打卡、抄送、审批这些合规动作把怪谈的判定卡在流程节点上，胜负取决于制度有没有走完。',
  selling_points: ['一本可逐条引用的《员工守则》', '用 OA 流程与邮件抄送反制清算', '每章一次「合规即保命」的操作', '人事部随时签发新规制造压力'],
  reader_promises: [
    '每一条被主角引用的守则条款都在前文原文出现过，读者可以逐条核对',
    '人事部每一次签发新规都写明生效时间与适用范围',
    '主角每一次脱身都能对应到一个走完的流程节点或一份留存的凭证',
    '关键线索必然前置，不靠临时引入新设定结案',
  ],
  taboo: [
    '用「主角突然想起守则还有一条没提过」来解决死局',
    '把同事写成只会尖叫拖后腿、没有自己考核指标的背景板',
    '让人事部在没有利益理由的情况下随意加害主角',
    '把怪谈写成与公司制度无关的纯鬼怪，抽掉规则对抗的骨架',
  ],
  strategic_spine: '把怪谈的判定卡在流程节点上：只要在时限内走完审批、抄送到位并留下凭证，非办公时段就不能对他启动清算。守则是成文且可被逐条引用的，例如「一、十八点整前必须完成当日审批流；二、十八点后不得单独留在工位，如需加班须有第二人在场并抄送人事；三、收到主题为《关于你的评估》的邮件时，不得回复、不得转发，只可标记为已读」。三条规则互相咬合，全书始终盯着这一版守则比上一版新增了哪一条。',
  premise: '[诱因] 入职第三天，工位上多出一本封面印着他工号的《员工守则》修订版 → [主角] 试用期行政助理程小满 → [当下欲望] 在转正评估之前弄清公司到底在清算什么，并且活到发薪日 → [特有策略] 把怪谈的判定卡在流程节点上，用打卡、审批与邮件抄送把每一次清算拖成制度上的不合规 → [核心阻力] 有权随时签发新规、并把已完成合规动作追溯认定为违规的行政人事部 → [失败代价] 试用期评估判为不合格，工牌作废并于当日被归档进人事档案。',
  audience: '喜欢规则怪谈与职场黑色幽默、享受逐条抠守则字眼、要求篇幅短而密的读者',
  firstChapter: {
    title: '第一章 印着工号的员工守则',
    follow_goal: '让读者在第一章拿到守则原文并看懂「合规就能保命」，同时看见主角第一次靠流程节点拖过十八点',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_office_rules)
