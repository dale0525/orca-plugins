/* Preview-only stand-in for Orca's frame API (`window.orca`), with the 0.3.0 design's sample data.
   It is injected by preview/server.mjs and never part of the installed plugin. */
;(function () {
  const params = new URLSearchParams(location.search)
  const theme = params.get('theme') === 'light' ? 'light' : 'dark'
  const scenario = params.get('scenario') ?? 'default'
  const copyMode = params.get('copy')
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

  const needsYouScenarios = ['needs-you-review', 'needs-you-conflict', 'needs-you-error']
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
    githubIssueExtraRepos: '',
    githubIssueExcludedRepos: '',
    enableMobileWeb: false,
    mobileWebPort: 41744,
  }
  // The first-run scenario starts genuinely unconfigured, so the card's 2B「不预选」is the real state.
  if (scenario === 'no-orchestrator') {
    settings.orchestratorBot = ''
    settings.closeoutBot = ''
  }
  if (scenario === 'issues-no-orchestrator') {
    settings.orchestratorBot = ''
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

  /* ---- 0.7.0 view E (GitHub Issues) + view F (Agent CLI manager) preview fixtures ---- */
  const githubDiscoveredRepos = ['acme/webapp', 'acme/cli-core']
  const mockIssueLinks = []
  function issue(entry) {
    return {
      repo: 'acme/webapp',
      number: 100,
      title: '示例 Issue',
      author: 'maintainer',
      labels: [],
      updatedAt: new Date(NOW - 18 * MINUTE).toISOString(),
      url: `https://github.com/${entry.repo || 'acme/webapp'}/issues/${entry.number || 100}`,
      issueKey: `${entry.repo || 'acme/webapp'}#${entry.number || 100}`,
      authorRelation: 'owner',
      ...entry,
    }
  }
  const defaultIssues = [
    issue({
      repo: 'acme/webapp',
      number: 142,
      title: '支持多仓库 Issue 列表按标签过滤并自动去重关联会话',
      author: 'maintainer',
      labels: ['ready-for-agent', 'enhancement'],
      updatedAt: new Date(NOW - 18 * MINUTE).toISOString(),
    }),
    issue({
      repo: 'acme/cli-core',
      number: 139,
      title: 'Windows 终端下执行增量构建时路径分隔符解析异常',
      author: 'contributor',
      labels: ['bug'],
      updatedAt: new Date(NOW - 2 * HOUR).toISOString(),
      authorRelation: 'external',
    }),
    issue({
      repo: 'acme/webapp',
      number: 136,
      title: '优化长列表看板在 50+ 活跃会话下的虚拟滚动帧率',
      author: 'maintainer',
      labels: ['spec'],
      updatedAt: new Date(NOW - 26 * HOUR).toISOString(),
    }),
    issue({
      repo: 'acme/webapp',
      number: 131,
      title: '补充 CLI 鉴权失败时的错误码映射文档',
      author: 'maintainer',
      labels: ['ready-for-agent'],
      updatedAt: new Date(NOW - 3 * HOUR).toISOString(),
    }),
  ]
  const mockIssueState = {
    issues: defaultIssues.map((row) => ({ ...row })),
    error: null,
    repos: [...githubDiscoveredRepos],
    discovered: [...githubDiscoveredRepos],
  }
  if (scenario === 'issues-empty') {
    mockIssueState.issues = []
  }
  if (scenario === 'issues-no-repos') {
    mockIssueState.issues = []
    mockIssueState.repos = []
    mockIssueState.discovered = []
  }
  if (scenario === 'issues-gh-missing') {
    mockIssueState.issues = []
    mockIssueState.error = {
      kind: 'not_installed',
      message: '未安装 GitHub CLI（gh）。请先安装 gh（macOS 可用 brew install gh，Windows 可用 winget install GitHub.cli），完成后重试',
      retryable: true,
    }
  }
  if (scenario === 'issues-gh-auth') {
    mockIssueState.issues = []
    mockIssueState.error = {
      kind: 'not_logged_in',
      message: 'GitHub CLI（gh）未登录，请先执行 gh auth login 后重试',
      retryable: true,
    }
  }
  if (scenario === 'issues-rate-limit') {
    mockIssueState.issues = []
    mockIssueState.error = {
      kind: 'rate_limited',
      message: 'GitHub API 触发限流，请稍后重试',
      retryable: true,
    }
  }
  if (scenario === 'issues-timeout') {
    mockIssueState.issues = []
    mockIssueState.error = {
      kind: 'timeout',
      message: '访问 GitHub 超时，请检查网络后重试',
      retryable: true,
    }
  }
  // The linked fixture (#136) mirrors the design's「处理中 · 前往对话」card.
  if (scenario === 'issues-linked' || scenario === 'issues-external' || scenario === 'issues' || scenario === 'default' || scenario === 'issues-no-orchestrator') {
    const linked = mockIssueState.issues.find((row) => row.number === 136)
    if (linked) linked.linked = { chatId: 'chat-issue-136', bot: '编排 Bot' }
  }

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
  if (scenario.startsWith('issues')) {
    sessionCards.unshift(
      card({
        cardId: 'chat-issue-136',
        orchestratorChatId: 'chat-issue-136',
        orchestratorBotId: 'bot-orchestrator',
        avatar: A.initials('OR', 'tone-1'),
        title: '优化长列表看板在 50+ 活跃会话下的虚拟滚动帧率',
        lane: 'in_progress',
        subStatus: '进行中',
        activityText: '编排 Bot 已接手 GitHub Issue acme/webapp#136，正在路由给专业 Bot',
        projects: ['acme/webapp'],
        branches: ['perf/virtual-scroll'],
        issueLink: { issueKey: 'acme/webapp#136', url: 'https://github.com/acme/webapp/issues/136' },
        waitingSince: NOW - 3 * MINUTE,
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

  // v0.9.0 Wave 2: a rich, long-Markdown needs-you payload for the wide review drawer. It carries
  // two pending items, a downstream bot source, a comparison table and a code block so the preview
  // exercises the real drawer rather than the T0 probe stub.
  function richNeedsYouContext(input) {
    const chatId = (input && input.chatId) || 'chat-ny-review'
    const isWorktreeGc = chatId === 'chat-worktree-gc'
    const source = input && input.source === 'downstream' ? 'downstream' : 'orchestrator'
    const items = isWorktreeGc
      ? [
          { itemNumber: 410, itemVersion: 2, decisionId: 'dec-gc-410', title: '重构多工作树并发清理策略', ask: '清理方案如何落地？' },
        ]
      : [
          { itemNumber: 405, itemVersion: 3, decisionId: 'dec-405', title: '手机端头像与详情改版', ask: '请选择手机端卡片与审阅页的落地策略？' },
          { itemNumber: 406, itemVersion: 1, decisionId: 'dec-406', title: 'Worker 直达按钮热区', ask: '可多选需要保留的交互能力？' },
        ]
    const selected = items.find((item) => item.decisionId === (input && input.decisionId)) || items[0]
    const orchestratorMarkdown = [
      '## 改版方案对比与核心取舍',
      '',
      '- 统一桌面端与移动端头像映射逻辑，复用 `bot-avatars.ts` 中的角色语义色与默认兜底策略。',
      '- 针对 `needs-you` 状态卡片，保留完整的 Worker 展开清单与 Markdown 表格渲染能力。',
      '- 安全渲染与对比模板见 [Markdown 安全规范](https://example.com/md-safety) 与 [更早对话样例](https://example.com/transcript)。',
      '',
      '| 维度 | 方案 A（推荐） | 方案 B |',
      '| :--- | :--- | :--- |',
      '| 双端一致性 | 桌面抽屉与手机审阅页同构 | 仅桌面端升级 |',
      '| 信息密度 | 完整 Markdown + Worker 清单 | 手机端维持纯文本摘要 |',
      '| 研发周期 | 1.5 人日 | 0.5 人日 |',
      '',
      '```ts',
      "const drawer = mountNeedsYouDrawer(root, host)",
      "await request('taskflow.answerNeedsYou', payload)",
      '```',
      '',
      '> 审阅范围与回退保障：本次改动仅作用于前端展示层，已配置独立特性开关，出现渲染异常可秒级回退。',
      '',
      '### 关键风险',
      '',
      '1. 长标题必须单行省略，不能挤压右侧耗时与「直达 ↗」。',
      '2. 表格与代码块须横向滚动，不得撑破 600px 抽屉。',
    ].join('\n')
    const worktreeMarkdown = [
      '## 多工作树并发清理方案',
      '',
      '- 先按 worktree 锁粒度串行收尾，再并发回收已合并分支。',
      '- 保留一个可回退开关，异常时退回旧版逐树清理。',
      '',
      '| 维度 | 方案 A | 方案 B |',
      '| :--- | :--- | :--- |',
      '| 安全性 | 预检通过后并发回收 | 保守串行 |',
      '| 工期 | 1 人日 | 2 人日 |',
    ].join('\n')
    const downstreamMarkdown = [
      '## 产品经理的原始说明（来源 Bot 原话）',
      '',
      '- 我倾向于方案 A：桌面与手机一次同构，避免后续移动端审阅技术方案时丢表格。',
      '- 若工期吃紧，至少保留「直接引用原话」与「对比表格」两项。',
      '',
      '| 优先级 | 能力 | 说明 |',
      '| :--- | :--- | :--- |',
      '| P0 | Markdown 表格 | 技术方案审阅必需 |',
      '| P1 | Worker 展开清单 | 方便核对进度 |',
      '| P2 | 更早对话 | 按需加载即可 |',
    ].join('\n')
    const decisions = isWorktreeGc
      ? [
          {
            question: '选择多工作树清理策略',
            options: [
              { label: '方案 A：预检后并发回收', detail: '先锁定工作树，预检通过后再并发清理。', recommended: true },
              { label: '方案 B：保守串行清理', detail: '逐棵工作树清理，最慢但最稳。' },
            ],
            multi: false,
          },
        ]
      : selected.decisionId === 'dec-406'
      ? [
          {
            question: '可多选需要保留的交互能力',
            options: [
              { label: '原地展开 Worker 清单', detail: '保留状态点、耗时与直达按钮', recommended: true },
              { label: '来源 Bot 原话切换', detail: '主对话 / 下游原话分段切换', recommended: true },
              { label: '纯文本摘要', detail: '不渲染表格与代码块' },
            ],
            multi: true,
          },
        ]
      : [
          {
            question: '选择落地策略',
            options: [
              { label: '方案 A：双端同构高密度升级', detail: '同步升级桌面抽屉与手机审阅页，统一 Markdown 阅读区与 Worker 展开清单。', recommended: true },
              { label: '方案 B：仅升级桌面端抽屉', detail: '先落地桌面审阅体验，手机端延后至下个迭代。' },
              { label: '方案 C：精简版仅展示纯文本摘要', detail: '不做 Markdown 表格渲染，保持极简轻量。' },
            ],
            multi: false,
          },
        ]
    const orchestratorEntries = [
      {
        role: 'user',
        markdown: '消息列表超过 50 条后翻页卡顿，需要评估按会话聚合折叠，还是先做游标分页。',
        timestamp: new Date(NOW - 12 * MINUTE).toISOString(),
        index: 0,
        speakerKind: 'owner',
        speakerName: '你',
        isLatest: false,
        isCore: false,
      },
      {
        role: 'assistant',
        markdown: '已排查接口与索引，按会话聚合配合游标分页改动最小且无重复拉取，建议优先方案 A。',
        timestamp: new Date(NOW - 5 * MINUTE).toISOString(),
        index: 1,
        speakerKind: 'bot',
        speakerName: '产品经理',
        speakerBotId: 'bot-pm',
        isLatest: false,
        isCore: false,
      },
      {
        role: 'assistant',
        markdown: orchestratorMarkdown,
        timestamp: new Date(NOW - 1 * MINUTE).toISOString(),
        index: 2,
        speakerKind: 'bot',
        speakerName: '编排助手',
        speakerBotId: 'bot-orchestrator',
        isLatest: true,
        isCore: true,
      },
    ]
    // 无 timestamp 的样本：验证「缺失时间戳时不造假时间」。
    const worktreeEntries = [
      {
        role: 'user',
        markdown: '多个工作树并发收尾时如何避免互相踩锁？',
        index: 0,
        speakerKind: 'owner',
        speakerName: '你',
      },
      {
        role: 'assistant',
        markdown: '建议先做工作树预检再并发回收，异常时可退回逐树串行清理。',
        index: 1,
        speakerKind: 'bot',
        speakerName: '项目经理',
        speakerBotId: 'bot-wt-pm',
      },
      {
        role: 'assistant',
        markdown: worktreeMarkdown,
        index: 2,
        speakerKind: 'bot',
        speakerName: '编排助手',
        speakerBotId: 'bot-orchestrator',
        isLatest: true,
        isCore: true,
      },
    ]
    const downstreamEntries = [
      {
        role: 'assistant',
        markdown: downstreamMarkdown,
        index: 0,
        speakerKind: 'bot',
        speakerName: isWorktreeGc ? '项目经理' : '产品经理',
        speakerBotId: isWorktreeGc ? 'bot-wt-pm' : 'bot-pm',
        isLatest: true,
        isCore: true,
        ...(isWorktreeGc ? {} : { timestamp: new Date(NOW - 8 * MINUTE).toISOString() }),
      },
    ]
    return {
      chatId,
      itemNumber: selected.itemNumber,
      itemVersion: selected.itemVersion,
      decisionId: selected.decisionId,
      items,
      question: {
        text: selected.ask,
        gist: '完整 Markdown 解释 + 来源 Bot 原话 + 多条待拍板',
        decisions,
        imageCount: 0,
      },
      explanation: {
        source,
        sourceChatId: source === 'downstream' ? (isWorktreeGc ? 'chat-wt-pm' : 'chat-ny-pm') : chatId,
        sourceBotName: source === 'downstream' ? (isWorktreeGc ? '项目经理' : '产品经理') : undefined,
        entries: source === 'downstream'
          ? downstreamEntries
          : isWorktreeGc
            ? worktreeEntries
            : orchestratorEntries,
        hasMore: true,
        // 两跳来源脉络：产品经理提出方案 → 编排助手整理待拍板。
        sourceChain: [
          { role: 'originator', kind: 'bot', botName: isWorktreeGc ? '项目经理' : '产品经理', botId: isWorktreeGc ? 'bot-wt-pm' : 'bot-pm' },
          { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator' },
        ],
        // 非工作树场景给一段与正文不同的背景摘要；工作树场景的摘要已包含在正文中（去重不叠字）。
        coreSummary: isWorktreeGc
          ? '先按 worktree 锁粒度串行收尾，再并发回收已合并分支。'
          : '方案 A：桌面端与手机端一次同构，统一 Markdown 阅读区、来源对话与 Worker 展开清单，兼顾信息密度与一致性。',
        fallbackContext: isWorktreeGc
          ? '采用预检后并发回收；工期不足则改为保守串行。'
          : '方案 A 双端同构；若工期不足则降级为桌面端先行。',
      },
      downstreamChatId: isWorktreeGc ? 'chat-wt-pm' : 'chat-ny-pm',
      downstreamBotName: isWorktreeGc ? '项目经理' : '产品经理',
    }
  }

  // v0.9.0 T0: minimal, contract-valid needs-you context sample for the on-demand RPC probe. The
  // full payload is built by #28; here it just proves the desktop overlay renders a real response.
  function needsYouContextSample(input) {
    if (scenario === 'needs-you-review' || scenario === 'needs-you-conflict' || scenario === 'needs-you-error') {
      return richNeedsYouContext(input)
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
        return needsYouContextSample(input)
      case 'taskflow.answerNeedsYou':
        if (scenario === 'needs-you-conflict') {
          return { ok: false, conflict: 'item_changed', error: '这张卡片的状态已更新，请刷新后重试' }
        }
        return { ok: true }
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
        const cleanScenario = scenario === 'cleanup-clean' || scenario === 'archived-clean'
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
        const reasons = ['仍有 2 项待你拍板的事项', '仍有 1 个活跃 Worker']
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
      case 'taskflow.listIssues': {
        const repos = mockIssueState.repos
        const discovered = mockIssueState.discovered
        if (input && input.discoveryOnly === true) {
          return { ok: true, repos, discovered, issues: [], fetchedAt: Date.now() }
        }
        if (repos.length === 0) {
          return { ok: true, repos: [], discovered, issues: [], fetchedAt: Date.now() }
        }
        if (mockIssueState.error) {
          return {
            ok: false,
            repos,
            discovered,
            issues: [],
            error: mockIssueState.error,
            errors: repos.map((repo) => ({ repo, error: mockIssueState.error })),
            fetchedAt: Date.now(),
          }
        }
        const wantedRepo = input && input.repo ? String(input.repo).toLowerCase() : ''
        const issues = mockIssueState.issues
          .filter((row) => !wantedRepo || row.repo.toLowerCase() === wantedRepo)
          .map((row) => ({ ...row }))
        return { ok: true, repos, discovered, issues, fetchedAt: Date.now(), fromCache: false }
      }
      case 'taskflow.dispatchIssue': {
        if (!settings.orchestratorBot) {
          return { ok: false, message: '请先在设置中配置编排 Bot，再派单 Issue' }
        }
        const repo = String(input?.repo ?? '')
        const number = Number(input?.number ?? 0)
        const issueKey = `${repo}#${number}`
        const row = mockIssueState.issues.find((entry) => entry.issueKey.toLowerCase() === issueKey.toLowerCase())
        if (!row) return { ok: false, message: '找不到该 Issue' }
        if (row.linked) {
          return {
            ok: true,
            alreadyLinked: true,
            message: '该 Issue 已有处理中的编排会话',
            issueKey: row.issueKey,
            newChatId: row.linked.chatId,
          }
        }
        const newChatId = `chat-issue-${number}`
        const link = {
          issueKey: row.issueKey,
          url: row.url,
          orchestratorChatId: newChatId,
          bot: settings.orchestratorBot,
          createdAt: Date.now(),
        }
        row.linked = { chatId: newChatId, bot: settings.orchestratorBot }
        mockIssueLinks.push(link)
        const exists = sessionCards.some((entry) => entry.cardId === newChatId)
        if (!exists) {
          sessionCards.unshift(
            card({
              cardId: newChatId,
              orchestratorChatId: newChatId,
              orchestratorBotId: 'bot-orchestrator',
              avatar: A.initials('OR', 'tone-2'),
              title: row.title,
              lane: 'in_progress',
              subStatus: '进行中',
              activityText: `编排 Bot 已接手 GitHub Issue ${row.issueKey}，正在路由给专业 Bot`,
              projects: [row.repo],
              branches: [],
              issueLink: { issueKey: row.issueKey, url: row.url },
              waitingSince: Date.now(),
              updatedAt: Date.now(),
            }),
          )
        }
        snapshot.cards = buildCards()
        snapshot.sessions = buildSessions()
        emitPlugin('taskflow.snapshot', { ...snapshot, watchdog: watchdogView() })
        return {
          ok: true,
          message: '已创建编排会话',
          issueKey: row.issueKey,
          newChatId,
          link,
        }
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
  if (openParam === 'needs-you' || openParam === 'workers') {
    window.addEventListener('load', function () {
      const startedAt = Date.now()
      const tick = function () {
        if (openParam === 'needs-you') {
          const card = document.querySelector('.tf-card[data-lane="needs_confirm"]')
          if (card) {
            card.click()
            return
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
