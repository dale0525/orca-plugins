/* Preview-only mobile mock API. Injected by sources/task-flow/preview/server.mjs into /mobile/.
   It intercepts same-origin /api/* requests and implements the full Wave 2 HTTP contract against
   an in-memory state machine, so every mobile interaction can be verified in a real browser without
   touching the plugin runtime. Never shipped inside plugins/task-flow/. */
;(function () {
  const params = new URLSearchParams(location.search)
  const scenario = params.get('scenario') || 'default'
  const themeParam = params.get('theme')
  if (themeParam === 'light' || themeParam === 'dark') {
    document.documentElement.classList.toggle('dark', themeParam === 'dark')
    document.documentElement.dataset.theme = themeParam
  }

  const realFetch = window.fetch.bind(window)
  const NOW = Date.now()
  const MINUTE = 60_000
  const HOUR = 60 * MINUTE
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  let version = 0
  let approvalDenied = false
  let lastSendPost = null
  let disconnected = scenario === 'disconnected'
  let orchestratorBriefFailedOnce = false
  // `disconnected-recover` starts connected so the board (and its write controls) renders, drops
  // offline after 1.2s long enough for two heartbeat failures, then comes back online. That lets a
  // replay prove both the disabled write controls and the automatic reconnect refresh.
  if (scenario === 'disconnected-recover') {
    disconnected = false
    setTimeout(() => {
      disconnected = true
    }, 1200)
    setTimeout(() => {
      disconnected = false
      bump()
    }, 11500)
  }
  function bump() {
    version += 1
  }

  function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  }

  function initials(value, tone) {
    return { kind: 'initials', value, tone: tone || 'tone-0' }
  }
  function botAvatar(botId, value, tone) {
    return { kind: 'botAvatar', botId, fingerprint: 'fp-' + botId, fallbackInitials: value, fallbackTone: tone || 'tone-0' }
  }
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
  function workerSummary(dispatchId, title, state, elapsedMs, ownerBotName, focusTarget) {
    return {
      dispatchId,
      title,
      state,
      elapsedMs,
      agent: 'codex',
      model: 'gpt-5-codex',
      ownerBotName,
      focusTarget: focusTarget || { kind: 'chat', chatId: 'chat-pm', botName: ownerBotName },
    }
  }

  // v0.9.0 T0: minimal, contract-valid samples for the three new mobile endpoint families. Downstream
  // #30 extends these; they only need to prove the contract shape in the preview.
  // R2 avatars: fixed, visually distinct 64x64 PNGs so an <img> is provably loaded (not initials).
  const AVATAR_PNGS = [
    'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAADcklEQVR42u2a2VLbMBSGeZEkdrw8DgFSSEIhJBDCM3bf97103/cdusF0pjepbE9bpHO0WJbktBPPucbfB5wj6bemdn/8/KdraiLw3wlUZ44lNXu8OnuiOnuyOkfqVHXudK15htSYClQaR5KaOSqmrzXP1prnavvOp3WhfIFK41ClcViPvjZ/kZQ3f8lbuFyCQGX6oCl6b+FKUq2rjgQSdAv0Xuua17pOyq6AbXqvfcNv37QloEg/Ej5Ser+96Xc2zQtI6Uc5HwG937nld24bE6hMHxDTjwo8PHp/kdQdf/GuEQEu/cjQw6Ov779XVIBHP7LwQPq07usLaNPzZo7cAdDXlx7Ulx7qCGjQq09MoQNLn9ajfAJ56fXmPe+nQfr68uP68pOcAmr02qvVn67FHQB9oC7gkj7rWo4DRR90nwbdZ2oCahPTFH3WtZgASx90n8sFSqHPuhZxoOmDFVIvpALytdYGfda1zIsgfbDyUiog3ylYoif/9PBdDH3QEwqo7NLs0WddCwQo+rD3Kuy9FgrI9phW6UnXIn8Emj7sveELgP29Y/qsa4EARR/2+QLS04kDetK1rABNH/bf4gIqZysH9KRr4Xv30of9d+Hqe44Afa4thT7rWiBA0XMEwKkcE3BBT7qWFaDpw9UPqACbKQABR/Ska4EARR+tfUQF2EQEBgpu6EnXAgGKPlr7hAmAPEcvESlOT2YOK0DT8wTYNIpNEFzRk5mDCfyljwZbqACbpYEkxxE9mTlAgKKPBtuIANxjIlGUE3oyc5hXM/QCAWqngOVQJdCnAhR9NPiMbyXgTgEIWKcnE1OdHgiAtTZvElicnkxMRGAPfbT+RSxArVbIf5Fb+kSApo/WvwoEkLVWPccsTk/GpZQ+FggkDmC1wkJMR/SpgIgeEVBJAi3RY79+lj4efpMJYKuVegprkP63AEUfD7/Lgy3FHHMc6DkC2GqVK4UtTp8KsPTxcEc13C2YwjqjFwoop7C8HFNj5gjo442dfB841FNYcRKouFrp0Us+MamnsCDJUd2lFaSXf+RTTGGNPBr0Sp9Z1XPMAujbevSKAvmSwPzoXPp4Y9fYVQPpvM+PviWmN3/ZQy8RkZ5OitDnvm6jvVrBU7kRep0LT2NFr3/lzAZ9CZf+TNGXf+1Sj35ML76K6SdXjycC41a/ALr8TJ4TLMrGAAAAAElFTkSuQmCC',
  ]
  function avatarPng(botId) {
    if (botId === 'bot-ghost') return new Response('avatar missing', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    let hash = 0
    for (const ch of String(botId)) hash = (hash * 31 + ch.charCodeAt(0)) % 997
    const bytes = Uint8Array.from(atob(AVATAR_PNGS[hash % AVATAR_PNGS.length]), (c) => c.charCodeAt(0))
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        ETag: '"fp-' + botId + '"',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    })
  }
  function workerTranscriptSample(dispatchId, url) {
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 20))
    const title = dispatchId === 'ctx-worker-1' ? '前端卡片组件改造' : '示例 Worker 进展'
    const approvalScenario = scenario === 'approval-yes' || scenario === 'approval-no'
    const base = {
      dispatchId,
      title,
      ownerBotName: 'Coordinator Bot',
      ownerChatId: 'chat-pm',
      status: {
        state: approvalScenario ? 'waiting' : 'working',
        active: true,
        elapsedMs: 4 * MINUTE + 38000,
        agent: 'codex',
        model: 'gpt-5-codex',
      },
    }
    if (approvalScenario) {
      // Contrasting structured approvals only arrive on demand from GET /api/worker/:id/approval;
      // the transcript contract (protocol.ts WorkerTranscriptResponse) has only message/tool entries.
      return {
        ...base,
        entries: [
          { kind: 'message', role: 'assistant', text: '已准备好执行权限请求涉及的步骤。', timestamp: new Date(NOW - MINUTE).toISOString() },
          { kind: 'message', role: 'assistant', text: '等待权限确认：运行本地命令并修改文件（预览）', timestamp: new Date(NOW - 45_000).toISOString() },
        ],
        truncated: false,
      }
    }
    if (scenario === 'v090-worker-truncated') {
      const many = Array.from({ length: 45 }, (_, index) => {
        const stamp = new Date(NOW - (45 - index) * 20_000).toISOString()
        return index % 3 === 2
          ? { kind: 'tool', label: `[test] case ${index + 1} passed`, timestamp: stamp }
          : {
              kind: 'message',
              role: index % 4 === 0 ? 'user' : 'assistant',
              text: `第 ${index + 1} 条进展：继续推进卡片与 Worker 清单渲染。`,
              timestamp: stamp,
            }
      })
      return { ...base, entries: many.slice(0, limit), truncated: many.length > limit }
    }
    const entries = [
      {
        kind: 'message',
        role: 'assistant',
        text: '## 前端卡片组件改造\n\n已移除底部「已交付」行，开始渲染逐条 Bot 会话与真实头像。',
        timestamp: new Date(NOW - 6 * MINUTE).toISOString(),
      },
      { kind: 'tool', label: 'rg · {"pattern":"delivered-toggle","path":"[本地路径]"}', timestamp: new Date(NOW - 5 * MINUTE).toISOString() },
      { kind: 'tool', label: '[命令已脱敏]', timestamp: new Date(NOW - 5 * MINUTE + 20_000).toISOString() },
      {
        kind: 'message',
        role: 'assistant',
        text: '正在实现活跃 Bot 展开态与 Worker 逐条清单：\n\n1. 头像经 `/api/avatar/:botId` 独立加载\n2. 状态徽章与推进中呼吸动效\n3. Worker「查看 ↗」按钮热区 44px',
        timestamp: new Date(NOW - 4 * MINUTE).toISOString(),
      },
      { kind: 'tool', label: 'npm test -- mobile-v090', timestamp: new Date(NOW - 3 * MINUTE).toISOString() },
      { kind: 'tool', label: 'Error: 测试断言失败（已脱敏摘要）', timestamp: new Date(NOW - 2 * MINUTE).toISOString(), isError: true },
      { kind: 'message', role: 'user', text: '注意 390px 不能横向溢出。', timestamp: new Date(NOW - 2 * MINUTE + 30_000).toISOString() },
      {
        kind: 'message',
        role: 'assistant',
        text: '已加入 `min-width: 0` 与横向滚动容器，390px 无溢出；表格与代码块可横向滚动。',
        timestamp: new Date(NOW - 1 * MINUTE).toISOString(),
      },
    ]
    return { ...base, entries: entries.slice(0, limit), truncated: entries.length > limit }
  }
  function queryBoolFlag(url, name) {
    const raw = url.searchParams.get(name)
    return raw === '1' || raw === 'true'
  }

  function buildOrchestratorBriefSample(chatId, url, source) {
    if (source === 'downstream') return null
    if (!queryBoolFlag(url, 'includeOrchestratorBrief')) return null
    const earlierRequested =
      queryBoolFlag(url, 'includeEarlier') || url.searchParams.has('earlierBeforeIndex')
    const beforeRaw = url.searchParams.get('earlierBeforeIndex')
    let earlierBeforeIndex
    if (beforeRaw !== null && beforeRaw !== '') {
      const parsed = Number(beforeRaw)
      if (Number.isInteger(parsed) && parsed >= 0) earlierBeforeIndex = parsed
    }
    const limitRaw = Number(url.searchParams.get('earlierLimit'))
    const earlierLimit = Number.isFinite(limitRaw)
      ? Math.min(50, Math.max(1, Math.trunc(limitRaw)))
      : 10
    const closed = chatClosed.has(chatId)

    let botName = '编排助手'
    let latestBurst = [
      {
        role: 'assistant',
        markdown: '最新结论已整理完成，请确认下方待拍板项后继续推进。',
        index: 1,
        speakerKind: 'bot',
        speakerName: '编排助手',
        isLatest: true,
      },
    ]
    let waitingForReply = false
    let latestUserMarkdown
    let windowLimited = false
    let earlierPool = []

    if (scenario === 'orchestrator-brief-short') {
      latestBurst = [
        {
          role: 'assistant',
          markdown: '已整理本轮结论：**无需额外改动**，下方拍板项确认后即可继续推进。',
          index: 1,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
    } else if (scenario === 'orchestrator-brief-long') {
      latestBurst = [
        {
          role: 'assistant',
          markdown: [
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
          ].join('\n'),
          index: 3,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
    } else if (scenario === 'orchestrator-brief-burst') {
      latestBurst = [
        {
          role: 'assistant',
          markdown: [
            '## 回归验证报告',
            '',
            '- 已完成接口契约、头像加载与断点续传三条主路径回归。',
            '- 390px 窄屏下表格与代码块均可横向滚动，无整页横向溢出。',
            '- 待确认项的选项、草稿与提交冲突提示均保持正常。',
          ].join('\n'),
          index: 3,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: false,
        },
        {
          role: 'assistant',
          markdown: '补充：以上为结论摘要，请确认下方待拍板项后继续推进。',
          index: 4,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
    } else if (scenario === 'orchestrator-brief-earlier') {
      windowLimited = true
      latestBurst = [
        {
          role: 'assistant',
          markdown: '最新结论：发布窗口与回滚策略已核对，请确认下方待拍板项。',
          index: 30,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
      earlierPool = []
      for (let i = 0; i < 25; i += 1) {
        earlierPool.push({
          role: i % 3 === 2 ? 'assistant' : 'user',
          markdown: `第 ${i + 1} 条历史对话：讨论了发布窗口与回滚演练安排，记录编号 #${i + 1}。`,
          timestamp: `10:${String(i).padStart(2, '0')}`,
          index: i,
          speakerKind: i % 3 === 2 ? 'bot' : 'owner',
          speakerName: i % 3 === 2 ? '编排助手' : '你',
        })
      }
    } else if (scenario === 'orchestrator-brief-waiting') {
      waitingForReply = true
      latestUserMarkdown = '请先确认回滚窗口，再继续下一阶段。'
      latestBurst = [
        {
          role: 'assistant',
          markdown: '上一轮结论：已整理完接口契约与回归结果，等待你的回复后继续。',
          index: 3,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
    } else if (scenario === 'orchestrator-brief-error') {
      latestBurst = [
        {
          role: 'assistant',
          markdown: '重试成功：已恢复读取最新说明，请确认下方待拍板项。',
          index: 1,
          speakerKind: 'bot',
          speakerName: '编排助手',
          isLatest: true,
        },
      ]
    }

    const brief = {
      botName,
      latestBurst,
      waitingForReply,
      ...(latestUserMarkdown !== undefined ? { latestUserMarkdown } : {}),
      hasMoreEarlier: earlierPool.length > 0,
      windowLimited,
      closed,
    }
    if (earlierRequested) {
      const pool =
        earlierBeforeIndex !== undefined
          ? earlierPool.filter((entry) => entry.index < earlierBeforeIndex)
          : earlierPool
      const page = pool.slice(-earlierLimit)
      brief.earlierEntries = page
      brief.hasMoreEarlier = pool.length > page.length
    }
    return brief
  }

  function needsYouContextSample(chatId, url) {
    const source = url.searchParams.get('source') === 'downstream' ? 'downstream' : 'orchestrator'
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 10))
    if (
      scenario === 'orchestrator-brief-error' &&
      source !== 'downstream' &&
      queryBoolFlag(url, 'includeOrchestratorBrief') &&
      !orchestratorBriefFailedOnce
    ) {
      orchestratorBriefFailedOnce = true
      return {
        __error: true,
        status: 500,
        body: { error: 'orchestrator_brief_unavailable', message: '读取编排助手说明失败（预览模拟错误）' },
      }
    }
    const orchestratorBrief = buildOrchestratorBriefSample(chatId, url, source)
    const richScenarios = [
      'v090-needs-you',
      'v090-needs-you-closed',
      'decision-batch-conflict',
      'decision-source-stale',
      'decision-r1-stale-conflict',
      'decision-multi-full',
      'decision-multi-mixed',
    ]
    const rich = richScenarios.includes(scenario)
    const hasItemParam = url.searchParams.has('itemNumber')
    const queryItemNumber = Number(url.searchParams.get('itemNumber'))
    const queryDecisionId = (url.searchParams.get('decisionId') || '').trim()
    if (scenario === 'decision-source-stale' || scenario === 'decision-r1-stale-conflict') {
      return {
        __error: true,
        status: 409,
        body: { error: 'decision_mismatch', message: '该待确认项已更新，请刷新后重试' },
      }
    }
    if (rich) {
      if (hasItemParam) {
        if (!Number.isFinite(queryItemNumber)) {
          return { __error: true, status: 404, body: { error: 'item_not_found', message: '找不到该拍板项' } }
        }
        const items = decisionItems.get(chatId) || []
        const item = items.find((entry) => entry.number === Math.trunc(queryItemNumber))
        if (!item) {
          return { __error: true, status: 404, body: { error: 'item_not_found', message: '找不到该拍板项' } }
        }
        if (queryDecisionId && item.decisionId !== queryDecisionId) {
          return {
            __error: true,
            status: 409,
            body: { error: 'decision_mismatch', message: '该待确认项已更新，请刷新后重试' },
          }
        }
      } else if (queryDecisionId) {
        const stored = (storedDecisionItems.get(chatId) || []).find((entry) => entry.decisionId === queryDecisionId)
        if (!stored) {
          return { __error: true, status: 404, body: { error: 'decision_not_found', message: '找不到该待确认决策' } }
        }
      } else {
        return { __error: true, status: 404, body: { error: 'item_not_found', message: '缺少拍板项参数' } }
      }
    }
    const itemNumber = hasItemParam && Number.isFinite(queryItemNumber) ? Math.trunc(queryItemNumber) : 142
    const richMain = [
      '## 核心改版方案说明',
      '',
      '移动端审阅页需在首屏清晰呈现 **needs-you** 状态上下文，避免反复跳转对话流。',
      '',
      '- 所有拍板选项与确认动作均需满足单手拇指热区规范',
      '- 390px 窄屏零横向溢出',
      '- 表格与代码块横向可滚不撑破视口',
      '',
      '| 评估维度 | 双端同构方案 |',
      '| :--- | :--- |',
      '| 信息密度 | 保留完整上下文与对比表 |',
      '| 交互热区 | ≥ 44px 拇指友好 |',
      '',
      '> 注：确认后将直接进入开发排期。',
      '',
      '```ts',
      'const strategy = await confirm({ multi: false })',
      '```',
    ].join('\n')
    const richCoreSummary = '所有拍板选项与确认动作均需满足单手拇指热区规范'
    const richDownstream = [
      '## 产品经理原始需求摘要',
      '',
      '“手机端审阅页不能只给一个干巴巴的确认按钮，必须把 **needs-you** 前面的关键结论和对比表带出来，方便通勤时直接拍板。”',
      '',
      '补充要求：来源 Bot 原话与核心说明要能分段切换，历史可展开。',
    ].join('\n')
    const richDownstreamCoreSummary = '补充要求：来源 Bot 原话与核心说明要能分段切换，历史可展开。'
    return {
      chatId,
      closed: chatClosed.has(chatId),
      decisionId: queryDecisionId || undefined,
      itemNumber,
      itemVersion: 3,
      question: {
        text: '移动端看板默认采用哪种接入方式？',
        gist: '确认首期 PWA 的默认接入策略，决定前端鉴权与心跳实现。',
        decisions: [
          {
            question: '选择执行范围',
            options: [
              { label: '局域网直连 + 一次性配对码', detail: '零配置启动，扫码或输码即连', recommended: true },
              { label: '反向代理 Token 鉴权', detail: '适合挂在自有域名 HTTPS 后长期访问' },
            ],
            multi: false,
          },
        ],
        imageCount: 0,
      },
      explanation: {
        source,
        sourceChatId: source === 'downstream' ? 'chat-pm' : chatId,
        sourceBotName: rich ? 'Coordinator Bot' : source === 'downstream' ? 'demo-bot' : undefined,
        sourceChain: rich
          ? [
              { role: 'originator', kind: 'bot', botName: 'Coordinator Bot', botId: 'bot-pm', chatId: 'chat-pm' },
              { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId },
            ]
          : undefined,
        coreSummary: rich ? (source === 'downstream' ? richDownstreamCoreSummary : richCoreSummary) : undefined,
        entries: rich
          ? source === 'downstream'
            ? [
                {
                  role: 'user',
                  markdown: '请先按原始需求整理，别丢掉产品经理的判断依据。',
                  index: 0,
                  speakerKind: 'owner',
                  speakerName: '你',
                  isLatest: false,
                  isCore: false,
                },
                {
                  role: 'assistant',
                  markdown: '已记录：方案对比需要覆盖首屏耗时、改动范围与未读噪音。',
                  timestamp: '10:20',
                  index: 1,
                  speakerKind: 'bot',
                  speakerName: 'Coordinator Bot',
                  speakerBotId: 'bot-pm',
                  isLatest: false,
                  isCore: false,
                },
                {
                  role: 'assistant',
                  markdown: richDownstream,
                  timestamp: '10:22',
                  index: 2,
                  speakerKind: 'bot',
                  speakerName: 'Coordinator Bot',
                  speakerBotId: 'bot-pm',
                  isLatest: true,
                  isCore: true,
                },
              ]
            : [
                {
                  role: 'user',
                  markdown: '移动端审阅页不能只给一个确认按钮，需要把最新拍板重点和来源脉络分层呈现。',
                  index: 0,
                  speakerKind: 'owner',
                  speakerName: '你',
                  isLatest: false,
                  isCore: false,
                },
                {
                  role: 'assistant',
                  markdown: '先按四层结构整理：来源脉络、最新重点、前序脉络与决策区。',
                  timestamp: '10:12',
                  index: 1,
                  speakerKind: 'bot',
                  speakerName: 'Coordinator Bot',
                  speakerBotId: 'bot-pm',
                  isLatest: false,
                  isCore: false,
                },
                {
                  role: 'user',
                  markdown: '补充：来源 Bot 原话与核心说明需要支持分段切换。',
                  timestamp: '10:15',
                  index: 2,
                  speakerKind: 'owner',
                  speakerName: '你',
                  isLatest: false,
                  isCore: false,
                },
                {
                  role: 'assistant',
                  markdown: richMain,
                  timestamp: '10:18',
                  index: 3,
                  speakerKind: 'bot',
                  speakerName: '编排助手',
                  speakerBotId: 'bot-orchestrator',
                  isLatest: true,
                  isCore: true,
                },
              ]
          : [{ role: 'assistant', markdown: '这里是**示例**解释正文，真实内容由 #28 实时 agentRead 提供。' }],
        hasMore: rich ? limit < 30 : false,
      },
      downstreamChatId: rich ? 'chat-pm' : undefined,
      downstreamBotName: rich ? 'Coordinator Bot' : undefined,
      ...(orchestratorBrief ? { orchestratorBrief } : {}),
    }
  }
  function todo(id, title, description, minutesAgo, targetBot, project) {
    const entry = {
      id,
      title,
      description,
      createdAt: NOW - minutesAgo * MINUTE,
      updatedAt: NOW - minutesAgo * MINUTE,
    }
    if (targetBot) entry.targetBot = targetBot
    if (project) entry.project = project
    return entry
  }
  function participant(patch) {
    const row = {
      botId: null,
      botName: '',
      chatId: '',
      avatar: initials('?'),
      status: 'working',
      isActiveFocus: false,
      isDelivered: false,
      activityText: '',
      activeWorkerCount: 0,
      ...patch,
    }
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
  function card(patch) {
    return {
      cardId: 'chat-root',
      orchestratorChatId: 'chat-root',
      orchestratorBotId: 'bot-orchestrator',
      avatar: initials('OR', 'tone-0'),
      title: '未命名任务',
      lane: 'unassigned',
      subStatus: '待分配',
      activityText: '',
      targetBots: [],
      participants: [],
      waitingSince: null,
      projects: [],
      branches: [],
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
  function todoCard(entry) {
    return card({
      cardId: entry.id,
      orchestratorChatId: entry.id,
      orchestratorBotId: null,
      avatar: initials(String(entry.title || '待办').slice(0, 2), 'tone-0'),
      title: entry.title,
      lane: 'unassigned',
      subStatus: entry.starting ? '创建编排会话中…' : '待分配',
      activityText: entry.description || '',
      projects: entry.project && entry.project.name ? [entry.project.name] : [],
      branches: [],
      updatedAt: entry.updatedAt,
      todo: entry,
    })
  }

  const projects = [
    { id: 'repo-acme-web', name: 'acme/webapp', path: '/workspace/acme-webapp', kind: 'git' },
    { id: 'repo-acme-cli', name: 'acme/cli-core', path: '/workspace/acme-cli', kind: 'git' },
    { id: 'repo-taskflow', name: 'taskflow-ide', path: '/workspace/taskflow', kind: 'folder' },
  ]
  const bots = [
    { id: 'bot-orchestrator', name: '编排 Bot', agent: 'pi' },
    { id: 'bot-pm', name: 'Coordinator Bot', agent: 'pi' },
    { id: 'bot-research', name: '调研专家', agent: 'pi' },
    { id: 'bot-api', name: '接口工程师', agent: 'pi' },
    { id: 'bot-review', name: '审核助手', agent: 'codex' },
    { id: 'bot-ux', name: 'UX Bot', agent: 'codex' },
    { id: 'bot-fe', name: '前端工程师', agent: 'codex' },
    { id: 'bot-qa', name: '测试工程师', agent: 'pi' },
    { id: 'bot-closeout', name: '收尾专家', agent: 'pi' },
  ]
  if (
    scenario === 'choices-conflict' ||
    scenario === 'choices-normal' ||
    scenario === 'choices-self-only' ||
    scenario === 'choices-chat-only'
  ) {
    const orchestrator = bots.find((bot) => bot.id === 'bot-orchestrator')
    const pm = bots.find((bot) => bot.id === 'bot-pm')
    if (scenario === 'choices-conflict') {
      if (orchestrator) orchestrator.choices = { codeWork: 'self', questions: 'chat' }
      if (pm) pm.choices = { codeWork: 'workers', questions: 'chat' }
    } else if (scenario === 'choices-self-only') {
      if (orchestrator) orchestrator.choices = { codeWork: 'self', questions: 'needs-you' }
      if (pm) pm.choices = { codeWork: 'workers', questions: 'needs-you' }
    } else if (scenario === 'choices-chat-only') {
      if (orchestrator) orchestrator.choices = { codeWork: 'workers', questions: 'needs-you' }
      if (pm) pm.choices = { codeWork: 'workers', questions: 'chat' }
    } else {
      if (orchestrator) orchestrator.choices = { codeWork: 'workers', questions: 'needs-you' }
      if (pm) pm.choices = { codeWork: 'workers', questions: 'needs-you' }
    }
  }
  const settings = {
    orchestratorBot: '编排 Bot',
    closeoutBot: '收尾专家',
    bindingFilePath: '',
    refreshSeconds: 15,
    autoCollapseArchivedHours: 24,
    enablePromptProtocolHook: true,
    showHomeChat: false,
    showBoardProjectInSidebar: false,
    closeOrchestratorOnReclaim: true,
    orcaCli: '',
    watchdogEnabled: true,
    watchdogIntervalMinutes: 5,
    watchdogAutoDispatch: true,
    watchdogAutoDelegate: true,
    watchdogStaleHours: 4,
    enableMobileWeb: true,
    mobileWebPort: 41744,
  }

  let todos =
    scenario === 'empty'
      ? []
      : [
          todo('todo-pkce', '补齐 OAuth2 PKCE 降级单测', '覆盖无 PKCE 场景与过期回调的降级路径', 25, '调研专家', projects[0]),
          todo('todo-virtual', '优化看板长列表虚拟滚动', '超 50 条会话时保持 60fps 平滑滚动', 80),
          todo('todo-release', '梳理插件发布脚本与 CHANGELOG', '', 155, '', projects[1]),
        ]

  const sessionCards = []
  if (scenario !== 'empty') {
    sessionCards.push(
      card({
        cardId: 'chat-root',
        orchestratorChatId: 'chat-root',
        avatar: initials('OR', 'tone-0'),
        title: '实现 OAuth2 登录与会话刷新',
        lane: 'in_progress',
        subStatus: '进行中',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-pm', closed: false }],
        projects: ['acme/webapp'],
        branches: ['feat/auth-flow'],
        activityText: 'Coordinator Bot 正在拆解接口契约；审核助手已交付评审结论',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: 'Coordinator Bot',
            chatId: 'chat-pm',
            avatar: botAvatar('bot-pm', '项', 'tone-1'),
            status: 'working',
            isActiveFocus: true,
            activityText: '拆解认证模块接口契约与单测清单',
            activeWorkerCount: 1,
          }),
          participant({
            botId: 'bot-api',
            botName: '接口工程师',
            chatId: 'chat-api',
            avatar: botAvatar('bot-api', '接', 'tone-5'),
            status: 'working',
            activityText: '实现断点续传状态同步',
            activeWorkerCount: 1,
          }),
          participant({
            botId: 'bot-review',
            botName: '审核助手',
            chatId: 'chat-review',
            avatar: botAvatar('bot-review', '审', 'tone-2'),
            status: 'done',
            isDelivered: true,
            activityText: '已交付：登录弹窗与错误提示评审结论',
          }),
        ],
        activeWorkerCount: 2,
        workers: [
          worker('codex', 'gpt-5-codex', 'working', 8 * MINUTE, true, 'chat-pm'),
          worker('pi', 'deepseek-flash', 'working', 4 * MINUTE, true, 'chat-pm'),
        ],
        waitingSince: NOW - 32 * MINUTE,
        updatedAt: NOW - 2 * MINUTE,
      }),
      card({
        cardId: 'chat-cli',
        orchestratorChatId: 'chat-cli',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-1'),
        title: '重构 CLI 任务状态同步接口以支持断点续传',
        lane: 'in_progress',
        subStatus: '进行中',
        targetBots: [{ botId: 'bot-api', botName: '接口工程师', chatId: 'chat-cli-api', closed: false }],
        projects: ['acme/cli-core'],
        branches: ['feat/resume-sync'],
        activityText: '接口工程师正在实现断点续传状态同步',
        participants: [
          participant({
            botId: 'bot-api',
            botName: '接口工程师',
            chatId: 'chat-cli-api',
            avatar: botAvatar('bot-api', '接', 'tone-5'),
            status: 'working',
            isActiveFocus: true,
            activityText: '实现断点续传状态同步',
            activeWorkerCount: 1,
          }),
          participant({
            botId: 'bot-qa',
            botName: '测试工程师',
            chatId: 'chat-cli-qa',
            avatar: botAvatar('bot-qa', '测', 'tone-6'),
            status: 'done',
            isDelivered: true,
            activityText: '已交付：断点续传回归用例',
          }),
        ],
        activeWorkerCount: 1,
        workers: [worker('pi', 'deepseek-flash', 'working', 12 * MINUTE, true, 'chat-cli-api')],
        waitingSince: NOW - 32 * MINUTE,
        updatedAt: NOW - 5 * MINUTE,
      }),
      card({
        cardId: 'chat-mobile-pwa',
        orchestratorChatId: 'chat-mobile-pwa',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-2'),
        title: '为移动端看板补充 PWA 离线缓存与推送通知开关',
        lane: 'needs_confirm',
        subStatus: '等待你确认',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-mobile-pwa', closed: false }],
        projects: ['acme/webapp'],
        branches: ['feat/mobile-pwa'],
        activityText: '方案已评估完成，等待你拍板接入方式',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: 'Coordinator Bot',
            chatId: 'chat-mobile-pwa',
            avatar: botAvatar('bot-pm', '项', 'tone-1'),
            status: 'needs_you',
            isActiveFocus: true,
            activityText: '等待确认移动端看板接入方式',
          }),
          participant({
            botId: 'bot-api',
            botName: '接口工程师',
            chatId: 'chat-mobile-pwa-api',
            avatar: botAvatar('bot-api', '接', 'tone-5'),
            status: 'working',
            activityText: '梳理移动端心跳与重连策略',
            activeWorkerCount: 1,
          }),
        ],
        activeWorkerCount: 1,
        workers: [worker('codex', 'gpt-5-codex', 'working', 6 * MINUTE, true, 'chat-mobile-pwa')],
        confirmSummary: '移动端看板默认采用哪种接入方式？',
        waitingSince: NOW - 18 * MINUTE,
        updatedAt: NOW - 9 * MINUTE,
      }),
      card({
        cardId: 'chat-oauth',
        orchestratorChatId: 'chat-oauth',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-4'),
        title: '接入第三方 OAuth 回调域名白名单',
        lane: 'blocked',
        subStatus: '阻塞',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-oauth', closed: false }],
        projects: ['acme/webapp'],
        branches: ['fix/oauth-whitelist'],
        activityText: '等待 owner 在生产环境配置回调域名白名单',
        confirmSummary: '等待 owner 配置生产回调 URL',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: 'Coordinator Bot',
            chatId: 'chat-oauth',
            avatar: botAvatar('bot-pm', '项', 'tone-1'),
            status: 'blocked',
            isActiveFocus: true,
            activityText: '等待生产回调域名白名单配置',
            activeWorkerCount: 1,
          }),
        ],
        activeWorkerCount: 1,
        workers: [worker('codex', 'gpt-5-codex', 'blocked', 34 * MINUTE, false, 'chat-oauth')],
        waitingSince: NOW - 28 * MINUTE,
        updatedAt: NOW - 14 * MINUTE,
      }),
      card({
        cardId: 'chat-contrast',
        orchestratorChatId: 'chat-contrast',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-5'),
        title: '修复插件面板暗色主题对比度',
        lane: 'done',
        subStatus: '清理中',
        targetBots: [{ botId: 'bot-ux', botName: 'UX Bot', chatId: 'chat-contrast-ux', closed: false }],
        projects: ['taskflow-ide'],
        branches: ['fix/contrast'],
        activityText: '对比度修复已交付，正在关闭下游会话',
        participants: [
          participant({
            botId: 'bot-ux',
            botName: 'UX Bot',
            chatId: 'chat-contrast-ux',
            avatar: botAvatar('bot-ux', 'UX', 'tone-2'),
            status: 'done',
            isDelivered: true,
            activityText: '验证 WCAG AA 文本对比度',
          }),
        ],
        cleanupState: 'cleaning',
        cleanupMessage: '正在关闭下游会话',
        waitingSince: NOW - 4 * MINUTE,
        updatedAt: NOW - 4 * MINUTE,
      }),
      card({
        cardId: 'chat-shortcuts',
        orchestratorChatId: 'chat-shortcuts',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-6'),
        title: '新增任务流快捷键导航',
        lane: 'done',
        subStatus: '已回收',
        targetBots: [{ botId: 'bot-fe', botName: '前端工程师', chatId: 'chat-shortcuts-fe', closed: true }],
        projects: ['acme/webapp'],
        branches: ['feat/shortcuts'],
        activityText: '快捷键导航已交付并回收',
        participants: [
          participant({
            botId: 'bot-fe',
            botName: '前端工程师',
            chatId: 'chat-shortcuts-fe',
            avatar: botAvatar('bot-fe', '前', 'tone-0'),
            status: 'done',
            isDelivered: true,
            activityText: '实现快捷键导航与回归',
          }),
        ],
        cleanupState: 'reclaimed',
        cleanupMessage: '全部下游会话已回收',
        waitingSince: NOW - 2 * HOUR,
        updatedAt: NOW - 2 * HOUR,
      }),
    )
  }

  // v0.9.0 mobile (#30) R2 board: real bot avatars, per-branch active workers and one 404 avatar.
  // #41 v0.9.2: strict-direct Worker lists, a static waiting Bot and a closed-but-live Bot sample.
  const isV090 = scenario.startsWith('v090-')
  if (isV090) {
    const rootCard = sessionCards.find((entry) => entry.cardId === 'chat-root')
    if (rootCard) {
      rootCard.avatar = botAvatar('bot-orchestrator', '编', 'tone-0')
      rootCard.activeWorkerCount = 4
      const pmWorker1 = workerSummary('ctx-worker-1', '前端卡片组件改造', 'working', 4 * MINUTE, 'Coordinator Bot', {
        kind: 'chat',
        chatId: 'chat-pm',
        botName: 'Coordinator Bot',
      })
      const feWorker2 = workerSummary('ctx-worker-2', '移动端头像与列表适配', 'waiting', 9 * MINUTE, '前端工程师', {
        kind: 'chat',
        chatId: 'chat-fe',
        botName: '前端工程师',
      })
      const apiWorker3 = workerSummary('ctx-worker-3', '断点续传状态同步', 'working', 12 * MINUTE, '接口工程师', {
        kind: 'chat',
        chatId: 'chat-api',
        botName: '接口工程师',
      })
      const closedWorker4 = workerSummary('ctx-worker-4', '已关闭会话保留的活跃 Worker', 'working', 7 * MINUTE, '后端工程师', {
        kind: 'chat',
        chatId: 'chat-closed-live',
        botName: '后端工程师',
      })
      rootCard.participants = [
        participant({
          botId: 'bot-pm',
          botName: 'Coordinator Bot',
          chatId: 'chat-pm',
          avatar: botAvatar('bot-pm', '项', 'tone-1'),
          status: 'working',
          isActiveFocus: true,
          activityText: '拆解认证模块接口契约与单测清单',
          activeWorkerCount: 2,
          subtreeActiveWorkerCount: 2,
          activeWorkers: [pmWorker1, feWorker2],
          directActiveWorkerCount: 1,
          directActiveWorkers: [pmWorker1],
        }),
        participant({
          botId: 'bot-fe',
          botName: '前端工程师',
          chatId: 'chat-fe',
          avatar: botAvatar('bot-fe', '前', 'tone-0'),
          status: 'waiting',
          activityText: '移动端头像与列表适配（直属 Worker 停泊等待中）',
          activeWorkerCount: 1,
          subtreeActiveWorkerCount: 1,
          activeWorkers: [feWorker2],
          directActiveWorkerCount: 1,
          directActiveWorkers: [feWorker2],
        }),
        participant({
          botId: 'bot-api',
          botName: '接口工程师',
          chatId: 'chat-api',
          avatar: botAvatar('bot-api', '接', 'tone-5'),
          status: 'working',
          activityText: '实现断点续传状态同步',
          activeWorkerCount: 1,
          subtreeActiveWorkerCount: 1,
          activeWorkers: [apiWorker3],
          directActiveWorkerCount: 1,
          directActiveWorkers: [apiWorker3],
        }),
        participant({
          botId: 'bot-be',
          botName: '后端工程师',
          chatId: 'chat-closed-live',
          avatar: botAvatar('bot-be', '后', 'tone-7'),
          status: 'working',
          activityText: '会话已关闭但仍有活跃 Worker，保持可见',
          activeWorkerCount: 1,
          subtreeActiveWorkerCount: 1,
          activeWorkers: [closedWorker4],
          directActiveWorkerCount: 1,
          directActiveWorkers: [closedWorker4],
        }),
        participant({
          botId: 'bot-ghost',
          botName: '灰头像 Bot',
          chatId: 'chat-ghost',
          avatar: botAvatar('bot-ghost', '灰', 'tone-4'),
          status: 'blocked',
          activityText: '头像加载失败时降级为 initials 字母头像',
          activeWorkerCount: 0,
          directActiveWorkerCount: 0,
          directActiveWorkers: [],
        }),
      ]
    }
  }

  // v0.16.0 T4 approval scenarios: a waiting Worker on the default root card so the worker view can
  // show either the deny button (approval-yes) or only the「前往 Orca 窗口处理」guidance (approval-no).
  if (scenario === 'approval-yes' || scenario === 'approval-no') {
    const rootCard = sessionCards.find((entry) => entry.cardId === 'chat-root')
    const pm = rootCard && Array.isArray(rootCard.participants)
      ? rootCard.participants.find((entry) => entry.chatId === 'chat-pm')
      : null
    if (rootCard && pm) {
      const approvalWorker = workerSummary(
        'ctx-approval-mobile',
        '运行本地命令并修改文件',
        'waiting',
        2 * MINUTE,
        'Coordinator Bot',
        { kind: 'chat', chatId: 'chat-pm', botName: 'Coordinator Bot' },
      )
      pm.status = 'waiting'
      pm.activeWorkers = [approvalWorker]
      pm.directActiveWorkers = [approvalWorker]
      pm.activeWorkerCount = 1
      pm.directActiveWorkerCount = 1
      rootCard.activeWorkerCount = 1
    }
  }

  // v0.9.0 mobile (#30) long-board variant: extra in_progress cards so the board scrolls at 390×844,
  // used to verify that expanding a Worker keeps #board-scroll.scrollTop (review P1-2).
  if (scenario === 'v090-m1-long') {
    for (let i = 1; i <= 6; i += 1) {
      sessionCards.push(
        card({
          cardId: `chat-long-${i}`,
          orchestratorChatId: `chat-long-${i}`,
          orchestratorBotId: 'bot-orchestrator',
          avatar: initials('OR', 'tone-2'),
          title: `长列表滚动校验任务 ${i}`,
          lane: 'in_progress',
          subStatus: '进行中',
          activityText: '用于验证展开 Worker 时看板滚动位置保持',
          projects: ['acme/webapp'],
          participants: [
            participant({
              botId: 'bot-pm',
              botName: 'Coordinator Bot',
              chatId: `chat-long-${i}-pm`,
              avatar: botAvatar('bot-pm', '项', 'tone-1'),
              status: 'working',
              activeWorkerCount: 1,
              activeWorkers: [
                workerSummary(`ctx-long-${i}`, `长列表 Worker ${i}`, 'working', i * MINUTE, 'Coordinator Bot', {
                  kind: 'chat',
                  chatId: `chat-long-${i}-pm`,
                  botName: 'Coordinator Bot',
                }),
              ],
            }),
          ],
          activeWorkerCount: 1,
          waitingSince: NOW - 20 * MINUTE,
          updatedAt: NOW - i * MINUTE,
        }),
      )
    }
  }

  /* ---- #44 multilevel delegation: Root → L1 → L2 → L3 (depth 1/2/3; depth 4 clamps to 3) ------ */
  if (scenario === 'multilevel-delegation') {
    sessionCards.push(
      card({
        cardId: 'chat-multilevel',
        orchestratorChatId: 'chat-multilevel',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-3'),
        title: '多级下游 Bot 委派边缩进校验',
        lane: 'in_progress',
        subStatus: '进行中',
        targetBots: [
          { botId: 'bot-l1', botName: '一级协调', chatId: 'chat-ml-l1', closed: false },
          { botId: 'bot-l2', botName: '二级实施', chatId: 'chat-ml-l2', closed: false },
          { botId: 'bot-l3', botName: '三级验收', chatId: 'chat-ml-l3', closed: false },
          { botId: 'bot-l4', botName: '四级观察', chatId: 'chat-ml-l4', closed: false },
        ],
        projects: ['acme/webapp'],
        activityText: '四层委派：一级协调派发二级实施，再派三级验收；四级按三级封顶渲染',
        participants: [
          participant({ botId: 'bot-l1', botName: '一级协调', chatId: 'chat-ml-l1', avatar: botAvatar('bot-l1', '一', 'tone-1'), status: 'working', isActiveFocus: true, depth: 1, activityText: '拆解任务并派发二级实施', activeWorkerCount: 1, activeWorkers: [workerSummary('ctx-ml-l1', '整理多级委派契约', 'working', 5 * MINUTE, '一级协调', { kind: 'chat', chatId: 'chat-ml-l1', botName: '一级协调' })] }),
          participant({ botId: 'bot-l2', botName: '二级实施', chatId: 'chat-ml-l2', avatar: botAvatar('bot-l2', '二', 'tone-2'), status: 'working', depth: 2, activityText: '实现缩进与引导线', activeWorkerCount: 1, activeWorkers: [workerSummary('ctx-ml-l2', '手机端分支缩进渲染', 'working', 4 * MINUTE, '二级实施', { kind: 'chat', chatId: 'chat-ml-l2', botName: '二级实施' })] }),
          participant({ botId: 'bot-l3', botName: '三级验收', chatId: 'chat-ml-l3', avatar: botAvatar('bot-l3', '三', 'tone-5'), status: 'waiting', depth: 3, activityText: '等待回归验收', activeWorkerCount: 0, activeWorkers: [] }),
          participant({ botId: 'bot-l4', botName: '四级观察', chatId: 'chat-ml-l4', avatar: botAvatar('bot-l4', '四', 'tone-4'), status: 'waiting', depth: 4, activityText: '深度 4 按三级封顶渲染', activeWorkerCount: 0, activeWorkers: [] }),
        ],
        activeWorkerCount: 2,
        waitingSince: NOW - 9 * MINUTE,
        updatedAt: NOW - 1 * MINUTE,
      }),
    )
  }

  // v0.9.0 mobile (#30) blocked-lane variant: an "异常阻塞" card that still carries a needs_you
  // decision item (decideLane priority blocked > needs_confirm). Verifies the sticky 确认提交 bar
  // keys off decision forms rather than the card lane (review P1-A).
  if (scenario === 'v090-blocked-decision') {
    const blockedDecisionCard = sessionCards.find((entry) => entry.orchestratorChatId === 'chat-mobile-pwa')
    if (blockedDecisionCard) {
      blockedDecisionCard.lane = 'blocked'
      blockedDecisionCard.subStatus = '异常阻塞 · 待你拍板'
    }
  }

  // v0.11.0 极简三态 / 归档干净 / 阻塞态场景夹具。
  if (scenario === 'cleanup-closing-out') {
    sessionCards.push(
      card({
        cardId: 'chat-closing-out',
        orchestratorChatId: 'chat-closing-out',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-2'),
        title: '收尾阶段一：正在清理文件与分支',
        lane: 'done',
        subStatus: '收尾提交中',
        targetBots: [{ botId: 'bot-closeout', botName: '收尾专家', chatId: 'chat-closing-out-closeout', closed: false }],
        projects: ['acme/webapp'],
        branches: ['feat/cleanup-stage-one'],
        activityText: '已自动委派收尾，正在清理文件与分支',
        participants: [],
        cleanupState: 'closing_out',
        cleanupMessage: '已自动委派收尾，正在清理文件与分支',
        waitingSince: NOW - 2 * MINUTE,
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
        avatar: initials('OR', 'tone-2'),
        title: '收尾阶段二：正在关闭对话',
        lane: 'done',
        subStatus: '清理中',
        targetBots: [
          { botId: 'bot-pm', botName: '项目经理', chatId: 'chat-partial-pm', closed: true },
          { botId: 'bot-fe', botName: '前端工程师', chatId: 'chat-partial-fe', closed: false },
          { botId: 'bot-qa', botName: '测试工程师', chatId: 'chat-partial-qa', closed: false },
        ],
        projects: ['acme/webapp'],
        branches: ['feat/cleanup-progress'],
        activityText: '1 个下游会话已关闭，剩余 2 个等待关闭',
        participants: [
          participant({
            botId: 'bot-fe',
            botName: '前端工程师',
            chatId: 'chat-partial-fe',
            avatar: botAvatar('bot-fe', '前', 'tone-0'),
            status: 'done',
            isDelivered: true,
            activityText: '等待关闭下游会话',
          }),
        ],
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
        waitingSince: NOW - 2 * MINUTE,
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
        avatar: initials('OR', 'tone-4'),
        title: '收尾安全阻断：中文原因与重试',
        lane: 'blocked',
        subStatus: '清理异常',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-blocked-pm', closed: false }],
        projects: ['acme/webapp'],
        branches: ['fix/blocked-cleanup'],
        activityText: '收尾被安全红线阻断，等待处理后重试',
        participants: [],
        cleanupState: 'blocked',
        cleanupMessage: '仍有 2 项待你拍板的事项',
        waitingSince: NOW - 3 * MINUTE,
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
        avatar: initials('OR', 'tone-5'),
        title: '归档干净示例',
        lane: 'done',
        subStatus: '已归档',
        targetBots: [{ botId: 'bot-api', botName: '接口工程师', chatId: 'chat-archived-clean-api', closed: true }],
        projects: ['acme/cli-core'],
        branches: ['feat/archived-clean'],
        activityText: '任务已交付并干净归档',
        participants: [],
        cleanupState: 'reclaimed',
        cleanupMessage: '已收尾',
        archived: true,
        waitingSince: NOW - 5 * MINUTE,
        updatedAt: NOW - 5 * MINUTE,
      }),
    )
  }

  // v0.11.1 (issue #48): 已完工停泊 Worker 不再污染看板计数。仅展示夹具，真实数据由后端过滤。
  if (scenario === 'parked-done') {
    sessionCards.unshift(
      card({
        cardId: 'chat-parked-mixed',
        orchestratorChatId: 'chat-parked-mixed',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-1'),
        title: '1 个真在跑 + 2 个已完工停泊 → Bot 只显示 1 个 Worker',
        lane: 'in_progress',
        subStatus: '进行中',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-parked-pm', closed: false }],
        projects: ['acme/webapp'],
        branches: ['feat/parked-done'],
        activeWorkerCount: 1,
        activityText: '协调 Bot 有 1 个 Worker 真在跑；另外 2 个已完工停泊的 Worker 不再计入',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: 'Coordinator Bot',
            chatId: 'chat-parked-pm',
            avatar: botAvatar('bot-pm', '协', 'tone-1'),
            status: 'working',
            activityText: '只显示 1 个真在跑的 Worker',
            activeWorkerCount: 1,
            directActiveWorkerCount: 1,
          }),
        ],
        embeddedNodes: [
          {
            nodeId: 'session:chat-parked-pm',
            kind: 'bot',
            parentNodeId: 'session:chat-parked-mixed',
            avatar: botAvatar('bot-pm', '协', 'tone-1'),
            botName: 'Coordinator Bot',
            title: '只显示 1 个真在跑的 Worker',
            status: 'working',
            activeWorkerCount: 1,
            directActiveWorkerCount: 1,
            focusTarget: { kind: 'chat', chatId: 'chat-parked-pm' },
          },
          {
            nodeId: 'worker:ctx-running',
            kind: 'worker',
            parentNodeId: 'session:chat-parked-pm',
            avatar: { kind: 'agent', agent: 'codex' },
            botName: 'codex',
            title: '真在跑的 Worker',
            status: 'working',
            startedAt: NOW - 3 * MINUTE,
            focusTarget: { kind: 'worker', terminalId: 'term-codex' },
          },
        ],
        updatedAt: NOW - 2 * MINUTE,
      }),
    )
    sessionCards.push(
      card({
        cardId: 'chat-parked-all',
        orchestratorChatId: 'chat-parked-all',
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-5'),
        title: '全部已完工停泊 → 显示 0 个 Worker 且不推进中',
        lane: 'needs_confirm',
        subStatus: '本轮已交付',
        targetBots: [{ botId: 'bot-pm', botName: 'Coordinator Bot', chatId: 'chat-parked-pm2', closed: false }],
        projects: ['acme/webapp'],
        branches: ['feat/parked-done'],
        activeWorkerCount: 0,
        activityText: '两个 Worker 均已完工停泊：看板计 0 个 Worker，不显示为推进中',
        participants: [
          participant({
            botId: 'bot-pm',
            botName: 'Coordinator Bot',
            chatId: 'chat-parked-pm2',
            avatar: botAvatar('bot-pm', '协', 'tone-1'),
            status: 'done',
            isDelivered: true,
            activityText: '全部 Worker 已完工停泊',
            activeWorkerCount: 0,
            directActiveWorkerCount: 0,
          }),
        ],
        embeddedNodes: [
          {
            nodeId: 'session:chat-parked-pm2',
            kind: 'bot',
            parentNodeId: 'session:chat-parked-all',
            avatar: botAvatar('bot-pm', '协', 'tone-1'),
            botName: 'Coordinator Bot',
            title: '无推进中的 Worker',
            status: 'done',
            isDelivered: true,
            activeWorkerCount: 0,
            directActiveWorkerCount: 0,
            focusTarget: { kind: 'chat', chatId: 'chat-parked-pm2' },
          },
        ],
        updatedAt: NOW - 3 * MINUTE,
      }),
    )
  }

  /* ---- chat messages ------------------------------------------------------- */
  const chatMessages = new Map()
  const chatClosed = new Set()
  function seedChat(chatId, entries) {
    chatMessages.set(chatId, entries.map((entry) => ({ ...entry })))
  }
  seedChat('chat-mobile-pwa', [
    { kind: 'message', role: 'user', text: '请先评估移动端看板的鉴权方案，给出推荐选项。' },
    {
      kind: 'tools',
      count: 3,
      tools: [
        { name: 'repo.search', state: 'done' },
        { name: 'docs.read', state: 'done' },
        { name: 'test.run', state: 'done' },
      ],
    },
    { kind: 'message', role: 'assistant', text: '已完成网关配置与会话接口调研，建议优先采用一次性配对码方案，请在上方确认。' },
    { kind: 'message', role: 'user', text: '[image]' },
    { kind: 'message', role: 'assistant', text: '已收到截图，方案保持不变，请在上方拍板。' },
  ])
  seedChat('chat-root', [
    { kind: 'message', role: 'user', text: '请拆解认证模块接口契约并安排下游实现。' },
    {
      kind: 'tools',
      count: 4,
      tools: [
        { name: 'repo.tree', state: 'done' },
        { name: 'bot.dispatch', state: 'done' },
        { name: 'test.run', state: 'done' },
        { name: 'git.diff', state: 'done' },
      ],
    },
    { kind: 'message', role: 'assistant', text: '已把接口契约交给 Coordinator Bot，接口工程师正在推进断点续传实现。' },
    {
      kind: 'message',
      role: 'assistant',
      text: [
        '## 断点续传实现方案',
        '',
        '已完成接口契约拆解，下游实现按下面三步推进：',
        '',
        '1. 客户端用 `If-Match` 携带版本号，冲突时返回 409',
        '2. 服务端按分片写入，断点信息落在 `upload_sessions` 表',
        '3. 失败重试走指数退避，最多 5 次',
        '',
        '> 注意：分片大小对齐 4 MiB，避免网关侧超时。',
        '',
        '| 场景 | 状态码 | 处理 |',
        '| :--- | ---: | :--- |',
        '| 版本冲突 | 409 | 重新拉取最新版本 |',
        '| 分片缺失 | 416 | 从最后一个完整分片续传 |',
        '',
        '```ts',
        'async function resume(id: string) {',
        '  const session = await store.get(id)',
        '  return store.put(id, session.chunk + 1)',
        '}',
        '```',
        '',
        '参考 [断点续传规范](https://example.com/specs/resume) 与裸链接 https://example.com/docs/retry。',
        '',
        '用户输入的 <script>alert(1)</script> 会作为纯文本展示，不会被当作脚本执行。',
      ].join('\n'),
    },
    { kind: 'question', text: '是否需要在首轮完成后自动跑一次回归测试？', pending: false },
  ])
  seedChat('chat-pm', [
    { kind: 'message', role: 'user', text: '拆解认证模块接口契约，并安排下游实现。' },
    { kind: 'tools', count: 2, tools: [{ name: 'repo.search', state: 'done' }, { name: 'bot.dispatch', state: 'done' }] },
    {
      kind: 'message',
      role: 'assistant',
      text: [
        '## 接口契约拆解完成',
        '',
        '已划分三个下游分支：',
        '',
        '- 前端卡片组件改造（进行中）',
        '- 移动端头像与列表适配（等待中）',
        '- 断点续传状态同步（进行中）',
        '',
        '| 分支 | 状态 | 负责 Bot |',
        '| :--- | :--- | :--- |',
        '| 前端卡片 | 进行中 | 前端工程师 |',
        '| 断点续传 | 进行中 | 接口工程师 |',
        '',
        '```ts',
        'const workers = branches.map((b) => b.activeWorkers.length)',
        '```',
      ].join('\n'),
    },
  ])
  seedChat('chat-api', [
    { kind: 'message', role: 'user', text: '继续把断点续传状态同步做完。' },
    { kind: 'message', role: 'assistant', text: '正在实现 `If-Match` 版本号校验与分片续传，已完成一半。' },
  ])
  seedChat('chat-ghost', [
    { kind: 'message', role: 'user', text: '验证头像加载失败时的降级表现。' },
    { kind: 'message', role: 'assistant', text: '这是头像 404 的 Bot，卡片应降级为 initials 字母头像且不闪烁。' },
  ])
  seedChat('chat-cli', [
    { kind: 'message', role: 'user', text: '请重构 CLI 状态同步接口，支持断点续传。' },
    { kind: 'tools', count: 2, tools: [{ name: 'repo.read', state: 'done' }, { name: 'test.run', state: 'running' }] },
    { kind: 'message', role: 'assistant', text: '已梳理同步协议，正在补齐断点续传的重试与幂等键。' },
  ])
  seedChat('chat-oauth', [
    { kind: 'message', role: 'user', text: '接入第三方 OAuth 回调域名白名单。' },
    { kind: 'message', role: 'assistant', text: '需要 owner 先在电脑端配置生产环境回调 URL 白名单，当前任务阻塞。' },
  ])
  seedChat('chat-contrast', [
    { kind: 'message', role: 'user', text: '修复插件面板暗色主题对比度问题。' },
    { kind: 'message', role: 'assistant', text: '已修复并验证 WCAG AA 对比度，正在关闭下游会话。' },
  ])
  seedChat('chat-shortcuts', [
    { kind: 'message', role: 'user', text: '新增任务流快捷键导航。' },
    { kind: 'message', role: 'assistant', text: '快捷键导航已交付，全部下游会话已回收。' },
  ])
  seedChat('chat-looking', [
    { kind: 'message', role: 'user', text: '完成收尾并关闭下游会话。' },
    { kind: 'message', role: 'assistant', text: '下游会话标签页正被查看，切离后会自动完成关闭。' },
  ])
  if (scenario === 'chat-closed') chatClosed.add('chat-root')
  if (scenario === 'v090-needs-you-closed') chatClosed.add('chat-mobile-pwa')

  let requestSeq = 0
  const lastSendRequests = new Map()
  const pendingSends = new Map()

  /* ---- decisions ----------------------------------------------------------- */
  const decisionItems = new Map()
  const storedDecisionItems = new Map()
  const decisionPending = new Map()
  const decisionRequestCache = new Map()
  let decisionConflictPending = false
  let decisionConflictRefreshed = false
  let lastDecisionPost = null
  if (scenario !== 'empty') {
    const accessQuestion = {
      question: '移动端看板默认采用哪种接入方式？',
      options: [
        { label: '局域网直连 + 一次性配对码', detail: '零配置启动，扫码或输码即连', recommended: true },
        { label: '反向代理 Token 鉴权', detail: '适合挂在自有域名 HTTPS 后长期访问' },
        { label: '仅本机只读预览模式', detail: '不开放拍板与新建操作' },
      ],
      multi: false,
    }
    const capabilitiesQuestion = {
      question: '首期需要同时启用哪些能力？',
      options: [
        { label: '离线壳缓存', detail: '静态壳资源缓存，/api 仍走网络', recommended: true },
        { label: '明暗主题手动切换', detail: '支持 system / light / dark', recommended: true },
        { label: '拍板补充文字', detail: '允许在选项之外附一句说明' },
      ],
      multi: true,
    }
    const switchQuestion = {
      question: '首期是否保留手动刷新开关？',
      options: [
        { label: '保留手动刷新开关', detail: '便于弱网时强制重新拉取快照' },
        { label: '仅自动轮询', detail: '界面更简洁，不提供手动刷新' },
      ],
      multi: false,
    }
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
        { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId: 'chat-mobile-pwa' },
      ],
      downstreamChatId: 'chat-pm',
      downstreamBotName: 'Coordinator Bot',
      question: {
        text: '移动端看板默认采用哪种接入方式？',
        gist: '需要确认首期 PWA 在内网与公网访问时的默认接入策略，决定前端鉴权与心跳实现。',
        decisions: [accessQuestion],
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
        decisions: [capabilitiesQuestion, switchQuestion],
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
      context: '离线壳缓存可提升弱网打开速度，同时不改变 /api 的网络请求行为；需确认首期是否启用，并作为未匹配到拍板项的独立待确认卡片展示。',
      status: 'open',
    }
    const multiFullItem = {
      number: 1002,
      title: '移动端离线同步与通知策略确认（3 题全覆盖）',
      status: 'needs_you',
      version: 1,
      decisionId: undefined,
      decisionIds: ['dec-1002-a', 'dec-1002-b', 'dec-1002-c'],
      sourceChain: [
        { role: 'originator', kind: 'bot', botName: 'Coordinator Bot', botId: 'bot-pm', chatId: 'chat-pm' },
        { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId: 'chat-mobile-pwa' },
      ],
      question: {
        text: '移动端离线同步与通知策略确认',
        gist: '',
        decisions: [
          {
            question: '首次同步冲突时采用哪种重试策略？',
            options: [
              { label: '客户端指数退避重试', detail: '最多 5 次，每次带 If-Match 版本号', recommended: true },
              { label: '直接提示用户手动刷新', detail: '不自动重试，避免覆盖远端修改' },
              { label: '服务端合并后覆盖本地', detail: '以服务端版本为准' },
            ],
            multi: false,
            decisionId: 'dec-1002-a',
            context: '子题 A 背景：断点续传接口已按 If-Match 校验，冲突返回 409，需要确定客户端遇到 409 时的默认重试策略。',
          },
          {
            question: '离线壳缓存应采用哪种失效策略？',
            options: [
              { label: '按版本号原子切换', detail: '新壳安装完成后下一次启动生效', recommended: true },
              { label: '每次启动重新校验', detail: '弱网友好但增加首屏等待' },
            ],
            multi: false,
            decisionId: 'dec-1002-b',
            context: '子题 B 背景：离线壳与 /api 请求解耦，旧缓存不能串到新版本，需要确认壳资源更新时的生效时机。',
          },
          {
            question: '首期需要启用哪些通知能力？（可多选）',
            options: [
              { label: '拍板结果通知', detail: '手机端提交后回到桌面仍可看到状态', recommended: true },
              { label: 'Worker 阻塞告警', detail: '等待权限或失败时推送' },
              { label: '每日摘要', detail: '汇总当天待确认项' },
            ],
            multi: true,
            decisionId: 'dec-1002-c',
            context: '子题 C 背景：推送能力会影响权限申请与后台保活成本，首期只确认最小必要集合，其余能力后续迭代。',
          },
        ],
        imageCount: 0,
      },
    }
    const multiMixedItem = {
      number: 1003,
      title: '移动端缓存与主题合并确认（2 题合并）',
      status: 'needs_you',
      version: 2,
      decisionId: undefined,
      decisionIds: ['dec-1003-a', 'dec-1003-b'],
      coreSummary: '旧后端错挂的子题摘要（不应整卡展示）',
      sourceChain: [
        { role: 'originator', kind: 'bot', botName: 'Coordinator Bot', botId: 'bot-pm', chatId: 'chat-pm' },
        { role: 'relay', kind: 'bot', botName: '编排助手', botId: 'bot-orchestrator', chatId: 'chat-mobile-pwa' },
      ],
      downstreamChatId: 'chat-pm',
      downstreamBotName: 'Coordinator Bot',
      question: {
        text: '移动端缓存与主题设置确认',
        gist: '',
        decisions: [
          {
            question: '暗色主题是否跟随系统？',
            options: [
              { label: '跟随系统主题', detail: 'system / light / dark 自动切换', recommended: true },
              { label: '固定使用浅色主题', detail: '避免暗色下个别元素对比度下降' },
            ],
            multi: false,
            decisionId: 'dec-1003-a',
            context: '合并子题 A 背景：主题偏好会影响壳页面与内嵌页面的首屏绘制，需要确认默认跟随系统还是固定浅色。',
          },
          {
            question: '静态壳缓存何时失效？',
            options: [
              { label: '版本号变化时原子切换', detail: '新壳安装完成后下一次启动生效', recommended: true },
              { label: '服务端下发失效指令时清理', detail: '由接口主动触发清理' },
            ],
            multi: false,
            decisionId: 'dec-1003-b',
            context: '合并子题 B 背景：壳资源与 /api 网络请求分离，需要确定静态缓存更新的触发时机。',
          },
        ],
        imageCount: 0,
      },
    }
    const mixedIndependentStored = {
      decisionId: 'dec-1003-d3',
      ask: '是否启用独立待确认的通知开关？',
      options: [
        { label: '启用', detail: '拍板完成时推送一次', recommended: true },
        { label: '暂不启用' },
      ],
      multi: false,
      context: '独立 D3 背景：这条待确认未匹配到任何拍板 Item，应作为独立 storedDecision 卡片单独提交。',
      status: 'open',
      downstreamChatId: 'chat-mobile-pwa',
      downstreamBotName: 'Coordinator Bot',
    }
    const mixedScenarios = [
      'v090-needs-you',
      'v090-needs-you-closed',
      'decision-batch-conflict',
      'decision-invalid-conflict',
      'decision-neighbor-change',
      'decision-source-stale',
      'decision-r1-stale-conflict',
    ]
    if (scenario === 'decision-multi-full') {
      decisionItems.set('chat-mobile-pwa', [multiFullItem])
      storedDecisionItems.set('chat-mobile-pwa', [])
      const multiCard = sessionCards.find((candidate) => candidate.orchestratorChatId === 'chat-mobile-pwa')
      if (multiCard) {
        multiCard.confirmSummary = '移动端离线同步与通知策略确认（3 题全覆盖）'
        multiCard.activityText = '3 道子题均已评估完成，等待你逐题确认'
      }
    } else if (scenario === 'decision-multi-mixed') {
      decisionItems.set('chat-mobile-pwa', [multiMixedItem])
      storedDecisionItems.set('chat-mobile-pwa', [mixedIndependentStored])
      const multiCard = sessionCards.find((candidate) => candidate.orchestratorChatId === 'chat-mobile-pwa')
      if (multiCard) {
        multiCard.confirmSummary = '移动端缓存与主题合并确认（2 题合并）+ 独立确认'
        multiCard.activityText = '合并卡片与独立 storedDecision 混合等待拍板'
      }
    } else if (mixedScenarios.includes(scenario)) {
      decisionItems.set('chat-mobile-pwa', [baseItem, item143])
      storedDecisionItems.set('chat-mobile-pwa', [storedDecision])
    } else if (scenario === 'decision-multi' || scenario === 'v090-blocked-decision') {
      decisionItems.set('chat-mobile-pwa', [baseItem, item143])
    } else if (scenario === 'decision-stored-only') {
      decisionItems.set('chat-mobile-pwa', [])
      storedDecisionItems.set('chat-mobile-pwa', [storedDecision])
      const storedCard = sessionCards.find((candidate) => candidate.orchestratorChatId === 'chat-mobile-pwa')
      if (storedCard) {
        storedCard.confirmSummary = '是否启用离线壳缓存策略？'
        storedCard.activityText = '方案已评估完成，等待你确认离线壳缓存策略'
      }
    } else if (scenario === 'decision-hyphen-status') {
      decisionItems.set('chat-mobile-pwa', [{ ...baseItem, status: 'needs-you' }])
    } else {
      decisionItems.set('chat-mobile-pwa', [baseItem])
    }
  }

  /* ---- watchdog ------------------------------------------------------------ */
  const watchdogAlerts =
    scenario === 'empty'
      ? []
      : [
          {
            id: 'worker_stalled_or_orphan:ctx-claude-204',
            kind: 'worker_stalled_or_orphan',
            subKind: 'unverifiable_worker',
            severity: 'critical',
            title: 'Worker 存活未知：ctx-claude-204',
            detail:
              'dispatch ctx-claude-204 的存活状态无法核实（liveness=unverifiable，terminalState=release_unknown），属红线：插件不会盲杀或自动重派。',
            humanHint:
              '通常是 Orca 重启或进程脱管导致无法核实存活；可一键交给编排 Bot 排查（不会删除代码）。',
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
            humanHint:
              '上游任务已经结束，这个下游会话还在占位；可一键交给编排 Bot 确认没有未交付内容后安全关闭。',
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
            id: 'worker_stalled_or_orphan:ctx-codex-180',
            kind: 'worker_stalled_or_orphan',
            subKind: 'reclaimable_worker',
            severity: 'warning',
            title: '可安全释放的残留 Worker：ctx-codex-180',
            detail:
              'dispatch ctx-codex-180 已终结（state=succeeded）且终端标记为 reclaimable，可直接 worker-release，不涉及代码或分支。',
            remediationMode: 'auto_release_worker',
            targetChatId: 'chat-ux',
            dispatchId: 'ctx-codex-180',
            detectedAt: NOW - 9 * MINUTE,
            attempts: 0,
            maxAttempts: 2,
            status: 'open',
          },
          {
            id: 'orphan_worktree:/workspace/acme-cli',
            kind: 'orphan_worktree',
            subKind: 'orphan_worktree',
            severity: 'info',
            title: '闲置 Worktree：fix/webhook-retry',
            detail:
              '/workspace/acme-cli（fix/webhook-retry）无活跃 Worker、无未关闭会话关联，当前存在未提交改动 1 个文件、未推送提交 2 个。只报告：插件绝不自动删除任何 worktree 或分支。',
            humanHint:
              '无活跃任务关联的独立工作树，属于低噪提示：只展示在巡检抽屉，不会自动委派或清理，可按需交给编排 Bot 核查是否已合入。',
            remediationMode: 'drawer_only',
            worktreePath: '/workspace/acme-cli',
            stateSignature: 'worktree:/workspace/acme-cli:1:2',
            detectedAt: NOW - 3 * MINUTE,
            attempts: 0,
            maxAttempts: 2,
            status: 'open',
          },
        ]
  if (scenario === 'watchdog') {
    watchdogAlerts.push({
      id: 'quota_resume_overdue:ctx-codex-301',
      kind: 'quota_resume_overdue',
      subKind: 'quota_resume_overdue',
      severity: 'critical',
      title: '额度恢复未续跑：ctx-codex-301',
      detail: '额度限流已恢复，dispatch ctx-codex-301 已终止，之后没有新的派发或回信。',
      humanHint: '未能定位归属执行子会话，可在抽屉手动点击交由编排 Bot 新建对话转派。',
      remediationMode: 'auto_orchestrator_resume',
      routingFallbackReason: '未能定位归属执行子会话',
      stateSignature: 'quota_resume_overdue|ctx-codex-301|critical|failed||',
      detectedAt: NOW - 7 * MINUTE,
      attempts: 0,
      maxAttempts: 2,
      status: 'open',
    })
  }
  const permanentlyIgnoredIds = new Set()
  let watchdogLastScanAt = NOW - 2 * MINUTE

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
      counts: { total: critical + warning, critical, warning, info },
      permanentlyIgnoredCount: watchdogAlerts.filter((alert) => permanentlyIgnoredIds.has(alert.id)).length,
    }
  }

  /* ---- snapshot ------------------------------------------------------------ */
  function buildSnapshot() {
    const cards = todos.map(todoCard).concat(
      sessionCards.map((entry) => {
        const copy = { ...entry }
        if (scenario === 'last-turn' && copy.lane === 'in_progress') {
          // Real graph-builder projection for a settled successful lastTurn: delivered downstream
          // waits for closeout (needs_confirm / 已交付·待收尾); no raw lastTurn field is attached.
          // Derived active worker fields/nodes are cleared so no live-work projection remains.
          copy.lane = 'needs_confirm'
          copy.subStatus = '已交付·待收尾'
          copy.activeWorkerCount = 0
          copy.workers = []
          copy.participants = (copy.participants || []).map((participant) => ({
            ...participant,
            status: 'done',
            isDelivered: true,
            activeWorkerCount: 0,
            subtreeActiveWorkerCount: 0,
            activeWorkers: [],
            directActiveWorkerCount: 0,
            directActiveWorkers: [],
          }))
          copy.embeddedNodes = (copy.embeddedNodes || []).map((node) => ({
            ...node,
            status: 'done',
            ...(Object.prototype.hasOwnProperty.call(node, 'activeWorkerCount')
              ? { activeWorkerCount: 0 }
              : {}),
          }))
        }
        if (scenario === 'worktree' && copy.branch && Array.isArray(copy.branches)) {
          copy.branches = [...copy.branches, 'feat/preview-worktree']
        }
        return copy
      }),
    )
    const needsConfirm = cards.filter((entry) => entry.lane === 'needs_confirm').length
    const blocked = cards.filter((entry) => entry.lane === 'blocked').length
    return {
      generatedAt: Date.now(),
      focus: {
        mode: 'selected',
        chatId: 'chat-root',
        botId: 'bot-orchestrator',
        botName: '编排 Bot',
        botChatOptions: [],
        note: '已锁定所选会话',
        highlightedNodeId: null,
      },
      tree: {
        root: {
          chatId: 'chat-root',
          botId: 'bot-orchestrator',
          botName: '编排 Bot',
          chatTitle: '实现 OAuth2 登录与会话刷新',
          closed: false,
          home: true,
          depth: 0,
          items: [],
          workers: [],
          worktrees:
            scenario === 'worktree'
              ? [
                  {
                    path: '/workspace/acme-webapp',
                    chatId: 'chat-pm',
                    repo: 'acme-webapp',
                    branch: 'feat/preview-worktree',
                    pr: null,
                    isMainWorktree: false,
                    isDirty: true,
                    changedFiles: [{ code: 'M', path: 'src/mobile/app.js' }],
                    aheadCount: 1,
                    hasUpstream: true,
                    isRepo: true,
                  },
                ]
              : [],
          driftAlerts: [],
          children: [],
        },
        nodes: [],
        flowNodes: [],
        driftAlerts: [],
        generatedAt: Date.now(),
      },
      cards,
      sessions: cards
        .filter((entry) => !entry.todo && entry.lane !== 'done')
        .map((entry) => ({
          chatId: entry.orchestratorChatId,
          botId: entry.orchestratorBotId,
          botName: '编排 Bot',
          title: entry.title,
          lane: entry.lane,
          closed: false,
        })),
      bots,
      todos,
      projects,
      orchestratorConfigured: Boolean(settings.orchestratorBot),
      cliError: null,
      settings: { ...settings },
      statusBar: { needsConfirm, blocked },
      watchdog: watchdogView(),
      workerRouteHealth: scenario === 'empty'
        ? { ruleCount: 4, status: 'warning', warningCount: 1 }
        : { ruleCount: 4, status: 'ok', warningCount: 0 },
      warnings: [],
      mobileWeb: {
        enabled: true,
        listening: true,
        port: 41744,
        configuredPort: 41744,
        addresses: [{ url: 'http://192.168.1.20:41744', kind: 'lan', label: '局域网' }],
      },
    }
  }

  /* ---- cleanup fixtures ---------------------------------------------------- */
  function findSessionCard(cardId) {
    return sessionCards.find((entry) => entry.cardId === cardId) || null
  }
  function dirtyInspection(cardId) {
    return {
      cardId,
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
          botName: '审核助手',
          title: '审核助手 · 评审结论',
          depth: 2,
          closed: false,
          openItemCount: 1,
          primaryItem: { number: 108, status: 'planned' },
        },
      ],
      activeWorkers: [],
      settledWorkers: [],
      worktrees: [
        {
          path: '/workspace/acme-webapp',
          chatId: 'chat-pm',
          repo: 'acme-webapp',
          branch: 'feat/mobile-pwa',
          pr: '#42',
          isMainWorktree: false,
          isDirty: true,
          changedFiles: [
            { code: 'M', path: 'src/pwa/sw.js' },
            { code: 'M', path: 'src/pwa/manifest.webmanifest' },
            { code: 'A', path: 'src/pwa/mobile.css' },
            { code: '??', path: 'src/pwa/__tests__/mobile.spec.ts' },
          ],
          aheadCount: 1,
          hasUpstream: true,
          isRepo: true,
        },
      ],
      cleanChildWorktrees: [],
      reasons: ['仍有未提交改动', '仍有未推送提交'],
    }
  }
  function safetyInspection(cardId) {
    const base = dirtyInspection(cardId)
    return {
      ...base,
      activeWorkers: [worker('codex', 'gpt-5-codex', 'working', 8 * MINUTE, true, 'chat-pm')],
      reasons: ['仍有 2 项待你拍板的事项', '仍有 1 个活跃 Worker'],
    }
  }
  function cleanInspection(cardId) {
    return {
      cardId,
      isClean: true,
      downstreamSessions: [],
      activeWorkers: [],
      settledWorkers: [],
      worktrees: [],
      cleanChildWorktrees: [],
      reasons: [],
    }
  }
  function inspectionFor(cardId) {
    const entry = findSessionCard(cardId)
    if (!entry) return null
    if (scenario === 'cleanup-clean' || scenario === 'archived-clean') return cleanInspection(cardId)
    if (scenario === 'cleanup-dirty' || scenario === 'cleanup-residual') return dirtyInspection(cardId)
    if (scenario === 'cleanup-safety') return safetyInspection(cardId)
    if (entry.lane === 'done' || entry.cleanupState === 'reclaimed') return cleanInspection(cardId)
    return dirtyInspection(cardId)
  }

  /* ---- request handlers ---------------------------------------------------- */

  function chatMeta(chatId) {
    for (const candidate of sessionCards) {
      if (candidate.orchestratorChatId === chatId) {
        return {
          card: candidate,
          chatTitle: candidate.title,
          botName: candidate.participants && candidate.participants[0] ? candidate.participants[0].botName : '编排 Bot',
          state: candidate.lane,
        }
      }
      const participant = (candidate.participants || []).find((row) => row.chatId === chatId)
      if (participant) {
        return {
          card: candidate,
          chatTitle: `${participant.botName || '下游 Bot'} · ${participant.activityText || candidate.title}`,
          botName: participant.botName || '下游 Bot',
          state: candidate.lane,
        }
      }
    }
    return { card: null, chatTitle: chatId, botName: '编排 Bot', state: null }
  }

  function getMessages(chatId, url) {
    const known = chatMessages.has(chatId)
    if (!known) return json({ error: 'chat_not_found', message: '找不到该会话' }, 404)
    const entries = chatMessages.get(chatId) || []
    const limitRaw = Number(url.searchParams.get('limit') || 50)
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50
    const meta = chatMeta(chatId)
    return json({
      chatId,
      closed: chatClosed.has(chatId),
      chatTitle: meta.chatTitle,
      botName: meta.botName,
      state: meta.state,
      limited: entries.length >= limit,
      entries: entries.slice(-limit),
    })
  }

  function sendMessage(chatId, body) {
    lastSendPost = JSON.parse(JSON.stringify(body || {}))
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) return json({ error: 'invalid_text', message: '消息内容不能为空' }, 400)
    if (text.includes('[task-flow:owner-answer]')) {
      return json({ error: 'reserved_marker', message: '消息包含保留协议标记，请直接使用拍板按钮提交' }, 400)
    }
    if (!chatMessages.has(chatId)) return json({ error: 'chat_not_found', message: '找不到该会话' }, 404)
    if (chatClosed.has(chatId)) return json({ error: 'chat_closed', message: '该会话已关闭，仅支持查看历史' }, 409)
    const clientRequestId = typeof body.clientRequestId === 'string' ? body.clientRequestId : ''
    if (clientRequestId) {
      const cached = lastSendRequests.get(chatId + ':' + clientRequestId)
      if (cached && Date.now() - cached.at < 30000) return json(cached.response)
    }
    if (pendingSends.has(chatId)) {
      return json({ error: 'send_in_flight', message: '上一条消息仍在发送中，请稍候' }, 409)
    }
    pendingSends.set(chatId, Date.now())
    requestSeq += 1
    const response = { ok: true, requestId: `req-${requestSeq}`, delivery: 'sent' }
    const entries = chatMessages.get(chatId)
    entries.push({ kind: 'message', role: 'user', text })
    bump()
    setTimeout(() => {
      pendingSends.delete(chatId)
      entries.push({
        kind: 'message',
        role: 'assistant',
        text: `已收到你的指令：「${text.slice(0, 60)}」，编排助手正在处理。`,
      })
      bump()
    }, 700)
    if (clientRequestId) lastSendRequests.set(chatId + ':' + clientRequestId, { at: Date.now(), response })
    return json(response)
  }

  function getDecision(chatId) {
    const conflictScenario =
      scenario === 'decision-stale' ||
      scenario === 'decision-batch-conflict' ||
      scenario === 'decision-invalid-conflict' ||
      scenario === 'decision-neighbor-change' ||
      (scenario === 'decision-r1-stale-conflict' && decisionConflictPending)
    if (decisionConflictPending && conflictScenario && !decisionConflictRefreshed) {
      const pendingInfo = decisionConflictPending
      decisionConflictPending = false
      decisionConflictRefreshed = true
      if (pendingInfo && pendingInfo.itemNumber !== null && pendingInfo.itemNumber !== undefined) {
        const item = (decisionItems.get(chatId) || []).find((entry) => entry.number === pendingInfo.itemNumber)
        if (item) item.version += 1
      }
      if (scenario === 'decision-neighbor-change') {
        const neighbor = (decisionItems.get(chatId) || []).find((entry) => entry && entry.number === 143)
        if (neighbor && neighbor.question && Array.isArray(neighbor.question.decisions)) {
          neighbor.version = Number(neighbor.version || 0) + 1
          neighbor.question.decisions = neighbor.question.decisions.map((decision) => ({
            ...decision,
            options: Array.isArray(decision.options) ? decision.options.slice().reverse() : [],
          }))
        }
      }
      bump()
    }
    const items = decisionItems.get(chatId) || []
    const storedDecisions = storedDecisionItems.get(chatId) || []
    const pending = decisionPending.get(chatId)
    if (pending && !pending.timeout) {
      for (const entry of pending.entries) {
        if (entry.hasItem) {
          const item = items.find((candidate) => candidate && candidate.number === entry.itemNumber)
          if (item) {
            item.status = 'in_progress'
            item.question = null
            item.version += 1
          }
        } else {
          const storedIds =
            Array.isArray(entry.decisionIds) && entry.decisionIds.length > 0
              ? entry.decisionIds
              : entry.decisionId
                ? [entry.decisionId]
                : []
          for (const storedId of storedIds) {
            const stored = storedDecisions.find((candidate) => candidate && candidate.decisionId === storedId)
            if (stored) {
              stored.status = 'resolved'
              stored.answer = entry.answer || ''
            }
          }
        }
      }
      const sessionCard = sessionCards.find((candidate) => candidate.orchestratorChatId === chatId)
      const remainingItems = items.some((candidate) => candidate && candidate.status === 'needs_you')
      const remainingStored = storedDecisions.some((candidate) => candidate && candidate.status === 'open')
      if (sessionCard && !remainingItems && !remainingStored) {
        sessionCard.lane = 'in_progress'
        sessionCard.subStatus = '进行中'
        sessionCard.confirmSummary = ''
        sessionCard.activityText = '已确认接入方式，正在推进实现'
        sessionCard.waitingSince = Date.now()
        sessionCard.updatedAt = Date.now()
        if (sessionCard.participants && sessionCard.participants[0]) {
          sessionCard.participants[0].status = 'working'
          sessionCard.participants[0].activityText = '按拍板方案推进移动端看板实现'
        }
      }
      bump()
      decisionPending.delete(chatId)
    }
    return json({ chatId, closed: chatClosed.has(chatId), items, storedDecisions })
  }

  function batchConflictResponse(conflicts) {
    return json(
      {
        ok: false,
        error: 'batch_conflict',
        message: '部分拍板项已变化，请刷新后重试',
        conflict: 'batch_conflict',
        conflicts,
      },
      409,
    )
  }

  function mergePendingDecisionEntries(existingEntries, nextEntries) {
    const merged = new Map()
    for (const entry of Array.isArray(existingEntries) ? existingEntries : []) {
      if (!entry) continue
      const key = entry.hasItem
        ? `item:${entry.itemNumber}`
        : `stored:${entry.decisionId || (Array.isArray(entry.decisionIds) ? entry.decisionIds[0] : '') || ''}`
      merged.set(key, entry)
    }
    for (const entry of Array.isArray(nextEntries) ? nextEntries : []) {
      if (!entry) continue
      const key = entry.hasItem
        ? `item:${entry.itemNumber}`
        : `stored:${entry.decisionId || (Array.isArray(entry.decisionIds) ? entry.decisionIds[0] : '') || ''}`
      merged.set(key, entry)
    }
    return Array.from(merged.values())
  }

  function postDecision(chatId, body) {
    lastDecisionPost = JSON.parse(JSON.stringify(body || {}))
    if (!chatMessages.has(chatId)) return json({ error: 'chat_not_found', message: '找不到该会话' }, 404)
    const entries = Array.isArray(body && body.entries) ? body.entries : null
    if (!entries || entries.length === 0) {
      return json({ error: 'invalid_entries', message: '请至少填写 1 项待确认内容' }, 400)
    }
    const normalized = []
    const seenItems = new Set()
    const seenDecisions = new Set()
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') {
        return json({ error: 'invalid_entries', message: '待确认项格式无效' }, 400)
      }
      const hasItem = entry.itemNumber !== undefined && entry.itemNumber !== null && entry.itemNumber !== ''
      const itemNumber = hasItem ? Number(entry.itemNumber) : null
      if (hasItem && (!Number.isInteger(itemNumber) || itemNumber <= 0)) {
        return json({ error: 'invalid_entries', message: '拍板项编号无效' }, 400)
      }
      const decisionId = typeof entry.decisionId === 'string' ? entry.decisionId.trim() : ''
      const rawDecisionIds = Array.isArray(entry.decisionIds) ? entry.decisionIds : null
      const entryDecisionIds = []
      if (rawDecisionIds) {
        if (rawDecisionIds.length === 0) {
          return json({ error: 'invalid_entries', message: '待确认项编号列表不能为空' }, 400)
        }
        for (const rawId of rawDecisionIds) {
          const id = typeof rawId === 'string' ? rawId.trim() : ''
          if (!id || entryDecisionIds.includes(id)) {
            return json({ error: 'invalid_entries', message: '待确认项编号列表无效或重复' }, 400)
          }
          entryDecisionIds.push(id)
        }
      }
      if (rawDecisionIds && decisionId) {
        return json({ error: 'invalid_entries', message: '不能同时提交 decisionId 与 decisionIds' }, 400)
      }
      const boundDecisionIds = entryDecisionIds.length > 0 ? entryDecisionIds : decisionId ? [decisionId] : []
      if (!hasItem && boundDecisionIds.length === 0) {
        return json({ error: 'invalid_entries', message: '缺少拍板项编号或待确认记录编号' }, 400)
      }
      if (hasItem) {
        if (seenItems.has(itemNumber)) return json({ error: 'invalid_entries', message: '拍板项编号重复' }, 400)
        seenItems.add(itemNumber)
        if (
          entry.itemVersion === undefined ||
          !Number.isInteger(Number(entry.itemVersion)) ||
          Number(entry.itemVersion) < 0
        ) {
          return json({ error: 'invalid_entries', message: '拍板项版本无效' }, 400)
        }
      }
      for (const boundId of boundDecisionIds) {
        if (seenDecisions.has(boundId)) {
          return json({ error: 'invalid_entries', message: '待确认记录编号重复' }, 400)
        }
        seenDecisions.add(boundId)
      }
      if (!Array.isArray(entry.answers) || entry.answers.length === 0) {
        return json({ error: 'invalid_entries', message: '每一项至少填写一个回答' }, 400)
      }
      const answers = []
      for (const answer of entry.answers) {
        if (
          !answer ||
          typeof answer !== 'object' ||
          !Number.isInteger(answer.questionIndex) ||
          answer.questionIndex < 0 ||
          !Array.isArray(answer.optionIndexes)
        ) {
          return json({ error: 'invalid_entries', message: '回答格式无效' }, 400)
        }
        if (answer.decisionId !== undefined && typeof answer.decisionId !== 'string') {
          return json({ error: 'invalid_entries', message: '回答的待确认编号无效' }, 400)
        }
        const answerDecisionId = typeof answer.decisionId === 'string' ? answer.decisionId.trim() : ''
        if (answer.decisionId !== undefined && !answerDecisionId) {
          return json({ error: 'invalid_entries', message: '回答的待确认编号无效' }, 400)
        }
        if (answerDecisionId && boundDecisionIds.length > 0 && !boundDecisionIds.includes(answerDecisionId)) {
          return json({ error: 'invalid_entries', message: '回答的待确认编号与提交项不匹配' }, 400)
        }
        const seenOptions = new Set()
        const optionIndexes = []
        for (const optionIndex of answer.optionIndexes) {
          if (
            !Number.isInteger(optionIndex) ||
            optionIndex < 0 ||
            seenOptions.has(optionIndex)
          ) {
            return json({ error: 'invalid_entries', message: '选项序号无效或重复' }, 400)
          }
          seenOptions.add(optionIndex)
          optionIndexes.push(optionIndex)
        }
        const text = typeof answer.text === 'string' ? answer.text.trim() : ''
        if (typeof answer.text === 'string' && answer.text.length > 2000) {
          return json({ error: 'invalid_entries', message: '自定义回复过长（最多 2000 字）' }, 400)
        }
        if (optionIndexes.length === 0 && !text) {
          return json({ error: 'invalid_entries', message: '请选择选项或填写自定义回复' }, 400)
        }
        answers.push({
          questionIndex: answer.questionIndex,
          optionIndexes,
          ...(text ? { text: answer.text } : {}),
          ...(answerDecisionId ? { decisionId: answerDecisionId } : {}),
        })
      }
      normalized.push({
        hasItem,
        itemNumber: hasItem ? itemNumber : null,
        itemVersion: hasItem ? Number(entry.itemVersion) : null,
        decisionId: boundDecisionIds.length === 1 ? boundDecisionIds[0] : null,
        decisionIds: boundDecisionIds,
        answers,
      })
    }
    if (chatClosed.has(chatId)) {
      return json({ error: 'chat_closed', message: '该会话已关闭，仅支持查看历史' }, 409)
    }
    const clientRequestId = typeof body.clientRequestId === 'string' ? body.clientRequestId.trim() : ''
    const cacheKey = clientRequestId ? `${chatId}:${clientRequestId}` : ''
    if (cacheKey) {
      const cached = decisionRequestCache.get(cacheKey)
      if (cached && Date.now() - cached.at < 30000) return json(cached.response)
    }
    const conflictScenario =
      scenario === 'decision-stale' ||
      scenario === 'decision-batch-conflict' ||
      scenario === 'decision-invalid-conflict' ||
      scenario === 'decision-neighbor-change' ||
      (scenario === 'decision-r1-stale-conflict' && normalized.some((entry) => !entry.hasItem))
    if (conflictScenario && !decisionConflictRefreshed) {
      const first = normalized[0]
      decisionConflictPending = {
        itemNumber: first.itemNumber,
        decisionId:
          first.decisionId || (Array.isArray(first.decisionIds) && first.decisionIds.length === 1 ? first.decisionIds[0] : null),
      }
      let currentVersion
      if (first.hasItem) {
        const item = (decisionItems.get(chatId) || []).find((candidate) => candidate.number === first.itemNumber)
        if (item) currentVersion = item.version + 1
      }
      if (scenario === 'decision-invalid-conflict') {
        return batchConflictResponse([
          {
            index: 99,
            code: 'item_changed',
            message: '该待确认项已更新，请刷新后重试',
          },
        ])
      }
      return batchConflictResponse([
        {
          index: 0,
          ...(first.itemNumber !== null ? { itemNumber: first.itemNumber } : {}),
          ...(first.decisionId
            ? { decisionId: first.decisionId }
            : Array.isArray(first.decisionIds) && first.decisionIds.length === 1
              ? { decisionId: first.decisionIds[0] }
              : {}),
          code: 'item_changed',
          message: '该待确认项已更新，请刷新后重试',
          ...(currentVersion !== undefined ? { currentVersion } : {}),
        },
      ])
    }
    const conflicts = []
    const items = decisionItems.get(chatId) || []
    const storedDecisions = storedDecisionItems.get(chatId) || []
    normalized.forEach((entry, index) => {
      if (entry.hasItem) {
        const item = items.find((candidate) => candidate && candidate.number === entry.itemNumber)
        if (!item) {
          conflicts.push({
            index,
            itemNumber: entry.itemNumber,
            ...(entry.decisionId ? { decisionId: entry.decisionId } : {}),
            code: 'not_found',
            message: '找不到该拍板项',
          })
          return
        }
        if (item.status !== 'needs_you') {
          conflicts.push({
            index,
            itemNumber: entry.itemNumber,
            ...(entry.decisionId ? { decisionId: entry.decisionId } : {}),
            code: 'decision_closed',
            message: '该拍板项已处理或关闭',
          })
          return
        }
        if (Number(item.version) !== Number(entry.itemVersion)) {
          conflicts.push({
            index,
            itemNumber: entry.itemNumber,
            ...(entry.decisionId
              ? { decisionId: entry.decisionId }
              : Array.isArray(entry.decisionIds) && entry.decisionIds.length === 1
                ? { decisionId: entry.decisionIds[0] }
                : {}),
            code: 'item_changed',
            message: '该拍板项已被更新，请刷新后重试',
            currentVersion: item.version,
          })
          return
        }
        const itemDecisionIds = Array.isArray(item.decisionIds)
          ? item.decisionIds.map((id) => String(id || '').trim()).filter(Boolean)
          : []
        const itemSingleDecisionId = typeof item.decisionId === 'string' ? item.decisionId.trim() : ''
        const submittedIds = Array.isArray(entry.decisionIds) ? entry.decisionIds : []
        if (itemDecisionIds.length >= 2) {
          if (
            submittedIds.length !== itemDecisionIds.length ||
            submittedIds.some((id) => !itemDecisionIds.includes(id))
          ) {
            conflicts.push({
              index,
              itemNumber: entry.itemNumber,
              code: 'item_changed',
              message: '多子题待确认项需携带完整 decisionIds 一并提交',
              currentVersion: item.version,
            })
            return
          }
        } else if (submittedIds.length >= 2) {
          conflicts.push({
            index,
            itemNumber: entry.itemNumber,
            code: 'item_changed',
            message: '该拍板项不支持多决策提交',
            currentVersion: item.version,
          })
          return
        } else if (entry.decisionId && itemSingleDecisionId && entry.decisionId !== itemSingleDecisionId) {
          conflicts.push({
            index,
            itemNumber: entry.itemNumber,
            decisionId: entry.decisionId,
            code: 'item_changed',
            message: '待确认记录与拍板项不匹配，请刷新后重试',
            currentVersion: item.version,
          })
        } else if (
          submittedIds.length === 1 &&
          (itemSingleDecisionId || itemDecisionIds.length === 1) &&
          !(itemSingleDecisionId ? itemSingleDecisionId === submittedIds[0] : itemDecisionIds.includes(submittedIds[0]))
        ) {
          conflicts.push({
            index,
            itemNumber: entry.itemNumber,
            decisionId: submittedIds[0],
            code: 'item_changed',
            message: '待确认记录与拍板项不匹配，请刷新后重试',
            currentVersion: item.version,
          })
        }
      } else {
        const storedIds =
          Array.isArray(entry.decisionIds) && entry.decisionIds.length > 0
            ? entry.decisionIds
            : entry.decisionId
              ? [entry.decisionId]
              : []
        for (const storedId of storedIds) {
          const stored = storedDecisions.find((candidate) => candidate && candidate.decisionId === storedId)
          if (!stored) {
            conflicts.push({
              index,
              decisionId: storedId,
              code: 'not_found',
              message: '找不到该待确认记录',
            })
            return
          }
          if (stored.status !== 'open') {
            conflicts.push({
              index,
              decisionId: storedId,
              code: 'decision_closed',
              message: '该待确认记录已处理或关闭',
            })
            return
          }
        }
      }
    })
    if (conflicts.length > 0) return batchConflictResponse(conflicts)
    const existing = decisionPending.get(chatId)
    if (existing && Date.now() - existing.at < 200) {
      return json({ error: 'send_in_flight', message: '上一次拍板仍在发送中，请稍候再试' }, 409)
    }
    requestSeq += 1
    const response = {
      ok: true,
      sent: normalized.length,
      sentAt: Date.now(),
      requestId: `req-${requestSeq}`,
    }
    const pendingEntries = existing ? mergePendingDecisionEntries(existing.entries, normalized) : normalized
    decisionPending.set(chatId, {
      at: Date.now(),
      timeout: Boolean(
        (existing && existing.timeout) ||
          scenario === 'decision-timeout' ||
          scenario === 'decision-r1-stale-conflict',
      ),
      entries: pendingEntries,
    })
    if (cacheKey) {
      decisionRequestCache.set(cacheKey, { at: Date.now(), response: JSON.parse(JSON.stringify(response)) })
      while (decisionRequestCache.size > 100) {
        const oldest = decisionRequestCache.keys().next().value
        if (oldest === undefined) break
        decisionRequestCache.delete(oldest)
      }
    }
    return json(response)
  }

  let todoSeq = 0
  function createTodo(body) {
    const title = typeof body.title === 'string' ? body.title.trim() : ''
    if (!title) return json({ ok: false, message: '待办标题不能为空' })
    todoSeq += 1
    const project =
      body.project && typeof body.project === 'object' && body.project.id && body.project.name
        ? body.project
        : undefined
    const entry = todo(
      'todo-new-' + todoSeq,
      title,
      typeof body.description === 'string' ? body.description : '',
      0,
      typeof body.targetBot === 'string' ? body.targetBot : '',
      project,
    )
    todos.push(entry)
    bump()
    return json({ ok: true, todo: entry })
  }
  function updateTodo(id, body) {
    const entry = todos.find((candidate) => candidate.id === id)
    if (!entry) return json({ ok: false, message: '找不到该待办' })
    if (body.title !== undefined) entry.title = String(body.title).trim()
    if (body.description !== undefined) entry.description = String(body.description)
    if (body.targetBot !== undefined) {
      if (body.targetBot) entry.targetBot = String(body.targetBot)
      else delete entry.targetBot
    }
    if (body.project !== undefined) {
      if (body.project && typeof body.project === 'object' && body.project.id && body.project.name) {
        entry.project = body.project
      } else {
        delete entry.project
      }
    }
    entry.updatedAt = Date.now()
    bump()
    return json({ ok: true, todo: entry })
  }
  function deleteTodo(id) {
    todos = todos.filter((entry) => entry.id !== id)
    bump()
    return json({ ok: true, message: '已删除待办' })
  }
  function startTodo(id) {
    const entry = todos.find((candidate) => candidate.id === id)
    if (!entry) return json({ ok: false, message: '找不到该待办' })
    if (!settings.orchestratorBot) {
      return json({ ok: false, message: '尚未配置编排 Bot，无法创建编排会话' })
    }
    todos = todos.filter((candidate) => candidate.id !== id)
    const newChatId = `chat-started-${entry.id}`
    sessionCards.unshift(
      card({
        cardId: newChatId,
        orchestratorChatId: newChatId,
        orchestratorBotId: 'bot-orchestrator',
        avatar: initials('OR', 'tone-1'),
        title: entry.title,
        lane: 'in_progress',
        subStatus: '进行中',
        activityText: '编排 Bot 正在创建首轮编排，稍后转入推进中',
        projects: entry.project && entry.project.name ? [entry.project.name] : [],
        branches: [],
        participants: [
          participant({
            botId: 'bot-orchestrator',
            botName: '编排 Bot',
            chatId: newChatId,
            avatar: initials('OR', 'tone-1'),
            status: 'working',
            isActiveFocus: true,
            activityText: '正在创建首轮编排',
          }),
        ],
        waitingSince: Date.now(),
        updatedAt: Date.now(),
      }),
    )
    seedChat(newChatId, [
      { kind: 'message', role: 'user', text: entry.title },
      { kind: 'message', role: 'assistant', text: '已创建编排会话，正在拆解任务并准备派发。' },
    ])
    bump()
    return json({ ok: true, message: '已创建编排会话', newChatId })
  }

  function inspectionNeedsCloseout(inspection) {
    if (!inspection) return false
    if (Array.isArray(inspection.cleanChildWorktrees) && inspection.cleanChildWorktrees.length > 0) return true
    return (inspection.worktrees || []).some(
      (entry) =>
        entry.isDirty === true ||
        (Array.isArray(entry.changedFiles) && entry.changedFiles.length > 0) ||
        Number(entry.aheadCount || 0) > 0,
    )
  }
  function moveCard(cardId, body) {
    const entry = findSessionCard(cardId)
    if (!entry) return json({ error: 'card_not_found', message: '找不到该卡片' }, 404)
    const toLane = String(body.toLane || '')
    if (toLane === 'done' && entry.lane !== 'done') {
      const inspection = inspectionFor(cardId)
      const safetyReasons = scenario === 'cleanup-safety' ? ['仍有 2 项待你拍板的事项', '仍有 1 个活跃 Worker'] : []
      if (safetyReasons.length > 0) {
        return json({
          ok: true,
          lane: entry.lane,
          requiresInspection: true,
          inspection: {
            ...(inspection || dirtyInspection(cardId)),
            isClean: false,
            reasons: safetyReasons,
          },
        })
      }
      if (inspectionNeedsCloseout(inspection)) {
        entry.lane = 'done'
        entry.subStatus = '收尾提交中'
        entry.cleanupState = 'closing_out'
        entry.cleanupMessage = '已自动委派收尾，正在清理文件与分支'
        delete entry.cleanupIssues
        delete entry.cleanupProgress
        entry.updatedAt = Date.now()
        bump()
        return json({ ok: true, lane: 'done', requiresInspection: false, message: '已开始收尾' })
      }
      entry.lane = 'done'
      entry.subStatus = '已归档'
      entry.cleanupState = 'reclaimed'
      entry.cleanupMessage = '已收尾'
      entry.archived = true
      delete entry.cleanupIssues
      delete entry.cleanupProgress
      entry.updatedAt = Date.now()
      bump()
      return json({ ok: true, lane: 'done', requiresInspection: false, message: '已开始收尾' })
    }
    return json({ ok: true, lane: entry.lane, requiresInspection: false, message: '已开始收尾' })
  }
  function executeCleanup(cardId, body) {
    const entry = findSessionCard(cardId)
    if (!entry) return json({ error: 'card_not_found', message: '找不到该卡片' }, 404)
    const mode = body.mode
    const inspection = inspectionFor(cardId)
    const clean = mode === 'auto_clean' && !inspectionNeedsCloseout(inspection)
    if (mode === 'delegate_closeout_then_clean' || !clean) {
      entry.lane = 'done'
      entry.subStatus = '收尾提交中'
      entry.cleanupState = 'closing_out'
      entry.cleanupMessage = '已自动委派收尾，正在清理文件与分支'
      delete entry.cleanupIssues
      delete entry.cleanupProgress
      entry.updatedAt = Date.now()
      bump()
      return json({
        cardId,
        cleanupState: 'closing_out',
        message: entry.cleanupMessage,
        pendingChatIds: [],
        closeoutChatId: 'chat-closeout',
      })
    }
    entry.lane = 'done'
    entry.subStatus = '已归档'
    entry.cleanupState = 'reclaimed'
    entry.cleanupMessage = '已收尾'
    entry.archived = true
    delete entry.cleanupIssues
    delete entry.cleanupProgress
    entry.updatedAt = Date.now()
    bump()
    return json({
      cardId,
      cleanupState: 'reclaimed',
      message: entry.cleanupMessage,
      pendingChatIds: [],
    })
  }
  function retryCloseChats(cardId) {
    const entry = findSessionCard(cardId)
    if (!entry) return json({ ok: false, message: '找不到这张卡片的清理状态', cleanupState: 'idle' })
    if (entry.cleanupState !== 'cleaning' && entry.cleanupState !== 'blocked') {
      return json({ ok: false, message: '当前没有需要重试关闭的会话', cleanupState: entry.cleanupState })
    }
    entry.cleanupState = 'reclaimed'
    entry.subStatus = '已收尾'
    entry.cleanupMessage = '已收尾'
    delete entry.cleanupIssues
    delete entry.cleanupProgress
    entry.updatedAt = Date.now()
    bump()
    return json({
      ok: true,
      message: '已收尾',
      cleanupState: 'reclaimed',
      cleanupMessage: '已收尾',
    })
  }
  function archiveCard(cardId, body) {
    const entry = findSessionCard(cardId)
    if (!entry) return json({ error: 'card_not_found', message: '找不到该卡片' }, 404)
    entry.archived = Boolean(body.archived)
    entry.updatedAt = Date.now()
    bump()
    return json({ ok: true })
  }

  function runWatchdogNow() {
    watchdogLastScanAt = Date.now()
    const view = watchdogView()
    const infoCount = view.counts.info || 0
    bump()
    return json({
      ok: true,
      message:
        view.counts.total === 0 && infoCount === 0
          ? '巡检完成：当前没有需要处理的巡检异常'
          : `巡检完成：发现 ${view.counts.total} 项待处理${view.counts.critical > 0 ? `，其中 ${view.counts.critical} 项红线待人工核实` : ''}${infoCount > 0 ? `，另有 ${infoCount} 条低噪提示` : ''}`,
      scannedAt: watchdogLastScanAt,
      watchdog: view,
    })
  }
  function watchdogAction(alertId) {
    const alert = watchdogAlerts.find((entry) => entry.id === alertId)
    if (!alert) return json({ ok: false, message: '这条告警已经消失', watchdog: watchdogView() })
    if (alert.remediationMode === 'escalate_only') {
      return json({ ok: true, message: '红线项不会自动处置，已升级给编排 Bot 与 owner', watchdog: watchdogView() })
    }
    alert.attempts = Math.min(alert.maxAttempts, alert.attempts + 1)
    alert.status = alert.attempts >= alert.maxAttempts ? 'circuit_broken' : 'auto_dispatched'
    alert.lastActionAt = Date.now()
    alert.lastActionMessage =
      alert.remediationMode === 'auto_release_worker'
        ? `已自动释放 Worker ${alert.dispatchId}（第 ${alert.attempts}/${alert.maxAttempts} 次）`
        : alert.remediationMode === 'auto_orchestrator_cleanup'
          ? `已把清理指令发给编排 Bot（第 ${alert.attempts}/${alert.maxAttempts} 次）`
          : `已把结构化处置指令发给编排 Bot（第 ${alert.attempts}/${alert.maxAttempts} 次）`
    const message = alert.status === 'auto_dispatched' ? `已自动处置并隐藏：${alert.title}` : alert.lastActionMessage
    bump()
    return json({ ok: true, message, watchdog: watchdogView() })
  }
  function delegateWatchdog(alertId) {
    const alert = watchdogAlerts.find((entry) => entry.id === alertId)
    if (!alert) return json({ ok: false, message: '这条告警已经消失', watchdog: watchdogView() })
    if (!settings.orchestratorBot) return json({ ok: false, message: '请先配置编排 Bot', watchdog: watchdogView() })
    const index = watchdogAlerts.indexOf(alert)
    const chatId = 'chat-delegated-' + index
    alert.status = 'delegated'
    alert.lastActionAt = Date.now()
    alert.lastActionMessage = `已交给 ${settings.orchestratorBot} 处理`
    if (!sessionCards.some((entry) => entry.cardId === chatId)) {
      sessionCards.unshift(
        card({
          cardId: chatId,
          orchestratorChatId: chatId,
          orchestratorBotId: 'bot-orchestrator',
          avatar: initials('OR', 'tone-2'),
          title: alert.title,
          lane: 'in_progress',
          subStatus: '进行中',
          activityText: `编排 Bot 已接手巡检异常，正在路由给专业 Bot：${alert.title}`,
          projects: [],
          branches: [],
          participants: [
            participant({
              botId: 'bot-orchestrator',
              botName: '编排 Bot',
              chatId,
              avatar: initials('OR', 'tone-2'),
              status: 'working',
              isActiveFocus: true,
              activityText: '正在处理巡检转交异常',
            }),
          ],
          waitingSince: Date.now(),
          updatedAt: Date.now(),
        }),
      )
      seedChat(chatId, [
        { kind: 'message', role: 'user', text: `请处理巡检异常：${alert.title}` },
        { kind: 'message', role: 'assistant', text: '已接手巡检异常，正在核查现状并按安全前提处置。' },
      ])
    }
    bump()
    return json({
      ok: true,
      message: `已交给 ${settings.orchestratorBot} 新建会话处理`,
      newChatId: chatId,
      watchdog: watchdogView(),
    })
  }
  function ignoreWatchdog(body) {
    const alert = watchdogAlerts.find((entry) => entry.id === body.alertId)
    if (!alert) return json({ ok: false, message: '这条告警已经消失', watchdog: watchdogView() })
    if (body.permanent === true) {
      permanentlyIgnoredIds.add(alert.id)
      bump()
      return json({ ok: true, message: '已设为不再提醒，状态变化后会自动恢复', watchdog: watchdogView() })
    }
    const hours = typeof body.hours === 'number' && Number.isFinite(body.hours) ? Math.max(1, Math.min(168, body.hours)) : 24
    alert.status = 'ignored'
    bump()
    return json({ ok: true, message: `已忽略该告警 ${hours} 小时，状态变化后会自动解除`, watchdog: watchdogView() })
  }
  function restoreWatchdog(body) {
    if (body.alertId) {
      let restored = permanentlyIgnoredIds.delete(body.alertId) ? 1 : 0
      const alert = watchdogAlerts.find((entry) => entry.id === body.alertId)
      if (alert && alert.status === 'ignored') {
        alert.status = 'open'
        restored += 1
      }
      if (restored > 0) bump()
      return json({
        ok: true,
        restoredCount: restored,
        message: restored ? '已撤销不再提醒' : '这条巡检项当前没有被设为不再提醒',
        watchdog: watchdogView(),
      })
    }
    const restoredCount = permanentlyIgnoredIds.size
    permanentlyIgnoredIds.clear()
    let restoredIgnored = 0
    for (const alert of watchdogAlerts) {
      if (alert.status === 'ignored') {
        alert.status = 'open'
        restoredIgnored += 1
      }
    }
    if (restoredCount + restoredIgnored > 0) bump()
    return json({
      ok: true,
      restoredCount: restoredCount + restoredIgnored,
      message:
        restoredCount + restoredIgnored > 0
          ? `已恢复 ${restoredCount + restoredIgnored} 条不再提醒的巡检项`
          : '当前没有不再提醒的巡检项',
      watchdog: watchdogView(),
    })
  }

  async function handleApi(url, method, body) {
    const segments = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
    // segments[0] === 'api'
    if (segments[1] === 'health' && method === 'GET') {
      return json({ ok: true, version: '0.8.0-preview', port: 41744 })
    }
    if (segments[1] === 'heartbeat' && method === 'GET') {
      return json({
        ok: true,
        signature: scenario === 'error' ? 'error-1' : `mock-${version}`,
        generatedAt: new Date().toISOString(),
      })
    }
    if (segments[1] === 'snapshot' && method === 'GET') {
      if (scenario === 'error') {
        return json({ error: 'internal', message: '无法读取看板快照（预览模拟错误）' }, 500)
      }
      return json(buildSnapshot())
    }
    if (segments[1] === 'avatar' && method === 'GET') {
      return avatarPng(segments[2] || 'unknown')
    }
    if (segments[1] === 'worker' && segments[2] && segments[3] === 'transcript' && method === 'GET') {
      if (scenario === 'v090-worker-error') {
        return json({ error: 'transcript_unavailable', message: '读取 Worker 进展失败（预览模拟错误）' }, 500)
      }
      return json(workerTranscriptSample(segments[2], url))
    }
    if (segments[1] === 'worker' && segments[2] && segments[3] === 'approval' && method === 'GET') {
      const dispatchId = segments[2]
      const approvalId = scenario === 'approval-yes' && !approvalDenied ? 'apr_preview_1' : null
      return json({ ok: true, dispatchId, approvalId })
    }
    if (
      ((segments[1] === 'worker' && segments[2] && segments[3] === 'deny') ||
        (segments[1] === 'approval' && segments[2] === 'deny')) &&
      method === 'POST'
    ) {
      const payload = body || {}
      const reason = typeof payload.reason === 'string' ? payload.reason.trim() : ''
      const approvalId = typeof payload.approvalId === 'string' ? payload.approvalId.trim() : ''
      if (!approvalId || !reason) {
        return json({ ok: false, error: 'invalid_approval_deny', message: '请填写拒绝原因' }, 400)
      }
      approvalDenied = true
      window.__TF_LAST_DENY__ = {
        approvalId,
        dispatchId: typeof payload.dispatchId === 'string' ? payload.dispatchId : segments[1] === 'worker' ? segments[2] : '',
        reason,
        at: Date.now(),
      }
      return json({
        ok: true,
        approvalId,
        dispatchId: window.__TF_LAST_DENY__.dispatchId,
        message: '已拒绝本次权限请求并带原因续跑，Worker 未停止',
      })
    }
    if (segments[1] === 'chat' && segments[2]) {
      const chatId = segments[2]
      const sub = segments[3]
      if (sub === 'messages' && method === 'GET') return getMessages(chatId, url)
      if (sub === 'needs-you-context' && method === 'GET') {
        const sample = needsYouContextSample(chatId, url)
        if (sample && sample.__error) return json(sample.body, sample.status)
        return json(sample)
      }
      if (sub === 'send' && method === 'POST') return sendMessage(chatId, body || {})
      if (sub === 'decision' && method === 'GET') return getDecision(chatId)
      if (sub === 'decision' && method === 'POST') return postDecision(chatId, body || {})
    }
    if (segments[1] === 'todo') {
      if (segments.length === 2 && method === 'POST') return createTodo(body || {})
      const id = segments[2]
      if (id && segments.length === 3 && method === 'PATCH') return updateTodo(id, body || {})
      if (id && segments.length === 3 && method === 'DELETE') return deleteTodo(id)
      if (id && segments[3] === 'start' && method === 'POST') return startTodo(id)
    }
    if (segments[1] === 'card' && segments[2]) {
      const cardId = segments[2]
      const sub = segments[3]
      if (sub === 'move' && method === 'POST') return moveCard(cardId, body || {})
      if (sub === 'cleanup' && method === 'GET') {
        const inspection = inspectionFor(cardId)
        if (!inspection) return json({ error: 'card_not_found', message: '找不到该卡片' }, 404)
        return json(inspection)
      }
      if (sub === 'cleanup' && method === 'POST') return executeCleanup(cardId, body || {})
      if (sub === 'retry-close-chats' && method === 'POST') return retryCloseChats(cardId)
      if (sub === 'archive' && method === 'POST') return archiveCard(cardId, body || {})
    }
    if (segments[1] === 'watchdog') {
      if (segments.length === 2 && method === 'GET') return json({ ok: true, watchdog: watchdogView() })
      const sub = segments[2]
      if (sub === 'run' && method === 'POST') return runWatchdogNow()
      if (sub === 'action' && method === 'POST') return watchdogAction(body && body.alertId)
      if (sub === 'delegate' && method === 'POST') return delegateWatchdog(body && body.alertId)
      if (sub === 'ignore' && method === 'POST') return ignoreWatchdog(body || {})
      if (sub === 'restore' && method === 'POST') return restoreWatchdog(body || {})
    }
    return json({ error: 'not_found', message: '接口不存在' }, 404)
  }

  window.fetch = async function (input, init) {
    const rawUrl = typeof input === 'string' ? input : input && input.url ? input.url : ''
    let url
    try {
      url = new URL(rawUrl, location.origin)
    } catch {
      return realFetch(input, init)
    }
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) {
      return realFetch(input, init)
    }
    if (disconnected) {
      await sleep(40)
      throw new TypeError('Failed to fetch')
    }
    const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase()
    let body = null
    if (init && typeof init.body === 'string' && init.body) {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = null
      }
    }
    if (scenario === 'loading' && (url.pathname === '/api/snapshot' || url.pathname === '/api/heartbeat')) {
      await sleep(2200)
    }
    return handleApi(url, method, body)
  }

  window.__taskflowMock = {
    scenario,
    disconnect(value) {
      disconnected = value !== false
    },
    isDisconnected() {
      return disconnected
    },
    get lastDecisionPost() {
      return lastDecisionPost
    },
    get lastSendPost() {
      return lastSendPost
    },
    bump,
  }

  // v0.9.0 T0 contract probe: for the two new-endpoint scenarios, fetch through the intercepted
  // `/api/*` path and dump the JSON in a fixed overlay so the endpoint is reviewable before #30's UI
  // exists. Preview-only; the request never reaches a real backend.
  if (scenario === 'needs-you-context' || scenario === 'worker-transcript') {
    window.addEventListener('load', function () {
      const panel = document.createElement('pre')
      panel.setAttribute('data-preview-probe', '')
      panel.style.cssText =
        'position:fixed;left:12px;right:12px;bottom:12px;max-height:46vh;overflow:auto;z-index:99999;' +
        'margin:0;padding:12px 14px;border-radius:10px;background:#0b0e13ee;color:#e6edf3;' +
        'font:11px/1.5 ui-monospace,monospace;border:1px solid #30363d;box-shadow:0 8px 30px #0009'
      panel.textContent = '加载中…'
      document.body.appendChild(panel)
      const request =
        scenario === 'worker-transcript'
          ? fetch('/api/worker/dispatch-x/transcript?limit=10').then(function (response) {
              return response.json()
            })
          : fetch('/api/chat/chat-root/needs-you-context?source=orchestrator&limit=10').then(function (response) {
              return response.json()
            })
      Promise.resolve(request)
        .then(function (value) {
          panel.textContent = JSON.stringify(value, null, 2)
        })
        .catch(function (error) {
          panel.textContent = '请求失败：' + (error && error.message ? error.message : String(error))
        })
    })
  }
})()
