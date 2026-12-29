/* Preview-only stand-in for Orca's frame API (`window.orca`), with the 0.3.0 design's sample data.
   It is injected by preview/server.mjs and never part of the installed plugin. */
;(function () {
  const params = new URLSearchParams(location.search)
  const theme = params.get('theme') === 'light' ? 'light' : 'dark'
  const scenario = params.get('scenario') ?? 'default'
  const copyMode = params.get('copy')
  // v0.16.0 T4: viewState support / choices conflict / approval deny / --now / lastTurn / worktree.
  const viewStateSupported = scenario !== 'viewstate-missing'
  let mockViewState =
    scenario === 'viewstate-restore'
      ? { version: 1, query: 'OAuth', repoFilterValue: 'all', collapseOld: false, scrollTop: { in_progress: 96 }, selectedChatId: 'chat-root' }
      : { version: 1, query: '', repoFilterValue: 'all', collapseOld: true, scrollTop: {}, selectedChatId: 'chat-root' }
  let approvalDenied = false
  window.__TF_VIEWSTATE__ = mockViewState
  window.__TF_LAST_DENY__ = null
  window.__TF_LAST_NOW__ = null
  // Make the mobile-web copy path deterministic in the preview: success by default, and a
  // deliberate clipboard + execCommand failure under `?copy=fallback` so the downgrade notice
  // is screenshot-able too.
  if (scenario === 'mobile-web-on' || copyMode) {
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: copyMode === 'fallback' ? null : { writeText: function () { return Promise.resolve() } },
      })
    } catch {}
    try {
      document.execCommand = function () { return copyMode !== 'fallback' }
    } catch {}
  }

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

  function worker(agent, model, state, elapsedMs, active, chatId) {
    return {
      dispatchId: `ctx-${agent}-${Math.round(elapsedMs / 1000)}`,
      agent,
      model,
      state,
      active,
      elapsedMs,
      terminalId: `term-${agent}`,
      chatId: chatId || null,
    }
  }

  function workerSummary(patch) {
    return {
      dispatchId: 'ctx-summary',
      title: '示例 Worker',
      state: 'working',
      elapsedMs: 3 * MINUTE,
      agent: 'codex',
      model: 'gpt-5-codex',
      focusTarget: { kind: 'worker', chatId: 'chat-pm', terminalId: 'term-codex' },
      ...patch,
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

  /* ---- avatar shapes ------------------------------------------------------- */
  const A = {
    initials: (value, tone) => ({ kind: 'initials', value: value, tone: tone || 'tone-0' }),
    mascot: (value) => ({ kind: 'mascot', value: value }),
    emoji: (value) => ({ kind: 'emoji', value: value }),
    agent: (agent) => ({ kind: 'agent', agent: agent }),
    // The real shape a snapshot carries for a bot: a lightweight reference whose bytes the board
    // pulls on demand through `taskflow.getAvatar`.
    bot: (botId, initials, tone) => ({
      kind: 'botAvatar',
      botId: botId,
      fingerprint: 'fp-' + botId,
      fallbackInitials: initials,
      fallbackTone: tone || 'tone-0',
    }),
  }

  /* A deterministic offline face per bot, so the on-demand `<img>` path is really exercised. */
  function avatarDataUrl(botId) {
    const id = String(botId || '?')
    const label = id.replace(/^bot-/, '').slice(0, 2).toUpperCase()
    let hash = 0
    for (let index = 0; index < id.length; index += 1) hash = (hash * 31 + id.charCodeAt(index)) % 360
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">' +
      '<rect width="32" height="32" fill="hsl(' + hash + ' 40% 24%)"/>' +
      '<circle cx="16" cy="16" r="11" fill="hsl(' + hash + ' 62% 40%)"/>' +
      '<text x="16" y="20.5" text-anchor="middle" font-family="monospace" font-size="11" font-weight="600" fill="#f4f8ff">' +
      label +
      '</text></svg>'
    return 'data:image/svg+xml;base64,' + btoa(svg)
  }

  /* ---- flow card node ------------------------------------------------------ */
  function flowNode(patch) {
    return {
      nodeId: '',
      kind: 'bot',
      parentNodeId: null,
      avatar: A.initials('?'),
      botName: '',
      title: '',
      agent: null,
      model: null,
      startedAt: NOW - 10 * MINUTE,
      lastActivityAt: NOW - 10 * MINUTE,
      status: 'idle',
      projectName: null,
      branch: null,
      worktreePath: null,
      pr: null,
      gitDirty: false,
      primaryItem: null,
      focusTarget: { kind: 'chat', chatId: '' },
      activityText: '',
      isActiveFocus: false,
      isDelivered: false,
      activeWorkerCount: 0,
      ...patch,
    }
  }

  function todo(id, title, description, minutesAgo, targetBot, project) {
    return {
      id: id,
      title: title,
      description: description,
      targetBot: targetBot || '',
      ...(project ? { project: project } : {}),
      createdAt: NOW - minutesAgo * MINUTE,
      updatedAt: NOW - minutesAgo * MINUTE,
    }
  }

  /* The selectable projects the todo modal's「绑定项目」picker lists (the runtime filters hidden
     projects and the board's own Task Flow folder before shipping this list). */
  const projects = [
    { id: 'repo-acme-web', name: 'acme-web', path: '/workspace/acme-web', kind: 'git' },
    { id: 'repo-acme-api', name: 'acme-api', path: '/workspace/acme-api', kind: 'git' },
    { id: 'repo-taskflow-ide', name: 'taskflow-ide', path: '/workspace/taskflow-ide', kind: 'folder' },
  ]

  function card(patch) {
    return {
      cardId: 'chat-root',
      orchestratorChatId: 'chat-root',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR'),
      title: '未命名任务',
      lane: 'unassigned',
      subStatus: '待分配',
      activityText: '',
      targetBots: [],
      participants: [],
      waitingSince: null,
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

  /* One downstream branch of a 1:N orchestrator card, as the board's participant row draws it. */
  function participant(patch) {
    const row = {
      botId: null,
      botName: '',
      chatId: '',
      avatar: A.initials('?'),
      status: 'working',
      isActiveFocus: false,
      isDelivered: false,
      activityText: '',
      activeWorkerCount: 0,
      ...patch,
    }
    // Default fixtures: keep direct lists/counts in step with their own workers unless the scenario
    // explicitly supplies a strict-direct split (subtree activeWorkers vs directActiveWorkers).
    if (!Array.isArray(row.directActiveWorkers) && Array.isArray(row.activeWorkers)) {
      row.directActiveWorkers = row.activeWorkers
    }
    if (row.directActiveWorkerCount === undefined) {
      row.directActiveWorkerCount = Array.isArray(row.directActiveWorkers)
        ? row.directActiveWorkers.length
        : Number(row.activeWorkerCount || 0)
    }
    return row
  }

  function todoCard(entry) {
    return card({
      cardId: entry.id,
      orchestratorChatId: entry.id,
      orchestratorBotId: null,
      avatar: A.initials(entry.title.slice(0, 2)),
      title: entry.title,
      lane: 'unassigned',
      subStatus: entry.starting ? '创建编排会话中…' : '待分配',
      projects: entry.project && entry.project.name ? [entry.project.name] : [],
      branches: [],
      updatedAt: entry.updatedAt,
      todo: entry,
    })
  }

  /* ---- 待分配 local todos -------------------------------------------------- */
  let todos = [
    todo('todo-pkce', '补齐 OAuth2 PKCE 降级单测', '覆盖无 PKCE 场景与过期回调的降级路径', 25, '调研专家', projects[0]),
    todo('todo-virtual', '优化看板长列表虚拟滚动', '超 50 条会话时保持 60fps 平滑滚动', 80),
    todo('todo-release', '梳理插件发布脚本与 CHANGELOG', '', 155, '', projects[1]),
  ]

  /* ---- the snapshot tree's own flow nodes (still part of the protocol payload) ----
     Layer 1 orchestrator row → Layer 2 two active downstream bots → Layer 3 two active workers.
     No「Done」card and no `Bots` label anywhere; the finished work lives on the board only. */
  const nRoot = flowNode({
    nodeId: 'session:chat-root',
    kind: 'orchestrator',
    parentNodeId: null,
    avatar: A.bot('bot-orchestrator', '秘', 'tone-0'),
    botName: '编排 Bot',
    title: '实现 OAuth2 登录与会话刷新',
    agent: 'pi',
    model: 'deepseek-flash',
    status: 'working',
    projectName: 'acme-web',
    branch: 'feat/auth-flow',
    startedAt: NOW - 2 * MINUTE,
    lastActivityAt: NOW - 2 * MINUTE,
    activityText: '正在汇总下游回执并推进认证模块实现',
    focusTarget: { kind: 'chat', chatId: 'chat-root' },
  })
  const nPm = flowNode({
    nodeId: 'session:chat-pm',
    kind: 'bot',
    parentNodeId: 'session:chat-root',
    avatar: A.bot('bot-pm', '项', 'tone-1'),
    botName: 'Coordinator Bot',
    title: '拆解认证模块接口契约与单测清单',
    agent: 'claude',
    model: 'sonnet-4',
    status: 'working',
    projectName: 'acme-web',
    branch: 'feat/auth-flow',
    startedAt: NOW - 12 * MINUTE,
    lastActivityAt: NOW - 3 * MINUTE,
    activityText: '拆解认证模块接口契约与单测清单',
    isActiveFocus: true,
    activeWorkerCount: 1,
    focusTarget: { kind: 'chat', chatId: 'chat-pm' },
  })
  const nUx = flowNode({
    nodeId: 'session:chat-ux',
    kind: 'bot',
    parentNodeId: 'session:chat-root',
    avatar: A.bot('bot-ux', 'UX', 'tone-2'),
    botName: 'UX Bot',
    title: '静态稿挑刺：登录弹窗与错误提示',
    agent: 'codex',
    model: 'o4-mini',
    status: 'done',
    projectName: null,
    branch: null,
    startedAt: NOW - 5 * MINUTE,
    lastActivityAt: NOW - 5 * MINUTE,
    activityText: '已交付：登录弹窗与错误提示评审结论',
    isDelivered: true,
    focusTarget: { kind: 'chat', chatId: 'chat-ux' },
  })
  const nPkce = flowNode({
    nodeId: 'worker:ctx-pkce',
    kind: 'worker',
    parentNodeId: 'session:chat-pm',
    avatar: A.agent('codex'),
    botName: 'codex',
    title: '实现 PKCE 降级路径',
    agent: 'codex',
    model: 'o4-mini',
    status: 'working',
    projectName: 'acme-web',
    branch: 'feat/oauth-pkce',
    startedAt: NOW - (4 * MINUTE + 18_000),
    lastActivityAt: NOW - 30_000,
    focusTarget: { kind: 'worker', terminalId: 'term-codex' },
  })
  const nRefresh = flowNode({
    nodeId: 'worker:ctx-refresh',
    kind: 'worker',
    parentNodeId: 'session:chat-pm',
    avatar: A.agent('claude'),
    botName: 'claude',
    title: '修复会话刷新竞态',
    agent: 'claude',
    model: 'opus-4',
    status: 'blocked',
    projectName: 'acme-web',
    branch: 'fix/session-refresh',
    startedAt: NOW - (11 * MINUTE + 2_000),
    lastActivityAt: NOW - 6 * MINUTE,
    focusTarget: { kind: 'worker', terminalId: 'term-claude' },
  })

  const treeFlowNodes = [nRoot, nPm, nUx, nPkce, nRefresh]

  const drift = {
    kind: 'target_chat_closed_but_bound',
    chatId: 'chat-pm',
    targetChatId: 'chat-orphan-ux',
    detail: '绑定表仍指向已关闭会话 chat-orphan-ux（OAuth 回调复核）',
  }

  /* ---- embedded downstream nodes reused by the board cards ----------------- */
  function embPm() {
    return flowNode({
      nodeId: 'session:chat-pm',
      kind: 'bot',
      parentNodeId: 'session:chat-root',
      avatar: A.mascot('pm'),
      botName: 'Coordinator Bot',
      title: '拆解认证模块接口契约与单测清单',
      agent: 'antigravity',
      model: 'gemini-4-neon',
      status: 'working',
      projectName: 'acme-web',
      branch: 'feat/auth-flow',
      focusTarget: { kind: 'chat', chatId: 'chat-pm' },
    })
  }
  function embCodex() {
    return flowNode({
      nodeId: 'worker:ctx-codex',
      kind: 'worker',
      parentNodeId: 'session:chat-pm',
      avatar: A.agent('codex'),
      botName: 'codex',
      title: '实现 token 刷新拦截器与单元测试',
      agent: 'codex',
      model: 'gpt-5-codex',
      status: 'working',
      projectName: 'acme-web',
      branch: 'feat/auth-flow',
      focusTarget: { kind: 'worker', terminalId: 'term-codex' },
    })
  }
  function embUx() {
    return flowNode({
      nodeId: 'session:chat-ux',
      kind: 'bot',
      parentNodeId: 'session:chat-root',
      avatar: A.emoji('🧐'),
      botName: 'UX Bot',
      title: '静态稿挑刺：登录弹窗与错误提示',
      agent: 'codex',
      model: 'gpt-5-codex',
      status: 'blocked',
      focusTarget: { kind: 'chat', chatId: 'chat-ux' },
    })
  }

  /* ---- orchestrator session cards (one per lane) -------------------------- */
  const sessionCards = [
    card({
      cardId: 'chat-root',
      orchestratorChatId: 'chat-root',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-0'),
      title: '实现 OAuth2 登录与会话刷新',
      lane: 'in_progress',
      subStatus: '进行中',
      targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-pm', closed: false }],
      projects: ['acme-web'],
      branches: ['feat/auth-flow'],
      activityText: 'Coordinator Bot正在拆解接口契约；调研与审计结论已交付',
      participants: [
        participant({ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-pm', avatar: A.bot('bot-pm', '项', 'tone-1'), status: 'working', isActiveFocus: true, activityText: '拆解认证模块接口契约与单测清单', activeWorkerCount: 1 }),
        participant({ botId: 'bot-research', botName: '调研专家', chatId: 'chat-research', avatar: A.bot('bot-research', '研', 'tone-4'), status: 'done', isDelivered: true, activityText: '已交付：认证流程调研结论' }),
        participant({ botId: 'bot-ux', botName: 'UX Bot', chatId: 'chat-ux', avatar: A.bot('bot-ux', 'UX', 'tone-2'), status: 'done', isDelivered: true, activityText: '已交付：登录弹窗与错误提示评审结论' }),
      ],
      activeWorkerCount: 2,
      workers: [
        worker('codex', 'gpt-5-codex', 'working', 8 * MINUTE, true, 'chat-pm'),
        worker('claude', 'sonnet-4', 'working', 4 * MINUTE, true, 'chat-pm'),
      ],
      waitingSince: NOW - 12 * MINUTE,
      embeddedNodes: [embPm(), embCodex(), embUx()],
      updatedAt: NOW - 2 * MINUTE,
    }),
    // The zero-overflow fixture: five different downstream bots plus a long project name on one
    // 1:N card. At 1280px the secondary row must still keep every child inside the card's right
    // edge (three faces + a「+2」chip, the project badge ellipsized).
    card({
      cardId: 'chat-identity-matrix',
      orchestratorChatId: 'chat-identity-matrix',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-3'),
      title: '统一多租户身份目录与权限矩阵迁移',
      lane: 'in_progress',
      subStatus: '进行中',
      targetBots: [{ botId: 'bot-api', botName: '接口工程师', chatId: 'chat-identity-api', closed: false }],
      projects: ['enterprise-identity-platform-monorepo'],
      branches: ['feat/tenant-identity-directory-migration'],
      activityText: '架构组已拆解权限矩阵，等审计师确认后再合并迁移脚本',
      participants: [
        participant({ botId: 'bot-api', botName: '接口工程师', chatId: 'chat-identity-api', avatar: A.bot('bot-api', '接', 'tone-5'), status: 'working', isActiveFocus: true, activityText: '拆分租户身份目录的读写接口', activeWorkerCount: 1 }),
        participant({ botId: 'bot-qa', botName: '测试工程师', chatId: 'chat-identity-qa', avatar: A.bot('bot-qa', '测', 'tone-6'), status: 'needs_you', activityText: '迁移回归已回传，等你拍板是否放量' }),
        participant({ botId: 'bot-infra', botName: '运维专家', chatId: 'chat-identity-infra', avatar: A.bot('bot-infra', '运', 'tone-3'), status: 'blocked', activityText: '等待生产租户目录的写权限审批' }),
        participant({ botId: 'bot-fe', botName: '前端工程师', chatId: 'chat-identity-fe', avatar: A.bot('bot-fe', '前', 'tone-0'), status: 'working', activityText: '改造权限矩阵的租户切换界面', activeWorkerCount: 1 }),
        participant({ botId: 'bot-research', botName: '调研专家', chatId: 'chat-identity-research', avatar: A.bot('bot-research', '研', 'tone-4'), status: 'done', isDelivered: true, activityText: '已交付：多租户权限模型调研结论' }),
      ],
      activeWorkerCount: 2,
      workers: [
        worker('codex', 'gpt-5-codex', 'working', 6 * MINUTE, true, 'chat-identity-api'),
        worker('pi', 'deepseek-flash', 'working', 3 * MINUTE, true, 'chat-identity-fe'),
      ],
      waitingSince: NOW - 21 * MINUTE,
      embeddedNodes: [],
      updatedAt: NOW - 6 * MINUTE,
    }),
    card({
      cardId: 'chat-cli',
      orchestratorChatId: 'chat-cli',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-1'),
      title: '升级 CLI 插件配置热加载',
      lane: 'in_progress',
      subStatus: '进行中',
      targetBots: [{ botId: 'bot-infra', botName: '运维专家', chatId: 'chat-cli', closed: false }],
      projects: ['acme-infra'],
      branches: ['chore/node-22'],
      activityText: '运维专家正在验证配置热加载的回滚路径',
      participants: [
        participant({ botId: 'bot-infra', botName: '运维专家', chatId: 'chat-cli', avatar: A.bot('bot-infra', '运', 'tone-3'), status: 'working', isActiveFocus: true, activityText: '监听 .taskflowrc 变更并回滚失败配置', activeWorkerCount: 1 }),
      ],
      activeWorkerCount: 1,
      workers: [worker('pi', 'deepseek-flash', 'working', 12 * MINUTE, true, 'chat-cli')],
      waitingSince: NOW - 5 * MINUTE,
      embeddedNodes: [
        flowNode({
          nodeId: 'worker:ctx-watch',
          kind: 'worker',
          parentNodeId: 'session:chat-cli',
          avatar: A.agent('pi'),
          botName: 'pi',
          title: '监听 .taskflowrc 文件变更事件',
          agent: 'pi',
          model: 'deepseek-flash',
          status: 'working',
          projectName: 'acme-infra',
          branch: 'chore/node-22',
          focusTarget: { kind: 'worker', terminalId: 'term-pi' },
        }),
        flowNode({
          nodeId: 'worker:ctx-rollback',
          kind: 'worker',
          parentNodeId: 'session:chat-cli',
          avatar: A.agent('codex'),
          botName: 'codex',
          title: '补充配置校验失败回滚逻辑',
          agent: 'codex',
          model: 'gpt-5-codex',
          status: 'planned',
          focusTarget: { kind: 'worker', terminalId: 'term-codex' },
        }),
      ],
      updatedAt: NOW - 5 * MINUTE,
    }),
    card({
      cardId: 'chat-oauth-domains',
      orchestratorChatId: 'chat-oauth-domains',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-4'),
      title: '接入第三方 OAuth 回调域名白名单',
      lane: 'blocked',
      subStatus: '阻塞',
      targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-oauth', closed: false }],
      projects: ['acme-web'],
      branches: ['fix/oauth-whitelist'],
      activityText: '等待 owner 在生产环境配置回调域名白名单',
      participants: [
        participant({ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-oauth', avatar: A.bot('bot-pm', '项', 'tone-1'), status: 'blocked', isActiveFocus: true, activityText: '等待生产回调域名白名单配置', activeWorkerCount: 1 }),
      ],
      activeWorkerCount: 1,
      workers: [worker('codex', 'gpt-5-codex', 'blocked', 34 * MINUTE, false, 'chat-oauth')],
      waitingSince: NOW - 28 * MINUTE,
      confirmSummary: '等待 owner 配置生产回调 URL',
      embeddedNodes: [
        flowNode({
          nodeId: 'worker:ctx-verify',
          kind: 'worker',
          parentNodeId: 'session:chat-oauth-domains',
          avatar: A.agent('codex'),
          botName: 'codex',
          title: '校验回调域名签名参数',
          agent: 'codex',
          model: 'gpt-5-codex',
          status: 'blocked',
          projectName: 'acme-web',
          branch: 'fix/oauth-whitelist',
          focusTarget: { kind: 'worker', terminalId: 'term-codex' },
        }),
      ],
      updatedAt: NOW - 14 * MINUTE,
    }),
    card({
      cardId: 'chat-worktree-gc',
      orchestratorChatId: 'chat-worktree-gc',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-2'),
      title: '重构多工作树并发清理策略',
      lane: 'needs_confirm',
      subStatus: '等待你确认',
      targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-wt', closed: false }],
      projects: ['taskflow-ide'],
      branches: ['docs/worktree-lock'],
      activityText: '清理方案已交付，等你确认是否落地',
      participants: [
        participant({ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-wt', avatar: A.bot('bot-pm', '项', 'tone-1'), status: 'needs_you', isActiveFocus: true, activityText: '等待确认多工作树清理方案' }),
      ],
      waitingSince: NOW - 2 * HOUR,
      confirmSummary: '方案已交付，待 owner 确认落地',
      embeddedNodes: [
        embPm(),
        flowNode({
          nodeId: 'worker:ctx-orphan',
          kind: 'worker',
          parentNodeId: 'session:chat-worktree-gc',
          avatar: A.agent('codex'),
          botName: 'codex',
          title: '实现孤儿 worktree 自动回收',
          agent: 'codex',
          model: 'gpt-5-codex',
          status: 'done',
          projectName: 'taskflow-ide',
          branch: 'feat/gc-worktree',
          focusTarget: { kind: 'worker', terminalId: 'term-codex' },
        }),
      ],
      updatedAt: NOW - 9 * MINUTE,
    }),
    card({
      cardId: 'chat-contrast',
      orchestratorChatId: 'chat-contrast',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-5'),
      title: '修复插件面板暗色主题对比度',
      lane: 'done',
      subStatus: '清理中',
      targetBots: [{ botId: 'bot-ux', botName: 'UX Bot', chatId: 'chat-contrast-ux', closed: false }],
      projects: ['taskflow-ide'],
      branches: ['fix/contrast'],
      activityText: '对比度修复已交付，正在关闭下游会话',
      participants: [
        participant({ botId: 'bot-ux', botName: 'UX Bot', chatId: 'chat-contrast-ux', avatar: A.bot('bot-ux', 'UX', 'tone-2'), status: 'done', isDelivered: true, activityText: '验证 WCAG AA 文本对比度' }),
      ],
      waitingSince: NOW - 4 * MINUTE,
      cleanupState: 'cleaning',
      cleanupMessage: '正在关闭下游会话',
      embeddedNodes: [
        flowNode({
          nodeId: 'session:chat-contrast-ux',
          kind: 'bot',
          parentNodeId: 'session:chat-contrast',
          avatar: A.emoji('🧐'),
          botName: 'UX Bot',
          title: '验证 WCAG AA 文本对比度',
          agent: 'codex',
          model: 'gpt-5-codex',
          status: 'done',
          projectName: 'taskflow-ide',
          branch: 'fix/contrast',
          focusTarget: { kind: 'chat', chatId: 'chat-contrast-ux' },
        }),
      ],
      updatedAt: NOW - 4 * MINUTE,
    }),
    card({
      cardId: 'chat-shortcuts',
      orchestratorChatId: 'chat-shortcuts',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-6'),
      title: '新增任务流快捷键导航',
      lane: 'done',
      subStatus: '已回收',
      targetBots: [{ botId: 'bot-fe', botName: '前端工程师', chatId: 'chat-shortcuts-fe', closed: true }],
      projects: ['acme-web'],
      branches: ['feat/shortcuts'],
      activityText: '快捷键导航已交付并回收',
      waitingSince: NOW - 2 * HOUR,
      cleanupState: 'reclaimed',
      cleanupMessage: '全部下游会话已回收',
      embeddedNodes: [],
      updatedAt: NOW - 2 * HOUR,
    }),
    // Older than the default 24h fold window: hidden while「折叠 24h」is on.
    card({
      cardId: 'chat-billing-export',
      orchestratorChatId: 'chat-billing-export',
      orchestratorBotId: 'bot-orchestrator',
      avatar: A.initials('OR', 'tone-7'),
      title: '导出账单对账明细',
      lane: 'done',
      subStatus: '已回收',
      targetBots: [{ botId: 'bot-api', botName: '接口工程师', chatId: 'chat-billing-api', closed: true }],
      projects: ['acme-api'],
      branches: ['feat/billing-export'],
      activityText: '账单导出已交付并回收',
      waitingSince: NOW - 30 * HOUR,
      cleanupState: 'reclaimed',
      cleanupMessage: '全部下游会话已回收',
      archived: true,
      embeddedNodes: [],
      updatedAt: NOW - 30 * HOUR,
    }),
  ]

  /* ---- v0.9.0 Wave 2 desktop scenarios (Refs #29) ------------------------- */
  if (scenario === 'recursive-workers') {
    const recFront = workerSummary({ dispatchId: 'ctx-rec-front', title: '前端卡片组件改造与隐藏已交付折叠行', elapsedMs: 4 * MINUTE, ownerBotName: '项目经理', focusTarget: { kind: 'worker', chatId: 'chat-rec-front', terminalId: 'term-front', botId: 'bot-pm' } })
    const recMobile = workerSummary({ dispatchId: 'ctx-rec-mobile', title: '移动端头像与列表适配', elapsedMs: 9 * MINUTE, ownerBotName: '前端工程师', focusTarget: { kind: 'worker', chatId: 'chat-rec-mobile', terminalId: 'term-mobile', botId: 'bot-fe' } })
    const recMd = workerSummary({ dispatchId: 'ctx-rec-md', title: 'Markdown 安全渲染单测', elapsedMs: 2 * MINUTE, state: 'waiting', ownerBotName: '项目经理', focusTarget: { kind: 'worker', chatId: 'chat-rec-md', terminalId: 'term-md', botId: 'bot-pm' } })
    const recQa = workerSummary({ dispatchId: 'ctx-rec-qa', title: '回归验证直达按钮热区与 stopPropagation', elapsedMs: 6 * MINUTE, ownerBotName: '测试工程师', focusTarget: { kind: 'worker', chatId: 'chat-rec-qa', terminalId: 'term-qa', botId: 'bot-qa' } })
    sessionCards.unshift(
      card({
        cardId: 'chat-recursive-workers',
        orchestratorChatId: 'chat-recursive-workers',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-2'),
        title: '桌面看板 Worker 直达与多层递归改造',
        lane: 'in_progress',
        subStatus: '进行中',
        targetBots: [
          { botId: 'bot-arch', botName: '架构师', chatId: 'chat-rec-arch', closed: false },
          { botId: 'bot-pm', botName: '项目经理', chatId: 'chat-rec-pm', closed: false },
          { botId: 'bot-fe', botName: '前端工程师', chatId: 'chat-rec-fe', closed: false },
          { botId: 'bot-qa', botName: '测试工程师', chatId: 'chat-rec-qa', closed: false },
        ],
        projects: ['acme-web'],
        branches: ['feat/worker-jump'],
        activityText: '项目经理与前端工程师各自推进直属 Worker；架构师在等待下游回报',
        participants: [
          participant({
            botId: 'bot-arch',
            botName: '架构师',
            chatId: 'chat-rec-arch',
            avatar: A.bot('bot-arch', '架', 'tone-7'),
            status: 'waiting',
            activityText: '等待下游前端工程师回报接口适配结果',
            activeWorkerCount: 0,
            subtreeActiveWorkerCount: 0,
            activeWorkers: [],
            directActiveWorkerCount: 0,
            directActiveWorkers: [],
          }),
          participant({
            botId: 'bot-pm',
            botName: '项目经理',
            chatId: 'chat-rec-pm',
            avatar: A.bot('bot-pm', '项', 'tone-1'),
            status: 'working',
            isActiveFocus: true,
            activityText: '统筹卡片改造并派发 Worker',
            activeWorkerCount: 3,
            subtreeActiveWorkerCount: 3,
            activeWorkers: [recFront, recMobile, recMd],
            directActiveWorkerCount: 2,
            directActiveWorkers: [recFront, recMd],
          }),
          participant({
            botId: 'bot-fe',
            botName: '前端工程师',
            chatId: 'chat-rec-fe',
            avatar: A.bot('bot-fe', '前', 'tone-0'),
            status: 'working',
            activityText: '移动端头像与列表适配',
            activeWorkerCount: 1,
            subtreeActiveWorkerCount: 1,
            activeWorkers: [recMobile],
            directActiveWorkerCount: 1,
            directActiveWorkers: [recMobile],
          }),
          participant({
            botId: 'bot-qa',
            botName: '测试工程师',
            chatId: 'chat-rec-qa',
            avatar: A.bot('bot-qa', '测', 'tone-6'),
            status: 'working',
            activityText: '回归验证 Worker 直达与展开',
            activeWorkerCount: 1,
            subtreeActiveWorkerCount: 1,
            activeWorkers: [recQa],
            directActiveWorkerCount: 1,
            directActiveWorkers: [recQa],
          }),
          participant({ botId: 'bot-research', botName: '调研专家', chatId: 'chat-rec-research', avatar: A.bot('bot-research', '研', 'tone-4'), status: 'done', isDelivered: true, activityText: '已交付：快捷键与热区调研结论' }),
        ],
        activeWorkerCount: 4,
        workers: [
          worker('codex', 'gpt-5-codex', 'working', 4 * MINUTE, true, 'chat-rec-pm'),
          worker('pi', 'deepseek-flash', 'working', 9 * MINUTE, true, 'chat-rec-fe'),
          worker('claude', 'sonnet-4', 'waiting', 2 * MINUTE, true, 'chat-rec-pm'),
        ],
        waitingSince: NOW - 14 * MINUTE,
        embeddedNodes: [],
        updatedAt: NOW - 1 * MINUTE,
      }),
    )
  }

  /* ---- #44 multilevel delegation: Root → L1 → L2 → L3 (depth 1/2/3; depth 4 clamps to 3) ------ */
  if (scenario === 'multilevel-delegation') {
    sessionCards.unshift(
      card({
        cardId: 'chat-multilevel',
        orchestratorChatId: 'chat-multilevel',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-3'),
        title: '多级下游 Bot 委派边缩进校验',
        lane: 'in_progress',
        subStatus: '进行中',
        targetBots: [
          { botId: 'bot-l1', botName: '一级协调', chatId: 'chat-ml-l1', closed: false },
          { botId: 'bot-l2', botName: '二级实施', chatId: 'chat-ml-l2', closed: false },
          { botId: 'bot-l3', botName: '三级验收', chatId: 'chat-ml-l3', closed: false },
          { botId: 'bot-l4', botName: '四级观察', chatId: 'chat-ml-l4', closed: false },
        ],
        projects: ['acme-web'],
        branches: ['feat/multilevel'],
        activityText: '四层委派：一级协调派发二级实施，再派三级验收；四级按三级封顶渲染',
        participants: [
          participant({ botId: 'bot-l1', botName: '一级协调', chatId: 'chat-ml-l1', avatar: A.bot('bot-l1', '一', 'tone-1'), status: 'working', isActiveFocus: true, depth: 1, activityText: '拆解任务并派发二级实施', activeWorkerCount: 1, activeWorkers: [workerSummary({ dispatchId: 'ctx-ml-l1', title: '整理多级委派契约', elapsedMs: 5 * MINUTE, ownerBotName: '一级协调', focusTarget: { kind: 'worker', chatId: 'chat-ml-l1', terminalId: 'term-ml-l1', botId: 'bot-l1' } })] }),
          participant({ botId: 'bot-l2', botName: '二级实施', chatId: 'chat-ml-l2', avatar: A.bot('bot-l2', '二', 'tone-2'), status: 'working', depth: 2, activityText: '实现缩进与引导线', activeWorkerCount: 1, activeWorkers: [workerSummary({ dispatchId: 'ctx-ml-l2', title: '桌面分支缩进渲染', elapsedMs: 4 * MINUTE, ownerBotName: '二级实施', focusTarget: { kind: 'worker', chatId: 'chat-ml-l2', terminalId: 'term-ml-l2', botId: 'bot-l2' } })] }),
          participant({ botId: 'bot-l3', botName: '三级验收', chatId: 'chat-ml-l3', avatar: A.bot('bot-l3', '三', 'tone-5'), status: 'waiting', depth: 3, activityText: '等待回归验收', activeWorkerCount: 0, activeWorkers: [] }),
          participant({ botId: 'bot-l4', botName: '四级观察', chatId: 'chat-ml-l4', avatar: A.bot('bot-l4', '四', 'tone-4'), status: 'waiting', depth: 4, activityText: '深度 4 按三级封顶渲染', activeWorkerCount: 0, activeWorkers: [] }),
        ],
        activeWorkerCount: 2,
        workers: [
          worker('pi', 'deepseek-flash', 'working', 5 * MINUTE, true, 'chat-ml-l1'),
          worker('claude', 'sonnet-4', 'working', 4 * MINUTE, true, 'chat-ml-l2'),
        ],
        waitingSince: NOW - 9 * MINUTE,
        embeddedNodes: [],
        updatedAt: NOW - 1 * MINUTE,
      }),
    )
  }

  const needsYouScenarios = [
    'needs-you-review',
    'needs-you-conflict',
    'needs-you-error',
    'needs-you-mixed',
    'needs-you-stale-source',
    'needs-you-multi-full',
    'needs-you-multi-mixed',
  ]
  if (needsYouScenarios.indexOf(scenario) >= 0) {
    sessionCards.unshift(
      card({
        cardId: 'chat-ny-review',
        orchestratorChatId: 'chat-ny-review',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-1'),
        title: '手机端头像与详情改版',
        lane: 'needs_confirm',
        subStatus: '等待你确认',
        targetBots: [{ botId: 'bot-pm', botName: '产品经理', chatId: 'chat-ny-pm', closed: false }],
        projects: ['taskflow-ide'],
        branches: ['feat/mobile-avatar'],
        activityText: '审阅方案已回传，等你拍板落地策略',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: '产品经理',
            chatId: 'chat-ny-pm',
            avatar: A.bot('bot-pm', '产', 'tone-1'),
            status: 'needs_you',
            isActiveFocus: true,
            activityText: '等待确认手机端头像与审阅页的落地策略',
            activeWorkerCount: 2,
            activeWorkers: [
              workerSummary({ dispatchId: 'ctx-ny-design', title: '整理改版方案对比表', elapsedMs: 12 * MINUTE, ownerBotName: '产品经理', focusTarget: { kind: 'worker', chatId: 'chat-ny-design', terminalId: 'term-ny-design', botId: 'bot-pm' } }),
              workerSummary({ dispatchId: 'ctx-ny-copy', title: '整理来源 Bot 原话摘要', elapsedMs: 8 * MINUTE, state: 'waiting', focusTarget: { kind: 'worker', chatId: 'chat-ny-copy', terminalId: 'term-ny-copy', botId: 'bot-pm' } }),
            ],
          }),
          participant({ botId: 'bot-research', botName: '调研专家', chatId: 'chat-ny-research', avatar: A.bot('bot-research', '研', 'tone-4'), status: 'done', isDelivered: true, activityText: '已交付：竞品审阅抽屉调研' }),
        ],
        activeWorkerCount: 2,
        workers: [worker('pi', 'deepseek-flash', 'working', 12 * MINUTE, true, 'chat-ny-pm')],
        waitingSince: NOW - 2 * HOUR,
        confirmSummary: '改版方案已交付，待 owner 确认落地策略',
        embeddedNodes: [],
        updatedAt: NOW - 3 * MINUTE,
      }),
    )
  }

  /* ---- #85 desktop drawer scenarios (orchestrator brief + delivery closeout) --------------- */
  const tf85Scenarios = [
    'tf85-a-short',
    'tf85-a-long',
    'tf85-a-burst',
    'tf85-a-earlier',
    'tf85-a-waiting',
    'tf85-a-error',
    'tf85-b-delivered',
    'tf85-b-send-ok',
    'tf85-b-send-fail',
    'tf85-b-closed',
    'tf85-b-finish-ok',
    'tf85-b-finish-blocked',
  ]
  if (tf85Scenarios.indexOf(scenario) >= 0) {
    const isDeliveryScenario = scenario.indexOf('tf85-b-') === 0
    sessionCards.unshift(
      card({
        cardId: 'chat-tf85',
        orchestratorChatId: 'chat-tf85',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-1'),
        title: '报表导出默认排序与缓存策略升级',
        lane: 'needs_confirm',
        subStatus: isDeliveryScenario ? '已交付·待收尾' : '等待你确认',
        targetBots: [],
        projects: ['示例项目'],
        branches: ['feat/export-sort'],
        activityText: isDeliveryScenario
          ? '本轮任务已交付，等待你确认收尾'
          : '已经梳理好发布背景，等你确认落地口径',
        participants: [],
        activeWorkerCount: 0,
        workers: [],
        waitingSince: NOW - 40 * MINUTE,
        confirmSummary: isDeliveryScenario
          ? '交付总结已回传，可直接查看并决定是否收尾'
          : '待拍板事项与背景说明已汇总',
        embeddedNodes: [],
        updatedAt: NOW - 2 * MINUTE,
      }),
    )
  }

  const inspection = {
    cardId: 'chat-root',
    isClean: false,
    downstreamSessions: [
      {
        chatId: 'chat-pm',
        botId: 'bot-pm',
        botName: 'Coordinator Bot',
        title: 'Coordinator Bot · 拆解认证模块接口契约与单测清单',
        depth: 1,
        closed: false,
        openItemCount: 1,
        primaryItem: { number: 104, status: 'in_progress' },
      },
      {
        chatId: 'chat-ux',
        botId: 'bot-ux',
        botName: 'UX Bot',
        title: 'UX Bot · 静态稿挑刺',
        depth: 2,
        closed: false,
        openItemCount: 1,
        primaryItem: { number: 108, status: 'planned' },
      },
    ],
    activeWorkers: [worker('codex', 'gpt-5-codex', 'working', 8 * MINUTE, true)],
    settledWorkers: [],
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
    ],
    reasons: [
      '仍有 1 个活跃 Worker：codex(ctx-codex-480)',
      '/workspace/acme-web 有未提交改动：M src/auth/oauth-client.ts',
      '/workspace/acme-web 有 1 个未推送提交',
    ],
  }

  const bots = [
    { id: 'bot-orchestrator', name: '编排 Bot', agent: 'pi' },
    { id: 'bot-pm', name: 'Coordinator Bot', agent: 'pi' },
    { id: 'bot-research', name: '调研专家', agent: 'pi' },
    { id: 'bot-ui', name: 'UI 设计师', agent: 'codex' },
    { id: 'bot-ux', name: 'UX Bot', agent: 'codex' },
    { id: 'bot-closeout', name: '收尾专家', agent: 'pi' },
    { id: 'bot-fe', name: '前端工程师', agent: 'codex' },
    { id: 'bot-api', name: '接口工程师', agent: 'pi' },
    { id: 'bot-infra', name: '运维专家', agent: 'pi' },
    { id: 'bot-qa', name: '测试工程师', agent: 'pi' },
  ]

  const settings = {
    orchestratorBot: '编排 Bot',
    closeoutBot: 'Closeout Bot',
    bindingFilePath: '',
    refreshSeconds: 15,
    autoCollapseArchivedHours: 24,
    enablePromptProtocolHook: true,
    showHomeChat: false,
    orcaCli: '',
    watchdogEnabled: true,
    watchdogIntervalMinutes: 5,
    watchdogAutoDispatch: true,
    watchdogAutoDelegate: true,
    watchdogStaleHours: 4,
    closeOrchestratorOnReclaim: true,
    enableMobileWeb: false,
    mobileWebPort: 41744,
  }
  // The first-run scenario starts genuinely unconfigured, so the card's 2B「不预选」is the real state.
  if (scenario === 'no-orchestrator') {
    settings.orchestratorBot = ''
    settings.closeoutBot = ''
  }

  /* ---- 0.8.0 mobile web board fixtures ------------------------------------ */
  const MOBILE_WEB_DEFAULT_PORT = 41744
  function mobileWebAddresses(port) {
    return [
      { url: `http://192.168.1.20:${port}/`, kind: 'lan', label: 'Wi-Fi' },
      { url: `http://100.64.0.5:${port}/`, kind: 'tailscale', label: '' },
    ]
  }
  function mobileWebFixture() {
    switch (scenario) {
      case 'mobile-web-on':
        return {
          enabled: true,
          listening: true,
          port: 41744,
          configuredPort: 41744,
          addresses: mobileWebAddresses(41744),
        }
      case 'mobile-web-no-address':
        // A wildcard bind row must be dropped by the drawer and end in the explicit no-address hint.
        return {
          enabled: true,
          listening: true,
          port: 41744,
          configuredPort: 41744,
          addresses: [{ url: 'http://0.0.0.0:41744/', kind: 'lan', label: 'wildcard' }],
        }
      case 'mobile-web-port-shift':
        return {
          enabled: true,
          listening: true,
          port: 41745,
          configuredPort: 41744,
          addresses: mobileWebAddresses(41745),
        }
      case 'mobile-web-error':
        return {
          enabled: true,
          listening: false,
          port: null,
          configuredPort: 41744,
          error: '10 个候选端口全被占用',
          addresses: [],
        }
      case 'mobile-web-off':
      default:
        return {
          enabled: false,
          listening: false,
          port: null,
          configuredPort: MOBILE_WEB_DEFAULT_PORT,
          addresses: [],
        }
    }
  }
  if (scenario.indexOf('mobile-web-') === 0) {
    settings.enableMobileWeb = scenario !== 'mobile-web-off'
    settings.mobileWebPort = MOBILE_WEB_DEFAULT_PORT
  }
  const mobileWeb = mobileWebFixture()

  /* ---- 0.7.0 view F (Agent CLI manager) preview fixtures ---- */
  const cliManagers = [
    { id: 'npm', available: true, version: '11.19.1' },
    { id: 'pnpm', available: true, version: '12.4.1' },
    { id: 'yarn', available: false },
    { id: 'brew', available: true, version: '4.6.0' },
    { id: 'mise', available: false },
    { id: 'winget', available: false },
  ]
  function cliItem(entry) {
    return {
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode',
      source: 'orca',
      installed: false,
      version: null,
      orcaRecognized: false,
      action: 'install',
      manager: 'npm',
      commandPlan: {
        manager: 'npm',
        file: 'npm',
        args: ['install', '-g', 'opencode-ai@latest'],
        display: 'npm install -g opencode-ai@latest',
      },
      manualCommand: 'npm install -g opencode-ai',
      ...entry,
    }
  }
  let mockCliItems = [
    cliItem({
      id: 'claude',
      name: 'Claude Code',
      command: 'claude',
      source: 'orca',
      installed: true,
      version: '1.2.0',
      orcaRecognized: true,
      action: 'update',
      commandPlan: {
        manager: 'npm',
        file: 'npm',
        args: ['install', '-g', '@anthropic-ai/claude-code@latest'],
        display: 'npm install -g @anthropic-ai/claude-code@latest',
      },
      manualCommand: 'npm install -g @anthropic-ai/claude-code@latest',
    }),
    cliItem({
      id: 'pi',
      name: 'Pi',
      command: 'pi',
      source: 'external',
      installed: true,
      version: '1.8.0',
      orcaRecognized: true,
      action: 'update',
      commandPlan: {
        manager: 'npm',
        file: 'npm',
        args: ['install', '-g', '@earendil-works/pi-coding-agent@latest'],
        display: 'npm install -g @earendil-works/pi-coding-agent@latest',
      },
      manualCommand: 'npm install -g @earendil-works/pi-coding-agent@latest',
    }),
    cliItem({}),
    cliItem({
      id: 'codex',
      name: 'Codex CLI',
      command: 'codex',
      source: 'orca',
      installed: false,
      version: null,
      orcaRecognized: false,
      action: 'install',
      commandPlan: {
        manager: 'npm',
        file: 'npm',
        args: ['install', '-g', '@openai/codex@latest'],
        display: 'npm install -g @openai/codex@latest',
      },
      manualCommand: 'npm install -g @openai/codex@latest',
    }),
  ]
  if (scenario === 'cli-missing') {
    mockCliItems = mockCliItems.map((item) => ({
      ...item,
      installed: false,
      version: null,
      orcaRecognized: false,
      action: 'install',
    }))
  }
  if (scenario === 'cli-installed') {
    mockCliItems = mockCliItems.map((item) => ({
      ...item,
      installed: true,
      version: item.version || '1.0.0',
      orcaRecognized: true,
      action: 'update',
    }))
  }
  let mockCliManagers = cliManagers
  if (scenario === 'cli-no-manager') {
    mockCliManagers = cliManagers.map((manager) => ({ ...manager, available: false }))
    mockCliItems = mockCliItems.map((item) => ({ ...item, manager: null, commandPlan: null }))
  }
  const mockCliRuns = new Map()
  let mockCliSeq = 0

  /* Three tiers of representative findings: a red-line unverifiable worker (critical), a broken
     downstream-chat cleanup and a reclaimable worker (warning), plus the two low-noise drawer-only
     hints — 2B (covered by a later run) and 4A (idle worktree). Auto-handled items are hidden so the
     drawer stays zero-noise; the preview RPCs below mutate these in place so「立即处置」/「交给编排 Bot
     处理」/「不再提醒」make the card vanish, drop the pill count and (for a delegation) add a real
     「推进中」card. */
  const watchdogAlerts = [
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
      id: 'worker_stalled_or_orphan:ctx-claude-204',
      kind: 'worker_stalled_or_orphan',
      subKind: 'unverifiable_worker',
      severity: 'critical',
      title: 'Worker 存活未知：ctx-claude-204',
      detail:
        'dispatch ctx-claude-204 的存活状态无法核实（liveness=unverifiable，terminalState=release_unknown），属红线：插件不会盲杀或自动重派。',
      humanHint: '通常是 Orca 重启或进程脱管导致无法核实存活；开启自动委派时连续 2 个巡检周期未消会自动交给编排 Bot 排查，也可立即手动转交（不会删除代码）。',
      remediationMode: 'escalate_only',
      targetChatId: 'chat-pm',
      dispatchId: 'ctx-claude-204',
      stateSignature: 'ctx-claude-204:unverifiable',
      detectedAt: NOW - 6 * MINUTE,
      attempts: 0,
      maxAttempts: 2,
      status: 'escalated',
      lastActionAt: NOW - 6 * MINUTE,
      lastActionMessage: '已升级给编排 Bot 与 owner',
    },
    {
      id: 'orphan_chat_or_item:orphan_downstream_chat:chat-orphan-ux',
      kind: 'orphan_chat_or_item',
      subKind: 'orphan_downstream_chat',
      severity: 'warning',
      title: '残留下游会话：UX Bot',
      detail: '下游会话 chat-orphan-ux 的上游任务已关闭，它仍未关闭，需要清理。',
      humanHint: '上游任务已经结束，这个下游会话还在占位；可一键交给编排 Bot 确认没有未交付内容后安全关闭。',
      remediationMode: 'auto_orchestrator_cleanup',
      targetChatId: 'chat-orphan-ux',
      routingChatId: 'chat-root',
      targetBotName: 'UX Bot',
      stateSignature: 'chat-orphan-ux:orphan',
      detectedAt: NOW - 4 * MINUTE,
      attempts: 2,
      maxAttempts: 2,
      status: 'circuit_broken',
      lastActionAt: NOW - 18 * MINUTE,
      lastActionMessage: '已升级给编排 Bot 与 owner',
    },
    {
      id: 'quota_resume_overdue:ctx-codex-212',
      kind: 'quota_resume_overdue',
      subKind: 'quota_resume_overdue',
      severity: 'info',
      title: '额度恢复未续跑（已有后续助手）：ctx-codex-212',
      detail:
        '额度限流已于 ' +
        new Date(NOW - 18 * MINUTE).toISOString() +
        ' 恢复，但同任务树已有后续运行/成功助手（ctx_e269e0f852c5），已暂停自动催办，请确认原限流任务是否已被替代。',
      humanHint: '同任务树已有后续运行/成功助手（ctx_e269e0f852c5），已暂停自动催办，请确认原限流任务是否已被替代。',
      remediationMode: 'drawer_only',
      targetChatId: 'chat-fe',
      dispatchId: 'ctx-codex-212',
      coveringDispatchId: 'ctx_e269e0f852c5',
      stateSignature: 'quota_resume_overdue|ctx-codex-212|info|failed||ctx_e269e0f852c5',
      detectedAt: NOW - 12 * MINUTE,
      attempts: 0,
      maxAttempts: 2,
      status: 'open',
    },
    {
      id: 'quota_resume_overdue:ctx-codex-301',
      kind: 'quota_resume_overdue',
      subKind: 'quota_resume_overdue',
      severity: 'critical',
      title: '额度恢复未续跑：ctx-codex-301',
      detail:
        '额度限流已于 ' +
        new Date(NOW - 22 * MINUTE).toISOString() +
        ' 恢复，dispatch ctx-codex-301 已终止，之后没有新的派发或回信。',
      humanHint: '未能定位归属执行子会话，已暂停自动催办；可在抽屉手动点击交由编排 Bot 新建对话转派。',
      remediationMode: 'auto_orchestrator_resume',
      routingFallbackReason: '未能定位归属执行子会话',
      stateSignature: 'quota_resume_overdue|ctx-codex-301|critical|failed||',
      detectedAt: NOW - 7 * MINUTE,
      attempts: 0,
      maxAttempts: 2,
      status: 'open',
    },
    {
      id: 'orphan_worktree:/workspace/acme-api',
      kind: 'orphan_worktree',
      subKind: 'orphan_worktree',
      severity: 'info',
      title: '闲置 Worktree：fix/webhook-retry',
      detail: '/workspace/acme-api（fix/webhook-retry）无活跃 Worker、无未关闭会话关联，当前存在未提交改动 1 个文件、未推送提交 2 个。只报告：插件绝不自动删除任何 worktree 或分支。',
      humanHint: '无活跃任务关联的独立工作树，属于低噪提示：只展示在巡检抽屉，不会自动委派或清理，可按需交给编排 Bot 核查是否已合入。',
      remediationMode: 'drawer_only',
      worktreePath: '/workspace/acme-api',
      stateSignature: 'worktree:/workspace/acme-api:1:2',
      detectedAt: NOW - 3 * MINUTE,
      attempts: 0,
      maxAttempts: 2,
      status: 'open',
    },
  ]
  // v0.11.0 极简三态 / 归档干净 / 阻塞态场景夹具。
  if (scenario === 'cleanup-closing-out') {
    sessionCards.push(
      card({
        cardId: 'chat-closing-out',
        orchestratorChatId: 'chat-closing-out',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-2'),
        title: '收尾阶段一：正在清理文件与分支',
        lane: 'done',
        subStatus: '收尾提交中',
        targetBots: [{ botId: 'bot-closeout', botName: '收尾专家', chatId: 'chat-closing-out-closeout', closed: false }],
        projects: ['acme-web'],
        branches: ['feat/cleanup-stage-one'],
        activityText: '已自动委派收尾，正在清理文件与分支',
        participants: [],
        waitingSince: NOW - 2 * MINUTE,
        cleanupState: 'closing_out',
        cleanupMessage: '已自动委派收尾，正在清理文件与分支',
        embeddedNodes: [],
        updatedAt: NOW - 2 * MINUTE,
      }),
    )
  }
  if (scenario === 'cleanup-partial') {
    sessionCards.push(
      card({
        cardId: 'chat-partial',
        orchestratorChatId: 'chat-partial',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-2'),
        title: '收尾阶段二：正在关闭对话',
        lane: 'done',
        subStatus: '清理中',
        targetBots: [
          { botId: 'bot-pm', botName: '项目经理', chatId: 'chat-partial-pm', closed: true },
          { botId: 'bot-fe', botName: '前端工程师', chatId: 'chat-partial-fe', closed: false },
          { botId: 'bot-qa', botName: '测试工程师', chatId: 'chat-partial-qa', closed: false },
        ],
        projects: ['acme-web'],
        branches: ['feat/cleanup-progress'],
        activityText: '1 个下游会话已关闭，剩余 2 个等待关闭',
        participants: [],
        waitingSince: NOW - 2 * MINUTE,
        cleanupState: 'cleaning',
        cleanupMessage: '正在关闭对话',
        cleanupProgress: {
          total: 3,
          closed: 1,
          pending: 2,
          items: [
            { chatId: 'chat-partial-pm', botName: '项目经理', title: '梳理收尾链路', state: 'closed' },
            { chatId: 'chat-partial-fe', botName: '前端工程师', title: '收尾进度条组件', state: 'pending' },
            { chatId: 'chat-partial-qa', botName: '测试工程师', title: '回归验证关窗路径', state: 'pending' },
          ],
        },
        embeddedNodes: [],
        updatedAt: NOW - 2 * MINUTE,
      }),
    )
  }
  if (scenario === 'cleanup-blocked') {
    sessionCards.push(
      card({
        cardId: 'chat-blocked',
        orchestratorChatId: 'chat-blocked',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-4'),
        title: '收尾安全阻断：中文原因与重试',
        lane: 'blocked',
        subStatus: '清理异常',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-blocked-pm', closed: false }],
        projects: ['acme-web'],
        branches: ['fix/blocked-cleanup'],
        activityText: '收尾被安全红线阻断，等待处理后重试',
        participants: [],
        waitingSince: NOW - 3 * MINUTE,
        cleanupState: 'blocked',
        cleanupMessage: '仍有 2 项待你拍板的事项',
        embeddedNodes: [],
        updatedAt: NOW - 3 * MINUTE,
      }),
    )
  }
  if (scenario === 'archived-clean') {
    sessionCards.push(
      card({
        cardId: 'chat-archived-clean',
        orchestratorChatId: 'chat-archived-clean',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-5'),
        title: '归档干净示例',
        lane: 'done',
        subStatus: '已归档',
        targetBots: [{ botId: 'bot-api', botName: '接口工程师', chatId: 'chat-archived-clean-api', closed: true }],
        projects: ['acme-api'],
        branches: ['feat/archived-clean'],
        activityText: '任务已交付并干净归档',
        participants: [],
        waitingSince: NOW - 5 * MINUTE,
        cleanupState: 'reclaimed',
        cleanupMessage: '已收尾',
        archived: true,
        embeddedNodes: [],
        updatedAt: NOW - 5 * MINUTE,
      }),
    )
  }
  // v0.11.1 (issue #48): 已完工停泊 Worker 不再污染看板计数。仅展示夹具：1 个真在跑 + 2 个已停泊 →
  // Bot 只显示 1 个 Worker；全停泊 → 0 且不推进中。真实数据由后端 graph-builder 过滤，前端零改动。
  if (scenario === 'parked-done') {
    sessionCards.unshift(
      card({
        cardId: 'chat-parked-mixed',
        orchestratorChatId: 'chat-parked-mixed',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-1'),
        title: '1 个真在跑 + 2 个已完工停泊 → Bot 只显示 1 个 Worker',
        lane: 'in_progress',
        subStatus: '进行中',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-parked-pm', closed: false }],
        projects: ['acme-web'],
        branches: ['feat/parked-done'],
        activeWorkerCount: 1,
        activityText: '协调 Bot 有 1 个 Worker 真在跑；另外 2 个已完工停泊的 Worker 不再计入，也不显示',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: 'Coordinator Bot',
            chatId: 'chat-parked-pm',
            avatar: A.bot('bot-pm', '协', 'tone-1'),
            status: 'working',
            activityText: '只显示 1 个真在跑的 Worker；2 个已完工停泊的隐藏',
            activeWorkerCount: 1,
            directActiveWorkerCount: 1,
          }),
        ],
        embeddedNodes: [
          flowNode({
            nodeId: 'session:chat-parked-pm',
            kind: 'bot',
            parentNodeId: 'session:chat-parked-mixed',
            avatar: A.bot('bot-pm', '协', 'tone-1'),
            botName: 'Coordinator Bot',
            title: '只显示 1 个真在跑的 Worker',
            status: 'working',
            projectName: 'acme-web',
            branch: 'feat/parked-done',
            activeWorkerCount: 1,
            directActiveWorkerCount: 1,
            activityText: '2 个已完工停泊的 Worker 已被隐藏',
          }),
          flowNode({
            nodeId: 'worker:ctx-running',
            kind: 'worker',
            parentNodeId: 'session:chat-parked-pm',
            avatar: A.agent('codex'),
            botName: 'codex',
            title: '真在跑的 Worker',
            status: 'working',
            projectName: 'acme-web',
            branch: 'feat/parked-done',
            focusTarget: { kind: 'worker', terminalId: 'term-codex' },
          }),
        ],
        updatedAt: NOW - 2 * MINUTE,
      }),
    )
    sessionCards.push(
      card({
        cardId: 'chat-parked-all',
        orchestratorChatId: 'chat-parked-all',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-5'),
        title: '全部已完工停泊 → 显示 0 个 Worker 且不推进中',
        lane: 'needs_confirm',
        subStatus: '本轮已交付',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-parked-pm2', closed: false }],
        projects: ['acme-web'],
        branches: ['feat/parked-done'],
        activeWorkerCount: 0,
        activityText: '两个 Worker 均已完工停泊：看板计 0 个 Worker，不显示为推进中，等待收尾确认',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: 'Coordinator Bot',
            chatId: 'chat-parked-pm2',
            avatar: A.bot('bot-pm', '协', 'tone-1'),
            status: 'done',
            isDelivered: true,
            activityText: '全部 Worker 已完工停泊',
            activeWorkerCount: 0,
            directActiveWorkerCount: 0,
          }),
        ],
        embeddedNodes: [
          flowNode({
            nodeId: 'session:chat-parked-pm2',
            kind: 'bot',
            parentNodeId: 'session:chat-parked-all',
            avatar: A.bot('bot-pm', '协', 'tone-1'),
            botName: 'Coordinator Bot',
            title: '无推进中的 Worker',
            status: 'done',
            isDelivered: true,
            projectName: 'acme-web',
            branch: 'feat/parked-done',
            activeWorkerCount: 0,
            directActiveWorkerCount: 0,
            activityText: '全部 Worker 已完工停泊',
          }),
        ],
        updatedAt: NOW - 3 * MINUTE,
      }),
    )
  }
  if (scenario === 'wave1a') {
    watchdogAlerts.push(
      {
        id: 'orphan_chat_or_item:orphan_downstream_chat:chat-orphan',
        kind: 'orphan_chat_or_item',
        subKind: 'orphan_downstream_chat',
        severity: 'warning',
        title: '残留下游会话：Downstream Bot',
        detail:
          '下游会话 chat-orphan 已结清并静默超过 4 小时，上游任务已关闭且无活跃绑定，将自动关闭。',
        humanHint:
          '该下游会话已结清且无活跃绑定，插件会静默调用 closeChats 关闭；若标签页正被查看会降级为温和提示，不会升级或熔断。',
        remediationMode: 'auto_close_chat',
        targetChatId: 'chat-orphan',
        targetBotName: 'Downstream Bot',
        stateSignature: 'chat-orphan:auto-close',
        detectedAt: NOW - 3 * MINUTE,
        attempts: 0,
        maxAttempts: 2,
        status: 'open',
      },
      {
        id: 'orphan_chat_or_item:downstream_needs_you:chat-needsyou',
        kind: 'orphan_chat_or_item',
        subKind: 'downstream_needs_you',
        severity: 'warning',
        title: '下游误设待你确认：Downstream Bot',
        detail:
          '下游会话 chat-needsyou 存在 needs-you Item「是否需要切换灰度方案」，应改回 planned 并把问题回传编排 Bot。',
        humanHint:
          '下游把等你拍板的问题留在了自己会话里；周期 1 会通知编排 Bot 并向下游发送降级纠偏，周期 2 仍存在才升级提醒。',
        remediationMode: 'auto_orchestrator_downgrade',
        targetChatId: 'chat-needsyou',
        routingChatId: 'chat-needsyou',
        routingBotName: 'Downstream Bot',
        needsYouItemTitle: '是否需要切换灰度方案',
        stateSignature: 'chat-needsyou:needs-you',
        detectedAt: NOW - 2 * MINUTE,
        attempts: 0,
        maxAttempts: 2,
        status: 'open',
      },
    )
  }
  let watchdogLastScanAt = NOW - 2 * MINUTE
  // Permanent「不再提醒」entries: hidden from the drawer and counted separately from the 24h
  // temporary ignore (which keeps the alert visible with an「已忽略 24h」chip).
  const permanentlyIgnoredIds = new Set()

  // The drawer and pill only show findings a person must handle. Auto-handled / silently cooling /
  // already-delegated items are hidden here, mirroring the real `watchdogView` filter.
  function visibleWatchdogAlerts() {
    return watchdogAlerts.filter(
      (alert) =>
        alert.status !== 'auto_dispatched' &&
        alert.status !== 'delegated' &&
        !permanentlyIgnoredIds.has(alert.id),
    )
  }

  function watchdogView() {
    const alerts = visibleWatchdogAlerts()
    const critical = alerts.filter((alert) => alert.severity === 'critical').length
    const warning = alerts.filter((alert) => alert.severity === 'warning').length
    const info = alerts.filter((alert) => alert.severity === 'info').length
    return {
      enabled: settings.watchdogEnabled !== false,
      lastScanAt: watchdogLastScanAt,
      alerts,
      counts: {
        // `total` is strictly `critical + warning`: low-noise hints never inflate it.
        total: critical + warning,
        critical,
        warning,
        info,
      },
      permanentlyIgnoredCount: watchdogAlerts.filter((alert) => permanentlyIgnoredIds.has(alert.id)).length,
    }
  }

  const tree = {
    root: { chatId: 'chat-root', botId: 'bot-orchestrator', botName: 'Orchestrator', chatTitle: '实现 OAuth2 登录与会话刷新', closed: false, home: true, depth: 0 },
    nodes: [],
    flowNodes: treeFlowNodes,
    driftAlerts: [drift],
    generatedAt: NOW,
  }

  function buildCards() {
    const cards = todos.map(todoCard).concat(sessionCards)
    return cards
  }

  function buildSessions() {
    // Only the orchestrator bot's own visible open tabs reach the switcher; a downstream bot chat is
    // never an orchestrator session, and the home chat obeys `showHomeChat`.
    const rows = sessionCards
      .filter((c) => c.lane !== 'done')
      .map((c) => ({
        chatId: c.orchestratorChatId,
        botId: c.orchestratorBotId,
        botName: '编排 Bot',
        title: c.title,
        lane: c.lane,
        closed: false,
      }))
    if (settings.showHomeChat) {
      rows.push({
        chatId: 'chat-home',
        botId: 'bot-orchestrator',
        botName: '编排 Bot',
        title: '编排 Bot · Home',
        lane: 'unassigned',
        closed: false,
      })
    }
    return rows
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
      highlightedNodeId: 'session:chat-pm',
    },
    tree: tree,
    cards: buildCards(),
    sessions: buildSessions(),
    bots,
    todos: todos,
    projects: projects,
    orchestratorConfigured: true,
    cliError: null,
    settings,
    statusBar: { needsConfirm: 1, blocked: 1 },
    watchdog: watchdogView(),
    mobileWeb: mobileWeb,
    warnings: [],
  }

  function noOrchestratorSnapshot() {
    return {
      generatedAt: NOW,
      focus: { mode: 'none', chatId: null, botId: null, botName: null, botChatOptions: [], note: '尚未配置编排 Bot', highlightedNodeId: null },
      tree: null,
      cards: todos.map(todoCard),
      sessions: [],
      bots,
      todos: todos,
      projects: projects,
      orchestratorConfigured: false,
      cliError: null,
      settings: { ...settings, orchestratorBot: '', closeoutBot: '' },
      statusBar: { needsConfirm: 0, blocked: 0 },
      watchdog: { enabled: true, lastScanAt: null, alerts: [], counts: { total: 0, critical: 0, warning: 0, info: 0 }, permanentlyIgnoredCount: 0 },
      mobileWeb: mobileWeb,
      warnings: [],
    }
  }

  // The CLI could not be reached while a Bot was already saved: the diagnostic must not read as
  // 「未配置」, and the saved values (orchestrator name + orca path) stay echoed.
  function cliErrorSnapshot() {
    return {
      generatedAt: NOW,
      focus: { mode: 'none', chatId: null, botId: null, botName: null, botChatOptions: [], note: '无法调用 orca CLI', highlightedNodeId: null },
      tree: null,
      cards: todos.map(todoCard),
      sessions: [],
      bots: [],
      todos: todos,
      projects: projects,
      orchestratorConfigured: false,
      cliError:
        '找不到可执行的 orca CLI（尝试路径：/Applications/Orca.app/Contents/Resources/bin/orca；spawn ENOENT）。请在 Task Flow 设置的「orca 命令路径」里填写本机 orca 的绝对路径，或确认 Orca 已正确安装。',
      settings: { ...settings, orchestratorBot: '编排 Bot', orcaCli: '/opt/homebrew/bin/orca' },
      statusBar: { needsConfirm: 0, blocked: 0 },
      watchdog: { enabled: true, lastScanAt: null, alerts: [], counts: { total: 0, critical: 0, warning: 0, info: 0 }, permanentlyIgnoredCount: 0 },
      mobileWeb: mobileWeb,
      warnings: [],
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
    projects: [],
    orchestratorConfigured: true,
    cliError: null,
    settings,
    statusBar: { needsConfirm: 0, blocked: 0 },
    watchdog: { enabled: true, lastScanAt: null, alerts: [], counts: { total: 0, critical: 0, warning: 0, info: 0 }, permanentlyIgnoredCount: 0 },
    mobileWeb: mobileWeb,
    warnings: [],
  }

  let todoSeq = 0

  /** The scenario's base snapshot, before the live settings are folded in. */
  function snapshotForScenario() {
    if (scenario === 'empty') return emptySnapshot
    if (scenario === 'no-orchestrator') return noOrchestratorSnapshot()
    if (scenario === 'cli-error') return cliErrorSnapshot()
    // Recompute the watchdog view so an item auto-handled by a prior RPC is already hidden.
    const base = {
      ...snapshot,
      watchdog: watchdogView(),
    }
    if (scenario === 'old-cli') {
      return {
        ...base,
        warnings: ['当前 Orca 版本不支持自动关闭会话（bot chats close），已降级为既有回收流程'],
      }
    }
    if (
      scenario === 'choices-conflict' ||
      scenario === 'choices-normal' ||
      scenario === 'choices-self-only' ||
      scenario === 'choices-chat-only'
    ) {
      return {
        ...base,
        bots: (base.bots || []).map((bot) => {
          if (bot.name === '编排 Bot') {
            if (scenario === 'choices-conflict') return { ...bot, choices: { codeWork: 'self', questions: 'chat' } }
            if (scenario === 'choices-self-only') return { ...bot, choices: { codeWork: 'self', questions: 'needs-you' } }
            if (scenario === 'choices-chat-only') return { ...bot, choices: { codeWork: 'workers', questions: 'needs-you' } }
            return { ...bot, choices: { codeWork: 'workers', questions: 'needs-you' } }
          }
          if (bot.name === 'Coordinator Bot') {
            if (scenario === 'choices-conflict' || scenario === 'choices-chat-only') {
              return { ...bot, choices: { codeWork: 'workers', questions: 'chat' } }
            }
            return { ...bot, choices: { codeWork: 'workers', questions: 'needs-you' } }
          }
          return bot
        }),
      }
    }
    if (scenario === 'approval-yes' || scenario === 'approval-no') {
      const approvalWorker = workerSummary({
        dispatchId: 'ctx-approval-1',
        title: '运行本地命令并修改文件',
        state: 'waiting',
        elapsedMs: 2 * MINUTE,
        ownerBotName: 'Coordinator Bot',
        focusTarget: { kind: 'worker', chatId: 'chat-rec-pm', terminalId: 'term-approval', botId: 'bot-pm' },
      })
      let patched = false
      const cards = (base.cards || []).map((entry) => {
        if (patched || !entry || entry.lane !== 'in_progress' || !Array.isArray(entry.participants) || entry.participants.length === 0) {
          return entry
        }
        patched = true
        const participants = entry.participants.map((row, index) => {
          if (index !== 0) return row
          const direct = Array.isArray(row.directActiveWorkers) ? row.directActiveWorkers : []
          const all = Array.isArray(row.activeWorkers) ? row.activeWorkers : direct
          return {
            ...row,
            status: 'waiting',
            directActiveWorkers: [...direct, approvalWorker],
            activeWorkers: [...all, approvalWorker],
            directActiveWorkerCount: (row.directActiveWorkerCount ?? direct.length) + 1,
            activeWorkerCount: (row.activeWorkerCount ?? all.length) + 1,
          }
        })
        return { ...entry, participants, activeWorkerCount: (entry.activeWorkerCount || 0) + 1 }
      })
      return { ...base, cards }
    }
    if (scenario === 'now-interrupt' && (needsYouAnsweredKeys.has('item:405') || needsYouAnsweredKeys.has('dec:dec-405'))) {
      const cards = (base.cards || []).map((entry) =>
        entry && entry.cardId === 'chat-worktree-gc'
          ? {
              ...entry,
              lane: 'in_progress',
              subStatus: '进行中',
              confirmSummary: '',
              activityText: '已确认同步，正在推进实现',
              participants: (entry.participants || []).map((participant, index) =>
                index === 0
                  ? {
                      ...participant,
                      status: 'working',
                      activityText: '按已确认方案推进多工作树并发清理',
                    }
                  : participant,
              ),
            }
          : entry,
      )
      const needsConfirm = cards.filter((entry) => entry && entry.lane === 'needs_confirm').length
      const blocked = cards.filter((entry) => entry && entry.lane === 'blocked').length
      return { ...base, cards, statusBar: { ...(base.statusBar || {}), needsConfirm, blocked } }
    }
    if (scenario === 'last-turn') {
      // Real graph-builder projection for a settled successful lastTurn: the downstream side is
      // delivered and waits for the owner's closeout (needs_confirm / 已交付·待收尾). Derived active
      // worker fields and nodes are cleared so the delivered card carries no live-work projection.
      const cards = (base.cards || []).map((entry) =>
        entry && entry.lane === 'in_progress'
          ? {
              ...entry,
              lane: 'needs_confirm',
              subStatus: '已交付·待收尾',
              activeWorkerCount: 0,
              workers: [],
              participants: (entry.participants || []).map((participant) => ({
                ...participant,
                status: 'done',
                isDelivered: true,
                activeWorkerCount: 0,
                subtreeActiveWorkerCount: 0,
                activeWorkers: [],
                directActiveWorkerCount: 0,
                directActiveWorkers: [],
              })),
              embeddedNodes: (entry.embeddedNodes || []).map((node) => ({
                ...node,
                status: 'done',
                ...(Object.prototype.hasOwnProperty.call(node, 'activeWorkerCount')
                  ? { activeWorkerCount: 0 }
                  : {}),
              })),
            }
          : entry,
      )
      const needsConfirm = cards.filter((entry) => entry && entry.lane === 'needs_confirm').length
      const blocked = cards.filter((entry) => entry && entry.lane === 'blocked').length
      return { ...base, cards, statusBar: { ...(base.statusBar || {}), needsConfirm, blocked } }
    }
    if (scenario === 'worktree') {
      // Worktrees live on SessionNode.worktrees (protocol.ts), never as a Snapshot root field.
      const previewWorktree = worktree({
        path: '/workspace/acme-web',
        chatId: 'chat-rec-pm',
        branch: 'feat/t4-worktree',
        isDirty: true,
        aheadCount: 1,
        changedFiles: [{ code: 'M', path: 'src/editor/editor.ts' }],
      })
      const rootNode = base.tree && base.tree.root ? base.tree.root : null
      return {
        ...base,
        ...(rootNode
          ? {
              tree: {
                ...base.tree,
                root: {
                  ...rootNode,
                  items: Array.isArray(rootNode.items) ? rootNode.items : [],
                  workers: Array.isArray(rootNode.workers) ? rootNode.workers : [],
                  driftAlerts: Array.isArray(rootNode.driftAlerts) ? rootNode.driftAlerts : [],
                  children: Array.isArray(rootNode.children) ? rootNode.children : [],
                  worktrees: [...(Array.isArray(rootNode.worktrees) ? rootNode.worktrees : []), previewWorktree],
                },
              },
            }
          : {}),
      }
    }
    return base
  }

  /**
   * Fold the live settings into a scenario snapshot: `settings`, `orchestratorConfigured` (judged
   * against this snapshot's own Bot list, as the runtime's `resolveBot` does), and — once a Bot is
   * configured on the first-run scenario — the real board cards/sessions behind it.
   */
  function withLiveSettings(base) {
    const needle = (settings.orchestratorBot || '').trim()
    const configured = needle.length > 0 && (base.bots || []).some((bot) => bot.id === needle || bot.name === needle)
    const onboarding = scenario === 'no-orchestrator' || scenario === 'cli-error'
    return {
      ...base,
      settings: { ...settings },
      orchestratorConfigured: configured,
      ...(onboarding && configured
        ? { cards: snapshot.cards, sessions: snapshot.sessions, cliError: null, focus: snapshot.focus, tree: snapshot.tree }
        : {}),
    }
  }

  // v0.14.0 desktop needs-you drawer preview data: a flat multi-card list (items[] + unmatched
  // storedDecisions[]) with dynamic batch answers, partial-submit removal and conflict simulation.
  const needsYouAnsweredKeys = new Set()
  const needsYouBatchResponses = new Map()
  const NEEDS_YOU_BATCH_CACHE_TTL_MS = 30_000
  let needsYouConflictVersion406 = 1
  let needsYouConflictBumped = false

  function needsYouItemDecisionIds(item) {
    const ids = []
    const push = (value) => {
      if (typeof value !== 'string') return
      const trimmed = value.trim()
      if (trimmed.length === 0 || ids.indexOf(trimmed) >= 0) return
      ids.push(trimmed)
    }
    const explicit = item && Array.isArray(item.decisionIds) ? item.decisionIds : []
    if (explicit.length > 0) {
      for (const id of explicit) push(id)
    } else {
      push(item && item.decisionId)
    }
    const decisions =
      item && item.question && Array.isArray(item.question.decisions) ? item.question.decisions : []
    for (const decision of decisions) {
      if (decision && typeof decision === 'object') push(decision.decisionId)
    }
    return ids
  }

  function needsYouEntryDecisionIds(entry) {
    const ids = []
    const push = (value) => {
      if (typeof value !== 'string') return
      const trimmed = value.trim()
      if (trimmed.length === 0 || ids.indexOf(trimmed) >= 0) return
      ids.push(trimmed)
    }
    const explicit = entry && Array.isArray(entry.decisionIds) ? entry.decisionIds : []
    if (explicit.length > 0) {
      for (const id of explicit) push(id)
    } else {
      push(entry && entry.decisionId)
    }
    return ids
  }

  function needsYouBatchCacheKey(requestId, chatId, entries) {
    if (!requestId) return ''
    const canonicalEntries = entries
      .map((entry) => {
        const itemNumber =
          entry && typeof entry.itemNumber === 'number' && Number.isFinite(entry.itemNumber)
            ? Math.trunc(entry.itemNumber)
            : null
        const decisionId =
          entry && typeof entry.decisionId === 'string' && entry.decisionId.trim().length > 0
            ? entry.decisionId.trim()
            : null
        const decisionIds = (Array.isArray(entry && entry.decisionIds) ? entry.decisionIds : [])
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter((id) => id.length > 0)
          .sort()
        const answers = (Array.isArray(entry && entry.answers) ? entry.answers : [])
          .map((answer) => ({
            questionIndex:
              answer && typeof answer.questionIndex === 'number' ? answer.questionIndex : Number(answer && answer.questionIndex),
            optionIndexes: (Array.isArray(answer && answer.optionIndexes) ? answer.optionIndexes : [])
              .map((index) => Number(index))
              .sort((left, right) => left - right),
            text: answer && typeof answer.text === 'string' ? answer.text : null,
            decisionId:
              answer && typeof answer.decisionId === 'string' && answer.decisionId.trim().length > 0
                ? answer.decisionId.trim()
                : null,
          }))
          .sort((left, right) => left.questionIndex - right.questionIndex)
        return {
          itemNumber,
          itemVersion: itemNumber != null ? (entry && Number.isFinite(entry.itemVersion) ? entry.itemVersion : null) : null,
          decisionId,
          decisionIds,
          answers,
        }
      })
      .sort((left, right) => {
        if (left.itemNumber != null && right.itemNumber != null) return left.itemNumber - right.itemNumber
        if (left.itemNumber != null) return -1
        if (right.itemNumber != null) return 1
        return String(left.decisionId || left.decisionIds.join(',')).localeCompare(
          String(right.decisionId || right.decisionIds.join(',')),
        )
      })
    const normalizedChat = String(chatId || '').trim().toLowerCase()
    return `${normalizedChat}:${requestId}:${JSON.stringify(canonicalEntries)}`
  }

  function needsYouScenarioDefs() {
    const isNowInterrupt = scenario === 'now-interrupt'
    const isMultiFull = scenario === 'needs-you-multi-full'
    const isMultiMixed = scenario === 'needs-you-multi-mixed'
    const isMixed = scenario === 'needs-you-mixed' || scenario === 'needs-you-stale-source' || isMultiMixed
    const itemsDefs = isNowInterrupt
      ? needsYouNowInterruptItemDefs()
      : isMultiFull
        ? needsYouMultiFullItemDefs()
        : isMultiMixed
          ? needsYouMultiMixedItemDefs()
          : isMixed
            ? needsYouMixedItemDefs()
            : needsYouReviewItemDefs()
    if (scenario === 'needs-you-conflict') {
      const conflictTarget = itemsDefs.find((item) => item.itemNumber === 406)
      if (conflictTarget) conflictTarget.itemVersion = needsYouConflictVersion406
    }
    return {
      isMixed,
      itemsDefs,
      decisionsDefs: isMultiMixed
        ? [needsYouMultiMixedStandaloneDecision()]
        : isMixed
          ? [needsYouUnmatchedDecision()]
          : [],
    }
  }

  function needsYouPreviewHttpError(status, code, message) {
    const error = new Error(message)
    error.status = status
    error.code = code
    return error
  }

  function needsYouReviewItemDefs() {
    return [
      {
        itemNumber: 405,
        itemVersion: 3,
        decisionId: 'dec-405',
        title: '工作台导出报表默认排序',
        ask: '是否将「按更新时间倒序」设为所有视图的默认排序？',
        status: 'needs_you',
        question: {
          text: '是否将「按更新时间倒序」设为所有视图的默认排序？',
          decisions: [
            {
              question: '是否将「按更新时间倒序」设为所有视图的默认排序？',
              options: [
                { label: '是，统一改为按更新时间倒序', recommended: true },
                { label: '仅对新建视图生效，保留旧视图排序' },
              ],
              multi: false,
            },
          ],
          imageCount: 0,
        },
        coreSummary: '新版工作台导出的报表列顺序调整，需确认默认排序是否对所有既有视图生效。',
        sourceChain: [
          { role: 'originator', kind: 'bot', botName: '产品经理', botId: 'bot-pm', chatId: 'chat-ny-pm' },
          { role: 'relay', kind: 'bot', botName: '小秘书', botId: 'bot-orchestrator', chatId: 'chat-ny-review' },
        ],
        downstreamChatId: 'chat-ny-pm',
        downstreamBotName: '产品经理',
      },
      {
        itemNumber: 406,
        itemVersion: 1,
        decisionId: 'dec-406',
        title: 'v0.14.0 发布前缓存清理',
        ask: '本次 v0.14.0 发布前是否需要同步清理旧版缓存键？',
        status: 'needs_you',
        question: {
          text: '本次 v0.14.0 发布前是否需要同步清理旧版缓存键？',
          decisions: [
            {
              question: '本次 v0.14.0 发布前是否需要同步清理旧版缓存键？',
              options: [
                { label: '发布脚本自动清理旧键', recommended: true },
                { label: '保留双写过渡一个版本' },
              ],
              multi: false,
            },
          ],
          imageCount: 0,
        },
        coreSummary: '自动化巡检发现测试环境缓存策略存在两种兼容写法，需确认本次发布口径。',
      },
      {
        itemNumber: 407,
        itemVersion: 1,
        decisionId: 'dec-407',
        title: '本地归档日志保留周期',
        ask: '是否将本地归档日志保留周期缩短为 14 天？',
        status: 'needs_you',
        question: {
          text: '是否将本地归档日志保留周期缩短为 14 天？',
          decisions: [
            {
              question: '是否将本地归档日志保留周期缩短为 14 天？',
              options: [
                { label: '缩短为 14 天', recommended: true },
                { label: '维持 30 天并开启压缩' },
              ],
              multi: false,
            },
          ],
          imageCount: 0,
        },
        coreSummary: '日志归档任务默认保留周期目前为 30 天，磁盘占用接近阈值。',
        sourceChain: [
          { role: 'originator', kind: 'bot', botName: '架构师', botId: 'bot-arch', chatId: 'chat-ny-arch' },
          { role: 'relay', kind: 'bot', botName: '小秘书', botId: 'bot-orchestrator', chatId: 'chat-ny-review' },
        ],
        downstreamChatId: 'chat-ny-arch',
        downstreamBotName: '架构师',
      },
    ]
  }

  function needsYouNowInterruptItemDefs() {
    return [
      {
        itemNumber: 405,
        itemVersion: 3,
        decisionId: 'dec-405',
        title: '重构多工作树并发清理策略',
        ask: '多工作树并发清理采用哪种落地策略？',
        status: 'needs_you',
        question: {
          text: '多工作树并发清理采用哪种落地策略？',
          decisions: [
            {
              question: '选择执行范围',
              options: [
                { label: '仅 T0 契约', detail: '只落契约与预览骨架', recommended: true },
                { label: '含后端实现', detail: '一起做 #28' },
              ],
              multi: false,
            },
          ],
          imageCount: 0,
        },
        coreSummary: '多工作树并发清理方案已交付，需确认本次采用仅契约还是连同实现一起推进。',
        sourceChain: [
          { role: 'originator', kind: 'bot', botName: 'Coordinator Bot', botId: 'bot-pm', chatId: 'chat-wt' },
          { role: 'relay', kind: 'bot', botName: '小秘书', botId: 'bot-orchestrator', chatId: 'chat-worktree-gc' },
        ],
        downstreamChatId: 'chat-wt',
        downstreamBotName: 'Coordinator Bot',
      },
    ]
  }

  function needsYouMixedItemDefs() {
    return [
      {
        itemNumber: 405,
        itemVersion: 2,
        decisionId: 'dec-405',
        title: '手机端头像与详情改版',
        ask: '请确定本次改版的交互范围与发布口径？',
        status: 'needs_you',
        question: {
          text: '请确定本次改版的交互范围与发布口径？',
          decisions: [
            {
              question: '桌面端保留哪些交互能力？',
              options: [
                { label: '原地展开 Worker 清单', recommended: true },
                { label: '来源 Bot 原话入口', recommended: true },
                { label: '仅纯文本摘要' },
              ],
              multi: true,
            },
            {
              question: '手机端发布节奏如何安排？',
              options: [
                { label: '双端同周发布', recommended: true },
                { label: '手机端延后一个版本' },
              ],
              multi: false,
            },
          ],
          imageCount: 0,
        },
        coreSummary: '桌面与手机案头需要统一交互清单，并确认发布节奏是否同步。',
        sourceChain: [
          { role: 'originator', kind: 'bot', botName: '产品经理', botId: 'bot-pm', chatId: 'chat-ny-pm' },
          { role: 'relay', kind: 'bot', botName: '小秘书', botId: 'bot-orchestrator', chatId: 'chat-ny-review' },
        ],
        downstreamChatId: 'chat-ny-pm',
        downstreamBotName: '产品经理',
      },
      {
        itemNumber: 406,
        itemVersion: 1,
        decisionId: 'dec-406',
        title: '发布说明补充项',
        ask: '请直接写下本次 v0.14.0 发布说明需要补充的任意决定？',
        status: 'needs_you',
        question: {
          text: '请直接写下本次 v0.14.0 发布说明需要补充的任意决定？',
          decisions: [],
          imageCount: 0,
        },
        coreSummary: '这条待确认没有预设选项，可直接填写自由文字作答。',
      },
    ]
  }

  function needsYouMultiFullItemDefs() {
    return [
      {
        itemNumber: 1002,
        itemVersion: 3,
        decisionIds: ['D1', 'D2', 'D3'],
        title: '三题合并决策（fc038095 #1002 同形）',
        ask: '以下 3 项决定已合并到同一拍板项，请逐题确认。',
        status: 'needs_you',
        question: {
          text: '以下 3 项决定已合并到同一拍板项，请逐题确认。',
          decisions: [
            {
              question: '导出报表是否统一按更新时间倒序？',
              options: [
                { label: '统一按更新时间倒序', recommended: true },
                { label: '仅对新建视图生效' },
              ],
              multi: false,
              decisionId: 'D1',
              context: '报表导出当前保留每个视图各自的排序，产品建议统一按更新时间倒序，保证分享后的排序一致。',
            },
            {
              question: '发布前是否自动清理旧版缓存键？',
              options: [
                { label: '发布脚本自动清理旧键', recommended: true },
                { label: '保留双写过渡一个版本' },
              ],
              multi: false,
              decisionId: 'D2',
              context: '测试环境同时存在新旧两套缓存键，需要确认本次发布是否由脚本自动清理旧键。',
            },
            {
              question: '桌面端待确认卡片保留哪些审阅能力？',
              options: [
                { label: '逐题背景说明', recommended: true },
                { label: '来源 Bot 原话入口', recommended: true },
                { label: '仅显示题目摘要' },
              ],
              multi: true,
              decisionId: 'D3',
              context: '待确认抽屉需要在紧凑布局里同时呈现逐题背景与可读答案区，避免信息互相覆盖。',
            },
          ],
          imageCount: 0,
        },
      },
    ]
  }

  function needsYouMultiMixedItemDefs() {
    return [
      {
        itemNumber: 1003,
        itemVersion: 2,
        decisionIds: ['D1', 'D2'],
        title: '两项合并 + 一项独立混合态',
        ask: '请分别确认合并的两项决定与独立事项 D3。',
        status: 'needs_you',
        question: {
          text: '请分别确认合并的两项决定与独立事项 D3。',
          decisions: [
            {
              question: '桌面端默认主题跟随系统还是固定暗色？',
              options: [
                { label: '跟随系统', recommended: true },
                { label: '固定暗色' },
              ],
              multi: false,
              decisionId: 'D1',
              context: '桌面端与手机端已有明暗双主题，统一跟随系统可避免两端观感不一致。',
            },
            {
              question: '手机端是否同步展示逐题背景？',
              options: [
                { label: '同步展示逐题背景', recommended: true },
                { label: '仅展示整卡摘要' },
              ],
              multi: false,
              decisionId: 'D2',
              context: '多题合并后整卡摘要容易挂到某一题，手机端也要逐题展示自身背景说明。',
            },
          ],
          imageCount: 0,
        },
        coreSummary: '两项决定合并展示，另有一项独立待确认记录 D3 一并处理。',
      },
    ]
  }

  function needsYouMultiMixedStandaloneDecision() {
    return {
      decisionId: 'D3',
      ask: '归档日志是否启用 gzip 压缩？',
      options: [
        { label: '启用 gzip 压缩', detail: '压缩比更高', recommended: true },
        { label: '保持原始日志' },
      ],
      multi: false,
      context: '独立待确认记录 D3：磁盘占用接近阈值，需要确认归档压缩策略。',
      status: 'open',
    }
  }

  function needsYouUnmatchedDecision() {
    return {
      decisionId: 'dec-unmatched',
      ask: '日志压缩策略是否启用 gzip 归档？',
      options: [
        { label: '启用 gzip 归档', detail: '压缩比更高', recommended: true },
        { label: '保持原始日志' },
      ],
      multi: false,
      context: '磁盘占用接近阈值，需确认独立待确认项的归档压缩策略。',
      status: 'open',
    }
  }

  function needsYouContextForScenario(input) {
    const chatId = (input && input.chatId) || 'chat-ny-review'
    const source = input && input.source === 'downstream' ? 'downstream' : 'orchestrator'
    const defs = needsYouScenarioDefs()
    const items = defs.itemsDefs.filter(
      (item) =>
        !needsYouAnsweredKeys.has('item:' + item.itemNumber) &&
        !needsYouItemDecisionIds(item).some((id) => needsYouAnsweredKeys.has('dec:' + id)),
    )
    const storedDecisions = defs.decisionsDefs.filter(
      (decision) => !needsYouAnsweredKeys.has('dec:' + decision.decisionId),
    )
    const requestedItem =
      items.find(
        (item) =>
          (input && typeof input.itemNumber === 'number' && item.itemNumber === input.itemNumber) ||
          (input && input.decisionId && needsYouItemDecisionIds(item).indexOf(input.decisionId) >= 0),
      ) ||
      items[0] ||
      null
    let selectedItem = requestedItem
    if (source === 'downstream') {
      const reqItemNumber =
        input && typeof input.itemNumber === 'number' && Number.isFinite(input.itemNumber)
          ? Math.trunc(input.itemNumber)
          : null
      const reqDecisionId =
        input && typeof input.decisionId === 'string' && input.decisionId.trim().length > 0
          ? input.decisionId.trim()
          : null
      if (reqItemNumber == null && reqDecisionId == null) {
        throw needsYouPreviewHttpError(404, 'item_not_found', '找不到该拍板项')
      }
      let matchedItem = null
      if (reqItemNumber != null) {
        matchedItem = items.find((item) => item.itemNumber === reqItemNumber) || null
        if (!matchedItem) {
          throw needsYouPreviewHttpError(404, 'item_not_found', '找不到该拍板项')
        }
        if (reqDecisionId) {
          const knownDecision =
            items.some((item) => needsYouItemDecisionIds(item).indexOf(reqDecisionId) >= 0) ||
            storedDecisions.some((decision) => decision.decisionId === reqDecisionId)
          if (!knownDecision) {
            throw needsYouPreviewHttpError(404, 'decision_not_found', '找不到该待确认记录')
          }
          if (needsYouItemDecisionIds(matchedItem).indexOf(reqDecisionId) < 0) {
            throw needsYouPreviewHttpError(409, 'decision_mismatch', 'decisionId 与该拍板项不匹配')
          }
        }
      } else if (reqDecisionId) {
        matchedItem = items.find((item) => needsYouItemDecisionIds(item).indexOf(reqDecisionId) >= 0) || null
        const matchedStored = storedDecisions.find((decision) => decision.decisionId === reqDecisionId) || null
        if (!matchedItem && !matchedStored) {
          throw needsYouPreviewHttpError(404, 'decision_not_found', '找不到该待确认记录')
        }
      }
      selectedItem = matchedItem || null
      // The stale-source scenario models a decision that was re-bound after the list fetched, so
      // the exact pair above validates then fails like the runtime's 409 decision_mismatch.
      if (scenario === 'needs-you-stale-source') {
        throw needsYouPreviewHttpError(409, 'decision_mismatch', 'decisionId 与该拍板项不匹配')
      }
    }
    const downstreamChatId = selectedItem && selectedItem.downstreamChatId ? selectedItem.downstreamChatId : null
    const downstreamBotName = selectedItem && selectedItem.downstreamBotName ? selectedItem.downstreamBotName : ''
    const isDownstream = source === 'downstream'
    const sourceChatId = isDownstream ? downstreamChatId || 'chat-ny-pm' : chatId
    const sourceBotName = isDownstream ? downstreamBotName || '产品经理' : '小秘书'
    const fallbackQuestion = selectedItem
      ? selectedItem.question
      : { text: '', gist: '待确认', decisions: [], imageCount: 0 }
    const explanationMarkdown = isDownstream
      ? [
          '## ' + sourceBotName + '的原始说明（来源 Bot 原话）',
          '',
          '- 我倾向于按「' + ((selectedItem && selectedItem.coreSummary) || '当前待确认方案') + '」推进，先确认口径再实现。',
          '- 以上原话来自下游提问 Bot，按需展开只读查看。',
        ].join('\n')
      : [
          '## 本次待确认背景',
          '',
          '- 已汇总当前会话里的待确认事项，详情以右侧卡片为准。',
        ].join('\n')
    return {
      chatId,
      closed: false,
      ...(selectedItem
        ? {
            itemNumber: selectedItem.itemNumber,
            itemVersion: selectedItem.itemVersion,
            ...(selectedItem.decisionId ? { decisionId: selectedItem.decisionId } : {}),
          }
        : {}),
      items,
      storedDecisions,
      question: fallbackQuestion,
      explanation: {
        source: isDownstream ? 'downstream' : 'orchestrator',
        sourceChatId,
        sourceBotName,
        entries: [
          {
            role: 'assistant',
            markdown: explanationMarkdown,
            index: 0,
            speakerKind: 'bot',
            speakerName: sourceBotName,
            isLatest: true,
            isCore: true,
          },
        ],
        hasMore: false,
      },
      ...(downstreamChatId ? { downstreamChatId } : {}),
      ...(downstreamBotName ? { downstreamBotName } : {}),
    }
  }

  /* #85 desktop preview fixtures: neutral generic copy, dynamic bot names, no private data. */
  let tf85SendAttempts = 0
  let tf85Waiting = false
  let tf85ContextAttempts = 0

  function tf85EarlierPool() {
    const entries = []
    for (let index = 0; index < 28; index += 1) {
      const isOwner = index % 5 === 2
      entries.push({
        role: isOwner ? 'user' : 'assistant',
        markdown: isOwner
          ? `第 ${index + 1} 轮：先确认导出排序口径与缓存灰度节奏，再继续推进。`
          : `第 ${index + 1} 轮回复：已记录当前选择，并同步更新发布核对清单。`,
        index,
        timestamp: `14:${String(index).padStart(2, '0')}`,
        speakerKind: isOwner ? 'owner' : 'bot',
        speakerName: isOwner ? '你' : '编排助手',
      })
    }
    return entries
  }

  function tf85LongMarkdown() {
    return [
      '## 本轮变更摘要',
      '',
      '已完成导出报表模块的默认排序规则与缓存键结构升级，导出查询默认注入 `export_sort_order` 参数以统一时间倒序输出，并将缓存命名空间切换至 `cache_key_v2`，隔离旧版分页缓存污染。',
      '',
      '### 验收清单',
      '',
      '- 单元测试全部通过（含默认排序边界与缓存失效用例，共 28 项）',
      '- 构建产物无警告，类型检查与静态扫描均零报错',
      '- 明暗双主题对比度达标，导出状态提示与表格排版显示正常',
      '- 灰度开关保留旧键兼容过渡，可随时热回滚到旧口径',
      '',
      '| 模块 | 变更内容 | 验证结果 |',
      '| --- | --- | --- |',
      '| 导出查询器 | 接入 `export_sort_order` 默认倒序 | 12/12 用例通过 |',
      '| 缓存适配层 | 启用 `cache_key_v2` 键前缀 | 命中率 99.2% |',
      '| 任务调度器 | 同步旧版导出参数透传兼容 | 回归测试通过 |',
      '',
      '```ts',
      'const sort = exportSortOrder ?? "updated_at_desc"',
      'const cacheKey = buildCacheKey({ tenant, filterDigest })',
      '```',
      '',
      '> 发布前已保留旧键兼容过渡开关，灰度期间若检测到未升级客户端请求，将自动回退读取旧缓存键并记录审计标记，确认全量稳定后再统一下线。',
      '',
      '### 回滚预案',
      '',
      '1. 配置中心关闭 `export_sort_order` 灰度开关，恢复旧排序规则。',
      '2. 缓存层继续双写一个版本，确认旧键零命中后再统一清理。',
      '3. 观察监控指标 30 分钟，确认导出耗时与错误率无异常后完成收尾。',
      '',
      '补充说明：以上为中等长度的完整交付报告，用于验证 250px 渐隐折叠、展开全文与 Markdown 表格/代码块在 600px 抽屉内的横向滚动表现。',
    ].join('\n')
  }

  function tf85BriefFixture(input) {
    const botName = '编排助手'
    const includeEarlier = Boolean(input && input.includeEarlier)
    const beforeIndex =
      input && typeof input.earlierBeforeIndex === 'number' && Number.isFinite(input.earlierBeforeIndex)
        ? Math.trunc(input.earlierBeforeIndex)
        : undefined
    const pool = tf85EarlierPool()
    const filtered = beforeIndex !== undefined ? pool.filter((entry) => entry.index < beforeIndex) : pool
    const page = includeEarlier ? filtered.slice(-10) : undefined
    const hasMoreEarlier = includeEarlier
      ? filtered.length > (page ? page.length : 0)
      : pool.length > 0
    const windowLimited = scenario === 'tf85-a-earlier' || scenario === 'tf85-b-delivered'
    const base = {
      botName,
      latestBurst: [{ role: 'assistant', markdown: '已完成发布前核对，当前没有额外的风险项需要补充。' }],
      waitingForReply: false,
      hasMoreEarlier,
      windowLimited,
      closed: scenario === 'tf85-b-closed',
      ...(page ? { earlierEntries: page } : {}),
    }
    if (scenario === 'tf85-a-short') {
      return base
    }
    if (scenario === 'tf85-a-long') {
      return { ...base, latestBurst: [{ role: 'assistant', markdown: tf85LongMarkdown() }] }
    }
    if (scenario === 'tf85-a-burst') {
      return {
        ...base,
        latestBurst: [
          { role: 'assistant', markdown: tf85LongMarkdown() },
          { role: 'assistant', markdown: '已创建 2 张待确认卡片，请你按发布口径逐项拍板。' },
        ],
      }
    }
    if (scenario === 'tf85-a-earlier' || scenario === 'tf85-b-delivered') {
      return {
        ...base,
        latestBurst: [
          {
            role: 'assistant',
            markdown:
              scenario === 'tf85-b-delivered' ? tf85LongMarkdown() : base.latestBurst[0].markdown,
          },
        ],
      }
    }
    if (scenario === 'tf85-a-waiting') {
      return {
        ...base,
        waitingForReply: true,
        latestUserMarkdown: '请补充发布窗口的验收清单与回滚步骤。',
        latestBurst: [{ role: 'assistant', markdown: '上一轮回复：发布清单与回滚开关已整理完毕，供你随时查看。' }],
      }
    }
    if (scenario === 'tf85-a-error') {
      if (tf85ContextAttempts <= 1) {
        return {
          ...base,
          latestBurst: [],
          hasMoreEarlier: false,
          loadError: '读取会话记录失败，请稍后重试（预览模拟）',
        }
      }
      return base
    }
    if (scenario === 'tf85-b-delivered') {
      return base
    }
    if (scenario === 'tf85-b-closed') {
      return {
        ...base,
        closed: true,
        latestBurst: [{ role: 'assistant', markdown: tf85LongMarkdown() }],
      }
    }
    if (scenario === 'tf85-b-send-ok' || scenario === 'tf85-b-send-fail') {
      if (tf85Waiting) {
        return {
          ...base,
          waitingForReply: true,
          latestUserMarkdown: '请补充发布窗口的验收清单。',
          latestBurst: [{ role: 'assistant', markdown: '上一轮回复：默认排序与缓存策略已升级完成，请确认是否收尾。' }],
        }
      }
      return {
        ...base,
        latestBurst: [{ role: 'assistant', markdown: '默认排序与缓存策略已升级完成，请确认是否收尾。' }],
      }
    }
    if (scenario === 'tf85-b-finish-ok' || scenario === 'tf85-b-finish-blocked') {
      return {
        ...base,
        latestBurst: [{ role: 'assistant', markdown: '本轮任务已完成并通过验收，请查看总结后完成收尾。' }],
      }
    }
    return base
  }

  function tf85Context(input) {
    const chatId = (input && input.chatId) || 'chat-tf85'
    const isReview = scenario.indexOf('tf85-a-') === 0
    const items = isReview
      ? [
          {
            itemNumber: 501,
            itemVersion: 2,
            decisionId: 'dec-tf85-501',
            title: '导出报表默认排序',
            ask: '是否将按更新时间倒序设为所有视图的默认排序？',
            status: 'needs_you',
            question: {
              text: '是否将按更新时间倒序设为所有视图的默认排序？',
              decisions: [
                {
                  question: '是否将按更新时间倒序设为所有视图的默认排序？',
                  options: [
                    { label: '是，统一改为按更新时间倒序', recommended: true },
                    { label: '仅对新建视图生效，保留旧视图排序' },
                  ],
                  multi: false,
                },
              ],
              imageCount: 0,
            },
            coreSummary: '新版导出列顺序调整，需要确认默认排序是否对所有既有视图生效。',
          },
          ...(scenario === 'tf85-a-long'
            ? [
                {
                  itemNumber: 502,
                  itemVersion: 1,
                  decisionId: 'dec-tf85-502',
                  title: '旧版缓存键清理',
                  ask: '本次发布前是否需要同步清理旧版缓存键？',
                  status: 'needs_you',
                  question: {
                    text: '本次发布前是否需要同步清理旧版缓存键？',
                    decisions: [
                      {
                        question: '本次发布前是否需要同步清理旧版缓存键？',
                        options: [
                          { label: '发布脚本自动清理旧键', recommended: true },
                          { label: '保留双写过渡一个版本' },
                        ],
                        multi: false,
                      },
                    ],
                    imageCount: 0,
                  },
                  coreSummary: '巡检发现测试环境仍有旧版缓存键读命中，需要确认清理策略。',
                },
              ]
            : []),
        ]
      : []
    const brief = tf85BriefFixture(input)
    return {
      chatId,
      closed: scenario === 'tf85-b-closed',
      ...(items.length > 0
        ? { itemNumber: items[0].itemNumber, itemVersion: items[0].itemVersion, decisionId: items[0].decisionId }
        : {}),
      items,
      storedDecisions: [],
      question:
        items.length > 0
          ? items[0].question
          : { text: '', gist: '交付总结', decisions: [], imageCount: 0 },
      explanation: {
        source: 'orchestrator',
        sourceChatId: chatId,
        sourceBotName: brief.botName,
        entries: brief.latestBurst,
        hasMore: brief.hasMoreEarlier,
      },
      orchestratorBrief: brief,
    }
  }

  // v0.9.0 T0: minimal, contract-valid needs-you context sample for the on-demand RPC probe. The
  // v0.14.0 desktop scenarios above use the richer flattened data; other scenarios keep this stub.
  function needsYouContextSample(input) {
    if (scenario.indexOf('tf85-') === 0) return tf85Context(input)
    if (
      scenario === 'needs-you-review' ||
      scenario === 'needs-you-conflict' ||
      scenario === 'needs-you-error' ||
      scenario === 'needs-you-mixed' ||
      scenario === 'needs-you-stale-source' ||
      scenario === 'needs-you-multi-full' ||
      scenario === 'needs-you-multi-mixed' ||
      scenario === 'now-interrupt'
    ) {
      return needsYouContextForScenario(input)
    }
    const chatId = (input && input.chatId) || 'chat-root'
    const source = input && input.source === 'downstream' ? 'downstream' : 'orchestrator'
    return {
      chatId,
      decisionId: input && input.decisionId,
      question: {
        text: '这个改动要覆盖哪些范围？',
        gist: '示例：结构合法的 needs-you 上下文',
        decisions: [
          {
            question: '选择执行范围',
            options: [
              { label: '仅 T0 契约', detail: '只落契约与预览骨架', recommended: true },
              { label: '含后端实现', detail: '一起做 #28' },
            ],
            multi: false,
          },
        ],
        imageCount: 0,
      },
      explanation: {
        source,
        sourceChatId: source === 'downstream' ? 'chat-x' : chatId,
        sourceBotName: source === 'downstream' ? 'demo-bot' : undefined,
        entries: [{ role: 'assistant', markdown: '这里是**示例**解释正文，真实内容由 #28 实时 agentRead 提供。' }],
        hasMore: false,
      },
    }
  }

  // Synthetic Worker 路由 state for the #52 settings tab preview (preview-only, never shipped).
  let workerRoutesRevision = 'preview-rev-1'
  let workerRoutesDocument = {
    schemaVersion: 1,
    profiles: {
      default: { agent: 'codex', model: 'gpt-5-codex', effort: 'medium' },
      docs_writer: { agent: 'claude', model: 'claude-sonnet-4' },
      legacy_qa: { agent: 'opencode' },
    },
  }
  const workerRouteAgents = [
    { id: 'codex', name: 'Codex' },
    { id: 'claude', name: 'Claude Code' },
    { id: 'opencode', name: 'OpenCode' },
  ]
  const workerRouteModels = {
    codex: [
      { id: 'gpt-5-codex', name: 'GPT-5 Codex', effortsKnown: true, efforts: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
    ],
    claude: [
      { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', effortsKnown: true, efforts: [{ value: 'low' }, { value: 'high' }] },
    ],
    opencode: [{ id: 'opencode-free', name: 'OpenCode Free', effortsKnown: false, efforts: [] }],
  }
  const clonePreviewJson = (value) => JSON.parse(JSON.stringify(value))
  function workerRouteProbe() {
    return { source: 'cli', stale: false }
  }
  function workerRouteChecks(document) {
    const profiles = (document && document.profiles) || {}
    return Object.keys(profiles).map((profile) => {
      const rule = profiles[profile] || {}
      const knownAgent = workerRouteAgents.some((agent) => agent.id === rule.agent)
      const models = workerRouteModels[rule.agent] || []
      const knownModel = !rule.model || models.some((model) => model.id === rule.model)
      const valid = knownAgent && knownModel
      return { profile, agent: rule.agent || '', ...(rule.model ? { model: rule.model } : {}), valid, verified: valid }
    })
  }
  function workerRouteDiff(next, current) {
    const nextProfiles = (next && next.profiles) || {}
    const currentProfiles = (current && current.profiles) || {}
    const added = []
    const modified = []
    const removed = []
    for (const name of Object.keys(nextProfiles)) {
      if (!Object.prototype.hasOwnProperty.call(currentProfiles, name)) added.push(name)
      else if (JSON.stringify(nextProfiles[name]) !== JSON.stringify(currentProfiles[name])) modified.push(name)
    }
    for (const name of Object.keys(currentProfiles)) {
      if (!Object.prototype.hasOwnProperty.call(nextProfiles, name)) removed.push(name)
    }
    return { added, modified, removed }
  }
  function workerRoutesPreview(document) {
    const profiles = (document && document.profiles) || {}
    const issues = []
    if (!profiles.default) issues.push({ path: 'profiles', code: 'missing_default', message: '必须恰有一条 default profile' })
    const checks = workerRouteChecks(document)
    if (checks.some((check) => check.valid === false)) {
      issues.push({ path: '', code: 'wrong_type', message: '存在本机不可用的路由规则' })
    }
    return {
      ok: issues.length === 0,
      revision: workerRoutesRevision,
      digest: 'preview-digest',
      diff: workerRouteDiff(document, workerRoutesDocument),
      checks,
      issues,
      warnings: [],
    }
  }
  function workerRoutesSave(input) {
    if (!input || input.previewRevision !== workerRoutesRevision) {
      return { ok: false, conflict: 'revision_mismatch', message: '预览基准已过期' }
    }
    if (input.previewDigest !== 'preview-digest') {
      return { ok: false, refusal: 'digest_mismatch', message: '预检摘要不匹配' }
    }
    const preview = workerRoutesPreview(input.document)
    if (!preview.ok) {
      const hasMissing = preview.checks.some((check) => check.valid === false)
      return { ok: false, refusal: hasMissing ? 'invalid_route' : 'missing_preview', message: '存在无效规则' }
    }
    workerRoutesDocument = clonePreviewJson(input.document)
    const next = Number(String(workerRoutesRevision).split('-').pop()) + 1
    workerRoutesRevision = `preview-rev-${Number.isFinite(next) ? next : 2}`
    return { ok: true, revision: workerRoutesRevision }
  }

  function respond(name, input) {
    switch (name) {
      case 'taskflow.getWorkerRoutes':
        return { ok: true, document: clonePreviewJson(workerRoutesDocument), revision: workerRoutesRevision, source: 'file', warnings: [] }
      case 'taskflow.listRouteAgents':
        return { ok: true, agents: clonePreviewJson(workerRouteAgents), probe: workerRouteProbe() }
      case 'taskflow.listRouteModels': {
        const agent = input && input.agent
        return { ok: true, agent, models: clonePreviewJson(workerRouteModels[agent] || []), probe: workerRouteProbe() }
      }
      case 'taskflow.listWorkerRoutes':
        return { ok: true, routes: workerRouteChecks(workerRoutesDocument), revision: workerRoutesRevision, warnings: [] }
      case 'taskflow.previewWorkerRoutes':
        return workerRoutesPreview(input && input.document)
      case 'taskflow.saveWorkerRoutes':
        return workerRoutesSave(input)
      case 'taskflow.getSnapshot':
        // The live `settings` object is the source of truth: saving a Bot on the first-run card really
        // flips `orchestratorConfigured`, exactly as the runtime's `resolveBot` does.
        return withLiveSettings(snapshotForScenario())
      case 'taskflow.getAvatar':
        // A deterministic offline face per bot, so the board's on-demand `<img>` path is exercised.
        return { dataUrl: avatarDataUrl(input?.botId), fingerprint: 'fp-' + (input?.botId ?? '') }
      case 'taskflow.getNeedsYouContext':
        // On-demand only; never part of the 15s snapshot.
        if (scenario === 'needs-you-error') throw new Error('预览模拟的 agentRead 拉取失败')
        if (scenario === 'tf85-a-error') tf85ContextAttempts += 1
        return needsYouContextSample(input)
      case 'taskflow.sendChatMessage': {
        const text = typeof input?.text === 'string' ? input.text : ''
        const clientRequestId = typeof input?.clientRequestId === 'string' ? input.clientRequestId : ''
        const now = input?.now === true
        window.__TF_LAST_SEND__ = {
          chatId: input?.chatId ?? '',
          text,
          clientRequestId,
          now,
          at: Date.now(),
        }
        if (scenario === 'tf85-b-closed') {
          const error = new Error('该会话已关闭，仅支持查看历史')
          error.status = 409
          error.code = 'chat_closed'
          throw error
        }
        if (scenario === 'tf85-b-send-fail' && tf85SendAttempts === 0) {
          tf85SendAttempts += 1
          const error = new Error('请稍后重试（预览模拟）')
          error.status = 502
          error.code = 'send_failed'
          throw error
        }
        if (scenario === 'tf85-b-send-fail') tf85SendAttempts += 1
        if (scenario === 'tf85-b-send-ok' || scenario === 'tf85-b-send-fail') tf85Waiting = true
        return {
          ok: true,
          requestId: clientRequestId || `mock-req-${Date.now()}`,
          delivery: now ? 'interrupted' : 'sent',
        }
      }
      case 'taskflow.getWorkerApproval': {
        const dispatchId = String((input && input.dispatchId) || '')
        if (scenario === 'approval-yes' && !approvalDenied && dispatchId === 'ctx-approval-1') {
          return { ok: true, dispatchId, approvalId: 'apr_preview_1' }
        }
        return { ok: true, dispatchId, approvalId: null }
      }
      case 'taskflow.denyWorkerApproval': {
        const reason = typeof (input && input.reason) === 'string' ? input.reason.trim() : ''
        const approvalId = input && input.approvalId ? String(input.approvalId) : ''
        if (!approvalId || !reason) {
          return { ok: false, error: 'invalid_approval_deny', message: '请填写拒绝原因' }
        }
        approvalDenied = true
        window.__TF_LAST_DENY__ = {
          approvalId,
          dispatchId: input && input.dispatchId ? String(input.dispatchId) : '',
          reason,
          at: Date.now(),
        }
        return {
          ok: true,
          dispatchId: input && input.dispatchId ? String(input.dispatchId) : '',
          approvalId,
          message: '已拒绝本次权限请求并带原因续跑，Worker 未停止',
        }
      }
      case 'taskflow.answerNeedsYou':
        if (input && input.now === true) {
          window.__TF_LAST_NOW__ = { method: 'answerNeedsYou', now: true, at: Date.now() }
        }
        if (scenario === 'needs-you-conflict') {
          return { ok: false, conflict: 'item_changed', error: '这张卡片的状态已更新，请刷新后重试' }
        }
        return { ok: true }
      case 'taskflow.answerNeedsYouBatch': {
        if (input && input.now === true) {
          window.__TF_LAST_NOW__ = { method: 'answerNeedsYouBatch', now: true, at: Date.now() }
        }
        const entries = Array.isArray(input && input.entries) ? input.entries : []
        const requestId =
          input && typeof input.clientRequestId === 'string' && input.clientRequestId.trim().length > 0
            ? input.clientRequestId.trim()
            : ''
        const chatId = (input && input.chatId) || ''
        const cacheKey = needsYouBatchCacheKey(requestId, chatId, entries)
        if (cacheKey) {
          const now = Date.now()
          for (const [key, cached] of needsYouBatchResponses) {
            if (now - cached.at > NEEDS_YOU_BATCH_CACHE_TTL_MS) needsYouBatchResponses.delete(key)
          }
          const cached = needsYouBatchResponses.get(cacheKey)
          if (cached && now - cached.at <= NEEDS_YOU_BATCH_CACHE_TTL_MS) {
            return clonePreviewJson(cached.result)
          }
        }
        const reply = (result) => {
          if (cacheKey && result && result.ok) {
            needsYouBatchResponses.set(cacheKey, { at: Date.now(), result: clonePreviewJson(result) })
          }
          return result
        }
        const defs = needsYouScenarioDefs()
        const itemByNumber = new Map(defs.itemsDefs.map((item) => [item.itemNumber, item]))
        const decisionById = new Map()
        for (const item of defs.itemsDefs) {
          for (const decisionId of needsYouItemDecisionIds(item)) {
            decisionById.set(decisionId, { kind: 'item', item })
          }
        }
        for (const decision of defs.decisionsDefs) {
          if (decision.decisionId) decisionById.set(decision.decisionId, { kind: 'decision', decision })
        }
        if (scenario === 'needs-you-conflict') {
          const index = entries.findIndex((entry) => entry && entry.itemNumber === 406)
          if (index >= 0 && !needsYouConflictBumped) {
            needsYouConflictBumped = true
            needsYouConflictVersion406 = 2
            const entry = entries[index]
            return reply({
              ok: false,
              conflict: 'batch_conflict',
              conflicts: [
                {
                  index,
                  itemNumber: 406,
                  ...(entry.decisionId ? { decisionId: entry.decisionId } : {}),
                  code: 'item_changed',
                  message: '该拍板项版本已变化，请刷新后重试',
                  currentVersion: needsYouConflictVersion406,
                },
              ],
              error: '部分拍板项已变化，请刷新后重试',
            })
          }
        }
        const conflicts = []
        const seenItemNumbers = new Set()
        const seenDecisionIds = new Set()
        for (let index = 0; index < entries.length; index += 1) {
          const entry = entries[index]
          if (!entry || typeof entry !== 'object') {
            conflicts.push({ index, code: 'invalid_entry', message: '提交内容无效' })
            continue
          }
          const itemNumber =
            typeof entry.itemNumber === 'number' && Number.isFinite(entry.itemNumber)
              ? Math.trunc(entry.itemNumber)
              : null
          const decisionId =
            typeof entry.decisionId === 'string' && entry.decisionId.trim().length > 0
              ? entry.decisionId.trim()
              : null
          const entryDecisionIds = Array.isArray(entry.decisionIds)
            ? entry.decisionIds
                .map((id) => (typeof id === 'string' ? id.trim() : ''))
                .filter((id, idIndex, arr) => id.length > 0 && arr.indexOf(id) === idIndex)
            : []
          const identityDecisionIds = []
          for (const id of [decisionId, ...entryDecisionIds]) {
            if (id && identityDecisionIds.indexOf(id) < 0) identityDecisionIds.push(id)
          }
          if (itemNumber == null && identityDecisionIds.length === 0) {
            conflicts.push({ index, code: 'invalid_entry', message: '缺少拍板项标识' })
            continue
          }
          if (
            (itemNumber != null && seenItemNumbers.has(itemNumber)) ||
            identityDecisionIds.some((id) => seenDecisionIds.has(id))
          ) {
            conflicts.push({
              index,
              ...(itemNumber != null ? { itemNumber } : {}),
              ...(decisionId ? { decisionId } : {}),
              code: 'invalid_entry',
              message: '重复提交同一待确认项',
            })
            continue
          }
          if (itemNumber != null) seenItemNumbers.add(itemNumber)
          for (const id of identityDecisionIds) seenDecisionIds.add(id)
          if (itemNumber != null) {
            const item = itemByNumber.get(itemNumber)
            if (!item) {
              conflicts.push({
                index,
                itemNumber,
                ...(decisionId ? { decisionId } : {}),
                code: 'not_found',
                message: '找不到该拍板项',
              })
              continue
            }
            if (needsYouAnsweredKeys.has('item:' + itemNumber)) {
              conflicts.push({
                index,
                itemNumber,
                ...(item.decisionId ? { decisionId: item.decisionId } : {}),
                code: 'decision_closed',
                message: '该待确认项已关闭或已处理',
              })
              continue
            }
            if (item.itemVersion !== entry.itemVersion) {
              conflicts.push({
                index,
                itemNumber,
                ...(item.decisionId ? { decisionId: item.decisionId } : {}),
                code: 'item_changed',
                message: '该拍板项版本已变化，请刷新后重试',
                currentVersion: item.itemVersion,
              })
              continue
            }
            const itemDecisionIds = needsYouItemDecisionIds(item)
            if (decisionId && (itemDecisionIds.length !== 1 || itemDecisionIds[0] !== decisionId)) {
              conflicts.push({
                index,
                itemNumber,
                decisionId,
                code: 'invalid_entry',
                message: 'decisionId 与该拍板项不匹配',
              })
              continue
            }
            if (
              entryDecisionIds.length > 0 &&
              (entryDecisionIds.length !== itemDecisionIds.length ||
                entryDecisionIds.some((id) => itemDecisionIds.indexOf(id) < 0))
            ) {
              conflicts.push({
                index,
                itemNumber,
                decisionId: entryDecisionIds[0],
                code: 'invalid_entry',
                message: 'decisionIds 与该拍板项不匹配',
              })
              continue
            }
            if (itemDecisionIds.length >= 2 && !decisionId && entryDecisionIds.length === 0) {
              conflicts.push({
                index,
                itemNumber,
                code: 'invalid_entry',
                message: '多决策拍板项必须提交 decisionIds',
              })
              continue
            }
            continue
          }
          const standaloneDecisionId =
            decisionId || (entryDecisionIds.length === 1 ? entryDecisionIds[0] : null)
          if (!standaloneDecisionId || entryDecisionIds.length > 1) {
            conflicts.push({ index, code: 'invalid_entry', message: '独立待确认项需要单个 decisionId' })
            continue
          }
          const known = decisionById.get(standaloneDecisionId)
          if (!known) {
            conflicts.push({
              index,
              decisionId: standaloneDecisionId,
              code: 'not_found',
              message: '找不到该待确认记录',
            })
            continue
          }
          if (needsYouAnsweredKeys.has('dec:' + standaloneDecisionId)) {
            conflicts.push({
              index,
              decisionId: standaloneDecisionId,
              code: 'decision_closed',
              message: '该待确认记录已处理',
            })
            continue
          }
          if (known.kind === 'decision' && known.decision.status && known.decision.status !== 'open') {
            conflicts.push({
              index,
              decisionId: standaloneDecisionId,
              code: 'decision_closed',
              message: '该待确认记录已处理',
            })
          }
        }
        if (conflicts.length > 0) {
          return reply({
            ok: false,
            conflict: 'batch_conflict',
            conflicts,
            error: '部分拍板项已变化，请刷新后重试',
          })
        }
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object') continue
          if (entry.itemNumber != null) {
            const itemNumber = Number.isFinite(entry.itemNumber) ? Math.trunc(entry.itemNumber) : entry.itemNumber
            needsYouAnsweredKeys.add('item:' + itemNumber)
            const item = itemByNumber.get(itemNumber)
            if (item) {
              for (const decisionId of needsYouItemDecisionIds(item)) {
                needsYouAnsweredKeys.add('dec:' + decisionId)
              }
            }
          }
          for (const decisionId of needsYouEntryDecisionIds(entry)) {
            needsYouAnsweredKeys.add('dec:' + decisionId)
          }
        }
        return reply({ ok: true, sent: entries.length })
      }
      case 'taskflow.selectChat':
        return { ok: true, focus: snapshot.focus }
      case 'taskflow.saveSettings': {
        Object.assign(settings, input ?? {})
        Object.assign(snapshot.settings, input ?? {})
        if (input && ('enableMobileWeb' in input || 'mobileWebPort' in input)) {
          const port = Number.isFinite(settings.mobileWebPort) ? settings.mobileWebPort : MOBILE_WEB_DEFAULT_PORT
          snapshot.mobileWeb = settings.enableMobileWeb
            ? { enabled: true, listening: true, port, configuredPort: port, addresses: mobileWebAddresses(port) }
            : { enabled: false, listening: false, port: null, configuredPort: port, addresses: [] }
        }
        // `showHomeChat` changes the switcher's list immediately, exactly as the real snapshot does.
        snapshot.sessions = buildSessions()
        // Persisted for the rest of the session, so a later `getSnapshot` reads the saved values.
        return { ok: true, settings, warnings: [] }
      }
      case 'taskflow.moveCard': {
        if (!input || input.toLane !== 'done') {
          return { ok: true, lane: input?.toLane ?? 'unassigned', requiresInspection: false }
        }
        const target = sessionCards.find((entry) => entry.cardId === input.cardId)
        const cleanScenario =
          scenario === 'cleanup-clean' || scenario === 'archived-clean' || scenario === 'tf85-b-finish-ok'
        if (cleanScenario) {
          if (target) {
            target.lane = 'done'
            target.subStatus = '已归档'
            target.cleanupState = 'reclaimed'
            target.cleanupMessage = '已收尾'
            target.archived = true
            delete target.cleanupIssues
            delete target.cleanupProgress
            target.updatedAt = Date.now()
            snapshot.cards = buildCards()
            emitPlugin('taskflow.snapshot', { ...snapshot, watchdog: watchdogView() })
          }
          return { ok: true, lane: 'done', requiresInspection: false }
        }
        const residualScenario = scenario === 'cleanup-dirty' || scenario === 'cleanup-residual'
        if (residualScenario) {
          if (target) {
            target.lane = 'done'
            target.subStatus = '收尾提交中'
            target.cleanupState = 'closing_out'
            target.cleanupMessage = '已自动委派收尾，正在清理文件与分支'
            delete target.cleanupIssues
            delete target.cleanupProgress
            target.updatedAt = Date.now()
            snapshot.cards = buildCards()
            emitPlugin('taskflow.snapshot', { ...snapshot, watchdog: watchdogView() })
          }
          return { ok: true, lane: 'done', requiresInspection: false }
        }
        // Safety redline: plain Chinese reasons only, no modal / multi-tier choice.
        const reasons =
          scenario === 'tf85-b-finish-blocked'
            ? ['仍有 1 个活跃 Worker：codex(ctx-demo)', '仍有 1 个下游会话尚未回传交付结论']
            : ['仍有 2 项待你拍板的事项', '仍有 1 个活跃 Worker']
        return {
          ok: true,
          lane: target?.lane ?? 'in_progress',
          requiresInspection: true,
          inspection: { ...inspection, isClean: false, reasons },
        }
      }
      case 'taskflow.inspectCleanup':
        return inspection
      case 'taskflow.executeCleanup': {
        const target = sessionCards.find((entry) => entry.cardId === input?.cardId)
        const clean = scenario === 'cleanup-clean' || scenario === 'archived-clean'
        if (clean) {
          if (target) {
            target.lane = 'done'
            target.subStatus = '已归档'
            target.cleanupState = 'reclaimed'
            target.cleanupMessage = '已收尾'
            target.archived = true
            delete target.cleanupIssues
            delete target.cleanupProgress
            target.updatedAt = Date.now()
            snapshot.cards = buildCards()
            emitPlugin('taskflow.snapshot', { ...snapshot, watchdog: watchdogView() })
          }
          return {
            cardId: input?.cardId ?? 'chat-root',
            cleanupState: 'reclaimed',
            message: '已收尾',
            pendingChatIds: [],
          }
        }
        if (target) {
          target.lane = 'done'
          target.subStatus = '收尾提交中'
          target.cleanupState = 'closing_out'
          target.cleanupMessage = '已自动委派收尾，正在清理文件与分支'
          delete target.cleanupIssues
          delete target.cleanupProgress
          target.updatedAt = Date.now()
          snapshot.cards = buildCards()
          emitPlugin('taskflow.snapshot', { ...snapshot, watchdog: watchdogView() })
        }
        return {
          cardId: input?.cardId ?? 'chat-root',
          cleanupState: 'closing_out',
          message: '已自动委派收尾，正在清理文件与分支',
          pendingChatIds: [],
          closeoutChatId: 'chat-closeout',
        }
      }
      case 'taskflow.retryCloseChats': {
        const target = sessionCards.find((entry) => entry.cardId === input?.cardId)
        if (!target) return { ok: false, message: '找不到这张卡片的清理状态', cleanupState: 'idle' }
        if (target.cleanupState !== 'cleaning' && target.cleanupState !== 'blocked') {
          return {
            ok: false,
            message: '当前没有需要重试关闭的会话',
            cleanupState: target.cleanupState,
          }
        }
        target.cleanupState = 'reclaimed'
        target.subStatus = '已收尾'
        target.cleanupMessage = '已收尾'
        delete target.cleanupIssues
        delete target.cleanupProgress
        snapshot.cards = buildCards()
        emitPlugin('taskflow.snapshot', { ...snapshot, watchdog: watchdogView() })
        return {
          ok: true,
          message: '已收尾',
          cleanupState: 'reclaimed',
          cleanupMessage: '已收尾',
        }
      }
      case 'taskflow.openNode':
        return { ok: true, message: '已打开会话' }
      case 'taskflow.openBoard':
        return { ok: true, message: '已打开全宽看板' }
      case 'taskflow.archiveCard':
        return { ok: true }
      case 'taskflow.focusNode': {
        snapshot.focus.highlightedNodeId = input?.nodeId ?? null
        return { ok: true, message: '已切换中间栏会话', highlightedNodeId: input?.nodeId ?? null }
      }
      case 'taskflow.createTodo': {
        const title = (input?.title ?? '').trim()
        if (!title) return { ok: false, message: '待办标题不能为空' }
        todoSeq += 1
        const project =
          input?.project && typeof input.project === 'object' && input.project.id && input.project.name
            ? input.project
            : undefined
        const entry = todo(
          'todo-new-' + todoSeq,
          title,
          input?.description ?? '',
          0,
          input?.targetBot ?? '',
          project,
        )
        todos.push(entry)
        snapshot.todos = todos
        snapshot.cards = buildCards()
        return { ok: true, todo: entry }
      }
      case 'taskflow.updateTodo': {
        const entry = todos.find((t) => t.id === input?.id)
        if (!entry) return { ok: false, message: '找不到该待办' }
        if (input.title !== undefined) entry.title = input.title.trim()
        if (input.description !== undefined) entry.description = input.description
        // An empty string means「由编排 Bot 自动判断」: drop the field so reopening edit shows the default.
        if (input.targetBot !== undefined) {
          if (input.targetBot) entry.targetBot = input.targetBot
          else delete entry.targetBot
        }
        // `null` clears the binding; `undefined` keeps it, mirroring the worker's updateTodo contract.
        if (input.project !== undefined) {
          if (input.project && typeof input.project === 'object' && input.project.id && input.project.name) {
            entry.project = input.project
          } else {
            delete entry.project
          }
        }
        entry.updatedAt = Date.now()
        snapshot.todos = todos
        snapshot.cards = buildCards()
        return { ok: true, todo: entry }
      }
      case 'taskflow.deleteTodo': {
        todos = todos.filter((t) => t.id !== input?.id)
        snapshot.todos = todos
        snapshot.cards = buildCards()
        return { ok: true, message: '已删除待办' }
      }
      case 'taskflow.startTodo': {
        const entry = todos.find((t) => t.id === input?.id)
        if (!entry) return { ok: false, message: '找不到该待办' }
        if (!settings.orchestratorBot) {
          return { ok: false, message: '尚未配置编排 Bot，无法创建编排会话' }
        }
        todos = todos.filter((t) => t.id !== input.id)
        snapshot.todos = todos
        const newCard = card({
          cardId: 'chat-started-' + entry.id,
          orchestratorChatId: 'chat-started-' + entry.id,
          orchestratorBotId: 'bot-orchestrator',
          avatar: A.initials('OR', 'tone-1'),
          title: entry.title,
          lane: 'in_progress',
          subStatus: '进行中',
          activityText: '编排 Bot 正在创建首轮编排，稍后转入推进中',
          projects: entry.project && entry.project.name ? [entry.project.name] : [],
          branches: [],
          waitingSince: Date.now(),
          updatedAt: Date.now(),
        })
        sessionCards.unshift(newCard)
        snapshot.cards = buildCards()
        snapshot.sessions = buildSessions()
        return { ok: true, message: '已创建编排会话', newChatId: newCard.orchestratorChatId }
      }
      case 'taskflow.listAgentClis': {
        const live = mockCliRuns.values().next().value
        return {
          ok: true,
          items: mockCliItems.map((item) => ({ ...item })),
          managers: mockCliManagers.map((manager) => ({ ...manager })),
          checkedAt: Date.now(),
          activeRun: live
            ? {
                cliId: live.cliId,
                runId: live.runId,
                commandDisplay: live.commandDisplay,
                tail: [...live.tail],
              }
            : null,
        }
      }
      case 'taskflow.runAgentCliAction': {
        const cliId = String(input?.cliId ?? '')
        const item = mockCliItems.find((entry) => entry.id === cliId)
        if (!item) return { ok: false, message: '未知的 Agent CLI，无法生成安装命令' }
        const action = input?.action === 'update' ? 'update' : 'install'
        const command = item.commandPlan
        if (!command) {
          return {
            ok: false,
            cliId,
            runId: `mock-${cliId}`,
            action,
            exitCode: null,
            command: null,
            tail: [],
            installed: item.installed,
            version: item.version,
            orcaRecognized: item.orcaRecognized,
            message: `未检测到可用的包管理器，请手动执行：${item.manualCommand}`,
          }
        }
        mockCliSeq += 1
        const runId = `mock-${cliId}-${mockCliSeq}`
        const emitProgress = (phase, extra = {}) =>
          emitPlugin('taskflow.agentCliProgress', {
            cliId,
            runId,
            phase,
            tail: [],
            ...extra,
          })
        const commandDisplay = command.display
        emitProgress('start', { message: `开始执行：${commandDisplay}` })
        const failScenario = scenario === 'cli-failed'
        const runningScenario = scenario === 'cli-running' || scenario === 'cli-cancelled'
        const lines = failScenario
          ? ['npm ERR! code EACCES', 'npm ERR! syscall mkdir /usr/local/lib/node_modules', '建议检查 npm 全局前缀权限或手动执行命令']
          : ['added 1 package in 2s', `${item.name} ${action === 'update' ? '已更新' : '已安装'}`]
        return new Promise((resolve) => {
          let step = 0
          const liveTail = []
          const pushLine = () => {
            if (step >= lines.length) return
            liveTail.push(lines[step])
            emitProgress('output', { stream: failScenario ? 'stderr' : 'stdout', line: lines[step], tail: [...liveTail] })
            step += 1
          }
          const timer = setInterval(() => {
            pushLine()
            if (step >= lines.length) clearInterval(timer)
          }, 180)
          if (runningScenario) {
            mockCliRuns.set(runId, {
              cliId,
              runId,
              commandDisplay,
              tail: liveTail,
              cancelled: false,
              resolve: (result) => resolve(result),
            })
            liveTail.push('npm http fetch GET 200 https://registry.npmjs.org/opencode-ai')
            emitProgress('output', {
              stream: 'stdout',
              line: 'npm http fetch GET 200 https://registry.npmjs.org/opencode-ai',
              tail: [...liveTail],
            })
            return
          }
          setTimeout(() => {
            clearInterval(timer)
            if (failScenario) {
              emitProgress('error', { exitCode: 1, tail: [...liveTail], message: '安装失败（退出码 1）' })
              resolve({
                ok: false,
                cliId,
                runId,
                action,
                exitCode: 1,
                command,
                tail: [...liveTail],
                installed: item.installed,
                version: item.version,
                orcaRecognized: item.orcaRecognized,
                message: '安装失败（退出码 1）',
              })
              return
            }
            item.installed = true
            item.version = item.version || '1.0.0'
            item.orcaRecognized = true
            item.action = 'update'
            const message = `${action === 'update' ? '更新' : '安装'}完成：${item.name} ${item.version}`
            emitProgress('done', { exitCode: 0, tail: [...liveTail], message })
            resolve({
              ok: true,
              cliId,
              runId,
              action,
              exitCode: 0,
              command,
              tail: [...liveTail],
              installed: true,
              version: item.version,
              orcaRecognized: true,
              message,
            })
          }, 700)
        })
      }
      case 'taskflow.cancelAgentCliAction': {
        const runId = String(input?.runId ?? '')
        let targetRunId = runId
        if (!targetRunId) {
          const first = [...mockCliRuns.keys()][0]
          if (first) targetRunId = first
        }
        const entry = mockCliRuns.get(targetRunId)
        if (!entry) return { ok: false, message: '当前没有正在执行的安装任务' }
        entry.cancelled = true
        const cliId = String(input?.cliId || entry.cliId || '')
        const item = mockCliItems.find((candidate) => candidate.id === cliId)
        emitPlugin('taskflow.agentCliProgress', {
          cliId,
          runId: targetRunId,
          phase: 'cancelled',
          tail: ['已取消执行'],
          message: '已取消执行',
        })
        mockCliRuns.delete(targetRunId)
        if (typeof entry.resolve === 'function') {
          entry.resolve({
            ok: false,
            cliId,
            runId: targetRunId,
            action: item?.action ?? 'install',
            cancelled: true,
            exitCode: null,
            command: item?.commandPlan ?? null,
            tail: ['已取消执行'],
            installed: item?.installed ?? false,
            version: item?.version ?? null,
            orcaRecognized: item?.orcaRecognized ?? false,
            message: '已取消执行',
          })
        }
        return { ok: true, message: '已取消执行', runId: targetRunId }
      }
      case 'taskflow.clearStaleBinding': {
        snapshot.tree.driftAlerts = snapshot.tree.driftAlerts.filter(
          (alert) => alert.kind !== 'target_chat_closed_but_bound',
        )
        return { ok: true, message: '已把解绑提示发给该编排会话' }
      }
      case 'taskflow.runWatchdogNow': {
        watchdogLastScanAt = Date.now()
        const view = watchdogView()
        const infoCount = view.counts.info ?? 0
        return {
          ok: true,
          message:
            view.counts.total === 0 && infoCount === 0
              ? '巡检完成：当前没有需要处理的巡检异常'
              : `巡检完成：发现 ${view.counts.total} 项待处理${
                  view.counts.critical > 0 ? `，其中 ${view.counts.critical} 项红线待人工核实` : ''
                }${infoCount > 0 ? `，另有 ${infoCount} 条低噪提示` : ''}`,
          scannedAt: watchdogLastScanAt,
          watchdog: view,
        }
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
            : alert.remediationMode === 'auto_close_chat'
              ? `已自动关闭孤儿下游会话 ${alert.targetChatId}（第 ${alert.attempts}/${alert.maxAttempts} 次）`
              : alert.remediationMode === 'auto_orchestrator_downgrade'
                ? '已通知编排 Bot 并向下游发送降级纠偏'
                : `已把结构化处置指令发给编排 Bot（第 ${alert.attempts}/${alert.maxAttempts} 次）`
        // An auto-handled item is hidden from the fresh view, so say so and let the card vanish.
        const message =
          alert.status === 'auto_dispatched' ? `已自动处置并隐藏：${alert.title}` : alert.lastActionMessage
        return { ok: true, message, watchdog: watchdogView() }
      }
      case 'taskflow.ignoreWatchdogAlert': {
        const alert = watchdogAlerts.find((entry) => entry.id === input?.alertId)
        if (!alert) return { ok: false, message: '这条告警已经消失', watchdog: watchdogView() }
        if (input?.permanent === true) {
          permanentlyIgnoredIds.add(alert.id)
          return {
            ok: true,
            message: '已设为不再提醒，状态变化后会自动恢复',
            watchdog: watchdogView(),
          }
        }
        const hours =
          typeof input?.hours === 'number' && Number.isFinite(input.hours)
            ? Math.max(1, Math.min(168, input.hours))
            : 24
        alert.status = 'ignored'
        return {
          ok: true,
          message: `已忽略该告警 ${hours} 小时，状态变化后会自动解除`,
          watchdog: watchdogView(),
        }
      }
      case 'taskflow.restoreWatchdogIgnored': {
        if (input?.alertId) {
          const restored = permanentlyIgnoredIds.delete(input.alertId)
          return {
            ok: true,
            restoredCount: restored ? 1 : 0,
            message: restored ? '已撤销不再提醒' : '这条巡检项当前没有被设为不再提醒',
            watchdog: watchdogView(),
          }
        }
        const restoredCount = permanentlyIgnoredIds.size
        permanentlyIgnoredIds.clear()
        return {
          ok: true,
          restoredCount,
          message:
            restoredCount > 0
              ? `已恢复 ${restoredCount} 条不再提醒的巡检项`
              : '当前没有不再提醒的巡检项',
          watchdog: watchdogView(),
        }
      }
      case 'taskflow.delegateWatchdogToOrchestrator': {
        const alert = watchdogAlerts.find((entry) => entry.id === input?.alertId)
        if (!alert) return { ok: false, message: '这条告警已经消失', watchdog: watchdogView() }
        if (!settings.orchestratorBot) {
          return { ok: false, message: '请先配置编排 Bot', watchdog: watchdogView() }
        }
        const chatId = 'chat-delegated-' + watchdogAlerts.indexOf(alert)
        // The finding is handed over: hidden from the drawer, and a real「推进中」task card appears.
        alert.status = 'delegated'
        alert.lastActionAt = Date.now()
        alert.lastActionMessage = `已交给 ${settings.orchestratorBot} 处理`
        sessionCards.unshift(
          card({
            cardId: chatId,
            orchestratorChatId: chatId,
            orchestratorBotId: 'bot-orchestrator',
            avatar: A.initials('OR', 'tone-2'),
            title: alert.title,
            lane: 'in_progress',
            subStatus: '进行中',
            activityText: `编排 Bot 已接手巡检异常，正在路由给专业 Bot：${alert.title}`,
            projects: [],
            branches: [],
            waitingSince: Date.now(),
            updatedAt: Date.now(),
          }),
        )
        snapshot.cards = buildCards()
        snapshot.sessions = buildSessions()
        // The real runtime republishes the snapshot after a delegation; do the same so the new
        // 「推进中」card shows up immediately instead of after the board's 15s poll.
        emitPlugin('taskflow.snapshot', { ...snapshot, watchdog: watchdogView() })
        return {
          ok: true,
          message: `已交给 ${settings.orchestratorBot} 新建会话处理`,
          newChatId: chatId,
          watchdog: watchdogView(),
        }
      }
      default:
        return null
    }
  }

  // A one-way event bus, so a mock RPC can push a snapshot the way the real runtime does.
  const pluginListeners = new Map()
  function emitPlugin(event, payload) {
    for (const handler of pluginListeners.get(event) ?? []) handler(payload)
  }

  window.orca = {
    api: { major: 1, minor: 9 },
    locale: 'zh-CN',
    plugin: {
      request(name, input) {
        if (scenario === 'loading') return new Promise(function () {})
        if (scenario === 'error') return Promise.reject(new Error('orca bot list 没有返回任何 Bot（预览模拟）'))
        return Promise.resolve()
          .then(function () {
            return respond(name, input)
          })
          .then(function (value) {
            if (value === null) throw new Error('unknown_method: ' + name)
            return value
          })
      },
      on(event, handler) {
        const rows = pluginListeners.get(event) ?? []
        rows.push(handler)
        pluginListeners.set(event, rows)
        return {
          dispose() {
            pluginListeners.set(
              event,
              (pluginListeners.get(event) ?? []).filter((row) => row !== handler),
            )
          },
        }
      },
    },
    document: {
      ...(viewStateSupported
        ? {
            getViewState() {
              return mockViewState
            },
            setViewState(value) {
              if (value === null) {
                mockViewState = null
                window.__TF_VIEWSTATE__ = null
                return
              }
              if (JSON.stringify(value).length > 16384) throw new Error('viewState too large')
              mockViewState = value
              window.__TF_VIEWSTATE__ = value
            },
          }
        : {}),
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

  /* v0.9.0 Wave 2 deep links: `?open=needs-you` clicks the first「待你确认」card so the wide review
     drawer is screenshot-stable; `?open=workers` expands the first in-progress bot's worker list. */
  const openParam = params.get('open')
  if (openParam === 'needs-you' || openParam === 'needs-you-finish' || openParam === 'workers') {
    window.addEventListener('load', function () {
      const startedAt = Date.now()
      let needsYouCardClicked = false
      const tick = function () {
        if (openParam === 'needs-you') {
          const card = document.querySelector('.tf-card[data-lane="needs_confirm"]')
          if (card) {
            card.click()
            return
          }
        } else if (openParam === 'needs-you-finish') {
          const finishButton = document.querySelector('#needs-you-drawer-root [data-ny="finish"]')
          if (finishButton) {
            finishButton.click()
            return
          }
          if (!needsYouCardClicked) {
            const card = document.querySelector('.tf-card[data-lane="needs_confirm"]')
            if (card) {
              needsYouCardClicked = true
              card.click()
            }
          }
        } else {
          const toggle = document.querySelector('.tf-column[data-lane="in_progress"] [data-action="toggle-branch"]')
          if (toggle) {
            toggle.click()
            return
          }
        }
        if (Date.now() - startedAt < 6000) setTimeout(tick, 50)
      }
      tick()
    })
  }
})()
