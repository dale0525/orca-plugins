// In-memory mock API for `preview/server.mjs --mobile-app`.
// All fixtures are synthetic and generic: no personal paths, project names, tokens or real chats.
// The mock is intentionally stateful so the real mobile PWA can exercise interactive flows
// (draft round-trips, send, decision submit, A↔B toggle and heartbeat signature bumps).

const AVATAR_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',
  'base64',
)

const HOUR = 60 * 60 * 1000

function participant(chatId, botName, status, extra = {}) {
  return {
    chatId,
    botId: `bot-${chatId}`,
    botName,
    avatar: { kind: 'initials', value: botName.slice(0, 2), tone: 'tone-1' },
    status,
    isDelivered: status === 'done',
    activityText: '',
    depth: 1,
    activeWorkerCount: 0,
    directActiveWorkers: [],
    activeWorkers: [],
    ...extra,
  }
}

function worker(dispatchId, title, ownerBotName, state = 'working', elapsedMs = 312000) {
  return {
    dispatchId,
    title,
    state,
    elapsedMs,
    agent: 'codex',
    ownerBotName,
    focusTarget: { chatId: `chat-${dispatchId}` },
  }
}

function makeCard({
  cardId,
  chatId,
  title,
  lane,
  subStatus = '',
  activityText = '',
  participants = [],
  confirmSummary = '',
  archived = false,
  cleanupState = 'idle',
  cleanupMessage = null,
  cleanupProgress = null,
  activeWorkerCount = 0,
  updatedAt = Date.now() - 3 * 60 * 1000,
}) {
  return {
    cardId,
    orchestratorChatId: chatId,
    orchestratorBotId: 'bot-orchestrator',
    avatar: { kind: 'initials', value: title.slice(0, 2), tone: 'tone-0' },
    title,
    lane,
    subStatus,
    activityText,
    targetBots: [],
    participants,
    projects: ['示例项目'],
    branches: [],
    activeWorkerCount,
    workers: [],
    confirmSummary,
    cleanupState,
    cleanupMessage,
    ...(cleanupProgress ? { cleanupProgress } : {}),
    driftAlerts: [],
    archived,
    updatedAt,
    embeddedNodes: [],
  }
}

const blockedWorker = worker('ctx-blocked-1', '实现回调域名校验', '实现助手', 'working', 5 * 60 * 1000)
const progressWorker = worker('ctx-progress-1', '实现断点续传同步', '实现助手', 'working', 3 * 60 * 1000)

const baseItem = {
  number: 142,
  title: '为移动端看板补充 PWA 离线缓存与推送通知开关',
  status: 'needs_you',
  version: 3,
  decisionId: 'dec-pwa-auth',
  coreSummary:
    '移动端看板的接入策略会同时影响建连鉴权、离线缓存与心跳实现；产品经理希望首期优先降低配置成本，并保留后续接入反向代理的空间，因此需要在此确认默认方案。',
  sourceChain: [
    { role: 'originator', kind: 'bot', botName: 'Coordinator Bot', botId: 'bot-pm', chatId: 'chat-pm' },
    { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId: 'chat-needs-you' },
  ],
  downstreamChatId: 'chat-pm',
  downstreamBotName: 'Coordinator Bot',
  question: {
    text: '移动端看板默认采用哪种接入方式？',
    gist: '需要确认首期 PWA 在内网与公网访问时的默认接入策略，决定前端鉴权与心跳实现。',
    decisions: [
      {
        question: '移动端看板默认采用哪种接入方式？',
        options: [
          { label: '局域网直连 + 一次性配对码', detail: '零配置启动，扫码或输码即连', recommended: true },
          { label: '反向代理 Token 鉴权', detail: '适合挂在自有域名 HTTPS 后长期访问' },
          { label: '仅本机只读预览模式', detail: '不开放拍板与新建操作' },
        ],
        multi: false,
      },
    ],
    imageCount: 0,
  },
}

const item143 = {
  number: 143,
  title: '首期移动端能力范围确认',
  status: 'needs_you',
  version: 1,
  decisionId: 'dec-pwa-cap',
  coreSummary: '确认首期移动端 PWA 的能力边界与手动刷新开关，避免首版范围膨胀。',
  question: {
    text: '首期需要同时启用哪些能力？',
    gist: '确认首期移动端 PWA 能力范围，可多选；第二题确认是否保留手动刷新开关。',
    decisions: [
      {
        question: '首期需要同时启用哪些能力？',
        options: [
          { label: '离线壳缓存', detail: '静态壳资源缓存，/api 仍走网络', recommended: true },
          { label: '明暗主题手动切换', detail: '支持 system / light / dark', recommended: true },
          { label: '拍板补充文字', detail: '允许在选项之外附一句说明' },
        ],
        multi: true,
      },
      {
        question: '首期是否保留手动刷新开关？',
        options: [
          { label: '保留手动刷新开关', detail: '便于弱网时强制重新拉取快照' },
          { label: '仅自动轮询', detail: '界面更简洁，不提供手动刷新' },
        ],
        multi: false,
      },
    ],
    imageCount: 0,
  },
}

const storedDecision = {
  decisionId: 'stored-dec-1',
  ask: '是否启用离线壳缓存策略？',
  options: [
    { label: '启用（推荐）', detail: '静态壳资源缓存，/api 仍走网络', recommended: true },
    { label: '暂不启用', detail: '仅在线使用，不缓存静态壳' },
  ],
  multi: false,
  context:
    '离线壳缓存可提升弱网打开速度，同时不改变 /api 的网络请求行为；需确认首期是否启用，并作为未匹配到拍板项的独立待确认卡片展示。',
  status: 'open',
}

const interactiveItem = {
  number: 201,
  title: '确认交互演示的默认方案',
  status: 'needs_you',
  version: 1,
  decisionId: 'dec-interactive',
  coreSummary: '交互演示：切换态 A 后展示开放待确认表单，提交或切回态 B 后回到交付总结。',
  sourceChain: [
    { role: 'originator', kind: 'bot', botName: '协调助手', botId: 'bot-pm', chatId: 'chat-pm' },
    { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId: 'chat-interactive' },
  ],
  downstreamChatId: 'chat-pm',
  downstreamBotName: '协调助手',
  question: {
    text: '交互演示采用哪个默认方案？',
    gist: '用于验证态 A↔B 切换、草稿保态与心跳刷新。',
    decisions: [
      {
        question: '交互演示采用哪个默认方案？',
        options: [
          { label: '方案一（推荐）', detail: '保留草稿并在心跳刷新时恢复焦点', recommended: true },
          { label: '方案二', detail: '仅保留滚动位置' },
        ],
        multi: false,
      },
    ],
    imageCount: 0,
  },
}

