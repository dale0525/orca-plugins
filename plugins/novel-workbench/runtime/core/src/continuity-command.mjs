// Novel Workbench workbench — Continuity Command and AI Routing

export class ContinuityCommandError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ContinuityCommandError'
    this.code = code
  }
}

export const CONTINUITY_TIERS = {
  t1: { tier: 't1', provider: null, model: null, reasoning_effort: 'medium' },
  t2: { tier: 't2', provider: null, model: null, reasoning_effort: 'high' },
}

export const REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high']
export const CONTINUITY_SCOPES = ['chapter', 'volume', 'book']

/**
 * Parse and validate a continuity command payload.
 *
 * @param {unknown} input - Raw command object or JSON string.
 * @returns {{
 *   schema: 'novel.continuity-command.v1',
 *   action: 'continuity_review',
 *   project_path: string,
 *   scope: 'chapter'|'volume'|'book',
 *   chapters: number[],
 *   entity_ids: string[],
 *   thread_ids: string[],
 *   routing: { tier: 't1'|'t2', provider: string|null, model: string|null, reasoning_effort: string },
 *   confirmation_required: true
 * }}
 */
export function parseContinuityCommand(input) {
  if (input == null) {
    throw new ContinuityCommandError('empty_command', '指令不能为空')
  }

  let cmd = input
  if (typeof cmd === 'string') {
    const trimmed = cmd.trim()
    if (!trimmed) {
      throw new ContinuityCommandError('empty_command', '指令不能为空')
    }
    try {
      cmd = JSON.parse(trimmed)
    } catch {
      throw new ContinuityCommandError('empty_command', '指令格式错误：无法解析为 JSON')
    }
  }

  if (typeof cmd !== 'object' || Array.isArray(cmd)) {
    throw new ContinuityCommandError('empty_command', '指令必须是对象')
  }

  if (Object.keys(cmd).length === 0) {
    throw new ContinuityCommandError('empty_command', '指令不能为空')
  }

  if (cmd.action !== undefined && cmd.action !== 'continuity_review') {
    throw new ContinuityCommandError('invalid_action', `不支持的巡检动作：${cmd.action}`)
  }

  if (typeof cmd.project_path !== 'string' || !/^works\/[^/]+$/.test(cmd.project_path)) {
    throw new ContinuityCommandError('invalid_project_path', '项目路径必须形如 works/<作品目录名>')
  }

  if (typeof cmd.scope !== 'string' || !CONTINUITY_SCOPES.includes(cmd.scope)) {
    throw new ContinuityCommandError('invalid_scope', `巡检范围必须为 ${CONTINUITY_SCOPES.join(', ')} 之一`)
  }

  // chapters: unique ascending positive integers, max 200
  let chapters = []
  if (cmd.chapters !== undefined) {
    if (!Array.isArray(cmd.chapters)) {
      throw new ContinuityCommandError('invalid_chapters', '章节编号列表必须是数组')
    }
    if (cmd.chapters.length > 200) {
      throw new ContinuityCommandError('too_many_chapters', '单次巡检章节数量不能超过 200 章')
    }
    for (let i = 0; i < cmd.chapters.length; i += 1) {
      const c = cmd.chapters[i]
      if (!Number.isInteger(c) || c <= 0) {
        throw new ContinuityCommandError('invalid_chapters', `章节编号必须为正整数，收到：${c}`)
      }
      if (i > 0 && c <= cmd.chapters[i - 1]) {
        throw new ContinuityCommandError('invalid_chapters', '章节列表必须是严格去重且升序排列的正整数')
      }
    }
    chapters = [...cmd.chapters]
  }

  // entity_ids: array of non-empty strings
  let entityIds = []
  if (cmd.entity_ids !== undefined) {
    if (!Array.isArray(cmd.entity_ids)) {
      throw new ContinuityCommandError('invalid_entity_ids', 'entity_ids 必须是数组')
    }
    for (const id of cmd.entity_ids) {
      if (typeof id !== 'string' || !id.trim()) {
        throw new ContinuityCommandError('invalid_entity_ids', 'entity_ids 每项必须是非空字符串')
      }
    }
    entityIds = [...cmd.entity_ids]
  }

  // thread_ids: array of non-empty strings
  let threadIds = []
  if (cmd.thread_ids !== undefined) {
    if (!Array.isArray(cmd.thread_ids)) {
      throw new ContinuityCommandError('invalid_thread_ids', 'thread_ids 必须是数组')
    }
    for (const id of cmd.thread_ids) {
      if (typeof id !== 'string' || !id.trim()) {
        throw new ContinuityCommandError('invalid_thread_ids', 'thread_ids 每项必须是非空字符串')
      }
    }
    threadIds = [...cmd.thread_ids]
  }

  // routing
  if (cmd.routing !== undefined && (typeof cmd.routing !== 'object' || cmd.routing === null || Array.isArray(cmd.routing))) {
    throw new ContinuityCommandError('invalid_routing', 'routing 必须是对象')
  }

  const routingObj = (cmd.routing && typeof cmd.routing === 'object' && !Array.isArray(cmd.routing)) ? cmd.routing : {}
  const tier = routingObj.tier ?? cmd.tier ?? 't1'
  if (tier !== 't1' && tier !== 't2') {
    throw new ContinuityCommandError('invalid_tier', `巡检档位必须为 t1 或 t2，收到：${tier}`)
  }

  const tierDefault = CONTINUITY_TIERS[tier]
  const rawProvider = routingObj.provider ?? cmd.provider
  const rawModel = routingObj.model ?? cmd.model
  const reasoningEffort = routingObj.reasoning_effort ?? cmd.reasoning_effort ?? tierDefault.reasoning_effort

  if (rawProvider !== undefined && rawProvider !== null && typeof rawProvider !== 'string') {
    throw new ContinuityCommandError('invalid_routing', 'provider 必须是字符串或留空')
  }
  if (rawModel !== undefined && rawModel !== null && typeof rawModel !== 'string') {
    throw new ContinuityCommandError('invalid_routing', 'model 必须是字符串或留空')
  }

  const provider = typeof rawProvider === 'string' && rawProvider.trim() ? rawProvider.trim() : null
  const model = typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : null

  if ((provider === null) !== (model === null)) {
    throw new ContinuityCommandError('invalid_routing', 'provider 和 model 必须同时指定或同时留空（留空继承当前会话路由）')
  }

  if (!REASONING_EFFORTS.includes(reasoningEffort)) {
    throw new ContinuityCommandError('invalid_reasoning_effort', `思考强度必须为 ${REASONING_EFFORTS.join(', ')} 之一`)
  }

  return {
    schema: 'novel.continuity-command.v1',
    action: 'continuity_review',
    project_path: cmd.project_path,
    scope: cmd.scope,
    chapters,
    entity_ids: entityIds,
    thread_ids: threadIds,
    routing: {
      tier,
      provider,
      model,
      reasoning_effort: reasoningEffort,
    },
    confirmation_required: true,
  }
}

