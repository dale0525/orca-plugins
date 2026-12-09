// Staging preset — family C · time_simulation. Contract depth.
// Format contract: `const TEMPLATE_<id> = { ... };` then `INCEPTION_TEMPLATES.push(TEMPLATE_<id>)`.
// No import/export/require. Pure data only.
const TEMPLATE_time_simulation = {
  id: 'time_simulation',
  title: '时间推演 / 循环回溯',
  tagline: '十一分钟的回卷 · 只有他记得 · 每次记忆都必须能被别人复现',
  depth: 'contract',
  genreMain: '科幻',
  genreTags: '时间机制, 时间循环, 推演模拟器, 硬核考据, 极致压迫, 第一人称',
  targetScale: 'standard',
  batch: 2,
  differentiator: '同题材的循环用来读档重来，这套的循环是一场必须交论文的实验——每次回溯都得留下第三方可复现的记录，否则记忆本身会被判为噪声删除。',
  selling_points: [
    '循环不是外挂，而是要按实验规范提交的记录',
    '十一名站内成员各自掌握闭环的一块拼图',
    '推演装置会按主角写下的记录反向修正下一次循环',
    '每一次循环都用同一套编号与观测口径对齐',
  ],
  reader_promises: [
    '每一次循环都给出编号、日志条数与可复现步骤',
    '任何一条被写下的记录都会在后续循环中被校验或推翻',
    '每次回溯都明确写出主角丢失了哪一部分记忆',
  ],
  taboo: [
    '不写主角靠无限次重来直接试出正确答案',
    '不让记忆成为无需记录的绝对凭据',
    '不把循环写成没有代价的读档',
    '不让任何一名站内成员沦为纯粹的工具人',
  ],
  strategic_spine: '以值班调度员的日志习惯与业余天文观测功底为武器，把每一次十一分钟的回卷编号、记录、交叉验证成第三方可复现的实验，再顺着装置自己留下的迭代痕迹倒推出它的触发条件。',
  premise: '[诱因] 深空观测站被卷进一次持续十一分钟的时间回卷，站内九人只有主角保留记忆 → [主角] 观测站值班调度员兼业余天文爱好者邱岑 → [当下欲望] 在回卷周期归零之前找出触发源，并让全站九人活着出站 → [特有策略] 用值班日志与观测数据的交叉比对给每次循环编号，把记忆变成第三方可验证的可复现实验 → [核心阻力] 回卷源本身是一台由站内同事留下、正在自我迭代的推演装置，它会按主角写下的记录修正下一次循环 → [失败代价] 记录被判为噪声删除后他被留在第零次循环里，成为装置下一次推演的训练样本。',
  audience: '喜欢时间机制、硬科幻推理与压迫感强的高概念设定，愿意跟着主角一起做题的连载读者',
  firstChapter: {
    title: '第一章 第十一分钟的记录缺口',
    follow_goal: '让读者在第一章就意识到主角的记忆不是免死金牌而是随时会被删除的文档，并急着看他怎么抢在装置迭代之前写下第一条能被别人验证的记录',
  },
}

INCEPTION_TEMPLATES.push(TEMPLATE_time_simulation)
