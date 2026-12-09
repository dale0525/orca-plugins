// Staging preset — family G · comedy_delusion.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_comedy_delusion = {
  id: 'comedy_delusion',
  title: '反向迪化 / 我真不是高人',
  tagline: '撑了一把伞 · 被喊了三年先生 · 越解释越像',
  depth: 'full',
  genreMain: '喜剧·轻小说',
  genreTags: '反向迪化, 迪化误解, 沙雕日常, 脑洞吐槽, 误会流, 轻松幽默',
  targetScale: 'standard',
  batch: 1,
  differentiator: '别人靠变强立足，他靠解释失败立足：主角每一句实话都被读成机锋，全书唯一不增长的是他的实力，唯一持续增长的是别人的脑补。',
  selling_points: ['每章一个被误读的名场面', '女主是唯一不信他、也唯一知道真相的人', '三大势力靠互相脑补维持平衡', '笑点全由台词触发，不靠旁白硬挠'],
  reader_promises: [
    '每次迪化都写明是谁、依据哪句话脑补出了什么结论',
    '主角的实力从头到尾没有增长，能不动手就不动手',
    '每个笑点都由具体台词触发，不靠旁白抖机灵',
    '每卷至少有一次脑补直接改变了势力格局',
  ],
  taboo: [
    '让主角在关键一战里突然真的会武功',
    '用旁白直接告诉读者这很好笑',
    '让女主也加入无脑吹捧的行列',
    '用误会解决一切却不交代误会的具体成因',
  ],
  strategic_spine: '以一间撑不过月底的旧书店为据点，靠越解释越坐实的反向迪化被动成为江湖共主，全程不出手，只用一本正经的实话和店里的旧书把三大势力摆平。',
  premise: '[诱因] 随手替一个淋雨的客人撑了把伞，那人当场跪下喊他先生 → [主角] 只想把自家旧书店安稳开到月底的普通店主沈砚 → [当下欲望] 卖完最后一批旧书，别被卷进任何江湖事 → [特有策略] 用最实在的大白话解释自己真的不会武功，结果每句实话都被解读成深不可测的隐喻 → [核心阻力] 越解释越坐实身份的江湖共识，以及借他名头互相牵制的三大势力 → [失败代价] 一旦被拆穿是普通人，三家这些年的账都会算到他头上，书店和师侄都保不住。',
  audience: '喜欢反向迪化、沙雕日常、靠反差与吐槽解构江湖的轻小说读者',
  grandHook: {
    title: '书店后墙那扇从没打开过的门',
    description: '全江湖都认定那扇门后藏着前朝武库，只有他自己知道，门后堆的是前任店主留下的三百斤旧日历。',
  },
  protagonist: {
    id: 'shen_yan',
    name: '沈砚',
    role: '旧书店店主 / 全江湖认证的「先生」',
    capabilities: ['一张能把实话说到没人信的脸', '凡古籍残卷都能报出年份与版本', '极度擅长打圆场'],
    aliases: ['先生', '砚公', '那位'],
    personality: ['怕麻烦怕到出名', '嘴笨但心软', '实在躲不过就顺着演'],
    appearance: '一身洗旧的灰布长衫，袖子总挽到小臂，手里常年拿着一把掸子',
    speech_style: '说话又慢又白，爱拿天气和书价打比方，越解释别人越信',
  },
  starterItem: {
    name: '前任店主留下的铜锁账本',
    tier: 'mystery',
    category: 'legacy',
    capabilities: ['记着全城半数人物的欠书钱与人情往来', '每一笔旁边都有一句看不懂的批注'],
    constraints: ['账本只认本人，旁人翻开只能看见白页'],
    description: '牛皮封面的旧账本，铜锁早就锈死，翻开来全是密密麻麻的人名与书价。',
  },
  starterArt: {
    name: '越解释越像高人',
    tier: 'mystery',
    cost: ['每解释一次就坐实一层身份，往后越难抽身'],
    counter: ['一旦遇上完全不听他说话、直接动手的人就彻底没用'],
    description: '一种关不掉的本事：他越说自己不会武功，围着他的人越确信他在藏拙。',
  },
  volumePlan: [
    {
      title: '第一卷 一把伞的代价',
      narrative_goal: '把伞借出去之后努力澄清自己不是高人，结果全城都认定他是隐世大宗师',
      ending_hook: '三大势力同时派人来书店排队买书，其实都是来看他',
      climax_promise: '在书店门口用「我今天只卖书」一句话逼退上门找事的江湖人',
      climax_stakes: '赢则书店续上半年房租且没人敢来砸店，输则书店当街被拆、师侄被抓去当人质',
      climax_range: '8-12',
    },
    {
      title: '第二卷 旧日历与武库',
      narrative_goal: '想办法证明后墙门后不是武库，结果越证明越像在守密',
      ending_hook: '门被撬开一条缝，掉出来的一页旧日历被人当成藏宝图拓走',
      climax_promise: '在众人围观下打开那扇门，用三百斤旧日历把一场灭门局变成笑话',
      climax_stakes: '赢则三大势力当面收手、书店成中立之地，输则被认定私藏武库、三方合围',
      climax_range: '24-30',
    },
    {
      title: '第三卷 师侄与江湖',
      narrative_goal: '把被卷进来的师侄捞出来，顺手替一场门派之争做个和事佬',
      ending_hook: '师侄回来后开始学他说话，全城又多出一个「小先生」',
      climax_promise: '在两大门派的对峙场上用一句「你们先算算这笔账」让双方各自退兵',
      climax_stakes: '赢则捞回师侄并让两派欠他一份人情，输则师侄被推上台顶罪、书店被牵连查封',
      climax_range: '46-54',
    },
    {
      title: '第四卷 三家的账本',
      narrative_goal: '被推成三家共主之后，被迫真的去管一摊江湖事',
      ending_hook: '他的铜锁账本上多出一行不是他写的批注：第四位先生',
      climax_promise: '在同盟大会上用满桌旧账把三家私下的交易念个底朝天',
      climax_stakes: '赢则三家罢兵、他从此可以合法地只卖书，输则被三家联手推成替罪之人',
      climax_range: '70-80',
    },
    {
      title: '第五卷 我真不是高人',
      narrative_goal: '当着整个江湖拆穿自己是个普通人，同时保住书店和所有人',
      ending_hook: '散场之后，那扇后墙的门自己开了一条缝',
      climax_promise: '在千人围观的场子上把自己这些年说过的实话一条条念完',
      climax_stakes: '赢则所有人接受他真不是高人、书店改成书塾，输则被当成骗子清算、师侄与书店一起陪葬',
      climax_range: '96-108',
    },
  ],
  firstChapter: {
    title: '第一章 我只是借了把伞',
    follow_goal: '让读者在主角第一次解释失败、被跪着喊先生的同一章里就笑出声，急着看他还能被脑补成什么样',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_comedy_delusion)
