// Staging preset — family F · book_villainess.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_book_villainess = {
  id: 'book_villainess',
  title: '穿书女配 / 苟命搞钱',
  tagline: '原著第五章的死者 · 三百章剧情当财经日历',
  depth: 'full',
  genreMain: '女性复仇',
  genreTags: '虐渣打脸, 觉醒自立, 掌控家业, 重生记忆, 智商在线',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同类穿书都在躲剧情，这本把剧情当财经日历：她知道哪条巷子三年后拆迁、哪只股票会在男主上市前最后一次暴跌，代价是每赚一笔就被剧情补正抹掉一段记忆。',
  selling_points: ['原著剧情直接当投资时间表用', '每笔钱都算得清本金、时点与退出方式', '躲补正靠装傻而不是硬刚', '书里每个配角都有自己的一本账'],
  reader_promises: [
    '每一笔投资都在前文写清本金、时点与退出方式',
    '剧情补正的触发条件与代价逐章明示，绝不临时改规则',
    '被抹掉的记忆必然在她自己留的账本里存有副本',
    '每卷至少完成一次可核对的资产跃迁',
  ],
  taboo: [
    '让主角为了爱情放弃已经到手的资产',
    '用「其实原著作者是她自己」一句话解决所有危机',
    '让补正规则在关键时刻临时改变以求过关',
    '把书中男主写成无条件送钱的金主',
  ],
  strategic_spine: '以注定活不过第五章的炮灰女配身份，把原著剧情当作投资日历逐笔套利，一边攒钱一边用账本对抗会抹除记忆的剧情补正，最后用自己的资产买下改写结局的资格。',
  premise: '[诱因] 一觉醒来成了原著里第五章就被推下楼梯的恶毒女配 → [主角] 熟读全书三百章、连配角台词都背得下来的温知夏 → [当下欲望] 活过第五章，并在剧情结束前攒够一辈子不用看人脸色的钱 → [特有策略] 把剧情节点当财经日历，提前吃下将来会拆迁的老巷与暴涨的旧厂股票，再用装傻避开补正 → [核心阻力] 会强行把偏离的命运拉回原轨的剧情补正，以及握着全书资源分配的书中男主陆时行 → [失败代价] 一旦被补正标记为已偏离，她会被直接写死，连存在痕迹都由剧情顺手抹掉。',
  audience: '喜欢穿书女配、苟命搞钱、用信息差与商战反打主线逻辑的女频读者',
  grandHook: {
    title: '书页边缘那行不是作者写的批注',
    description: '她第一次看到剧情补正显形时，书页边缘浮出一行红笔批注，字迹和她自己一模一样，落款日期却是全书完结之后。',
  },
  protagonist: {
    id: 'wen_zhixia',
    name: '温知夏',
    role: '穿书炮灰女配 / 原著第五章的死者',
    capabilities: ['通背全书三百章剧情与人物台词', '一眼看得出谁在演、谁在怕', '一本从零学起却格外准的资金表'],
    aliases: ['温家那个不省心的', '温小姐'],
    personality: ['怕死但更怕穷', '算账比动情快', '装傻装得毫无破绽'],
    appearance: '齐肩短发别一枚旧发卡，随身一只磨白了角的帆布包，包里永远塞着一本手写账',
    speech_style: '嘴上全是糊涂话，心里全是算计，只在账本里写真话',
  },
  starterItem: {
    name: '写满三百章剧情的软皮笔记本',
    tier: 'spiritual',
    category: 'legacy',
    capabilities: ['记录全书关键剧情节点与日期', '新发生的偏离会以红字自动浮现'],
    constraints: ['每被补正抹去一段记忆，本子上对应那几页就会变空白'],
    description: '封面磨得看不出颜色，翻开时前半本字迹工整，越往后写越急。',
  },
  starterArt: {
    name: '剧情套利眼',
    tier: 'yellow',
    cost: ['每利用一次剧情信息获利，就要被抹去一段与此事相关的记忆'],
    counter: ['剧情被中途改写过的部分不再可靠，照本下注会亏'],
    description: '把即将发生的事折算成价格与时点，看一眼就知道该在哪个月买进哪条巷子。',
  },
  volumePlan: [
    {
      title: '第一卷 活过第五章',
      narrative_goal: '用装病与借势躲开原著里那场楼梯事故，拿到第一笔本金',
      ending_hook: '楼梯没塌，可原著里死在第五章的换成了另一个配角',
      climax_promise: '在温家家宴上让本该推她的人当众摔下台阶',
      climax_stakes: '赢则活过第五章并拿到祖母留下的遗产份额，输则被补正直接抹去存在痕迹',
      climax_range: '8-12',
    },
    {
      title: '第二卷 老巷子的价格',
      narrative_goal: '吃下即将拆迁的旧巷两间铺面，把本金翻三倍',
      ending_hook: '替她牵线的中人背后，站着书中男主陆时行的秘书',
      climax_promise: '在拆迁公告贴出前的最后一天签下两份转让契约',
      climax_stakes: '赢则拿到第一桶金和一处据点，输则本金尽失并被陆时行盯上',
      climax_range: '26-32',
    },
    {
      title: '第三卷 补正的账单',
      narrative_goal: '摸清剧情补正的触发条件，用账本给被抹去的记忆留副本',
      ending_hook: '账本上多出一行她自己没写过的红字：第三次偏离已记账',
      climax_promise: '在股东大会上用一份谁也拿不到的旧年报拆穿陆家一次假重组',
      climax_stakes: '赢则握住陆家一条资金链的把柄，输则被抹去全部剧情记忆沦为真傻子',
      climax_range: '48-56',
    },
    {
      title: '第四卷 女配的产业',
      narrative_goal: '把手里的铺面、股票与医馆整合成一条能自己转起来的现金线',
      ending_hook: '她的产业名单和原著里女主结局要接手的那份清单重合了',
      climax_promise: '在商会竞标上正面压过原著女主背后的靠山',
      climax_stakes: '赢则产业独立、不受任何男主施舍，输则全部资产被陆家以债务名义收走',
      climax_range: '74-84',
    },
    {
      title: '第五卷 改结局的价钱',
      narrative_goal: '用攒下的资产买下改写结局的资格，与补正正面谈判',
      ending_hook: '补正最后给出的条件，是让她自己写下那一章',
      climax_promise: '在全书终章的现场用自己的账本与补正交换结局归属',
      climax_stakes: '赢则重写结局并保住全部记忆，输则被写回第五章的楼梯下，干干净净地消失',
      climax_range: '100-112',
    },
  ],
  firstChapter: {
    title: '第一章 我在第五章就死了',
    follow_goal: '让读者在主角睁眼确认穿书的同一章里看见她翻开笔记本开始算日子，急着看她怎么躲过第五章',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_book_villainess)
