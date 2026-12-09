// Staging preset — family F · contract_marriage.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_contract_marriage = {
  id: 'contract_marriage',
  title: '先婚后爱 / 契约豪门',
  tagline: '三年婚约 · 三十七条附件 · 一条条改软',
  depth: 'full',
  genreMain: '言情',
  genreTags: '先婚后爱, 豪门契约, 双强互宠, 契约绑定, 身份反转, 高甜无虐',
  targetScale: 'standard',
  batch: 1,
  differentiator: '不是霸总宠妻，而是一份被两个人逐条执行的婚约：女主是工程造价师，谈婚姻像谈工程量清单，男主把感情当风险敞口——这里的甜来自条款一条条被改软，不来自误会。',
  selling_points: ['婚约条款逐条谈、逐条改', '女主靠职业能力在豪门里立住脚', '男主先动心但先守约', '全书没有一场靠误会的拉扯'],
  reader_promises: [
    '每一次感情推进都对应一条明写出来的条款变化',
    '双方越界的心动都在当章被自己承认，不留悬念过夜',
    '配角的算计都在前文亮过动机与手法',
    '每卷至少解决一个可核对的现实难题（债务、工程、继承）',
  ],
  taboo: [
    '用误会分手拖三十章',
    '让女主放弃职业身份、只当被保护的金丝雀',
    '用第三者插足制造无脑雌竞',
    '让男主一句「我养你」抹平女主的所有债务与努力',
  ],
  strategic_spine: '以三年期婚约换取母亲的治疗费，用工程造价师的专业把裴家的乱账与旧宅改建做成自己的立身之本，让这桩交易最后变成两个人自愿续签的关系。',
  premise: '[诱因] 父亲的公司一夜爆雷、母亲的靶向药还差两个疗程，一份三年期的婚约递到她面前 → [主角] 靠算量清单吃饭、从不做亏本买卖的工程造价师季明棠 → [当下欲望] 三年内还清债务并拿回被抵押的老宅，让母亲把病治完 → [特有策略] 把这段婚姻当成一个可拆解的项目来管，逐条谈妥权责、里程碑与退出条款，再用专业能力替裴家理清乱账 → [核心阻力] 裴家老爷子设下的继承对赌条款，以及把感情视作风险敞口、宁可按约行事的裴衍 → [失败代价] 违约即失去全部代偿款，老宅被拍卖，母亲的疗程中断。',
  audience: '喜欢先婚后爱、契约豪门、双强互宠且讨厌误会拖沓的女频言情读者',
  grandHook: {
    title: '婚约附件里那张旧宅改建图纸',
    description: '合同的附件里夹着一张二十年前的改建图纸，签名处是她父亲的名字，日期却正好是裴衍父亲出事的那一年。',
  },
  protagonist: {
    id: 'ji_mingtang',
    name: '季明棠',
    role: '工程造价师 / 三年婚约的代偿方',
    capabilities: ['看一眼图纸就能报出工程量与造价区间', '谈判时永远先列清单再开口', '能把一堆乱账按科目归位'],
    aliases: ['季工', '裴太太'],
    personality: ['先算账再动情', '不占人便宜也绝不白干活', '嘴很硬心很软，软在账上都写着'],
    appearance: '常年一身熨得笔挺的深灰套装，随身一只装满图纸的黑色文件夹',
    speech_style: '短句，爱用数字和条款说话，动情时会突然沉默',
  },
  starterItem: {
    name: '磨旧的施工计算器与父亲的老卷尺',
    tier: 'mortal',
    category: 'tool',
    capabilities: ['算量报价值误差不超过百分之三', '卷尺上刻着父亲当年手写的工程编号'],
    constraints: ['计算器一旦进水就再也配不到同型号', '卷尺只能拉到五米，量不了大跨度'],
    description: '计算器按键的数字已经磨白，卷尺的漆掉得只剩半边，刻度却清清楚楚。',
  },
  starterArt: {
    name: '算量清单眼',
    tier: 'yellow',
    cost: ['每算一笔大工程就要连着熬几个通宵，透支后会在关键谈判上说错数字'],
    counter: ['遇上刻意做假账的对手，清单本身救不了她'],
    description: '把一栋楼拆成一张张清单的能力，谁在她面前报虚价，她当场就能把差数报出来。',
  },
  volumePlan: [
    {
      title: '第一卷 三年为期',
      narrative_goal: '签下婚约并搬进裴家，同时立住在裴家的第一条规矩',
      ending_hook: '她在裴家旧账里发现一笔被抹掉的工程款，收款方是自家公司',
      climax_promise: '在裴家家宴上把一份虚报了三成的报价单当场拆穿',
      climax_stakes: '赢则拿到婚约首期代偿与独立账目权，输则婚约作废、母亲的治疗费断供',
      climax_range: '12-16',
    },
    {
      title: '第二卷 同住条款',
      narrative_goal: '与裴衍磨合出一套能各自安好的同居规则，同时接下手里的第一个独立工程',
      ending_hook: '裴衍深夜替她改完图纸，却把署名抹掉了',
      climax_promise: '在工地上以专业意见否掉裴家一位叔伯的偷工方案',
      climax_stakes: '赢则拿到工程主导权与裴衍第一次公开站台，输则被赶出裴家并赔上保证金',
      climax_range: '30-36',
    },
    {
      title: '第三卷 老宅改建',
      narrative_goal: '接下裴家旧宅改建，把父亲当年留下的图纸问题查清',
      ending_hook: '旧宅地基里挖出一批与父亲公司同批号的材料单',
      climax_promise: '在改建评审会上当众指出旧宅结构被人为改过',
      climax_stakes: '赢则保住老宅并逼裴家长辈交出旧档，输则背上工程事故的责任',
      climax_range: '54-62',
    },
    {
      title: '第四卷 对赌条款',
      narrative_goal: '破解老爷子设下的继承对赌，让裴衍不必靠联姻也能接位',
      ending_hook: '对赌条款的最终解释权，在一位从未露面的老股东手里',
      climax_promise: '在股东大会上用一份完整造价复盘替裴衍赢下关键一票',
      climax_stakes: '赢则裴衍接位、婚约改为自愿续签，输则裴衍出局、两人被拆分',
      climax_range: '80-90',
    },
    {
      title: '第五卷 续签',
      narrative_goal: '查清父亲公司爆雷的真相，了结债务问题，并决定这段关系要不要继续',
      ending_hook: '爆雷当天的转账记录里，有裴衍父亲的名字',
      climax_promise: '在债委会与裴家之间同时摊牌，把父亲的名誉要回来',
      climax_stakes: '赢则债务清空、两人以自愿名义续下这段婚姻，输则老宅拍卖、婚约到期各自散场',
      climax_range: '106-118',
    },
  ],
  firstChapter: {
    title: '第一章 一份附了三十七条附件的婚约',
    follow_goal: '让读者在女主翻开婚约逐条改条款的同一章里笑出来，急着看她怎么把这场交易谈成自己的项目',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_contract_marriage)