function fixtureCards() {
  return {
    'card-needs-you': makeCard({
      cardId: 'card-needs-you',
      chatId: 'chat-needs-you',
      title: '移动端待确认审阅与发布清单',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      confirmSummary: '3 项待确认',
      participants: [
        participant('chat-pm', 'Coordinator Bot', 'needs_you', { activityText: '等待确认接入策略' }),
        participant('chat-mobile-pwa', '实现助手', 'working', { activityText: '准备离线壳实现' }),
      ],
    }),
    'card-delivered': makeCard({
      cardId: 'card-delivered',
      chatId: 'chat-delivered',
      title: '完成移动端任务总结页改版',
      lane: 'needs_confirm',
      subStatus: '已交付·待收尾',
      confirmSummary: '已交付',
      participants: [
        participant('chat-delivered-dev', '实现助手', 'done', {
          isDelivered: true,
          activityText: '已交付实现与自测',
        }),
      ],
    }),
    'card-in-progress': makeCard({
      cardId: 'card-in-progress',
      chatId: 'chat-in-progress',
      title: '推进移动端断点续传同步',
      lane: 'in_progress',
      subStatus: '进行中',
      activityText: '正在核对第二阶段回归范围',
      participants: [
        participant('chat-in-progress-dev', '实现助手', 'working', {
          activityText: '实现断点续传',
          activeWorkerCount: 1,
          directActiveWorkers: [progressWorker],
          activeWorkers: [progressWorker],
        }),
      ],
      activeWorkerCount: 1,
    }),
    'card-blocked': makeCard({
      cardId: 'card-blocked',
      chatId: 'chat-blocked',
      title: '接入回调域名白名单（阻塞）',
      lane: 'blocked',
      subStatus: '异常阻塞',
      activityText: '等待你确认生产环境回调域名白名单',
      participants: [
        participant('chat-blocked-dev', '实现助手', 'working', {
          activityText: '实现回调域名校验',
          activeWorkerCount: 1,
          directActiveWorkers: [blockedWorker],
          activeWorkers: [blockedWorker],
        }),
      ],
      activeWorkerCount: 1,
    }),
    'card-done-closed': makeCard({
      cardId: 'card-done-closed',
      chatId: 'chat-done-closed',
      title: '已完成并关闭的归档任务',
      lane: 'done',
      subStatus: '已收尾',
      archived: true,
      cleanupState: 'reclaimed',
      participants: [
        participant('chat-done-dev', '实现助手', 'done', { isDelivered: true, activityText: '已交付' }),
      ],
    }),
    'card-error-502': makeCard({
      cardId: 'card-error-502',
      chatId: 'chat-error-502',
      title: '读取总结失败与重试演示',
      lane: 'in_progress',
      subStatus: '进行中',
      activityText: '验证 502 错误就地重试',
      participants: [participant('chat-error-dev', '实现助手', 'working')],
    }),
    'card-empty-brief': makeCard({
      cardId: 'card-empty-brief',
      chatId: 'chat-empty-brief',
      title: '刚启动的任务（暂无回复）',
      lane: 'in_progress',
      subStatus: '进行中',
      activityText: '等待编排助手首次回复',
      participants: [],
    }),
    'card-interactive': makeCard({
      cardId: 'card-interactive',
      chatId: 'chat-interactive',
      title: '交互演示任务（草稿与态切换）',
      lane: 'needs_confirm',
      subStatus: '已交付·待收尾',
      confirmSummary: '交互演示',
      participants: [participant('chat-interactive-dev', '实现助手', 'working')],
    }),
    'card-cleanup-closing': makeCard({
      cardId: 'card-cleanup-closing',
      chatId: 'chat-cleanup-closing',
      title: '清理进行中任务（阶段一）',
      lane: 'done',
      subStatus: '已收尾',
      cleanupState: 'closing_out',
    }),
    'card-cleanup-partial': makeCard({
      cardId: 'card-cleanup-partial',
      chatId: 'chat-cleanup-partial',
      title: '清理进行中任务（阶段二）',
      lane: 'done',
      subStatus: '已收尾',
      cleanupState: 'cleaning',
      cleanupProgress: {
        total: 3,
        closed: 1,
        items: [
          { state: 'closed', label: '会话一' },
          { state: 'closing', label: '会话二' },
          { state: 'pending', label: '会话三' },
        ],
      },
    }),
    'card-archived-clean': makeCard({
      cardId: 'card-archived-clean',
      chatId: 'chat-archived-clean',
      title: '已归档的干净任务',
      lane: 'done',
      subStatus: '已收尾',
      archived: true,
      cleanupState: 'reclaimed',
    }),
    'card-cleanup-blocked': makeCard({
      cardId: 'card-cleanup-blocked',
      chatId: 'chat-cleanup-blocked',
      title: '收尾被阻塞的任务',
      lane: 'blocked',
      subStatus: '异常阻塞',
      cleanupState: 'blocked',
      cleanupMessage: '仍有 2 项待你拍板的事项',
      activityText: '仍有 2 项待你拍板的事项',
    }),
    'card-decision-multi': makeCard({
      cardId: 'card-decision-multi',
      chatId: 'chat-decision-multi',
      title: '多卡片批量拍板演示',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      confirmSummary: '2 项待确认',
    }),
    'card-decision-stored': makeCard({
      cardId: 'card-decision-stored',
      chatId: 'chat-decision-stored',
      title: '未匹配拍板项演示',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      confirmSummary: '1 项待确认',
    }),
    'card-decision-batch-conflict': makeCard({
      cardId: 'card-decision-batch-conflict',
      chatId: 'chat-decision-batch-conflict',
      title: '批量拍板冲突与部分提交演示',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      confirmSummary: '3 项待确认',
    }),
    'card-decision-timeout': makeCard({
      cardId: 'card-decision-timeout',
      chatId: 'chat-decision-timeout',
      title: '拍板同步超时与重试演示',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      confirmSummary: '1 项待确认',
    }),
  }
}

const TODO_FIXTURE = {
  id: 'todo-1',
  title: '整理移动端验收清单',
  description: '补充断网重连与草稿保态验收步骤',
  project: { id: 'proj-demo', name: '示例项目' },
  targetBot: '实现助手',
  createdAt: Date.now() - 2 * HOUR,
  updatedAt: Date.now() - HOUR,
}

