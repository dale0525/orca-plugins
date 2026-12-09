// Staging preset — family G · zhihu_short.
// Format contract for every staged file:
//   `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
//
// 模式约定（知乎体短篇家族注记）：第一人称、单一场景、单卷收束，全部反转靠
// 同一段叙述被反读一次来完成，不靠新增事件翻盘。
const TEMPLATE_zhihu_short = {
  id: 'zhihu_short',
  title: '知乎体短篇 / 极限反转',
  tagline: '一晚上 · 一个场景 · 同一段字读两遍',
  depth: 'full',
  genreMain: '喜剧·轻小说',
  genreTags: '脑洞设定, 脑洞吐槽, 误会流, 第一人称, 轻松幽默, 沙雕爆笑',
  targetScale: 'short',
  batch: 2,
  differentiator: '别人的短篇靠最后一句翻盘，这套把「写回答」本身当武器：读者先跟着第一人称误判一次，再被同一段文字反读回来。',
  selling_points: [
    '第一人称视角，读者掌握的信息和叙述者一样少',
    '反转不靠新事件，靠同一段叙述的因果顺序被倒过来',
    '全程只有一个场景、一个夜晚，节奏不留喘息',
    '叙述者本人也在骗自己，读者能抓到他的话柄',
  ],
  reader_promises: [
    '每一处被省略的信息都能在前文找到对应的措辞缝隙',
    '结尾揭晓时不需要新增任何人物或证据',
    '叙述者说过的每一句带情绪的话都会在反转时被重新解释一次',
  ],
  taboo: [
    '用「原来一切都是梦」或精神疾病当作反转解释',
    '为凑反转临时引入前文从未出现的角色或证据',
    '把笑点建立在贬低具体真人群体上',
  ],
  strategic_spine: '以写情感回答攒粉的知乎小答主为叙述者，把一场深夜误会当成选题边观察边改稿，最终靠读者与他一起重读同一段文字完成极限反转。',
  premise: '[诱因] 一条「你怎么看」的邀请把他拉进一场本该旁观的深夜闹剧 → [主角] 靠给网友写情感咨询攒粉的知乎小答主程一苇 → [当下欲望] 在天亮前把这桩说不清的误会写成一条能爆的高赞回答 → [特有策略] 把自己写过的旧回答当剧本套进现实，边观察当事人边改写措辞 → [核心阻力] 当事人每人只肯说半句真话，而每半句都恰好指认另一个人 → [失败代价] 答错半句就让无辜的人被全网定罪，他自己也会成为那条被锤的回答。',
  audience: '习惯在地铁上刷完一篇短篇、追求最后一击反转，且愿意接受叙述者不可靠的读者',
  grandHook: {
    title: '那条回答为什么删不掉',
    description: '草稿夹里多出一个他从未写过的版本，署着他的名字，结论与他准备发布的完全相反。',
  },
  protagonist: {
    id: 'cheng_yiwei',
    name: '程一苇',
    role: '知乎情感话题答主 / 误会的旁观者',
    capabilities: ['三句话内归纳他人诉求', '把生活细节写成金句', '对措辞偏差极度敏感'],
    aliases: ['一苇', '答主'],
    personality: ['爱下结论', '怕当面对质', '对自己写下的字过度自信'],
    appearance: '一件起球的米色毛衣，手机备忘录里存着两百条没写完的草稿',
    speech_style: '先给一句像总结的话，再自己拆掉它',
  },
  starterItem: {
    name: '匿名提问草稿夹',
    tier: 'mystery',
    category: 'tool',
    capabilities: ['同时保存三种互相矛盾的结论', '标出每个版本里最可能被截图的那一句'],
    constraints: ['草稿只存到天亮，过期自动清空且不留痕迹'],
    description: '一个灰色的小本子，写上去的字天亮前会自己淡一层。',
  },
  starterArt: {
    name: '反读法',
    tier: 'mystery',
    cost: ['每用一次，必须先写下自己最不想承认的那半句'],
    counter: ['面对完全不作解释、也不反驳的人无效'],
    description: '把整段叙述的因果顺序倒过来读一遍，找出被第一人称省略掉的那一环。',
  },
  volumePlan: [
    {
      title: '全篇 一条回答的十二小时',
      narrative_goal: '用一个场景、一个夜晚和一次第一人称误判，把「谁在撒谎」在最后一段反读一次',
      ending_hook: '同一段文字在他自己回看时读出了完全相反的意思',
      climax_promise: '在回答发布前的最后一分钟删掉那句最像爆点的话',
      climax_stakes: '赢则误会解开、当事人被放过，输则无辜的人被全网定罪且他成为被锤的回答者',
      climax_range: '1-8',
    },
  ],
  firstChapter: {
    title: '第一节 深夜两点，我被拉进一个群',
    follow_goal: '让读者在第一段就跟着第一人称站错队，并且忍不住想翻到最后看自己错在哪',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_zhihu_short)