/**
 * Helper to strip surrounding quotes from YAML scalar strings.
 * @param {string} value
 * @returns {string}
 */
function unquoteYaml(value) {
  const s = value.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1)
  }
  return s
}

/**
 * Parse the `subagent-model-selection` block from ~/.novel-workbench/settings.yaml by hand.
 *
 * @param {string} yamlText
 * @returns {{ enabled: boolean, allowedModels: Array<{ provider: string, model: string }> }}
 */
export function parseModelAllowlist(yamlText) {
  if (typeof yamlText !== 'string' || !yamlText.trim()) {
    return { enabled: false, allowedModels: [] }
  }

  const lines = yamlText.split('\n')
  let inSelectionBlock = false
  let selectionIndent = 0
  let enabled = false
  let inAllowedModels = false
  let allowedModelsIndent = 0
  const allowedModels = []
  let currentBlockItem = null

  function commitCurrentItem() {
    if (currentBlockItem && currentBlockItem.provider && currentBlockItem.model) {
      allowedModels.push({
        provider: currentBlockItem.provider,
        model: currentBlockItem.model,
      })
    }
    currentBlockItem = null
  }

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]
    // Strip trailing comment if outside quotes
    let line = rawLine
    const commentIdx = line.indexOf('#')
    if (commentIdx !== -1) {
      const beforeHash = line.slice(0, commentIdx)
      const singleQuotes = (beforeHash.match(/'/g) || []).length
      const doubleQuotes = (beforeHash.match(/"/g) || []).length
      if (singleQuotes % 2 === 0 && doubleQuotes % 2 === 0) {
        line = beforeHash
      }
    }

    if (!line.trim()) continue
    const indent = line.search(/\S/)
    const trimmed = line.trim()

    if (!inSelectionBlock) {
      if (/^subagent-model-selection:\s*$/.test(trimmed)) {
        inSelectionBlock = true
        selectionIndent = indent
      }
      continue
    }

    // Inside subagent-model-selection block
    if (indent <= selectionIndent && !trimmed.startsWith('-')) {
      // Exited block
      break
    }

    if (!inAllowedModels) {
      const enabledMatch = /^enabled:\s*(true|false)\b/i.exec(trimmed)
      if (enabledMatch) {
        enabled = enabledMatch[1].toLowerCase() === 'true'
        continue
      }
      if (/^allowedModels:\s*$/.test(trimmed)) {
        inAllowedModels = true
        allowedModelsIndent = indent
        continue
      }
    } else {
      // Inside allowedModels
      if (indent <= allowedModelsIndent && !trimmed.startsWith('-')) {
        commitCurrentItem()
        inAllowedModels = false
        const enabledMatch = /^enabled:\s*(true|false)\b/i.exec(trimmed)
        if (enabledMatch) {
          enabled = enabledMatch[1].toLowerCase() === 'true'
        }
        continue
      }

      // 1. Flow mapping list item: - { provider: example-provider, model: example-model }
      const flowMatch = /^-\s*\{([^}]+)\}/.exec(trimmed)
      if (flowMatch) {
        commitCurrentItem()
        const content = flowMatch[1]
        let prov = ''
        let mod = ''
        const parts = content.split(',')
        for (const part of parts) {
          const colonIdx = part.indexOf(':')
          if (colonIdx !== -1) {
            const k = part.slice(0, colonIdx).trim()
            const v = unquoteYaml(part.slice(colonIdx + 1).trim())
            if (k === 'provider') prov = v
            if (k === 'model') mod = v
          }
        }
        if (prov && mod) {
          allowedModels.push({ provider: prov, model: mod })
        }
        continue
      }

      // 2. Standard list item starting with '- '
      if (trimmed.startsWith('-')) {
        commitCurrentItem()
        const rest = trimmed.slice(1).trim()
        if (!rest) {
          currentBlockItem = {}
          continue
        }
        currentBlockItem = {}
        const colonIdx = rest.indexOf(':')
        if (colonIdx !== -1) {
          const k = rest.slice(0, colonIdx).trim()
          const v = unquoteYaml(rest.slice(colonIdx + 1).trim())
          if (k === 'provider') currentBlockItem.provider = v
          if (k === 'model') currentBlockItem.model = v
        }
        continue
      }

      // 3. Continuation lines for block list item (e.g. 'model: example-model')
      if (currentBlockItem) {
        const colonIdx = trimmed.indexOf(':')
        if (colonIdx !== -1) {
          const k = trimmed.slice(0, colonIdx).trim()
          const v = unquoteYaml(trimmed.slice(colonIdx + 1).trim())
          if (k === 'provider') currentBlockItem.provider = v
          if (k === 'model') currentBlockItem.model = v
          if (currentBlockItem.provider && currentBlockItem.model) {
            commitCurrentItem()
          }
        }
        continue
      }
    }
  }

  commitCurrentItem()

  return {
    enabled,
    allowedModels,
  }
}

/**
 * Validate requested routing against allowed models.
 *
 * @param {{ tier?: string, provider?: string, model?: string, reasoning_effort?: string }} routing
 * @param {{ enabled: boolean, allowedModels: Array<{ provider: string, model: string }> }} allowlist
 * @returns {{ ok: true, routing: object, degraded: boolean, note: string } | { ok: false, code: 'model_not_allowed', error: string }}
 */
export function validateRouting(routing, allowlist) {
  const tier = routing?.tier === 't2' ? 't2' : 't1'
  const tierDefault = CONTINUITY_TIERS[tier]
  const provider = typeof routing?.provider === 'string' && routing.provider.trim() ? routing.provider.trim() : null
  const model = typeof routing?.model === 'string' && routing.model.trim() ? routing.model.trim() : null

  if (provider === null && model === null) {
    return {
      ok: true,
      routing: {
        tier,
        provider: null,
        model: null,
        reasoning_effort: routing?.reasoning_effort ?? tierDefault.reasoning_effort,
      },
      degraded: false,
      note: '',
    }
  }

  if (!allowlist || !allowlist.enabled || !Array.isArray(allowlist.allowedModels) || allowlist.allowedModels.length === 0) {
    return {
      ok: true,
      routing: { ...tierDefault },
      degraded: true,
      note: '模型白名单未启用或配置为空，已降级使用当前会话默认模型配置',
    }
  }

  const isAllowed = allowlist.allowedModels.some(
    (m) => m.provider === provider && m.model === model,
  )

  if (isAllowed) {
    return {
      ok: true,
      routing,
      degraded: false,
      note: '',
    }
  }

  const allowedListStr = allowlist.allowedModels
    .map((m) => `${m.provider}/${m.model}`)
    .join('、')

  return {
    ok: false,
    code: 'model_not_allowed',
    error: `请求的模型 ${provider}/${model} 不在允许的模型白名单中。当前允许的模型：${allowedListStr}`,
  }
}