const SCENARIOS = {
  all: {
    cardIds: [
      'card-needs-you',
      'card-delivered',
      'card-in-progress',
      'card-blocked',
      'card-done-closed',
      'card-error-502',
      'card-empty-brief',
      'card-interactive',
      'card-cleanup-closing',
      'card-cleanup-partial',
      'card-archived-clean',
      'card-cleanup-blocked',
    ],
    todoIds: ['todo-1'],
  },
  default: {
    cardIds: [
      'card-needs-you',
      'card-delivered',
      'card-in-progress',
      'card-blocked',
      'card-done-closed',
      'card-error-502',
      'card-empty-brief',
      'card-interactive',
    ],
    todoIds: ['todo-1'],
  },
  'needs-you': { cardIds: ['card-needs-you'], todoIds: [] },
  'v090-needs-you': { cardIds: ['card-needs-you'], todoIds: [] },
  'needs-you-closed': {
    cardIds: ['card-needs-you'],
    todoIds: [],
    closedChats: ['chat-needs-you'],
    decisionClosed: true,
  },
  'v090-needs-you-closed': {
    cardIds: ['card-needs-you'],
    todoIds: [],
    closedChats: ['chat-needs-you'],
    decisionClosed: true,
  },
  delivered: { cardIds: ['card-delivered'], todoIds: [] },
  'in-progress': { cardIds: ['card-in-progress'], todoIds: [] },
  in_progress: { cardIds: ['card-in-progress'], todoIds: [] },
  blocked: { cardIds: ['card-blocked'], todoIds: [] },
  'done-closed': {
    cardIds: ['card-done-closed'],
    todoIds: [],
    closedChats: ['chat-done-closed'],
    decisionClosed: true,
  },
  'chat-closed': {
    cardIds: ['card-done-closed'],
    todoIds: [],
    closedChats: ['chat-done-closed'],
    decisionClosed: true,
  },
  '502': { cardIds: ['card-error-502'], todoIds: [] },
  'error-502': { cardIds: ['card-error-502'], todoIds: [] },
  empty: { cardIds: ['card-empty-brief'], todoIds: ['todo-1'] },
  interactive: { cardIds: ['card-interactive'], todoIds: [] },
  'decision-multi': { cardIds: ['card-decision-multi'], todoIds: [] },
  'decision-stored-only': { cardIds: ['card-decision-stored'], todoIds: [] },
  'decision-batch-conflict': { cardIds: ['card-decision-batch-conflict'], todoIds: [] },
  'decision-timeout': { cardIds: ['card-decision-timeout'], todoIds: [] },
  'cleanup-closing-out': { cardIds: ['card-cleanup-closing'], todoIds: [] },
  'cleanup-partial': { cardIds: ['card-cleanup-partial'], todoIds: [] },
  'archived-clean': { cardIds: ['card-archived-clean'], todoIds: [] },
  'cleanup-blocked': { cardIds: ['card-cleanup-blocked'], todoIds: [] },
}

const CLONE = (value) => JSON.parse(JSON.stringify(value))

function scenarioName(raw) {
  const name = String(raw || '').trim()
  if (!name) return 'all'
  return SCENARIOS[name] ? name : name
}

function briefRichLong() {
  return [
    '## 发布前检查摘要',
    '',
    '已完成灰度环境回归验证，以下配置变更需要在合并主干前确认：',
    '',
    '- 默认排序变更仅影响新创建的任务视图，已保存的个人视图保持原有排序。',
    '- 缓存键 `workspace_cache_v2` 已在预发环境生效，旧键清理窗口为 15 分钟。',
    '- 回滚脚本与回滚演练记录已归档，回滚命令保持幂等。',
    '',
    '| 配置项 | 当前值 | 影响范围 | 备注 |',
    '| :--- | :--- | :--- | :--- |',
    '| default_sort | updated_at_desc | 所有新创建的任务视图与筛选结果 | 用户手动切换后保留本地偏好，不会回写服务端 |',
    '| cache_namespace | workspace_cache_v2 | 预发与生产环境的缓存读写 | 旧键双写窗口为 15 分钟，确认后分批清理 |',
    '| rollback_ttl | 3600s | 发布回滚与重试任务 | 超时后需要人工重新触发回滚检查 |',
    '',
    '```ts',
    'const summary = await evaluateRelease({ defaultSort: "updated_at_desc", cacheNamespace: "workspace_cache_v2", rollbackTtlSeconds: 3600, verifyChecksum: true, dryRun: false, maxRetries: 5 })',
    'console.log(summary)',
    '```',
    '',
    '如需调整发布窗口，请在下方对应待拍板卡片中补充说明并提交；如需完整历史，可展开更早对话或前往原对话。',
  ].join('\n')
}

function briefDeliveryRich() {
  return [
    '## 交付总结',
    '',
    '本轮已完成移动端任务总结页改版，主要变更如下：',
    '',
    '- 详情页拆分为态 A 待确认审阅与态 B 交付总结两层，不再在详情内嵌对话。',
    '- 吸底操作统一为「进入原对话 ↗」与「✓ 完成收尾」。',
    '- 关联下游默认收起，保留活跃数量摘要。',
    '',
    '| 验收项 | 结果 | 备注 |',
    '| :--- | :--- | :--- |',
    '| 390px 无横向溢出 | 通过 | 宽表格与代码块横向可滚 |',
    '| 草稿往返保态 | 通过 | 仅内存保存，不写 localStorage |',
    '| 三层返回栈 | 通过 | board → detail → chat |',
    '',
    '```ts',
    'const delivery = { ok: true, summary: "ready-for-closeout", theme: "light-dark" }',
    '```',
  ].join('\n')
}

function earlierPool() {
  const pool = []
  for (let i = 0; i < 25; i += 1) {
    pool.push({
      role: i % 3 === 2 ? 'assistant' : 'user',
      markdown: `第 ${i + 1} 条历史对话：讨论了发布窗口与回滚演练安排，记录编号 #${i + 1}。`,
      timestamp: `10:${String(i).padStart(2, '0')}`,
      index: i,
      speakerKind: i % 3 === 2 ? 'bot' : 'owner',
      speakerName: i % 3 === 2 ? '编排助手' : '你',
    })
  }
  return pool
}

