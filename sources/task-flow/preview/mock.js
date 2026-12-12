/* Preview-only stand-in for Orca's frame API (`window.orca`), with the design's sample data.
   It is injected by preview/server.mjs and never part of the installed plugin. */
;(function () {
  const params = new URLSearchParams(location.search)
  const theme = params.get('theme') === 'light' ? 'light' : 'dark'
  const scenario = params.get('scenario') ?? 'default'

  // The host theme variables Orca injects into a frame, painted with the design's own palette so
  // the preview shows the same light/dark surfaces the app would.
  const HOST_TOKENS = {
    dark: [
      ['background', '#0d1015'],
      ['foreground', '#e6edf3'],
      ['card', '#181d27'],
      ['card-foreground', '#e6edf3'],
      ['popover', '#181d27'],
      ['popover-foreground', '#e6edf3'],
      ['primary', '#3b82f6'],
      ['primary-foreground', '#f8fafc'],
      ['secondary', '#1f2937'],
      ['secondary-foreground', '#e6edf3'],
      ['muted', '#13171f'],
      ['muted-foreground', '#8b949e'],
      ['accent', '#1f2733'],
      ['accent-foreground', '#e6edf3'],
      ['destructive', '#ef4444'],
      ['destructive-foreground', '#ffffff'],
      ['border', '#262c38'],
      ['input', '#262c38'],
      ['ring', '#3b82f6'],
      ['radius', '8px'],
      ['font-sans', 'Inter, system-ui, -apple-system, sans-serif'],
      ['font-mono', "'JetBrains Mono', ui-monospace, Menlo, monospace"],
    ],
    light: [
      ['background', '#ffffff'],
      ['foreground', '#1f2328'],
      ['card', '#ffffff'],
      ['card-foreground', '#1f2328'],
      ['popover', '#ffffff'],
      ['popover-foreground', '#1f2328'],
      ['primary', '#2563eb'],
      ['primary-foreground', '#ffffff'],
      ['secondary', '#eef2f7'],
      ['secondary-foreground', '#1f2328'],
      ['muted', '#f4f6f9'],
      ['muted-foreground', '#57606a'],
      ['accent', '#eef2f7'],
      ['accent-foreground', '#1f2328'],
      ['destructive', '#dc2626'],
      ['destructive-foreground', '#ffffff'],
      ['border', '#d8dee4'],
      ['input', '#d8dee4'],
      ['ring', '#2563eb'],
      ['radius', '8px'],
      ['font-sans', 'Inter, system-ui, -apple-system, sans-serif'],
      ['font-mono', "'JetBrains Mono', ui-monospace, Menlo, monospace"],
    ],
  }
  const tokenStyle = document.createElement('style')
  tokenStyle.textContent =
    ':root{' +
    HOST_TOKENS[theme].map(function (pair) {
      return '--orca-' + pair[0] + ':' + pair[1] + ';'
    }).join('') +
    '}'
  document.head.appendChild(tokenStyle)
  document.documentElement.className = theme
  const NOW = Date.now()
  const MINUTE = 60_000
  const HOUR = 60 * MINUTE

  function worker(agent, model, state, elapsedMs, active) {
    return {
      dispatchId: `ctx-${agent}-${Math.round(elapsedMs / 1000)}`,
      agent,
      model,
      state,
      active,
      elapsedMs,
      terminalId: `term-${agent}`,
      chatId: null,
    }
  }

  function worktree(patch) {
    return {
      path: '/workspace/acme-web',
      chatId: 'chat-pm',
      repo: 'acme-web',
      branch: 'feat/auth-flow',
      pr: null,
      isMainWorktree: false,
      isDirty: false,
      changedFiles: [],
      aheadCount: 0,
      hasUpstream: true,
      ...patch,
    }
  }

  function item(number, title, status) {
    return {
      itemId: `item-${number}`,
      number,
      title,
      status,
      chatId: null,
      workerCount: 0,
      activeWorkerCount: 0,
    }
  }

  function card(patch) {
    return {
      cardId: 'chat-root',
      orchestratorChatId: 'chat-root',
      orchestratorBotId: 'bot-orchestrator',
      title: '未命名任务',
      lane: 'unassigned',
      subStatus: '待分配',
      targetBots: [],
      projects: ['acme-web'],
      branches: ['feat/auth-flow'],
      activeWorkerCount: 0,
      workers: [],
      confirmSummary: '',
      cleanupState: 'idle',
      cleanupMessage: null,
      driftAlerts: [],
      archived: false,
      updatedAt: NOW - 18 * MINUTE,
      embeddedNodes: [],
      ...patch,
    }
  }

  const rootWorkers = []
  const pmWorkers = [worker('pi', 'deepseek-flash', 'working', 3 * MINUTE, true)]
  const uxWorkers = [worker('codex', 'gpt-5', 'blocked', 14 * MINUTE, false)]

  const root = {
    chatId: 'chat-root',
    botId: 'bot-orchestrator',
    botName: 'Orchestrator',
    chatTitle: '重构 OAuth 登录与会话刷新流程',
    closed: false,
    home: true,
    depth: 0,
    lastActivityAt: NOW - 2 * MINUTE,
    items: [item(104, '重构 OAuth 登录与会话刷新流程', 'in_progress')],
    workers: rootWorkers,
    worktrees: [
      worktree({
        isDirty: true,
        aheadCount: 1,
        pr: '#42',
        changedFiles: [
          { code: 'M', path: 'src/auth/oauth-client.ts' },
          { code: 'M', path: 'src/auth/session-store.ts' },
          { code: 'A', path: 'src/auth/pkce.ts' },
        ],
      }),
    ],
    driftAlerts: [],
    children: [],
  }

  const pmNode = {
    chatId: 'chat-pm',
    botId: 'bot-pm',
    botName: 'PM Bot',
    chatTitle: 'PM Bot · 重构 OAuth 登录与会话刷新流程',
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - 2 * MINUTE,
    items: [item(104, '重构 OAuth 登录与会话刷新流程', 'in_progress')],
    workers: pmWorkers,
    worktrees: [],
    driftAlerts: [],
    children: [],
  }

  const uxNode = {
    chatId: 'chat-ux',
    botId: 'bot-ux',
    botName: 'UX Auditor',
    chatTitle: 'UX Auditor · 交互审计',
    closed: false,
    home: false,
    depth: 2,
    lastActivityAt: NOW - 14 * MINUTE,
    items: [item(108, '审计会话超时弹窗交互', 'blocked')],
    workers: uxWorkers,
    worktrees: [],
    driftAlerts: [],
    children: [],
  }

  const closeoutNode = {
    chatId: 'chat-closeout',
    botId: 'bot-closeout',
    botName: 'Closeout Bot',
    chatTitle: 'Closeout Bot · 收尾待命',
    closed: false,
    home: false,
    depth: 1,
    lastActivityAt: NOW - 6 * MINUTE,
    items: [item(112, '收尾待命', 'planned')],
    workers: [],
    worktrees: [],
    driftAlerts: [],
    children: [],
  }

  pmNode.children = [uxNode]
  root.children = [pmNode, closeoutNode]

  const drift = {
    kind: 'target_chat_closed_but_bound',
    chatId: 'chat-pm',
    targetChatId: 'chat-legacy',
    detail: '绑定表仍指向已关闭会话 chat-legacy（OAuth 回调复核）',
  }
  const virtualListDrift = {
    kind: 'item_in_progress_without_worker',
    chatId: 'chat-web',
    detail: 'Item「排查列表页虚拟滚动白屏」处于 in_progress 但没有任何活跃 Worker',
  }
  const payDrift = {
    kind: 'reply_arrived_unrelayed',
    chatId: 'chat-pay',
    detail: 'chat-qa 的回信未转达：沙箱回调超时复现',
  }

  const cards = [
    card({
      cardId: 'chat-qa-sig',
      orchestratorChatId: 'chat-qa-sig',
      title: '补充 Webhook 签名校验单测',
      lane: 'unassigned',
      subStatus: '待分配',
      targetBots: [{ botId: 'bot-qa', botName: 'QA Bot', chatId: 'chat-qa', closed: false }],
      projects: ['acme-api'],
      branches: ['test/webhook-sig'],
      updatedAt: NOW - 18 * MINUTE,
    }),
    card({
      cardId: 'chat-infra-node',
      orchestratorChatId: 'chat-infra-node',
      title: '升级 Node 22 运行时镜像',
      lane: 'unassigned',
      subStatus: '待分配',
      targetBots: [{ botId: 'bot-infra', botName: 'Infra Bot', chatId: 'chat-infra', closed: false }],
      projects: ['acme-infra'],
      branches: ['chore/node-22'],
      updatedAt: NOW - HOUR,
    }),
    card({
      title: '重构 OAuth 登录与会话刷新流程',
      lane: 'in_progress',
      subStatus: '进行中',
      targetBots: [{ botId: 'bot-pm', botName: 'PM Bot', chatId: 'chat-pm', closed: false }],
      activeWorkerCount: 1,
      workers: pmWorkers,
      updatedAt: NOW - 2 * MINUTE,
    }),
    card({
      cardId: 'chat-web-virtual',
      orchestratorChatId: 'chat-web-virtual',
      title: '排查列表页虚拟滚动白屏',
      lane: 'in_progress',
      subStatus: '进行中',
      targetBots: [{ botId: 'bot-fe', botName: 'FE Bot', chatId: 'chat-fe', closed: false }],
      projects: ['acme-web'],
      branches: ['fix/virtual-list'],
      activeWorkerCount: 1,
      workers: [worker('codex', 'gpt-5', 'working', 8 * MINUTE, true)],
      driftAlerts: [virtualListDrift],
      updatedAt: NOW - 5 * MINUTE,
    }),
    card({
      cardId: 'chat-api-ci',
      orchestratorChatId: 'chat-api-ci',
      title: '等待 CI 镜像构建完成',
      lane: 'blocked',
      subStatus: '阻塞',
      targetBots: [{ botId: 'bot-ux', botName: 'UX Auditor', chatId: 'chat-ux', closed: false }],
      projects: ['acme-api'],
      branches: ['fix/webhook-retry'],
      activeWorkerCount: 1,
      workers: [worker('codex', 'gpt-5', 'blocked', 14 * MINUTE, false)],
      updatedAt: NOW - 14 * MINUTE,
    }),
    card({
      cardId: 'chat-pay-sandbox',
      orchestratorChatId: 'chat-pay-sandbox',
      title: '验证第三方支付沙箱回调超时',
      lane: 'blocked',
      subStatus: '阻塞',
      targetBots: [{ botId: 'bot-qa', botName: 'QA Bot', chatId: 'chat-pay', closed: false }],
      projects: ['acme-pay'],
      branches: ['fix/sandbox-timeout'],
      activeWorkerCount: 1,
      workers: [worker('pi', 'deepseek-flash', 'blocked', 27 * MINUTE, false)],
      driftAlerts: [payDrift],
      updatedAt: NOW - 27 * MINUTE,
    }),
    card({
      cardId: 'chat-oauth-domains',
      orchestratorChatId: 'chat-oauth-domains',
      title: '多租户 OAuth 回调域名校验策略',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      targetBots: [{ botId: 'bot-pm', botName: 'PM Bot', chatId: 'chat-oauth', closed: false }],
      projects: ['acme-web'],
      branches: ['feat/oauth-domains'],
      confirmSummary: '待拍板：OAuth 回调是否支持多域名白名单？',
      updatedAt: NOW - 9 * MINUTE,
    }),
    card({
      cardId: 'chat-v1-auth',
      orchestratorChatId: 'chat-v1-auth',
      title: '废弃 v1 鉴权中间件兼容开关',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      targetBots: [{ botId: 'bot-api', botName: 'API Bot', chatId: 'chat-v1', closed: false }],
      projects: ['acme-api'],
      branches: ['refactor/v1-auth'],
      confirmSummary: '待确认：是否允许跳过旧版接口兼容层？',
      updatedAt: NOW - 32 * MINUTE,
    }),
    card({
      cardId: 'chat-build-cache',
      orchestratorChatId: 'chat-build-cache',
      title: '优化构建缓存命中率',
      lane: 'done',
      subStatus: '收尾提交中',
      targetBots: [{ botId: 'bot-infra', botName: 'Infra Bot', chatId: 'chat-cache', closed: false }],
      projects: ['acme-infra'],
      branches: ['perf/build-cache'],
      activeWorkerCount: 0,
      workers: [worker('pi', 'deepseek-flash', 'done', 4 * MINUTE, false)],
      cleanupState: 'closing_out',
      cleanupMessage: '已把档位 A 收尾请求委派给 Closeout Bot',
      updatedAt: NOW - 4 * MINUTE,
    }),
    card({
      cardId: 'chat-prism-dark',
      orchestratorChatId: 'chat-prism-dark',
      title: '修复暗色模式下代码高亮对比度',
      lane: 'done',
      subStatus: '已回收',
      targetBots: [{ botId: 'bot-fe', botName: 'FE Bot', chatId: 'chat-prism', closed: true }],
      projects: ['acme-web'],
      branches: ['fix/prism-dark'],
      workers: [worker('codex', 'gpt-5', 'done', 12 * MINUTE, false)],
      cleanupState: 'reclaimed',
      cleanupMessage: '全部下游会话已回收',
      updatedAt: NOW - HOUR,
    }),
    card({
      cardId: 'chat-user-prefs',
      orchestratorChatId: 'chat-user-prefs',
      title: '迁移用户偏好设置存储结构',
      lane: 'done',
      subStatus: '已回收',
      targetBots: [{ botId: 'bot-api', botName: 'API Bot', chatId: 'chat-prefs', closed: true }],
      projects: ['acme-api'],
      branches: ['feat/user-prefs'],
      workers: [worker('pi', 'deepseek-flash', 'done', 20 * MINUTE, false)],
      cleanupState: 'blocked',
      cleanupMessage: '存在未推送提交',
      updatedAt: NOW - 3 * HOUR,
    }),
    // Older than the default 24h fold window: hidden while「折叠 24h 前已回收」is on.
    card({
      cardId: 'chat-billing-export',
      orchestratorChatId: 'chat-billing-export',
      title: '导出账单对账明细',
      lane: 'done',
      subStatus: '已回收',
      targetBots: [{ botId: 'bot-api', botName: 'API Bot', chatId: 'chat-billing', closed: true }],
      projects: ['acme-api'],
      branches: ['feat/billing-export'],
      workers: [worker('pi', 'deepseek-flash', 'done', 26 * MINUTE, false)],
      cleanupState: 'reclaimed',
      cleanupMessage: '全部下游会话已回收',
      archived: true,
      updatedAt: NOW - 30 * HOUR,
    }),
  ]

  const inspection = {
    cardId: 'chat-root',
    isClean: false,
    downstreamSessions: [
      {
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'PM Bot',
        title: 'PM Bot · 重构 OAuth 登录与会话刷新流程',
        depth: 1,
        closed: false,
        openItemCount: 1,
        primaryItem: { number: 104, status: 'in_progress' },
      },
      {
        chatId: 'chat-ux',
        botId: 'bot-ux',
        botName: 'UX Auditor',
        title: 'UX Auditor · 交互审计',
        depth: 2,
        closed: false,
        openItemCount: 1,
        primaryItem: { number: 108, status: 'planned' },
      },
    ],
    activeWorkers: pmWorkers,
    settledWorkers: uxWorkers,
    worktrees: [
      worktree({
        path: '/workspace/acme-web',
        isDirty: true,
        aheadCount: 1,
        pr: '#42',
        changedFiles: [
          { code: 'M', path: 'src/auth/oauth-client.ts' },
          { code: 'M', path: 'src/auth/session-store.ts' },
          { code: 'A', path: 'src/auth/pkce.ts' },
          { code: '??', path: 'src/auth/__tests__/oauth.spec.ts' },
        ],
      }),
      worktree({
        path: '/workspace/acme-api',
        chatId: 'chat-ux',
        repo: 'acme-api',
        branch: 'fix/webhook-retry',
        isDirty: true,
        aheadCount: 0,
        changedFiles: [{ code: 'M', path: 'src/webhooks/verify.ts' }],
      }),
    ],
    reasons: [
      '仍有 1 个活跃 Worker：pi(ctx-pi-180)',
      '/workspace/acme-web 有未提交改动：M src/auth/oauth-client.ts',
      '/workspace/acme-web 有 1 个未推送提交',
    ],
  }

  const bots = [
    { id: 'bot-orchestrator', name: 'Orchestrator', agent: 'pi' },
    { id: 'bot-pm', name: 'PM Bot', agent: 'pi' },
    { id: 'bot-ux', name: 'UX Auditor', agent: 'codex' },
    { id: 'bot-closeout', name: 'Closeout Bot', agent: 'pi' },
    { id: 'bot-fe', name: 'FE Bot', agent: 'codex' },
    { id: 'bot-api', name: 'API Bot', agent: 'pi' },
    { id: 'bot-infra', name: 'Infra Bot', agent: 'pi' },
    { id: 'bot-qa', name: 'QA Bot', agent: 'pi' },
  ]

  const settings = {
    orchestratorBot: 'Orchestrator',
    closeoutBot: 'Closeout Bot',
    bindingFilePath: '',
    refreshSeconds: 15,
    autoCollapseArchivedHours: 24,
    enablePromptProtocolHook: true,
    orcaCli: '',
    watchdogEnabled: true,
    watchdogIntervalMinutes: 5,
    watchdogAutoDispatch: true,
    watchdogStaleHours: 4,
  }

  /* Four typical watchdog findings, one per probe family, so the drawer shows both tones and both
     autonomy badges. They are mutated in place by the preview RPCs below. */
  const watchdogAlerts = [
    {
      id: 'quota_resume_overdue:ctx-pm-oauth',
      kind: 'quota_resume_overdue',
      subKind: 'quota_resume_overdue',
      severity: 'critical',
      title: '额度恢复未续跑：ctx-pm-oauth',
      detail: `额度限流已于 ${new Date(NOW - 25 * MINUTE).toISOString()} 恢复（含 3 分钟缓冲），dispatch ctx-pm-oauth 停在 failed，之后没有新的派发或回信。`,
      remediationMode: 'auto_orchestrator_resume',
      targetChatId: 'chat-root',
      routingChatId: 'chat-root',
      dispatchId: 'ctx-pm-oauth',
      detectedAt: NOW - 12 * MINUTE,
      attempts: 1,
      maxAttempts: 2,
      status: 'auto_dispatched',
      lastActionAt: NOW - 6 * MINUTE,
      lastActionMessage: '已把结构化处置指令发给编排 Bot（第 1/2 次）',
    },
    {
      id: 'worker_stalled_or_orphan:ctx-codex-180',
      kind: 'worker_stalled_or_orphan',
      subKind: 'reclaimable_worker',
      severity: 'warning',
      title: '可安全释放的残留 Worker：ctx-codex-180',
      detail: 'dispatch ctx-codex-180 已终结（state=succeeded）且终端标记为 reclaimable，可直接 worker-release，不涉及代码或分支。',
      remediationMode: 'auto_release_worker',
      targetChatId: 'chat-ux',
      dispatchId: 'ctx-codex-180',
      detectedAt: NOW - 9 * MINUTE,
      attempts: 0,
      maxAttempts: 2,
      status: 'open',
    },
    {
      id: 'orphan_chat_or_item:orphan_downstream_chat:chat-legacy',
      kind: 'orphan_chat_or_item',
      subKind: 'orphan_downstream_chat',
      severity: 'warning',
      title: '残留下游会话：UX Auditor',
      detail: '下游会话 chat-legacy 的上游任务已关闭，它仍未关闭，需要清理。',
      remediationMode: 'auto_orchestrator_cleanup',
      targetChatId: 'chat-legacy',
      routingChatId: 'chat-root',
      targetBotName: 'UX Auditor',
      detectedAt: NOW - 4 * MINUTE,
      attempts: 2,
      maxAttempts: 2,
      status: 'circuit_broken',
      lastActionAt: NOW - 18 * MINUTE,
      lastActionMessage: '已升级给编排 Bot 与 owner',
    },
    {
      id: 'orphan_worktree:/workspace/acme-api',
      kind: 'orphan_worktree',
      subKind: 'orphan_worktree',
      severity: 'warning',
      title: '残留 Worktree：fix/webhook-retry',
      detail: '/workspace/acme-api（fix/webhook-retry）无活跃 Worker、无未关闭会话关联，当前存在未提交改动 1 个文件、未推送提交 2 个。红线项：插件绝不自动删除任何 worktree 或分支。',
      remediationMode: 'escalate_only',
      worktreePath: '/workspace/acme-api',
      detectedAt: NOW - 3 * MINUTE,
      attempts: 0,
      maxAttempts: 2,
      status: 'escalated',
      lastActionAt: NOW - 3 * MINUTE,
      lastActionMessage: '已升级给编排 Bot 与 owner',
    },
  ]
  let watchdogLastScanAt = NOW - 2 * MINUTE

  function watchdogView() {
    return {
      enabled: settings.watchdogEnabled !== false,
      lastScanAt: watchdogLastScanAt,
      alerts: watchdogAlerts,
      counts: {
        total: watchdogAlerts.length,
        critical: watchdogAlerts.filter((alert) => alert.severity === 'critical').length,
        warning: watchdogAlerts.filter((alert) => alert.severity === 'warning').length,
      },
    }
  }

  const emptySnapshot = {
    generatedAt: NOW,
    focus: { mode: 'none', chatId: null, botId: null, botName: null, botChatOptions: [], note: '还没有拿到任何数据', highlightedNodeId: null },
    tree: null,
    cards: [],
    sessions: [],
    bots,
    todos: [],
    orchestratorConfigured: true,
    settings,
    statusBar: { needsConfirm: 0, blocked: 0 },
    watchdog: { enabled: true, lastScanAt: null, alerts: [], counts: { total: 0, critical: 0, warning: 0 } },
    warnings: [],
  }

  const snapshot = {
    generatedAt: NOW,
    focus: {
      mode: 'selected',
      chatId: 'chat-root',
      botId: 'bot-orchestrator',
      botName: 'Orchestrator',
      botChatOptions: [],
      note: '已锁定所选会话',
      highlightedNodeId: null,
    },
    tree: { root, nodes: [root, pmNode, uxNode, closeoutNode], driftAlerts: [drift], generatedAt: NOW },
    cards,
    sessions: [
      { chatId: 'chat-root', botId: 'bot-orchestrator', botName: 'Orchestrator', title: '重构 OAuth 登录与会话刷新流程', lane: 'in_progress', closed: false },
      { chatId: 'chat-web-virtual', botId: 'bot-fe', botName: 'FE Bot', title: '排查列表页虚拟滚动白屏', lane: 'in_progress', closed: false },
      { chatId: 'chat-oauth-domains', botId: 'bot-pm', botName: 'PM Bot', title: '多租户 OAuth 回调域名校验策略', lane: 'needs_confirm', closed: false },
    ],
    bots,
    todos: [],
    orchestratorConfigured: true,
    settings,
    statusBar: { needsConfirm: 2, blocked: 2 },
    watchdog: watchdogView(),
    warnings: [],
  }

  function respond(name, input) {
    switch (name) {
      case 'taskflow.getSnapshot':
        return scenario === 'empty' ? emptySnapshot : snapshot
      case 'taskflow.selectChat':
        return { ok: true, focus: snapshot.focus }
      case 'taskflow.saveSettings':
        Object.assign(settings, input ?? {})
        return { ok: true, settings, warnings: [] }
      case 'taskflow.moveCard':
        if (input && input.toLane === 'done') {
          return { ok: true, lane: 'in_progress', requiresInspection: true, inspection }
        }
        return { ok: true, lane: input?.toLane ?? 'unassigned', requiresInspection: false }
      case 'taskflow.inspectCleanup':
        return inspection
      case 'taskflow.executeCleanup':
        return {
          cardId: input?.cardId ?? 'chat-root',
          cleanupState: 'closing_out',
          message: `已把档位 ${input?.closeoutTier ?? 'A'} 收尾请求委派给 Closeout Bot，等待其回报后再次只读探测 Git`,
          pendingChatIds: [],
          closeoutChatId: 'chat-closeout',
        }
      case 'taskflow.openNode':
        return { ok: true, message: '已打开会话' }
      case 'taskflow.openBoard':
        return { ok: true, message: '已打开全宽看板' }
      case 'taskflow.archiveCard':
        return { ok: true }
      case 'taskflow.clearStaleBinding': {
        // The mock has no binding table to rewrite: dropping the alert is the visible effect.
        snapshot.tree.driftAlerts = snapshot.tree.driftAlerts.filter(
          (alert) => alert.kind !== 'target_chat_closed_but_bound',
        )
        return { ok: true, message: '已把解绑提示发给该编排会话' }
      }
      case 'taskflow.runWatchdogNow':
        watchdogLastScanAt = Date.now()
        return {
          ok: true,
          message:
            watchdogAlerts.length === 0
              ? '巡检完成：没有发现异常'
              : `巡检完成：发现 ${watchdogAlerts.length} 项异常，其中 ${watchdogAlerts.filter((alert) => alert.severity === 'critical').length} 项红线待人工核实`,
          scannedAt: watchdogLastScanAt,
          watchdog: watchdogView(),
        }
      case 'taskflow.triggerWatchdogAction': {
        const alert = watchdogAlerts.find((entry) => entry.id === input?.alertId)
        if (!alert) return { ok: false, message: '这条告警已经消失', watchdog: watchdogView() }
        if (alert.remediationMode === 'escalate_only') {
          return { ok: true, message: '红线项不会自动处置，已升级给编排 Bot 与 owner', watchdog: watchdogView() }
        }
        alert.attempts = Math.min(alert.maxAttempts, alert.attempts + 1)
        alert.status = alert.attempts >= alert.maxAttempts ? 'circuit_broken' : 'auto_dispatched'
        alert.lastActionAt = Date.now()
        alert.lastActionMessage =
          alert.remediationMode === 'auto_release_worker'
            ? `已自动释放 Worker ${alert.dispatchId}（第 ${alert.attempts}/${alert.maxAttempts} 次）`
            : `已把结构化处置指令发给编排 Bot（第 ${alert.attempts}/${alert.maxAttempts} 次）`
        return { ok: true, message: alert.lastActionMessage, watchdog: watchdogView() }
      }
      case 'taskflow.ignoreWatchdogAlert': {
        const alert = watchdogAlerts.find((entry) => entry.id === input?.alertId)
        if (!alert) return { ok: false, message: '这条告警已经消失', watchdog: watchdogView() }
        alert.status = 'ignored'
        return { ok: true, message: '已忽略该告警 24 小时，状态变化后会自动解除', watchdog: watchdogView() }
      }
      default:
        return null
    }
  }

  window.orca = {
    api: { major: 1, minor: 9 },
    locale: 'zh-CN',
    plugin: {
      request(name, input) {
        if (scenario === 'loading') return new Promise(function () {})
        if (scenario === 'error') return Promise.reject(new Error('orca bot list 没有返回任何 Bot（预览模拟）'))
        return Promise.resolve(respond(name, input)).then(function (value) {
          if (value === null) throw new Error('unknown_method: ' + name)
          return value
        })
      },
      on() {
        return { dispose() {} }
      },
    },
    document: {
      session() {
        return Promise.resolve({})
      },
      get() {
        return Promise.resolve({ version: 1, readOnly: true, content: { kind: 'text', text: '' } })
      },
      onDidChange() {
        return { dispose() {} }
      },
    },
    storage: {
      get() {
        return Promise.resolve(null)
      },
      set() {
        return Promise.resolve()
      },
      keys() {
        return Promise.resolve([])
      },
      onDidChange() {
        return { dispose() {} }
      },
    },
    settings: {
      get() {
        return Promise.resolve(settings)
      },
      set() {
        return Promise.resolve()
      },
      onDidChange() {
        return { dispose() {} }
      },
    },
    on() {
      return { dispose() {} }
    },
  }
})()
