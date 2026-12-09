// Staging preset — family C · global_datatization. Contract depth.
// Format contract: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_global_datatization = {
  id: 'global_datatization',
  title: '全球数据化 / 概念成神',
  tagline: '世界变成可编辑的数据层 · 谁写下定义，谁就握住那条规则',
  depth: 'contract',
  genreMain: '科幻',
  genreTags: '全球异变, 数据灵魂, 序列进化, 智商在线, 幕后黑手, 硬核考据',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同题材靠打怪堆数值变强，这套靠「给世界写下一条别人没写过的定义」变强——每一次晋升都是一次规则的重新命名，署名权就是神格。',
  selling_points: [
    '成神路径不是杀怪，是抢在别人前面为现象命名',
    '每一条被写下的定义都会立刻产生可验证的世界反应',
    '主角靠档案员的词条与引用功底做降维打击',
    '定义者之间的斗争全部发生在文本与注释里',
  ],
  reader_promises: [
    '每一次定义生效都在正文里给出可观察的现象与影响范围',
    '每一条被写入的词条都交代署名者、生效时间与冲突条款',
    '任何一次删改都会让前文出现过的事实同步改变',
  ],
  taboo: [
    '不写主角靠系统直接赠送顶级词条一步封神',
    '不让定义生效脱离署名权与仲裁会的审查',
    '不把词条战斗写成纯数值对轰',
    '不让已写下的定义在后续章节被无声无息地推翻',
  ],
  strategic_spine: '以档案员对词条、引用与注释的敏感度为唯一优势，抢在仲裁会之前为尚未被命名的现象写下定义并取得署名权，再用注释里的从属关系把十二位定义者的神格彼此拆开。',
  premise: '[诱因] 一次全球范围的量子观测事故把现实重置成可编辑的数据层，所有人身上浮出属性面板 → [主角] 事故当夜在大学档案室给旧报纸做数字化的临时工祝晓 → [当下欲望] 在定义固化之前把自己从无属性杂项里捞出来，拿到一个能长期存活的身份 → [特有策略] 用档案员对词条、引用与注释的敏感，抢先给尚未被命名的现象写下定义并锁定署名权 → [核心阻力] 由最早成名的十二位定义者组成的词条仲裁会，他们靠删改他人词条固化自己的神格 → [失败代价] 名字被从词条里划掉后当场失去形体，连记忆都会被重新归档成别人的注脚。',
  audience: '喜欢设定流、规则博弈与概念战，能接受慢热铺垫与文本推演的连载读者',
  firstChapter: {
    title: '第一章 杂项：无属性（编号 0）',
    follow_goal: '让读者在第一章就看出这个世界的强弱取决于谁先写下定义，并急着看一个连属性都没有的档案员怎么抢到第一条署名',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_global_datatization)
