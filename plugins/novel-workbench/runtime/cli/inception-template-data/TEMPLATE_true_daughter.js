// Staging preset — family F · true_daughter.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_true_daughter = {
  id: 'true_daughter',
  title: '真假千金 / 绝不原谅虐渣',
  tagline: '抱错二十年 · 回门不认亲 · 只认账',
  depth: 'full',
  genreMain: '女性复仇',
  genreTags: '真假千金, 虐渣打脸, 绝不原谅, 觉醒自立, 掌控家业, 智商在线',
  targetScale: 'standard',
  batch: 1,
  differentiator: '别人的真假千金争的是「谁才是亲生的」，这本争的是「二十年的抚养费和精神损害该由谁付」——主角回门第一天就在取证，走的是民事账，不是眼泪账。',
  selling_points: ['回归豪门第一天就开始录音取证', '每一笔被克扣的钱都留着白纸黑字', '养女的每次陷害都留下可当庭出示的反证', '不靠认亲靠判决书翻盘'],
  reader_promises: [
    '每一次当众打脸都发生在主角拿到书面证据之后，不靠巧合和运气',
    '养女设下的每个圈套都在前文交代过手法，读者能提前看见破绽',
    '每卷至少完成一次可查证的资产或身份回收',
    '感情线不换取原谅，任何一次心软都必须付出明确的剧情代价',
  ],
  taboo: [
    '让主角为了推进感情原谅参与调换婴儿的养母',
    '用「其实早就知道你是亲生的」消解二十年的隐瞒',
    '让主角靠亲生父亲的一句宠爱解决法律纠纷',
    '把姐妹冲突写成争夺同一个男人',
  ],
  strategic_spine: '以被抱错的真千金身份回到姜家，不打认亲牌，只用二十年的汇款存根、录音和鉴定报告把每一笔侵占做成可立案的证据，逐卷收回身份、资产和姓氏。',
  premise: '[诱因] 一份错换婴儿的鉴定报告把在便利店上夜班的姜晚推回姜家 → [主角] 在姜家门外长了二十年、替人背了二十年债的亲生女儿姜晚 → [当下欲望] 拿回被顶替的户籍、学费和母亲留下的那间铺子 → [特有策略] 从回门第一天起给每次谈话录音、每笔抚养支出留字据，把自己做成姜家的债权人 → [核心阻力] 握着姜家财务章和全部旧账的养母周慧兰与她常年合作的律师团队 → [失败代价] 败诉后她不只拿不回户籍，还要替姜家背下三百万的连带担保。',
  audience: '喜欢真假千金、绝不原谅、靠证据和账本打脸的女频复仇读者',
  grandHook: {
    title: '那本被烧掉一半的出生登记簿',
    description: '姜家老宅的保险柜里留着半本出生登记簿，被烧掉的那页正是姜晚出生当天的记录，而补上那一页的人至今还在姜家领工资。',
  },
  protagonist: {
    id: 'jiang_wan',
    name: '姜晚',
    role: '被抱错的真千金 / 便利店夜班店员',
    capabilities: ['过目不忘的账目记忆', '三年夜班练出的看人本事', '自己考下来的会计初级证'],
    aliases: ['晚晚', '姜家那个假的'],
    personality: ['不哭穷也不诉苦', '记仇但不急性子', '只信白纸黑字'],
    appearance: '常年洗到发白的牛仔外套，右手食指因为点钞磨出一层薄茧',
    speech_style: '先摆事实再给结论，从不说「你信我」',
  },
  starterItem: {
    name: '母亲的旧铁皮饼干盒',
    tier: 'mortal',
    category: 'legacy',
    capabilities: ['装着二十年的汇款存根与母亲手写的账页', '盒底压着一枚姜家老宅的备用钥匙'],
    constraints: ['一旦被姜家人发现就会被强行拿走，只能随身携带'],
    description: '锈迹斑斑的铁皮饼干盒，打开时有一股旧纸币和樟脑混在一起的味道。',
  },
  starterArt: {
    name: '账目复盘术',
    tier: 'yellow',
    cost: ['每复盘一笔大额流水就要熬一个通宵，连续透支后判断会出错'],
    counter: ['遇到完全不走账的现金交易就抓不到痕迹'],
    description: '把二十年的流水在脑子里重排成一棵树，任何一笔对不上的小数点都会跳出来。',
  },
  volumePlan: [
    {
      title: '第一卷 回门不入席',
      narrative_goal: '在姜家的认亲宴上被当众验明身份后离席，同时拿到第一份关键存根',
      ending_hook: '养母周慧兰连夜叫会计改掉了三年前的账',
      climax_promise: '在认亲宴上当着所有亲戚念出母亲当年的汇款单号',
      climax_stakes: '赢则保住母亲留下的铺子，输则被姜家以诈骗认亲反告并拘留',
      climax_range: '10-14',
    },
    {
      title: '第二卷 户籍与学费',
      narrative_goal: '靠字据和学校档案把被顶替的学籍要回来',
      ending_hook: '教育局档案里那份改名申请书的签名不是母亲的字',
      climax_promise: '在学籍听证会上拿出养女顶替入学的原始申请单',
      climax_stakes: '赢则拿回学籍并让养女失去保研资格，输则二十年的学费被定性为自愿赠与',
      climax_range: '28-34',
    },
    {
      title: '第三卷 铺子地契',
      narrative_goal: '用老宅的备用钥匙找出母亲当年的房契与借据',
      ending_hook: '借据上的担保人正是姜家现在的当家人',
      climax_promise: '在债权人会上当场出示借据并要求姜家还钱',
      climax_stakes: '赢则铺子过户到自己名下，输则被姜家以侵占家产为由送进派出所',
      climax_range: '52-60',
    },
    {
      title: '第四卷 财务章的账',
      narrative_goal: '混进姜家公司做账，摸清养母挪用的完整链条',
      ending_hook: '她从凭证里翻出一张写着亲生父亲名字的空壳公司发票',
      climax_promise: '在年度审计会上把三套账并排投在幕布上',
      climax_stakes: '赢则追回被侵占资产并拿到姜家话语权，输则被以商业窃密送进看守所',
      climax_range: '78-88',
    },
    {
      title: '第五卷 出生登记簿',
      narrative_goal: '查清当年错换的经手人，把这桩家事做成公诉案',
      ending_hook: '登记簿上补写那一页的人，正是养母的姐姐',
      climax_promise: '在庭审上与养母对质并念完母亲留给她的最后一页账',
      climax_stakes: '赢则错换真相公开、姜晚改回本姓，输则二十年证据被判定为非法取证而全部作废',
      climax_range: '104-116',
    },
  ],
  firstChapter: {
    title: '第一章 认亲宴上的第七双筷子',
    follow_goal: '让读者在主角被当成冒牌货赶下桌的同一章里看见她掏出存根反手记账，急着看她怎么把这家人一笔一笔算清',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_true_daughter)
