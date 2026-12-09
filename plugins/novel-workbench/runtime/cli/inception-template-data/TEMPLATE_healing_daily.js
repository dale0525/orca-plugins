// Staging preset — family G · healing_daily.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// contract 深度：不含 grandHook / protagonist / starterItem / starterArt / volumePlan。
// 家族注记（治愈日常家族）：慢生活、低冲突，矛盾只允许来自人情与账本，
// 不允许空降反派或恶意收购者。
const TEMPLATE_healing_daily = {
  id: 'healing_daily',
  title: '治愈日常 / 小镇经营',
  tagline: '外婆的小旅店 · 只剩三位客人 · 一年还清贷款',
  depth: 'contract',
  genreMain: '喜剧·轻小说',
  genreTags: '治愈经营, 日常流, 温馨治愈, 轻松幽默, 群像伙伴',
  targetScale: 'short',
  batch: 2,
  differentiator: '没有反派也没有大事件，这套的钩子是「下一位客人带着什么怪癖进门」——冲突全部来自人情与账本。',
  selling_points: [
    '开局一家只剩三位客人的海边小旅店',
    '每位客人的怪癖都被写成一条可执行的改造需求',
    '冲突靠人情与账目解决，不动刀不见血',
    '菜单与房型按月升级，变化看得见摸得着',
  ],
  reader_promises: [
    '每章至少有一位客人被记住名字和他固定要的那一口口味',
    '每次经营改善都用流水、翻台数或回头客人数写出可核对的变化',
    '任何矛盾都在当章之内以一场对话收束，不拖到下一章',
  ],
  taboo: [
    '为制造冲突空降一个反派或恶意收购者',
    '让笑点建立在贬低具体真人群体上',
    '用「一夜爆红」跳过经营积累的过程',
  ],
  strategic_spine: '以接手外婆亏本小旅店的外来者身份，把客人的怪癖逐条变成经营改造，用一年时间把这家店做成小镇自己人也舍不得它关门的地方。',
  premise: '[诱因] 外婆去世后留下一家只剩三位客人的海边小旅店和一笔一年期贷款 → [主角] 在大城市连砸三个项目的前产品经理林晚 → [当下欲望] 用一年时间把这家亏本旅店做成小镇人自己愿意来的地方 → [特有策略] 把每位客人的怪癖写成一条产品需求，靠改菜单、改房型一个月攒一批回头客 → [核心阻力] 小镇早已成型的熟人规矩：外来人做任何改动都得先过人情这一关 → [失败代价] 一年内还不上贷款就必须卖掉旅店，外婆的名字也会被从门牌上摘下来。',
  audience: '想在通勤或睡前读一段低冲突、有人情味的慢生活，不需要爽点刺激的读者',
  firstChapter: {
    title: '第一章 只剩三位客人的旅店',
    follow_goal: '让读者在第一章就喜欢上这家旅店和那三位老客人，并且想知道推开门的下一位新客人是谁',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_healing_daily)
