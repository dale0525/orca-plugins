// Staging preset — family G · fanfiction_crossover.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// 原著态度（同人家族注记）：本预设要求主角在尊重原作人物既定动机与结局重量的
// 前提下改写，靠设定细节借力，而不是覆盖原作。下文出现的动漫 / 影视作品名只作为
// 「改写模式」的举例，本预设不主张任何授权、官方关系或商用许可。
const TEMPLATE_fanfiction_crossover = {
  id: 'fanfiction_crossover',
  title: '同人综漫 / 影视改写',
  tagline: '原作结局之后 · 救一个必死的人 · 世界会补刀',
  depth: 'full',
  genreMain: '同人',
  genreTags: '综漫, 影视改写, 原著改写, 世界线偏移, 群像互动, 智商在线, 群像伙伴',
  targetScale: 'standard',
  batch: 1,
  differentiator: '同类同人比的是「我比原主角强」，这套比的是「能不能在不惊动剧情惯性的前提下救下一个必死的人」——救下一个，世界就补一刀。',
  selling_points: [
    '开局即原作结局三年后的空窗期，绕开了照抄主线的老路',
    '每一次救人都会触发一次性质不同的「补刀」',
    '原作角色按自己的动机行动，主角只能借力不能指挥',
    '每一处改写都建立在公开可查的原作细节上',
  ],
  reader_promises: [
    '每一处改写都能在前文找到对应的原作细节依据',
    '被救角色的存活状态靠具体行为变化写出来，不由旁白宣布',
    '每次「补刀」都先给可观察的征兆，再兑现代价',
  ],
  taboo: [
    '把原作角色写成只为衬托主角的工具人',
    '为爽感直接推翻原作人物既定的性格内核与死亡重量',
    '把具体动漫影视作品的名字当成可以随意取用的免费素材',
  ],
  strategic_spine: '以记得全部剧情的考据党身份进入原作结局之后的空窗期，用小事件逐点替换死亡节点，同时承担世界线补刀的反噬，把「救人」做成一场与剧情惯性的长期博弈。',
  premise: '[诱因] 穿越落在一部作品正式结局之后三年的空窗期 → [主角] 记得全部剧情细节的考据党读者苏墨 → [当下欲望] 让原作里注定死掉的那几个人活过大结局之后的第一个冬天 → [特有策略] 用考据出的设定漏洞提前布下小事件，在死亡节点前替换掉关键条件 → [核心阻力] 剧情惯性的修正力：世界会强行把该发生的死法补回来 → [失败代价] 每改掉一次死亡就要有人顶替那份死，最后一次顶替的会是他自己。',
  audience: '熟悉动漫与影视改编、享受「我比原作更懂设定」式考据乐趣的同人读者（具体作品仅作为改写模式的举例，本预设不主张任何授权或官方关系）',
  grandHook: {
    title: '世界线为什么允许被改写一次',
    description: '空窗期不是留白，而是世界线自己腾出来的修正余量；余量用完之后，补刀开始针对改写者本人。',
  },
  protagonist: {
    id: 'su_mo',
    name: '苏墨',
    role: '考据党读者 / 剧情修正对象',
    capabilities: ['原作设定与细节过目不忘', '节点推演表', '把自己伪装成路人甲的话术'],
    aliases: ['考据党', '补刀先生'],
    personality: ['爱较真', '不轻易说破', '救人心切但账算得很清'],
    appearance: '常年一件深灰连帽衫，背包里塞着写满时间节点的活页本',
    speech_style: '先引一句原作原话，再补自己的判断',
  },
  starterItem: {
    name: '世界线偏移笔记',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['标出最近一处将被补刀的死亡节点', '记下已被改写的条件'],
    constraints: ['同一节点只能标注一次，改动失败后该页字迹自行消失'],
    description: '封皮磨白的活页本，被改写过的那几页会多出一行不是他笔迹的小字。',
  },
  starterArt: {
    name: '节点替换术',
    tier: 'yellow',
    cost: ['每替换一个死亡条件，便失去一段与该角色相关的记忆'],
    counter: ['在剧情惯性最强的关键场景内无法生效'],
    description: '把致命条件的因果链拆开，再换上一个等价条件；改动越小，补刀来得越迟。',
  },
  volumePlan: [
    {
      title: '第一卷 空窗期的第一个冬天',
      narrative_goal: '在原作结局之后的空窗期站稳脚跟，第一次用考据改掉一个次要角色的死因',
      ending_hook: '被救下的人第二天以另一种方式死在同一个路口',
      climax_promise: '在原作主角团聚会的酒席上悄悄换掉那杯酒',
      climax_stakes: '赢则保住第一个被改写的节点，输则当场被世界线记成该顶替的人',
      climax_range: '6-10',
    },
    {
      title: '第二卷 补刀的规矩',
      narrative_goal: '摸清补刀的三种触发条件，第一次主动设计一次可控的替死',
      ending_hook: '笔记的空白页上浮出一行要他「还一个」的小字',
      climax_promise: '在剧场版时间线上同时救下两个人，只让补刀落空一次',
      climax_stakes: '赢则拿到补刀的规律，输则两人一起被抹去存在记录',
      climax_range: '24-30',
    },
    {
      title: '第三卷 原主角的选择',
      narrative_goal: '与原作主角正面对话，让对方在不知情的前提下自己避开一个死局',
      ending_hook: '原作主角说出一句原作里从未出现过的台词，世界线开始偏离原著',
      climax_promise: '在大结局场景的旧址上挡住补刀对原主角的第一次索命',
      climax_stakes: '赢则原主角脱离必死线，输则主角顶替其死位并被所有人遗忘',
      climax_range: '48-56',
    },
    {
      title: '第四卷 双线的缝合',
      narrative_goal: '把两条互相冲突的改编时间线接在一起，用一部作品的空窗期去补另一部的缺口',
      ending_hook: '两条线的缝合处浮出一个不属于任何原作的第三方角色',
      climax_promise: '在两条线共有的场景里同时完成两处节点替换',
      climax_stakes: '赢则两条线都留下他救下的人，输则两条线的死亡全部集中到同一夜',
      climax_range: '72-82',
    },
    {
      title: '第五卷 余量耗尽',
      narrative_goal: '在空窗期余量用尽之前，把所有被改写的人送到补刀够不到的地方',
      ending_hook: '补刀不再找替身，而是开始重写他这本笔记的第一页',
      climax_promise: '以自己为唯一节点，与剧情惯性谈一次条件',
      climax_stakes: '赢则救下的人全部活到故事之外，输则他被写回原作当一个从没存在过的角色',
      climax_range: '96-108',
    },
  ],
  firstChapter: {
    title: '第一章 结局之后的第三年',
    follow_goal: '让读者在第一章就看见主角知道谁会死、并且立刻动手改掉一个小节点，急着看世界线怎么还他一刀',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_fanfiction_crossover)
