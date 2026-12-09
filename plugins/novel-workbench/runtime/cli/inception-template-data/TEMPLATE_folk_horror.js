// Staging preset — family D · D2 folk_horror. Full depth.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_folk_horror = {
  id: 'folk_horror',
  title: '民俗克苏鲁 / 纸扎风水',
  tagline: '纸扎替身 · 名册索命 · 形制即法',
  depth: 'full',
  genreMain: '悬疑',
  genreTags: '民俗惊悚, 通灵, 双重反转, 硬核考据, 致郁暗黑, 独行侠',
  targetScale: 'standard',
  batch: 1,
  differentiator: '同样写民俗惊悚，这套的解法是照着旧谱把东西扎出来：主角的胜负手是形制对不对、纸人的名字写没写对，而不是法器强弱或胆子大小。',
  selling_points: ['一门能自圆其说的纸扎手艺', '每卷一次按形制完成的以假换真', '旧例与名册年年回收伏笔', '没有法器与神通，全靠手艺和考据'],
  reader_promises: [
    '每一次镇邪都当场写明依据的是《糊纸形制谱》第几条形制，读者可以回翻对照',
    '被献祭者的名字必然在此前出现过的名册或祠堂牌位上，绝不凭空多出一个受害者',
    '纸扎的每一件成品都写清用了什么材料、什么时辰，代价当场可见',
    '关键线索必然前置，结案所需的信息都在读者已经看过的场景里出现过',
  ],
  taboo: [
    '用「神佛托梦直接告知真相」代替查证与考据',
    '把镇祠会写成从头到尾疯癫、没有利益逻辑的邪教徒',
    '让主角在卷末临时捡到一件更强的法器来解决危机',
    '把闽南与潮汕的旧俗混成一锅没有出处的编造民俗',
  ],
  strategic_spine: '以形制为唯一的法术：按《糊纸形制谱》的规矩做出与活人一一对应的替身，逼邪祟按形制认领纸人；每卷主角都要先弄清一条形制规矩，再用这条规矩把献祭名册上的一个名字换下来。',
  premise: '[诱因] 替镇上扎完最后一具替身纸人后，献祭名册上出现了他自己的名字 → [主角] 纸扎铺第三代、靠糊纸吃饭的沈烛 → [当下欲望] 在七月半祭典之前把自己的名字从名册上划掉 → [特有策略] 按《糊纸形制谱》的形制扎出与活人对应的替身，逼邪祟按形制认领纸人而不是活人 → [核心阻力] 靠旧神保镇祠香火、把持献祭名册与祭典名次的镇祠会 → [失败代价] 名字被烧进祭册，此后每逢祭典都要以自己为祭，肉身逐年纸化。',
  audience: '喜欢民俗考据与地方志质感、接受慢热压迫感、反感法器流与神通流的悬疑读者',
  grandHook: {
    title: '名册上第一个名字是谁涂掉的',
    description: '被墨涂死的那一格，透光能看出笔迹与沈烛自己的字一致，而那一页的落款年份早于他出生三十年。',
  },
  protagonist: {
    id: 'shen_zhu',
    name: '沈烛',
    role: '纸扎铺第三代 / 糊纸匠',
    capabilities: ['糊纸形制（篾骨、纸面、开脸三道工序）', '看香火辨祠产归属', '替身命名与改名的笔法'],
    aliases: ['阿烛', '糊纸的'],
    personality: ['手比嘴快', '认死理不认人情', '对死者比对活人客气'],
    appearance: '常年一身浆糊味的靛蓝短打，右手食指有一道被篾条划开的旧疤，指甲缝里洗不掉浆糊',
    speech_style: '说事只讲工序与规矩，从不寒暄',
  },
  starterItem: {
    name: '断头篾刀',
    tier: 'mystery',
    category: 'artifact',
    capabilities: ['剖开的篾条能显出被扎过的形制轮廓', '在被划掉的名字上留下纸屑'],
    constraints: ['每天只能动用一次，用后掌心会多出一层薄纸般的死皮'],
    description: '刀身断过一截又被接上，握柄缠着褪色的红绳——按铺里的规矩，接过死人活的篾刀不能换柄。',
  },
  starterArt: {
    name: '糊纸形制谱',
    tier: 'yellow',
    cost: ['每扎成一具替身，身上会多一处纸化：先是皮肤发脆，再是关节作响'],
    counter: ['活人的血或眼泪沾上纸面，形制立即失效，纸人会被认成废纸'],
    description: '手抄的形制谱，一页一形：扎什么、几时扎、脸上开几分开，错一处就成了给邪祟的请帖。',
  },
  volumePlan: [
    {
      title: '第一卷 纸人索名',
      narrative_goal: '弄清替身纸人为什么会认领活人的名字，把第一条形制规矩学到手',
      ending_hook: '名册上第二个名字是他母亲，可母亲的丧事是他亲手办的',
      climax_promise: '在祠堂门口用一具写错名字的纸人反锁住来索名的东西',
      climax_stakes: '赢则保住自己与母亲的名字，输则当场被认作替身烧掉',
      climax_range: '12-16',
    },
    {
      title: '第二卷 形制谱残页',
      narrative_goal: '补齐《糊纸形制谱》被撕掉的四页，弄懂开脸这一步为什么不能照着活人画',
      ending_hook: '残页背面画着一张没有脸的人形，画旁写着他的小名',
      climax_promise: '用一具缺了开脸的替身骗过镇上的收魂队',
      climax_stakes: '赢则拿回被撕的四页形制谱，输则整条街的纸扎都被没收充作祭品',
      climax_range: '30-36',
    },
    {
      title: '第三卷 七月半',
      narrative_goal: '赶在祭典当夜把名册上的人换下来，第一次正面去动献祭名单',
      ending_hook: '祭典上抬出去的花车比往年多了一辆，车里坐着的是活人',
      climax_promise: '在祭典游神的队伍里用替身顶下三个名字',
      climax_stakes: '赢则当夜名册少三个名字，输则整支游神队伍被旧神一并收走',
      climax_range: '52-60',
    },
    {
      title: '第四卷 镇祠会',
      narrative_goal: '掀开镇祠会与旧神之间的香火账，把私仇变成全镇的公案',
      ending_hook: '账本上有一笔支出，写的是「买沈家第三代一具」',
      climax_promise: '在祠产大会上公开香火账与献祭名册',
      climax_stakes: '赢则镇祠会散、祭典停办，输则沈烛被逐出族谱、名字从此不许再写',
      climax_range: '74-84',
    },
    {
      title: '第五卷 旧神的形制',
      narrative_goal: '弄清旧神究竟按什么形制认人，用最后一具替身把整本名册的账了结',
      ending_hook: '扎完最后一具替身他才发现，谱上最后一条形制写的是「扎自己」',
      climax_promise: '按谱上从未用过的那一条形制，扎出一具对得上旧神的替身',
      climax_stakes: '赢则全本名册作废、活人不再被认领，输则沈烛成为旧神新的形制样板',
      climax_range: '98-108',
    },
  ],
  firstChapter: {
    title: '第一章 最后一具替身纸人',
    follow_goal: '让读者在第一章看完扎一具替身的全部工序，并在章末看见主角自己的名字出现在献祭名册上',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_folk_horror)