function buildBrief(chatId, url, state) {
  const source = url.searchParams.get('source') === 'downstream' ? 'downstream' : 'orchestrator'
  const closed = state.closedChats.has(chatId)
  if (source === 'downstream') return null
  const includeBrief = url.searchParams.get('includeOrchestratorBrief') === 'true'
  if (!includeBrief) return null
  const includeEarlier =
    url.searchParams.get('includeEarlier') === 'true' || url.searchParams.has('earlierBeforeIndex')
  const beforeRaw = url.searchParams.get('earlierBeforeIndex')
  let beforeIndex
  if (beforeRaw !== null && beforeRaw !== '') {
    const parsed = Number(beforeRaw)
    if (Number.isInteger(parsed) && parsed >= 0) beforeIndex = parsed
  }
  const earlierLimitRaw = Number(url.searchParams.get('earlierLimit'))
  const earlierLimit = Number.isFinite(earlierLimitRaw)
    ? Math.min(50, Math.max(1, Math.trunc(earlierLimitRaw)))
    : 10

  if (chatId === 'chat-error-502' && state.scenario === '502' && !state.failed502) {
    state.failed502 = true
    return { __error: true, status: 502, body: { error: 'agent_read_failed', message: '读取编排会话失败' } }
  }

  let botName = '编排助手'
  let latestBurst = [
    {
      role: 'assistant',
      markdown: '最新说明已整理完成，请按当前任务继续推进。',
      index: 1,
      speakerKind: 'bot',
      speakerName: '编排助手',
      isLatest: true,
    },
  ]
  let waitingForReply = false
  let latestUserMarkdown
  let windowLimited = false
  let pool = []
  let emptyReason

  if (chatId === 'chat-needs-you') {
    latestBurst = [
      {
        role: 'assistant',
        markdown: briefRichLong(),
        index: 30,
        speakerKind: 'bot',
        speakerName: '编排助手',
        isLatest: true,
      },
    ]
    windowLimited = true
    pool = earlierPool()
  } else if (chatId === 'chat-delivered') {
    latestBurst = [
      {
        role: 'assistant',
        markdown: briefDeliveryRich(),
        index: 4,
        speakerKind: 'bot',
        speakerName: '编排助手',
        isLatest: true,
      },
    ]
  } else if (chatId === 'chat-in-progress') {
    waitingForReply = true
    latestUserMarkdown = '请先按第二阶段清单推进，并确认回归范围。'
    latestBurst = [
      {
        role: 'assistant',
        markdown: '上一轮结论：已完成第一阶段接口契约整理，等待你的回复后继续第二阶段。',
        index: 3,
        speakerKind: 'bot',
        speakerName: '编排助手',
        isLatest: true,
      },
    ]
  } else if (chatId === 'chat-blocked') {
    latestBurst = [
      {
        role: 'assistant',
        markdown:
          '## 阻塞说明\n\n当前任务卡在 **生产环境回调域名白名单**，需要你确认后才能继续。\n\n- 已完成本地联调与回调签名校验\n- 等待白名单放行后执行端到端验证',
        index: 2,
        speakerKind: 'bot',
        speakerName: '编排助手',
        isLatest: true,
      },
    ]
  } else if (chatId === 'chat-done-closed') {
    latestBurst = [
      {
        role: 'assistant',
        markdown: '## 已完成\n\n任务已全部收尾并归档，仅保留历史查看入口。',
        index: 5,
        speakerKind: 'bot',
        speakerName: '编排助手',
        isLatest: true,
      },
    ]
  } else if (chatId === 'chat-error-502') {
    latestBurst = [
      {
        role: 'assistant',
        markdown: '重试成功：已恢复读取最新说明，当前任务正在推进。',
        index: 1,
        speakerKind: 'bot',
        speakerName: '编排助手',
        isLatest: true,
      },
    ]
  } else if (chatId === 'chat-empty-brief') {
    latestBurst = []
    emptyReason = 'no_readable_messages'
  } else if (chatId === 'chat-interactive') {
    if (state.interactiveMode === 'needs-you') {
      latestBurst = [
        {
          role: 'assistant',
          markdown: '交互演示：已切换到态 A（开放待确认），请确认下方方案或切回态 B。',
          index: 2,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
    } else {
      latestBurst = [
        {
          role: 'assistant',
          markdown: briefDeliveryRich(),
          index: 2,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
    }
  }

  const brief = {
    botName,
    latestBurst,
    waitingForReply,
    ...(latestUserMarkdown !== undefined ? { latestUserMarkdown } : {}),
    ...(emptyReason ? { emptyReason } : {}),
    hasMoreEarlier: pool.length > 0,
    windowLimited,
    closed,
  }
  if (includeEarlier) {
    const filtered = beforeIndex !== undefined ? pool.filter((entry) => entry.index < beforeIndex) : pool
    const page = filtered.slice(-earlierLimit)
    brief.earlierEntries = page
    brief.hasMoreEarlier = filtered.length > page.length
  }
  return { __ok: true, brief }
}

function downstreamContext(chatId, url, state) {
  const itemNumberRaw = Number(url.searchParams.get('itemNumber'))
  const itemNumber = Number.isFinite(itemNumberRaw) && itemNumberRaw > 0 ? Math.trunc(itemNumberRaw) : 142
  const decisionId = url.searchParams.get('decisionId') || undefined
  return {
    chatId,
    closed: state.closedChats.has(chatId),
    decisionId,
    itemNumber,
    itemVersion: 3,
    question: baseItem.question,
    explanation: {
      source: 'downstream',
      sourceChatId: 'chat-pm',
      sourceBotName: 'Coordinator Bot',
      sourceChain: [
        { role: 'originator', kind: 'bot', botName: 'Coordinator Bot', botId: 'bot-pm', chatId: 'chat-pm' },
        { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId },
      ],
      coreSummary: '补充要求：来源 Bot 原话与核心说明要能分段切换，历史可展开。',
      hasMore: false,
      entries: [
        {
          role: 'user',
          markdown: '请先按原始需求整理，别丢掉产品经理的判断依据。',
          index: 0,
          speakerKind: 'owner',
          speakerName: '你',
        },
        {
          role: 'assistant',
          markdown: [
            '## 产品经理原始需求摘要',
            '',
            '“手机端审阅页不能只给一个干巴巴的确认按钮，必须把 **needs-you** 前面的关键结论和对比表带出来，方便通勤时直接拍板。”',
            '',
            '补充要求：来源 Bot 原话与核心说明要能分段切换，历史可展开。',
          ].join('\n'),
          timestamp: '10:22',
          index: 1,
          speakerKind: 'bot',
          speakerName: 'Coordinator Bot',
          speakerBotId: 'bot-pm',
          isLatest: true,
        },
      ],
    },
  }
}

function messagesFixture(chatId) {
  if (chatId === 'chat-needs-you' || chatId === 'chat-mobile-pwa') {
    return [
      { kind: 'message', role: 'user', text: '请整理移动端发布说明并给出验收清单。' },
      { kind: 'message', role: 'assistant', text: '已完成网关配置与会话接口调研，建议优先采用一次性配对码方案，请在上方确认。' },
      { kind: 'message', role: 'user', text: '[image]' },
      { kind: 'tools', count: 2, tools: [{ name: 'repo.tree', state: 'done' }, { name: 'git.diff', state: 'done' }] },
    ]
  }
  if (chatId === 'chat-pm') {
    return [
      { kind: 'message', role: 'user', text: '请先按原始需求整理，别丢掉产品经理的判断依据。' },
      {
        kind: 'message',
        role: 'assistant',
        text: '## 产品经理原始需求摘要\n\n手机端审阅页需要把关键结论和对比表带出来，方便通勤时直接拍板。',
      },
    ]
  }
  if (chatId === 'chat-in-progress' || chatId === 'chat-in-progress-dev') {
    return [
      { kind: 'message', role: 'user', text: '请拆解认证模块接口契约并安排下游实现。' },
      { kind: 'message', role: 'assistant', text: '正在实现断点续传与认证接口契约。' },
      { kind: 'tools', count: 2, tools: [{ name: 'repo.tree', state: 'done' }, { name: 'git.diff', state: 'done' }] },
    ]
  }
  if (chatId === 'chat-delivered' || chatId === 'chat-delivered-dev') {
    return [
      { kind: 'message', role: 'user', text: '请完成移动端任务总结页改版。' },
      { kind: 'message', role: 'assistant', text: '已完成改版并整理交付总结，请确认收尾。' },
    ]
  }
  if (chatId === 'chat-blocked' || chatId === 'chat-blocked-dev') {
    return [
      { kind: 'message', role: 'user', text: '继续接入回调域名白名单。' },
      { kind: 'message', role: 'assistant', text: '需要 owner 先确认生产环境回调域名白名单，当前任务阻塞。' },
    ]
  }
  if (chatId === 'chat-done-closed' || chatId === 'chat-done-dev') {
    return [
      { kind: 'message', role: 'user', text: '完成收尾并关闭下游会话。' },
      { kind: 'message', role: 'assistant', text: '已全部完成并归档。' },
    ]
  }
  if (chatId === 'chat-error-502' || chatId === 'chat-error-dev') {
    return [
      { kind: 'message', role: 'user', text: '请读取最新总结。' },
      { kind: 'message', role: 'assistant', text: '最新总结内容已生成，等待读取。' },
    ]
  }
  if (chatId === 'chat-empty-brief') {
    return [{ kind: 'message', role: 'user', text: '刚启动任务，尚未收到回复。' }]
  }
  if (chatId === 'chat-interactive' || chatId === 'chat-interactive-dev') {
    return [
      { kind: 'message', role: 'user', text: '请先整理本轮交付说明。' },
      { kind: 'message', role: 'assistant', text: '已整理交付说明，请进入对话补充追问。' },
    ]
  }
  return [{ kind: 'message', role: 'assistant', text: '这是通用合成会话记录。' }]
}

function conflictUpdatedItem142(item) {
  const next = CLONE(item)
  const previousVersion = Number(next.version)
  next.version = Number.isFinite(previousVersion) ? Math.max(0, Math.trunc(previousVersion)) + 1 : 4
  const baseQuestion = next.question && typeof next.question === 'object' ? next.question : {}
  const firstDecision =
    Array.isArray(baseQuestion.decisions) && baseQuestion.decisions[0] && typeof baseQuestion.decisions[0] === 'object'
      ? baseQuestion.decisions[0]
      : { question: baseQuestion.text || '更新后的待确认问题', options: [], multi: false }
  const updatedQuestionText = `${baseQuestion.text || '移动端看板默认采用哪种接入方式？'}（已更新）`
  next.question = {
    ...baseQuestion,
    text: updatedQuestionText,
    gist: '选项已更新，请重新确认后再提交。',
    decisions: [
      {
        ...firstDecision,
        question: `${firstDecision.question || baseQuestion.text || '移动端看板默认采用哪种接入方式？'}（已更新）`,
        options: [
          { label: '局域网直连 + 长期配对码', detail: '更新后的推荐接入方式', recommended: true },
          { label: '反向代理 Token 鉴权', detail: '适合挂在自有域名 HTTPS 后长期访问' },
          { label: '仅本机只读预览模式', detail: '不开放拍板与新建操作' },
        ],
      },
    ],
  }
  return next
}

function cloneDecision(card, state) {
  const chatId = card.orchestratorChatId
  const closed = state.closedChats.has(chatId) || card.cardId === 'card-done-closed'
  if (chatId === 'chat-needs-you') {
    return {
      chatId,
      closed,
      items: [CLONE(baseItem), CLONE(item143)],
      storedDecisions: [CLONE(storedDecision)],
    }
  }
  if (chatId === 'chat-decision-multi') {
    return {
      chatId,
      closed,
      items: [CLONE(baseItem), CLONE(item143)],
      storedDecisions: [],
    }
  }
  if (chatId === 'chat-decision-stored') {
    return {
      chatId,
      closed,
      items: [],
      storedDecisions: [CLONE(storedDecision)],
    }
  }
  if (chatId === 'chat-decision-batch-conflict') {
    return {
      chatId,
      closed,
      items: [CLONE(baseItem), CLONE(item143)],
      storedDecisions: [CLONE(storedDecision)],
    }
  }
  if (chatId === 'chat-decision-timeout') {
    return {
      chatId,
      closed,
      items: [CLONE(baseItem)],
      storedDecisions: [],
    }
  }
  if (chatId === 'chat-interactive' && state.interactiveMode === 'needs-you') {
    return {
      chatId,
      closed,
      items: [CLONE(interactiveItem)],
      storedDecisions: [],
    }
  }
  return { chatId, closed, items: [], storedDecisions: [] }
}

function syncInteractiveCard(card, state) {
  if (!card || card.cardId !== 'card-interactive') return
  const open = state.interactiveMode === 'needs-you'
  card.lane = 'needs_confirm'
  card.subStatus = open ? '等待你确认' : '已交付·待收尾'
  card.confirmSummary = open ? '1 项待确认' : '已交付'
}

function createState(scenarioRaw, options = {}) {
  const scenario = scenarioName(scenarioRaw)
  const def = SCENARIOS[scenario] || SCENARIOS.all
  const fixtures = fixtureCards()
  const cards = def.cardIds.map((id) => CLONE(fixtures[id])).filter(Boolean)
  const interactiveMode = options.mode === 'needs-you' || options.mode === 'delivered' ? options.mode : 'delivered'
  const state = {
    scenario,
    def,
    cards,
    todos: (def.todoIds || []).map((id) => (id === 'todo-1' ? CLONE(TODO_FIXTURE) : null)).filter(Boolean),
    closedChats: new Set(def.closedChats || []),
    interactiveMode,
    version: 1,
    failed502: false,
    conflictPhase: 0,
    decisions: new Map(),
    messages: new Map(),
    requestSeq: 0,
    sendSeq: 0,
  }
  for (const card of cards) {
    if (card.cardId === 'card-interactive') syncInteractiveCard(card, state)
    state.decisions.set(card.orchestratorChatId, cloneDecision(card, state))
    state.messages.set(card.orchestratorChatId, CLONE(messagesFixture(card.orchestratorChatId)))
    for (const p of card.participants || []) {
      if (p.chatId && !state.messages.has(p.chatId)) {
        state.messages.set(p.chatId, CLONE(messagesFixture(p.chatId)))
      }
    }
  }
  // Common downstream chat used by source quotes.
  if (!state.messages.has('chat-pm')) state.messages.set('chat-pm', CLONE(messagesFixture('chat-pm')))
  return state
}

function findCardByChat(state, chatId) {
  return state.cards.find((card) => card.orchestratorChatId === chatId) || null
}

function closedForChat(state, chatId) {
  if (state.closedChats.has(chatId)) return true
  const card = findCardByChat(state, chatId)
  return Boolean(card && card.cardId === 'card-done-closed')
}

function snapshotFor(state, version) {
  const cards = state.cards.map((card) => {
    if (card.cardId === 'card-interactive') syncInteractiveCard(card, state)
    return CLONE(card)
  })
  return {
    generatedAt: Date.now(),
    cards,
    todos: CLONE(state.todos),
    bots: [
      { id: 'bot-orchestrator', name: '编排助手', agent: 'pi' },
      { id: 'bot-pm', name: 'Coordinator Bot', agent: 'pi' },
      { id: 'bot-dev', name: '实现助手', agent: 'codex' },
      { id: 'bot-review', name: '评审助手', agent: 'pi' },
      { id: 'bot-closeout', name: '收尾助手', agent: 'pi' },
    ],
    projects: [{ id: 'proj-demo', name: '示例项目', path: 'demo/project', kind: 'git' }],
    settings: {
      orchestratorBot: '编排助手',
      closeoutBot: '收尾助手',
      enableMobileWeb: true,
      mobileWebPort: 41744,
    },
    statusBar: {
      total: cards.length,
      unassigned: cards.filter((card) => card.lane === 'unassigned').length + state.todos.length,
      in_progress: cards.filter((card) => card.lane === 'in_progress').length,
      needs_confirm: cards.filter((card) => card.lane === 'needs_confirm').length,
      blocked: cards.filter((card) => card.lane === 'blocked').length,
      done: cards.filter((card) => card.lane === 'done').length,
    },
    watchdog: {
      enabled: true,
      lastScanAt: Date.now() - 60000,
      alerts: [],
      counts: { total: 0, critical: 0, warning: 0, info: 0 },
      permanentlyIgnoredCount: 0,
    },
    workerRouteHealth: { ruleCount: 0, status: 'ok', warningCount: 0, checkedAt: Date.now() },
    mobileWeb: {
      enabled: false,
      listening: false,
      port: null,
      configuredPort: 41744,
      addresses: [],
    },
    warnings: [],
    focus: null,
    tree: { nodes: [], edges: [] },
    sessions: [],
    archivedCount: cards.filter((card) => card.archived).length,
    orchestratorConfigured: true,
    version,
  }
}

function jsonResult(status, body) {
  return { status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) }
}

function okResult(body) {
  return jsonResult(200, body)
}

function errorResult(status, error, message) {
  return jsonResult(status, { error, message })
}

function boolFlag(url, name) {
  const value = url.searchParams.get(name)
  return value === 'true' || value === '1'
}

function parseLimit(url, fallback, max = 100) {
  const raw = Number(url.searchParams.get('limit'))
  return Number.isFinite(raw) && raw > 0 ? Math.min(max, Math.floor(raw)) : fallback
}

export function createMobileAppMock({ version = '0.20.0', port = 0 } = {}) {
  let state = createState('all')

  function setScenario(raw, options = {}) {
    state = createState(raw, options)
    return state
  }

  function bump() {
    state.version += 1
    return state.version
  }

  function signature() {
    return `mock-${state.scenario}-${state.version}`
  }

  function currentStateInfo() {
    return {
      scenario: state.scenario,
      version: state.version,
      signature: signature(),
      interactiveMode: state.interactiveMode,
      cardIds: state.cards.map((card) => card.cardId),
    }
  }

  function ensureScenario(url, scenarioHint, modeHint) {
    const queryScenario = url.searchParams.get('scenario')
    const effective = queryScenario || scenarioHint || state.scenario
    const mode = url.searchParams.get('mode') || modeHint || null
    if (effective && effective !== state.scenario) {
      setScenario(effective, { mode })
    } else if (mode === 'needs-you' || mode === 'delivered') {
      if (mode !== state.interactiveMode) {
        state.interactiveMode = mode
        const card = state.cards.find((entry) => entry.cardId === 'card-interactive')
        if (card) syncInteractiveCard(card, state)
        state.decisions.set('chat-interactive', cloneDecision({ cardId: 'card-interactive', orchestratorChatId: 'chat-interactive' }, state))
        bump()
      }
    }
  }

  function handleDecisionGet(chatId) {
    const data = state.decisions.get(chatId)
    if (data) {
      const closed = closedForChat(state, chatId) || data.closed
      return okResult({ ...CLONE(data), closed })
    }
    return okResult({ chatId, closed: closedForChat(state, chatId), items: [], storedDecisions: [] })
  }

  function handleDecisionPost(chatId, body) {
    if (closedForChat(state, chatId)) {
      return errorResult(409, 'chat_closed', '该会话已关闭，仅支持查看历史')
    }
    const entries = body && Array.isArray(body.entries) ? body.entries : []
    if (entries.length === 0) {
      return errorResult(400, 'empty_decision', '请至少填写 1 项')
    }
    const data = state.decisions.get(chatId) || { chatId, closed: false, items: [], storedDecisions: [] }
    if (
      state.scenario === 'decision-batch-conflict' &&
      state.conflictPhase === 0 &&
      entries.some((entry) => entry && Number(entry.itemNumber) === 142)
    ) {
      const target = data.items.find((candidate) => candidate && Number(candidate.number) === 142)
      const updated = conflictUpdatedItem142(target || baseItem)
      data.items = data.items.map((candidate) =>
        candidate && Number(candidate.number) === 142 ? updated : candidate,
      )
      state.decisions.set(chatId, data)
      state.conflictPhase = 1
      return jsonResult(409, {
        error: 'batch_conflict',
        message: '部分拍板项状态已变化，请刷新后重试',
        conflicts: [
          {
            itemNumber: 142,
            code: 'item_changed',
            message: '该待确认项已更新，请刷新后重试',
            currentVersion: updated.version,
          },
        ],
      })
    }
    if (state.scenario === 'decision-timeout') {
      state.requestSeq += 1
      return okResult({
        ok: true,
        sent: entries.length,
        sentAt: Date.now(),
        requestId: `mock-decision-${state.requestSeq}`,
        pending: true,
      })
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue
      const itemNumber = Number(entry.itemNumber)
      if (Number.isFinite(itemNumber)) {
        const item = data.items.find((candidate) => Number(candidate.number) === itemNumber)
        if (item) {
          item.status = 'in_progress'
          item.question = null
          item.version = Number(item.version || 0) + 1
        }
      }
      const decisionIds = []
      if (typeof entry.decisionId === 'string' && entry.decisionId.trim()) decisionIds.push(entry.decisionId.trim())
      if (Array.isArray(entry.decisionIds)) {
        for (const id of entry.decisionIds) {
          if (typeof id === 'string' && id.trim()) decisionIds.push(id.trim())
        }
      }
      if (decisionIds.length > 0) {
        data.storedDecisions = data.storedDecisions.filter(
          (stored) => !decisionIds.includes(String(stored && stored.decisionId ? stored.decisionId : '')),
        )
        for (const id of decisionIds) {
          const boundItem = data.items.find((candidate) => {
            if (!candidate || !candidate.question || !Array.isArray(candidate.question.decisions)) return false
            return candidate.question.decisions.some((decision) => decision && decision.decisionId === id)
          })
          if (boundItem && !Number.isFinite(itemNumber)) {
            boundItem.status = 'in_progress'
            boundItem.question = null
          }
        }
      }
    }
    state.decisions.set(chatId, data)
    state.requestSeq += 1
    bump()
    return okResult({
      ok: true,
      sent: entries.length,
      sentAt: Date.now(),
      requestId: `mock-decision-${state.requestSeq}`,
    })
  }

  function handleNeedsYouContext(chatId, url) {
    const source = url.searchParams.get('source') === 'downstream' ? 'downstream' : 'orchestrator'
    if (source === 'downstream') {
      return okResult(downstreamContext(chatId, url, state))
    }
    const briefResult = buildBrief(chatId, url, state)
    if (briefResult && briefResult.__error) {
      return jsonResult(briefResult.status, briefResult.body)
    }
    const closed = closedForChat(state, chatId)
    const body = {
      chatId,
      closed,
      explanation: {
        source: 'orchestrator',
        sourceChatId: chatId,
        entries: [],
      },
    }
    if (briefResult && briefResult.__ok) body.orchestratorBrief = briefResult.brief
    return okResult(body)
  }

  function handleMessagesGet(chatId, url) {
    const limit = parseLimit(url, 50, 100)
    const all = state.messages.get(chatId) || messagesFixture(chatId)
    const entries = all.slice(-limit)
    const card = findCardByChat(state, chatId)
    return okResult({
      chatId,
      closed: closedForChat(state, chatId),
      chatTitle: card ? card.title : '示例会话',
      botName: card ? '编排助手' : chatId === 'chat-pm' ? 'Coordinator Bot' : '下游 Bot',
      state: 'idle',
      limited: all.length > entries.length,
      entries,
    })
  }

  function handleSend(chatId, body) {
    if (closedForChat(state, chatId)) {
      return errorResult(409, 'chat_closed', '该会话已关闭，仅支持查看历史')
    }
    const text = body && typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) return errorResult(400, 'empty_text', '请输入追问内容')
    const entries = state.messages.get(chatId) || []
    entries.push({ kind: 'message', role: 'user', text })
    entries.push({ kind: 'message', role: 'assistant', text: '已收到追问，正在继续处理。' })
    state.messages.set(chatId, entries)
    state.sendSeq += 1
    bump()
    return okResult({
      ok: true,
      requestId: body && body.clientRequestId ? String(body.clientRequestId) : `mock-send-${state.sendSeq}`,
      delivery: 'sent',
    })
  }

  function handleWorkerTranscript(dispatchId, url) {
    const limit = parseLimit(url, 20, 100)
    let found = null
    for (const card of state.cards) {
      for (const p of card.participants || []) {
        for (const w of p.directActiveWorkers || []) {
          if (w && w.dispatchId === dispatchId) found = { worker: w, card, participant: p }
        }
      }
    }
    const title = found ? found.worker.title : '示例 Worker 进展'
    const ownerBotName = found ? found.participant.botName : '实现助手'
    const ownerChatId = found ? found.participant.chatId : 'chat-in-progress-dev'
    const elapsedMs = found ? found.worker.elapsedMs : 42000
    const entries = [
      { kind: 'message', role: 'assistant', text: '正在读取受影响模块并定位根因…', timestamp: new Date(Date.now() - 45000).toISOString() },
      { kind: 'tool', label: 'repo.tree', timestamp: new Date(Date.now() - 30000).toISOString() },
      { kind: 'message', role: 'assistant', text: '已完成第一阶段修改，继续验证回归范围。', timestamp: new Date(Date.now() - 12000).toISOString() },
    ].slice(-limit)
    return okResult({
      dispatchId,
      title,
      ownerBotName,
      ownerChatId,
      status: {
        state: found && found.worker.state ? found.worker.state : 'working',
        active: true,
        elapsedMs,
        agent: 'codex',
        model: 'demo-model',
      },
      entries,
      truncated: false,
    })
  }

  function handleCardMutation(cardId, action, body) {
    const card = state.cards.find((entry) => entry.cardId === cardId)
    if (!card) return errorResult(404, 'card_not_found', '找不到该任务')
    if (action === 'move') {
      const toLane = body && typeof body.toLane === 'string' ? body.toLane : 'done'
      card.lane = toLane
      if (toLane === 'done') {
        card.cleanupState = 'reclaimed'
        card.subStatus = '已收尾'
      }
      bump()
      return okResult({
        ok: true,
        cardId,
        lane: card.lane,
        cleanupState: card.cleanupState,
        message: '已开始收尾',
      })
    }
    if (action === 'archive') {
      card.archived = Boolean(body && body.archived !== undefined ? body.archived : true)
      bump()
      return okResult({ ok: true, cardId, archived: card.archived })
    }
    if (action === 'cleanup') {
      card.cleanupState = 'reclaimed'
      card.cleanupMessage = null
      bump()
      return okResult({ ok: true, cardId, cleanupState: 'reclaimed', message: '已收尾' })
    }
    if (action === 'retry-close-chats') {
      card.cleanupState = 'reclaimed'
      card.cleanupMessage = null
      bump()
      return okResult({ ok: true, cardId, cleanupState: 'reclaimed', message: '已收尾' })
    }
    return errorResult(404, 'not_found', '未知操作')
  }

  function handleTodo(method, todoId, body) {
    if (method === 'POST' && !todoId) {
      const title = body && typeof body.title === 'string' ? body.title.trim() : ''
      if (!title) return errorResult(400, 'empty_title', '请输入待办标题')
      const id = `todo-${Date.now()}`
      const todo = {
        id,
        title,
        description: body && typeof body.description === 'string' ? body.description : '',
        project: { id: 'proj-demo', name: '示例项目' },
        targetBot: body && typeof body.targetBot === 'string' ? body.targetBot : '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      state.todos.push(todo)
      bump()
      return okResult({ ok: true, todo })
    }
    const index = state.todos.findIndex((todo) => todo.id === todoId)
    if (method === 'PATCH') {
      if (index < 0) return errorResult(404, 'todo_not_found', '找不到该待办')
      const todo = state.todos[index]
      if (body && typeof body.title === 'string' && body.title.trim()) todo.title = body.title.trim()
      if (body && typeof body.description === 'string') todo.description = body.description
      if (body && typeof body.targetBot === 'string') todo.targetBot = body.targetBot
      todo.updatedAt = Date.now()
      bump()
      return okResult({ ok: true, todo: CLONE(todo) })
    }
    if (method === 'DELETE') {
      if (index < 0) return errorResult(404, 'todo_not_found', '找不到该待办')
      const [removed] = state.todos.splice(index, 1)
      bump()
      return okResult({ ok: true, id: removed.id })
    }
    if (method === 'POST' && todoId && todoId.endsWith('/start')) {
      return okResult({ ok: true, message: '预览模式：已开始待办' })
    }
    return errorResult(404, 'not_found', '未知操作')
  }

  function handleMock(method, path, body) {
    if (path === '/__mock/state' && method === 'GET') {
      return okResult({ ok: true, ...currentStateInfo() })
    }
    if (path === '/__mock/toggle-needs-you' && method === 'POST') {
      const requested = body && (body.mode === 'needs-you' || body.mode === 'delivered') ? body.mode : null
      state.interactiveMode = requested || (state.interactiveMode === 'needs-you' ? 'delivered' : 'needs-you')
      let card = state.cards.find((entry) => entry.cardId === 'card-interactive')
      if (!card) {
        const fixtures = fixtureCards()
        card = CLONE(fixtures['card-interactive'])
        state.cards.push(card)
      }
      syncInteractiveCard(card, state)
      state.decisions.set('chat-interactive', cloneDecision(card, state))
      bump()
      return okResult({
        ok: true,
        mode: state.interactiveMode,
        version: state.version,
        signature: signature(),
      })
    }
    if (path === '/__mock/bump' && method === 'POST') {
      bump()
      return okResult({ ok: true, version: state.version, signature: signature() })
    }
    if (path === '/__mock/scenario' && method === 'POST') {
      const next = body && typeof body.scenario === 'string' ? body.scenario : 'all'
      setScenario(next, { mode: body && body.mode })
      return okResult({ ok: true, ...currentStateInfo() })
    }
    if (path === '/__mock/reset' && method === 'POST') {
      const next = body && typeof body.scenario === 'string' ? body.scenario : state.scenario
      setScenario(next, { mode: body && body.mode })
      return okResult({ ok: true, ...currentStateInfo() })
    }
    return errorResult(404, 'not_found', '未知调试端点')
  }

  async function handle({ url, method = 'GET', body = null, scenarioHint = null, modeHint = null }) {
    const upper = String(method || 'GET').toUpperCase()
    const path = url.pathname
    ensureScenario(url, scenarioHint, modeHint)

    if (path.startsWith('/__mock/')) return handleMock(upper, path, body)
    if (path === '/api/health' && upper === 'GET') {
      return okResult({ ok: true, version, port })
    }
    if (path === '/api/heartbeat' && upper === 'GET') {
      return okResult({ ok: true, signature: signature(), generatedAt: new Date().toISOString() })
    }
    if (path === '/api/snapshot' && upper === 'GET') {
      return okResult(snapshotFor(state, version))
    }
    let match = /^\/api\/avatar\/([^/]+)$/.exec(path)
    if (match && upper === 'GET') {
      return {
        status: 200,
        contentType: 'image/png',
        body: AVATAR_PNG,
        headers: { etag: `"mock-${encodeURIComponent(match[1])}"` },
      }
    }
    match = /^\/api\/worker\/([^/]+)\/transcript$/.exec(path)
    if (match && upper === 'GET') return handleWorkerTranscript(decodeURIComponent(match[1]), url)
    match = /^\/api\/worker\/([^/]+)\/approval$/.exec(path)
    if (match && upper === 'GET') {
      return okResult({ ok: true, dispatchId: decodeURIComponent(match[1]), approvalId: null })
    }
    match = /^\/api\/worker\/([^/]+)\/deny$/.exec(path)
    if (match && upper === 'POST') {
      const reason = body && typeof body.reason === 'string' ? body.reason.trim() : ''
      if (!reason) return errorResult(400, 'reason_required', '请填写拒绝原因')
      bump()
      return okResult({
        ok: true,
        dispatchId: decodeURIComponent(match[1]),
        approvalId: body && body.approvalId ? String(body.approvalId) : 'mock-approval',
        message: '已拒绝本次权限请求并带原因续跑，Worker 未停止',
      })
    }
    if (path === '/api/approval/deny' && upper === 'POST') {
      const reason = body && typeof body.reason === 'string' ? body.reason.trim() : ''
      if (!reason) return errorResult(400, 'reason_required', '请填写拒绝原因')
      bump()
      return okResult({
        ok: true,
        approvalId: body && body.approvalId ? String(body.approvalId) : 'mock-approval',
        message: '已拒绝本次权限请求并带原因续跑，Worker 未停止',
      })
    }
    match = /^\/api\/chat\/([^/]+)\/messages$/.exec(path)
    if (match && upper === 'GET') return handleMessagesGet(decodeURIComponent(match[1]), url)
    match = /^\/api\/chat\/([^/]+)\/send$/.exec(path)
    if (match && upper === 'POST') return handleSend(decodeURIComponent(match[1]), body)
    match = /^\/api\/chat\/([^/]+)\/decision$/.exec(path)
    if (match) {
      const chatId = decodeURIComponent(match[1])
      if (upper === 'GET') return handleDecisionGet(chatId)
      if (upper === 'POST') return handleDecisionPost(chatId, body)
    }
    match = /^\/api\/chat\/([^/]+)\/needs-you-context$/.exec(path)
    if (match && upper === 'GET') return handleNeedsYouContext(decodeURIComponent(match[1]), url)
    match = /^\/api\/card\/([^/]+)\/(move|archive|cleanup|retry-close-chats)$/.exec(path)
    if (match && (upper === 'POST' || upper === 'GET')) {
      const cardId = decodeURIComponent(match[1])
      const action = match[2]
      if (action === 'cleanup' && upper === 'GET') {
        return okResult({
          ok: true,
          cardId,
          issues: [],
          clean: true,
          message: '预览模式：无遗留项',
        })
      }
      return handleCardMutation(cardId, action, body)
    }
    if (path === '/api/todo' && upper === 'POST') return handleTodo(upper, null, body)
    match = /^\/api\/todo\/([^/]+)(\/start)?$/.exec(path)
    if (match) {
      const todoId = decodeURIComponent(match[1])
      const suffix = match[2] ? '/start' : ''
      if (suffix && upper === 'POST') return handleTodo(upper, todoId + suffix, body)
      if (upper === 'PATCH' || upper === 'DELETE') return handleTodo(upper, todoId, body)
    }
    if (path === '/api/watchdog' && upper === 'GET') {
      return okResult({
        ok: true,
        watchdog: {
          enabled: true,
          lastScanAt: Date.now() - 60000,
          alerts: [],
          counts: { total: 0, critical: 0, warning: 0, info: 0 },
          permanentlyIgnoredCount: 0,
        },
      })
    }
    if (path.startsWith('/api/watchdog/') && upper === 'POST') {
      return okResult({ ok: true, message: '预览模式：已记录巡检操作', scannedAt: Date.now() })
    }
    return errorResult(404, 'not_found', '预览 mock 未实现该接口')
  }

  return {
    handle,
    setScenario,
    getState: currentStateInfo,
  }
}
