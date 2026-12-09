// Staging preset — family D · D4 death_game. Contract depth.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only. Contract depth carries no
// grandHook / protagonist / starterItem / starterArt / volumePlan.
const TEMPLATE_death_game = {
  id: 'death_game',
  title: '生死游戏 / 大逃杀竞技',
  tagline: '赛制由观众投票生成 · 冷门都是有人在动票',
  depth: 'contract',
  genreMain: '无限流·规则怪谈',
  genreTags: '生存游戏, 死亡惩罚, 无限闯关, 智商在线, 群像伙伴, 极致压迫',
  targetScale: 'medium',
  batch: 2,
  differentiator: '同样是大逃杀，这套把规则从哪来变成主线：每一轮赛制由观众投票生成，主角靠提前交易投票权来改写下一轮规则，而不是靠更能打。',
  selling_points: ['每轮赛制由观众实时投票生成', '主角靠票型预判与投票权交易做局', '每次爆冷都能查出谁动了票', '群像选手各有利益，结盟随时可撕'],
  reader_promises: [
    '每一轮的规则都在开赛前完整公开，读者与选手同时拿到同一份文本',
    '每一次爆冷都写明庄家在哪一步动了票，绝不靠事后解释',
    '结盟与背叛必须在前两轮留下读者能注意到的行为痕迹',
    '每轮淘汰的死亡方式都能对应到已公布的赛制条文或一次判罚',
  ],
  taboo: [
    '让主角说不出规则依据，只凭直觉赌赢一整轮',
    '在终局抛出「其实还有一位隐藏选手」来改写名次',
    '把观众写成只会起哄、不影响规则走向的背景板',
    '用「选手其实早就被内定」抹掉前面每一轮做局的意义',
  ],
  strategic_spine: '把每一轮由观众投票生成的赛制当成一份可预测的赛程：用往届票型估算票权分布，在规则公布之前与选手签下投票权对赌，把赛制改到对自己与盟友有利的一侧；靠改规则而不是打硬仗活到最后一轮。',
  premise: '[诱因] 被当作陪跑补位投入第九届生死竞技，开赛前才发现每一轮赛制都由观众实时投票生成 → [主角] 退役的赛事规则解说员江隼 → [当下欲望] 撑到最后一轮，并把弟弟从往届的常驻嘉宾名单里带出来 → [特有策略] 用解说员对票型的判断在规则公布前和选手签投票权对赌，把下一轮赛制改成对自己有利的赛程 → [核心阻力] 控制票池、靠制造冷门吃差价的赛事庄家 → [失败代价] 输掉决赛后连人带名字被卖给下一届，当开场的示范靶。',
  audience: '喜欢竞技博弈与群像智斗、享受盘外招和规则交易、不接受纯武力碾压的无限流读者',
  firstChapter: {
    title: '第一章 第九届的陪跑位',
    follow_goal: '让读者在开赛章就看懂赛制可以被人投票改掉，并跟着主角完成第一次拿票型做的局',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_death_game)
