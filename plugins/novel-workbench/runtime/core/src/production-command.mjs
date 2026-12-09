const NUMERIC_WORDS = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
}

export class ProductionCommandError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ProductionCommandError'
    this.code = code
  }
}

function parseCount(value) {
  if (/^\d+$/.test(value)) return Number(value)
  if (value === '十') return 10
  if (value.length === 1 && NUMERIC_WORDS[value]) return NUMERIC_WORDS[value]
  if (value.length === 2 && value[0] === '十' && NUMERIC_WORDS[value[1]]) return 10 + NUMERIC_WORDS[value[1]]
  if (value.length === 2 && NUMERIC_WORDS[value[0]] && value[1] === '十') return NUMERIC_WORDS[value[0]] * 10
  if (value.length === 3 && NUMERIC_WORDS[value[0]] && value[1] === '十' && NUMERIC_WORDS[value[2]]) {
    return NUMERIC_WORDS[value[0]] * 10 + NUMERIC_WORDS[value[2]]
  }
  throw new ProductionCommandError('invalid_number', `无法解析数量：${value}`)
}

function episodeId(value) {
  const number = parseCount(value)
  if (!Number.isInteger(number) || number < 1 || number > 99) {
    throw new ProductionCommandError('invalid_episode', '集数必须在 1 到 99 之间')
  }
  return `ep${String(number).padStart(2, '0')}`
}

function shotIds(start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end - start > 19) {
    throw new ProductionCommandError('invalid_shot_range', '镜头范围必须是 1 到 20 个连续镜头')
  }
  return Array.from({ length: end - start + 1 }, (_, index) => `shot-${String(start + index).padStart(3, '0')}`)
}

export function parseProductionCommand(text) {
  const sourceText = typeof text === 'string' ? text.trim() : ''
  if (!sourceText) throw new ProductionCommandError('empty_command', 'Chat 指令不能为空')
  if (!/(?:\bH3\b|Ref2VA)/i.test(sourceText)) {
    throw new ProductionCommandError('missing_h3_mode', '指令必须明确使用 H3 或 Ref2VA')
  }
  if (!/(?:生成|生产|render|generate)/i.test(sourceText)) {
    throw new ProductionCommandError('missing_generation_intent', '指令必须明确生成视频')
  }
  const episodeMatch = /第\s*(\d+|[一二两三四五六七八九十]+)\s*集/i.exec(sourceText)
  if (!episodeMatch) throw new ProductionCommandError('missing_episode', '指令缺少第几集')
  const episode = episodeId(episodeMatch[1])

  let start
  let end
  const rangeMatch = /镜头\s*(\d+|[一二两三四五六七八九十]+)\s*(?:到|至|-|~)\s*(\d+|[一二两三四五六七八九十]+)/i.exec(sourceText)
  if (rangeMatch) {
    start = parseCount(rangeMatch[1])
    end = parseCount(rangeMatch[2])
  } else {
    const prefixMatch = /前\s*(\d+|[一二两三四五六七八九十]+)\s*(?:个|部)?\s*镜头/i.exec(sourceText)
    const singleMatch = /镜头\s*(\d+|[一二两三四五六七八九十]+)(?!\s*(?:到|至|-|~))/i.exec(sourceText)
    if (prefixMatch) {
      start = 1
      end = parseCount(prefixMatch[1])
    } else if (singleMatch) {
      start = parseCount(singleMatch[1])
      end = start
    } else {
      throw new ProductionCommandError('missing_shot_range', '指令缺少镜头范围')
    }
  }
  const ids = shotIds(start, end)
  return {
    schema: 'novel.production-command.v1',
    mode: 'h3_ref2va',
    episode_id: episode,
    shot_start: start,
    shot_end: end,
    shot_ids: ids,
    source_text: sourceText,
    confirmation_required: true,
  }
}
