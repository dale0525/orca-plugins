// Novel Workbench workbench V2 — novel chapter editor view.
//
// A chapter file is Frontmatter plus prose. Rendering the raw file buries the
// writing, so the editor presents the prose as the editing surface and folds the
// metadata into a structured form above it (the two are physically
// separated in the UI but composed by the Host on save).

/**
 * Where the open event sits in its unit and in the book, as the frame's 翻篇 band.
 *
 * The frame puts this band directly above the prose because an event is not a
 * standalone document: it is one sentence of an outline, written in order, and the
 * writer's next move is almost always the event before or after it. Opening 卷与章
 * and hunting the row again to do that is the cost this band removes.
 *
 * Everything comes from the Host's own projection (`outline_events`): the same
 * records, in the same order, that the outline tree draws — so the band can never
 * point at an event the tree does not show, and a rewritten outline moves both.
 *
 * @param {{project: object, filePath: string, onOpenEvent?: Function}} props - the
 *   work, the open event, and the route that opens another one.
 * @returns {object|null} React element, or null when this is not an outline event.
 */
function EventPager({ project, filePath, onOpenEvent }) {
  const declared = Array.isArray(project && project.outline_events && project.outline_events.units)
    ? project.outline_events.units
    : []
  // The Host projects units sorted by `volume_id` as a STRING, which is a stable
  // grouping but not reading order: vol_blowup_clearing sorts before vol_leaving_crypto
  // and vol_demo, so the first event of 示例作品 came out as 事件 35 / 108. The
  // blueprint's own `order` is the book's order, so the band re-sorts by it and falls
  // back to the projected position for a unit whose volume it cannot find.
  const volumeOrder = new Map()
  const declaredVolumes = Array.isArray(project && project.volumes) ? project.volumes : []
  declaredVolumes.forEach((volume, index) => {
    if (volume && typeof volume.id === 'string') {
      volumeOrder.set(volume.id, Number.isFinite(Number(volume.order)) ? Number(volume.order) : index)
    }
  })
  const units = declared
    .map((unit, index) => ({ unit, index }))
    .sort((a, b) => {
      const orderOf = (row) => (volumeOrder.has(row.unit.volume_id) ? volumeOrder.get(row.unit.volume_id) : Number.MAX_SAFE_INTEGER)
      return orderOf(a) - orderOf(b)
        || Number(a.unit.order || 0) - Number(b.unit.order || 0)
        || a.index - b.index
    })
    .map((row) => row.unit)
  // The flat reading order: every unit's events in the order the tree draws them.
  const flat = []
  units.forEach((unit) => {
    (Array.isArray(unit.events) ? unit.events : []).forEach((event) => flat.push({ unit, event }))
  })
  const at = flat.findIndex((row) => row.event.path === filePath)
  if (at < 0) return null
  const current = flat[at]
  const previous = at > 0 ? flat[at - 1] : null
  const next = at < flat.length - 1 ? flat[at + 1] : null
  // An event's name is its outline sentence — it has no title of its own — so the
  // labels are that sentence, truncated by the band rather than rewritten here.
  const step = (row, direction) => {
    if (!row) return null
    const written = row.event.status === 'written'
    return h('button', {
      type: 'button',
      className: 'group flex items-center gap-1.5 px-2 py-1 rounded border border-line bg-bg '
        + 'hover:bg-raised hover:border-line text-xs transition-colors text-left min-w-0 flex-1 basis-[7rem]',
      'data-dn-event-step': direction,
      onClick: () => onOpenEvent && onOpenEvent(row.event.path),
    },
      direction === 'prev'
        ? h('span', { className: 'w-3.5 h-3.5 text-ink-3 group-hover:text-ink flex-none flex' }, h(Icon, { name: 'chevronLeft', size: 14 }))
        : null,
      h('div', { className: 'min-w-0 flex flex-col gap-0.5' },
        h('div', { className: 'text-[10px] text-ink-3 leading-none flex items-center gap-1 whitespace-nowrap ' + (direction === 'prev' ? '' : 'justify-end') },
          direction === 'prev' ? h('span', { className: 'whitespace-nowrap' }, '上一篇') : null,
          h('span', { className: (written ? 'text-ok font-medium' : 'text-warn font-medium') + ' whitespace-nowrap' }, written ? '完稿' : '待写'),
          direction === 'prev' ? null : h('span', { className: 'whitespace-nowrap' }, '下一篇'),
        ),
        h('div', { className: 'text-ink-2 group-hover:text-ink font-medium truncate leading-tight' }, row.event.outline_text),
      ),
      direction === 'next'
        ? h('span', { className: 'w-3.5 h-3.5 text-ink-3 group-hover:text-ink flex-none flex' }, h(Icon, { name: 'chevronRight', size: 14 }))
        : null,
    )
  }
  // The band is one row that has to survive the workbench's real width (measured:
  // 612px). With the unit steps gone it holds three things — the previous event, the
  // position, the next event — and the two steps are the only shrinkable ones.
  return h('div', {
    className: 'h-11 px-2 flex items-center gap-1.5 border-b border-line bg-panel flex-none overflow-hidden',
    'data-dn-event-pager': 'true',
  },
    step(previous, 'prev'),
    // 正在执笔 is the band's centre: which event of how many, and where it stands.
    // It keeps its width while the two steps give theirs up, because it is the one
    // thing here that cannot be shortened without losing the position. It drops the
    // outline sentence, which the identity band immediately below states in full.
    h('div', { className: 'flex items-center gap-1.5 px-2 py-1 rounded bg-raised border border-accent/40 text-xs flex-none' },
      h('span', { className: 'w-1.5 h-1.5 rounded-full bg-accent flex-none' }),
      h('span', { className: 'text-[10px] text-accent font-medium leading-none whitespace-nowrap' },
        '正在执笔 ' + (at + 1) + ' / ' + flat.length),
    ),
    step(next, 'next'),
  )
}

/**
 * A small integer as the ordinal a Chinese page reads: 1 → 一, 12 → 十二.
 *
 * Only the levels a book actually has are needed (卷 and 单元), so this covers 1–99
 * and falls back to the digits beyond that rather than pretending to know more.
 * @param {number} value - the ordinal.
 * @returns {string} its reading.
 */
function chineseOrdinal(value) {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n) || n <= 0 || n > 99) return String(value)
  if (n < 10) return digits[n]
  const tens = Math.trunc(n / 10)
  const ones = n % 10
  return (tens === 1 ? '' : digits[tens]) + '十' + (ones === 0 ? '' : digits[ones])
}

/**
 * Locate the open event's unit and event record, or null when the path is not an event
 * of this work. The declaration card and the identity band both need the record, and
 * neither may guess it: an event file carries only `unit_id` and `ordinal`.
 *
 * @param {object} project - the work record.
 * @param {string} filePath - the open event's path.
 * @returns {{unit: object, event: object}|null} the event and the unit holding it.
 */
function findOutlineEvent(project, filePath) {
  const units = Array.isArray(project && project.outline_events && project.outline_events.units)
    ? project.outline_events.units
    : []
  for (const unit of units) {
    const events = Array.isArray(unit.events) ? unit.events : []
    const found = events.find((row) => row && row.path === filePath)
    if (found) return { unit, event: found }
  }
  return null
}

/**
 * Where the open event sits in the book, resolved from the Host's own projections.
 *
 * The page names three levels above the prose — 第 N 卷 · 卷名, 单元 N · 单元名, and
 * the event itself — because an event file carries only `unit_id` and `ordinal`. The
 * client cannot read the outline itself (it has no YAML parser by design), so every
 * name here comes from `volumes` and `outline_events`.
 *
 * @param {object} project - the work record.
 * @param {string} filePath - the open event's path.
 * @returns {{volume: object|null, unit: object|null, event: object|null,
 *   index: number, total: number}} the resolved chain.
 */
function eventContext(project, filePath) {
  const units = Array.isArray(project && project.outline_events && project.outline_events.units)
    ? project.outline_events.units
    : []
  const volumes = Array.isArray(project && project.volumes) ? project.volumes : []
  let found = null
  let index = -1
  units.forEach((unit) => {
    (Array.isArray(unit.events) ? unit.events : []).forEach((event) => {
      if (event.path !== filePath) return
      found = { unit, event }
      index = units.indexOf(unit)
    })
  })
  if (!found) return { volume: null, unit: null, event: null, index: -1, total: units.length }
  const volume = volumes.find((row) => row && row.id === found.unit.volume_id) || null
  return { volume, unit: found.unit, event: found.event, index, total: units.length }
}

/**
 * The event page's identity block: the three level chips, the outline sentence as the
 * page's title, and the file's own word count and actions beside it.
 *
 * Frame 24 draws this as the top of the prose column, separated from the prose by a
 * hairline. It is not the editor header (which holds the save state and actions): the
 * frame treats "what am I writing" and "how is the file doing" as two different bands,
 * and collapsing them left the page titled with a file name.
 *
 * @param {{project: object, filePath: string, actions?: object, wordCount?: number}}
 *   props - the work, the open event, its file actions, and the live word count.
 * @returns {object|null} the band, or null when this is not an outline event.
 */
function EventIdentity({ project, filePath, actions = null, wordCount = 0 }) {
  const context = eventContext(project, filePath)
  if (!context.unit) return null
  const volumeNumber = context.volume && Number.isFinite(Number(context.volume.order))
    ? Number(context.volume.order)
    : null
  const unitNumber = Number.isFinite(Number(context.unit.order)) ? Number(context.unit.order) : null
  // A volume's title often already opens with its own ordinal ("第二卷 真主体"), so
  // the ordinal is prepended only when the title does not carry one.
  const volumeTitle = String((context.volume && context.volume.title) || '')
  const volumeLabel = volumeNumber !== null
    ? (/^第[一二三四五六七八九十百零\d]+卷/.test(volumeTitle)
      ? volumeTitle
      : '第' + chineseOrdinal(volumeNumber) + '卷·' + volumeTitle)
    : null
  const unitLabel = unitNumber !== null
    ? '单元' + chineseOrdinal(unitNumber) + '·' + String(context.unit.title || '')
    : null
  const event = context.event
  // The line under the heading. A file with a `short_title` no longer prints the
  // outline sentence as the title, and that sentence is the event's own one-line
  // description — it is the right thing to keep under a short name. Deliberately
  // NOT the unit's `summary`: that describes the whole unit (a dozen events) and
  // would repeat on every event page in it.
  const eventSummary = event && event.short_title ? String(event.outline_text || '') : ''
  return h('div', { className: 'dn-event-identity', 'data-dn-event-identity': 'true' },
    // The three levels are one context line, not three stacked chips: on a phone the
    // 事件 chip wrapped to a line of its own and spent a whole row saying "1".
    h('div', { className: 'dn-event-chips' },
      volumeLabel ? h('span', { className: 'dn-event-chip bg-kind-character/10 text-kind-character border-kind-character/20' }, volumeLabel) : null,
      unitLabel ? h('span', { className: 'dn-event-chip bg-violet/10 text-violet border-violet/20' }, unitLabel) : null,
      h('span', { className: 'dn-event-chip bg-accent/10 text-accent border-accent/20' },
        '事件 ' + String(event ? event.ordinal : 1)),
    ),
    // The heading and the file's controls share a row only when the panel is wide
    // enough to hold both. The heading is the outline sentence, and that sentence is
    // a whole paragraph — 109 characters in the first event of 示例作品. Side by side
    // with the actions it was handed 335px of a 610px band and grew 168px tall, which
    // on a phone left the prose a 245px window: the writer could not scroll the
    // manuscript because the title had eaten the screen. Stacked, the heading takes
    // the full width it needs and the controls get their own line.
    h('div', { className: 'dn-event-head' },
      h('h1', { className: 'dn-event-title', 'data-dn-event-title': 'true' },
        h('span', { className: 'block' }, event ? (event.short_title || event.outline_text) : ''),
      ),
      // The frame puts a status readout at the right of this row. Here it is the word
      // count plus the file's three actions: they act on the file this band names, and
      // the 翻篇 band above is navigation only.
      h('div', { className: 'dn-event-head-actions' },
        h('span', { className: 'text-xs font-mono text-ink-2' }, wordCount + ' 字'),
        actions,
      ),
    ),
    // What the event is about, under its title. Frame 24 puts one sentence here.
    // Only shown when the heading is a short name — otherwise the sentence already
    // IS the heading and this line would print it twice.
    eventSummary
      ? h('p', { className: 'dn-event-summary' }, eventSummary)
      : null,
  )
}

/**
 * What differs between the two prose surfaces this editor serves.
 *
 * A chapter and an outline event are both Frontmatter-plus-body documents edited the
 * same way, so they share one editor rather than forking a second one that would
 * drift. Only these things are not shared.
 */
const PROSE_SURFACES = {
  chapter: {
    ariaLabel: '小说编辑器',
    bodyAria: '章节正文',
    noun: '章节',
    saveKind: 'chapter',
    emptyNote: '本章还没有正文可朗读。',
  },
  event: {
    ariaLabel: '事件正文编辑器',
    bodyAria: '事件正文',
    noun: '事件',
    saveKind: 'event',
    emptyNote: '本事件还没有正文可朗读。',
  },
}

/**
 * How long the prose must sit untouched before it is written back.
 *
 * The prose is written one event at a time and an event file is small, so a write
 * is cheap; two seconds is about one thought-pause, which is the moment a sentence
 * is finished and the next one is not yet started. The manual 保存 stays as the
 * explicit "write it now" action.
 */
const AUTOSAVE_DELAY_MS = 2000

/**
 * Compare two Frontmatter objects for the purpose of "is this dirty".
 *
 * Order-insensitive and structural, because the Host may legitimately return keys
 * in the document's order while the form built them in field order. A JSON string
 * comparison would report a spurious edit on every load.
 * @param {object} left - first record.
 * @param {object} right - second record.
 * @returns {boolean} true when they describe the same values.
 */
function sameFrontmatter(left, right) {
  const a = left && typeof left === 'object' ? left : {}
  const b = right && typeof right === 'object' ? right : {}
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null)) return false
  }
  return true
}

/** Describe a Host YAML error for display, with its line when it has one. */
function describeYamlError(errors) {
  const list = Array.isArray(errors) ? errors : []
  if (list.length === 0) return '语法错误'
  const first = list[0]
  return first.line === null || first.line === undefined
    ? String(first.message || '语法错误')
    : '第 ' + first.line + ' 行：' + String(first.message || '语法错误')
}

/**
 * The name each `story_events` reference is written as, resolved against the Bible
 * summary the Host attaches to every project record (`src/index.js:371`
 * `buildBibleSummary`).
 *
 * A reference that the summary cannot resolve is printed as the raw id rather than
 * dropped or blanked: `buildBibleSummary` caps its lists at 50 rows, so a long work
 * legitimately has ids the summary does not carry, and an id the writer can still
 * search for beats a row that reads empty.
 *
 * @param {object} project - the project record, carrying `bible_summary`.
 * @returns {{entities: Map<string, string>, threads: Map<string, string>}} id → name.
 */
function storyEventReferenceIndex(project) {
  const summary = (project && project.bible_summary) || {}
  const entities = new Map()
  for (const row of Array.isArray(summary.entities) ? summary.entities : []) {
    if (row && row.id && row.name) entities.set(String(row.id), String(row.name))
  }
  const threads = new Map()
  for (const row of Array.isArray(summary.foreshadowing) ? summary.foreshadowing : []) {
    if (row && row.id && row.text) threads.set(String(row.id), String(row.text))
  }
  return { entities, threads }
}

// The voice the writer picked for 听书. A device preference rather than a work
// setting: the same voice should read every chapter of every work on this machine.
const SPEECH_VOICE_KEY = 'NOVEL_WORKBENCH_SPEECH_VOICE'

// The speeds 听书 offers, and the one it keeps. Same reasoning as the voice: how fast
// this writer likes to be read to is a property of the reader, not of the work.
const SPEECH_RATES = [1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const SPEECH_RATE_KEY = 'NOVEL_WORKBENCH_SPEECH_RATE'

function readSpeechRate() {
  try {
    if (typeof localStorage === 'undefined') return 1
    const stored = Number(localStorage.getItem(SPEECH_RATE_KEY))
    return SPEECH_RATES.includes(stored) ? stored : 1
  } catch {
    return 1
  }
}

function writeSpeechRate(rate) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(SPEECH_RATE_KEY, String(rate))
  } catch {
    // A full or blocked localStorage must not silence the reader.
  }
}

function readSpeechVoiceName() {
  try {
    if (typeof localStorage === 'undefined') return ''
    return String(localStorage.getItem(SPEECH_VOICE_KEY) || '')
  } catch {
    return ''
  }
}

function writeSpeechVoiceName(name) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(SPEECH_VOICE_KEY, name)
  } catch {
    // A full or blocked localStorage must not silence the reader.
  }
}

/**
 * The natural Chinese voices this browser offers.
 *
 * Only natural voices are offered. A local SAPI voice reads every character in one
 * flat tone, which is the reading the writer is trying to get away from, so listing
 * it would only put a worse choice next to the good one. A browser that offers none
 * gets no picker at all, and the reader keeps whatever default it had.
 *
 * @param {object|null} engine - `window.speechSynthesis`, or null without one.
 * @returns {Array<object>} the voices, as the picker's options.
 */
function useNaturalChineseVoices(engine) {
  const [voices, setVoices] = React.useState([])
  React.useEffect(() => {
    if (!engine) return undefined
    const refresh = () => setVoices(
      (typeof engine.getVoices === 'function' ? engine.getVoices() : [])
        .filter((voice) => /^zh/i.test(voice.lang) && /natural/i.test(voice.name)),
    )
    refresh()
    // Chrome answers the first call with an empty list and announces the real one
    // on `voiceschanged`; without the listener the picker would stay empty on the
    // first chapter opened after a page load.
    if (typeof engine.addEventListener !== 'function') return undefined
    engine.addEventListener('voiceschanged', refresh)
    return () => engine.removeEventListener('voiceschanged', refresh)
  }, [engine])
  return voices
}

/**
 * Drive the system speech service over a chapter's speakable blocks.
 *
 * @param {Array<{text: string}>} blocks - the chapter's speakable blocks.
 * @param {{resolveStart?: Function}} [options] - `resolveStart` answers with the
 *   speakable block the reading should begin at, asked once per run: the writer
 *   leaves the caret where they want to be read from, so the start is a property
 *   of the moment 听书 is pressed rather than of the page.
 * @returns {object} phase, index, support, the voice and speed pickers, and the controls.
 */
function useChapterSpeech(blocks, options = {}) {
  const resolveStart = typeof options.resolveStart === 'function' ? options.resolveStart : () => 0
  const [phase, setPhase] = React.useState('idle')
  const [index, setIndex] = React.useState(0)
  // The browser still delivers the `onend` of an utterance that was cancelled, so
  // every run carries a token: without it, 停止 would be followed by the next
  // block being read to a writer who asked for silence.
  const runRef = React.useRef(0)
  const engineRef = React.useRef(null)
  if (engineRef.current === null && typeof window !== 'undefined' && window.speechSynthesis) {
    engineRef.current = { engine: window.speechSynthesis, Utterance: window.SpeechSynthesisUtterance }
  }

  React.useEffect(() => () => {
    // Speech outlives the DOM. Closing the workbench unmounts this view, and
    // without the cancel the writer would hear the chapter they just left.
    if (engineRef.current) engineRef.current.engine.cancel()
  }, [])

  const voices = useNaturalChineseVoices(engineRef.current && engineRef.current.engine)
  const [pickedVoice, setPickedVoice] = React.useState(readSpeechVoiceName)
  // A saved name is only a preference: the device it was picked on is not
  // necessarily the device reading now, and a voice that is gone must fall back to
  // one that is here rather than silence the reader.
  const voiceName = voices.some((voice) => voice.name === pickedVoice)
    ? pickedVoice
    : (voices.length > 0 ? voices[0].name : '')

  const selectVoice = (name) => {
    setPickedVoice(name)
    writeSpeechVoiceName(name)
  }

  const [rate, setRate] = React.useState(readSpeechRate)
  // A ref as well as state: the run continues through the `onend` closures of the
  // utterances already queued behind the current one, and those were built in an
  // earlier render. Reading the speed from the ref is what lets a change apply to
  // every block still to come instead of to the one the writer happened to be on.
  const rateRef = React.useRef(rate)

  const selectRate = (next) => {
    if (!SPEECH_RATES.includes(next)) return
    rateRef.current = next
    setRate(next)
    writeSpeechRate(next)
    // A rate cannot be changed under an utterance that is already speaking, so the
    // block being read is cut off and spoken again at the new speed: pausing the run
    // to change speed and forgetting to resume would be the worse surprise.
    if (phase === 'speaking' || phase === 'paused') {
      runRef.current += 1
      engineRef.current.engine.cancel()
      setPhase('speaking')
      speakAt(runRef.current, index)
    }
  }

  const speakAt = (token, at) => {
    setIndex(at)
    if (at >= blocks.length) {
      setPhase('idle')
      return
    }
    const utterance = new engineRef.current.Utterance(blocks[at])
    // `lang` decides which voice the browser reaches for when no voice is set. The
    // host page is `<html lang="en">`, so an unset utterance reads Chinese prose in
    // an English voice; naming the language is what keeps that from happening.
    utterance.lang = 'zh-CN'
    const voice = voices.find((item) => item.name === voiceName)
    if (voice) utterance.voice = voice
    utterance.rate = rateRef.current
    utterance.onend = () => { if (runRef.current === token) speakAt(token, at + 1) }
    engineRef.current.engine.speak(utterance)
  }

  const stop = () => {
    runRef.current += 1
    engineRef.current.engine.cancel()
    setPhase('idle')
    setIndex(0)
  }

  React.useEffect(() => {
    // Reading stops once the prose under it changes: the block boundaries this run
    // was reading no longer describe what is on screen, and carrying on would read
    // a sentence the writer has already rewritten. An idle reader has nothing to
    // stop, and cancelling then would silence speech it never started.
    if (phase === 'idle') return
    stop()
    // Keyed on the words, not on the array: an equal chapter must not stop the
    // reading, and `blocks` is a fresh array on every parse.
  }, [blocks.join('\u0000')])

  const toggle = () => {
    if (phase === 'idle') {
      runRef.current += 1
      setPhase('speaking')
      // Asked at the moment 听书 is pressed, not when the page opened: the caret may
      // have moved since, and that is the place the writer means.
      const start = Number(resolveStart())
      speakAt(runRef.current, Number.isFinite(start) && start > 0 ? start : 0)
    } else if (phase === 'paused') {
      engineRef.current.engine.resume()
      setPhase('speaking')
    } else {
      engineRef.current.engine.pause()
      setPhase('paused')
    }
  }

  return {
    phase,
    index,
    supported: Boolean(engineRef.current),
    active: phase !== 'idle',
    voices,
    voiceName,
    selectVoice,
    rate,
    rates: SPEECH_RATES,
    selectRate,
    toggle,
    stop,
  }
}

/**
 * The 听书 control band above the chapter prose.
 * @param {{blocks: string[], loading: boolean, speech: object}} props - speakable
 *   blocks, whether the chapter body has not arrived yet, and the reader state
 *   from `useChapterSpeech`.
 * @returns {object} React element.
 */
function ChapterReader({ blocks, loading, speech, emptyNote }) {
  const { phase, index, supported, active, voices, voiceName, selectVoice, rate, rates, selectRate, toggle, stop } = speech
  const barClass = 'h-9 px-4 md:px-6 bg-panel/70 border-b border-line flex items-center justify-between text-xs text-ink-2 flex-shrink-0'

  // `draft` is empty for the moment between opening a chapter and the Host answering
  // with its body. Drawing the bar then would flash a "no prose here" note over every
  // chapter the writer opens, so that window shows nothing at all.
  if (loading && blocks.length === 0) return null

  // A brand-new chapter holds frontmatter and no prose. Offering 听书 there would give
  // the writer a button whose only effect is a progress readout of "第 1 / 0 段", so the
  // bar says what is actually true instead.
  const unavailable = !supported
    ? '当前浏览器不支持系统朗读服务。'
    : (blocks.length === 0 ? emptyNote : '')
  if (unavailable) {
    return h('div', { className: barClass, 'data-dn-reader-bar': 'true' },
      h('span', { className: 'flex items-center gap-1.5 text-ink-3' },
        h(Icon, { name: 'voices', size: 14 }),
        unavailable,
      ),
    )
  }

  // Frame 16's secondary toolbar draws its mode switches as an icon plus a label
  // in this exact shape, so 听书 sits in the same family as 聚焦排版 and 打字机滚动.
  const modeButton = 'flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors'

  return h('div', { className: barClass, 'data-dn-reader-bar': 'true' },
    h('div', { className: 'flex items-center gap-2' },
      h('button', {
        type: 'button',
        className: 'appearance-none ' + modeButton + ' '
          + (active ? 'bg-raised text-accent' : 'text-ink-2 hover:text-ink hover:bg-raised'),
        'aria-pressed': active ? 'true' : 'false',
        onClick: toggle,
      },
        h(Icon, { name: phase === 'speaking' ? 'pause' : 'play', size: 14 }),
        h('span', null, phase === 'idle' ? '听书' : (phase === 'paused' ? '继续' : '暂停')),
      ),
      active
        ? h('button', {
          type: 'button',
          className: 'appearance-none ' + modeButton + ' text-ink-2 hover:text-ink hover:bg-raised',
          onClick: stop,
        },
          h(Icon, { name: 'stop', size: 14 }),
          h('span', null, '停止'),
        )
        : null,
    ),
    active
      ? h('span', {
        className: 'text-[11px] text-ink-3 font-mono',
        'data-dn-reader-progress': 'true',
      }, '第 ' + (index + 1) + ' / ' + blocks.length + ' 段')
      : null,
    voices.length > 0
      ? h('select', {
        className: 'appearance-none bg-transparent text-[11px] text-ink-2 hover:text-ink cursor-pointer max-w-[13rem] truncate focus:outline-none',
        'aria-label': '朗读音色',
        'data-dn-reader-voice': 'true',
        value: voiceName,
        onChange: (event) => selectVoice(event.target.value),
      }, voices.map((voice) => h('option', { key: voice.name, value: voice.name }, voice.name)))
      : null,
    // The speed sits beside the voice because the two are the same kind of thing: how
    // this device reads to this writer, not what the chapter says.
    h('select', {
      className: 'appearance-none bg-transparent text-[11px] text-ink-2 hover:text-ink cursor-pointer focus:outline-none font-mono',
      'aria-label': '朗读速度',
      'data-dn-reader-rate': 'true',
      value: String(rate),
      onChange: (event) => selectRate(Number(event.target.value)),
    }, rates.map((value) => h('option', { key: String(value), value: String(value) }, value + 'x'))),
  )
}

function NovelView({ sessionId, project, filePath = (project && project.first_chapter_path) || '', onStatus, insertRequest = null, label, surface = 'chapter', seed = null, onOpenEvent = null, externalFileEvent = null }) {
  const spec = PROSE_SURFACES[surface] || PROSE_SURFACES.chapter
  const [snapshot, setSnapshot] = React.useState(null)
  const [draft, setDraft] = React.useState('')
  const [recovery, setRecovery] = React.useState(null)
  // A live file event that arrived while the buffer was dirty. It never touches
  // the DOM or the draft: it only offers the writer the existing conflict route.
  const [externalBanner, setExternalBanner] = React.useState(null)
  // Composition is tracked in a ref (it must not re-render per keystroke), so this
  // counter is the render-visible "composition ended, re-run the external check"
  // signal for the effect below.
  const [externalTick, setExternalTick] = React.useState(0)
  const [status, setStatus] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [lastInsertToken, setLastInsertToken] = React.useState('')
  // The prose has one surface, and it is the editable one: the body is prose, not
  // Markdown, so there is nothing for a preview to render that the surface does not
  // already show. `surfaceDoc.html` is the region's children as React writes them;
  // it changes only when something outside the editor replaced the body, which is
  // what keeps typing from rewriting the DOM under the caret.
  const [surfaceDoc, setSurfaceDoc] = React.useState({ rev: 0, html: '' })
  // The stored AI verdict for this event and the month's remaining allowance. Both
  // come from one GET when the event opens; the GET spends no tokens, so opening a
  // document is free and a verdict the writer paid for is still on screen.
  const [zhuque, setZhuque] = React.useState({ result: null, quota: null })
  const [zhuqueNotice, setZhuqueNotice] = React.useState('')
  // The editable region is a DOM the browser owns; these are the handles onto it.
  // A ref rather than state, because assigning a new element must not re-render.
  const proseRootRef = React.useRef(null)
  // The body the DOM currently holds, with the whitespace around it. `readSurface`
  // records what it read here, so the reconcile effect can tell "the writer typed
  // this" from "something else replaced it" and only rewrite in the second case.
  const surfaceRef = React.useRef({ body: '', lead: '', trail: '' })
  const composingRef = React.useRef(false)
  const [requestState] = React.useState({ current: 0 })
  const lastReportedStatusRef = React.useRef('')
  // An autosave that has been triggered but whose `busy` has not reached the next
  // render yet would otherwise let a second timer start a second write. A ref is
  // readable immediately, so the overlap is refused here rather than a render late.
  const autosavingRef = React.useRef(false)
  // The last external event this editor has fully handled. Without it the effect
  // would re-run on every snapshot/busy change and re-request a file whose disk
  // version has already moved past the event hash, forever.
  const handledExternalEventRef = React.useRef(null)

  // the Client submits `frontmatterData` as an object and the Host
  // composes the YAML. Holding the metadata as structured data — rather than as a
  // block of text it re-emits on save — is what lets the form edit individual
  // fields without the Client ever serialising YAML, and lets the Host preserve
  // comments and key order it alone can see.
  const [frontmatterData, setFrontmatterData] = React.useState({})
  const [initialFrontmatter, setInitialFrontmatter] = React.useState({})
  // The Host serves the body; the editor never derives it. `snapshot.body` is
  // therefore required, and a snapshot without one is treated as unloadable
  // rather than silently re-split here.
  const originalBody = snapshot && typeof snapshot.body === 'string' ? snapshot.body : ''
  const dirty = Boolean(snapshot && (draft !== originalBody || !sameFrontmatter(frontmatterData, initialFrontmatter)))
  // The exact buffer state a save was last attempted for. A failed attempt must not
  // be retried on its own: a schema error or a version conflict fails identically
  // every time, so retrying every two seconds would hammer the Host forever and
  // keep overwriting the failure message the writer is reading. The next attempt
  // waits for the buffer to actually change.
  const lastAttemptedRef = React.useRef(null)
  const attemptKey = filePath + '\u0000' + draft + '\u0000' + JSON.stringify(frontmatterData)

  const loadSnapshot = React.useCallback(async (preserveDirty) => {
    if (!filePath) return false
    const requestId = ++requestState.current
    setBusy(true)
    try {
      const { response, value } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } }, '文件读取')
      if (requestId !== requestState.current) return false
      if (!response.ok) {
        // An outline event with no prose yet has no file: the writer is opening a
        // document that does not exist in order to write it. The seed is the
        // Frontmatter the Host's projection already decided (unit, ordinal, bound
        // sentence), so the editor can create the file on first save rather than
        // making the writer construct its address by hand.
        if (response.status === 404 && seed) {
          setSnapshot({ path: filePath, content: '', version: null, data: seed, body: '' })
          setDraft('')
          setFrontmatterData(seed)
          setInitialFrontmatter(seed)
          setRecovery(null)
          setStatus('尚未开始，写下这个事件的正文')
          return false
        }
        throw new Error(value.error || 'file request failed')
      }
      // The Host serves `data` (parsed Frontmatter) and `body` (the prose) beside
      // the raw text. Re-splitting the text here would be the Client doing the
      // Host's job, and would silently disagree the moment the Frontmatter holds
      // a construct the Client's own splitter does not understand.
      if (value.data === null && value.yaml_error) {
        setSnapshot(null)
        setDraft('')
        setRecovery(null)
        setStatus('本' + spec.noun + ' Frontmatter 无法解析，已保留原文件：' + describeYamlError(value.yaml_error))
        return false
      }
      if (typeof value.data !== 'object' || value.data === null) {
        setSnapshot(null)
        setDraft('')
        setRecovery(null)
        setStatus('当前 Host 未提供结构化 Frontmatter，无法安全编辑本' + spec.noun + '。')
        return false
      }
      if (typeof value.body !== 'string') {
        setSnapshot(null)
        setDraft('')
        setRecovery(null)
        setStatus('当前 Host 未提供' + spec.noun + '正文，无法安全编辑本' + spec.noun + '。')
        return false
      }
      const remoteBody = value.body
      if (preserveDirty && snapshot && value.version !== snapshot.version) {
        setRecovery({
          local: draft,
          localFrontmatter: frontmatterData,
          remote: remoteBody,
          remoteFrontmatter: value.data,
          remoteVersion: value.version,
          remoteContent: value.content,
        })
        setStatus('磁盘内容已更新，先处理冲突再覆盖。')
      } else {
        setSnapshot(value)
        setDraft(remoteBody)
        setFrontmatterData(value.data)
        setInitialFrontmatter(value.data)
        setRecovery(null)
        setStatus('已加载')
      }
      return true
    } catch (reason) {
      if (requestId === requestState.current) setStatus('读取失败：' + String(reason && reason.message ? reason.message : reason))
      return false
    } finally {
      if (requestId === requestState.current) setBusy(false)
    }
  }, [sessionId, filePath, requestState, snapshot, draft, frontmatterData, seed, spec])

  React.useEffect(() => {
    requestState.current += 1
    lastReportedStatusRef.current = ''
    setSnapshot(null)
    setDraft('')
    setRecovery(null)
    setExternalBanner(null)
    handledExternalEventRef.current = null
    setLastInsertToken('')
    setStatus('正在读取' + spec.noun + '…')
    loadSnapshot(false)
    return () => { requestState.current += 1 }
  }, [filePath])

  // Layer 3 of the SSE anti-loop design: decide from the editor's real state.
  React.useEffect(() => {
    if (!externalFileEvent || !filePath || externalFileEvent.path !== filePath || !snapshot) return
    if (externalFileEvent === handledExternalEventRef.current) return
    // The file is gone. Never re-read it: the 404 would clear the editor and the
    // same event would arrive again. Keep the local draft and say so once.
    if (externalFileEvent.deleted === true) {
      handledExternalEventRef.current = externalFileEvent
      setExternalBanner(null)
      setStatus('磁盘文件已被外部删除')
      return
    }
    const decision = decideExternalFileRefresh({
      sameClient: typeof __NW_CLIENT_ID === 'string' && externalFileEvent.client_id === __NW_CLIENT_ID,
      sameHash: typeof externalFileEvent.sha256 === 'string' && externalFileEvent.sha256 === snapshot.version,
      composing: composingRef.current,
      autosaving: autosavingRef.current,
      busy,
      dirty,
      recovery: Boolean(recovery),
    })
    if (decision === 'ignore') {
      handledExternalEventRef.current = externalFileEvent
      setExternalBanner(null)
      return
    }
    // Never touch the draft or the DOM while an IME or a save is in flight. The
    // same event is still in props, and `busy`/`externalTick` re-run this effect
    // once the composition or write has finished.
    if (decision === 'defer') return
    handledExternalEventRef.current = externalFileEvent
    if (decision === 'reload') {
      loadSnapshot(false).then((loadedOk) => {
        if (loadedOk) setStatus('外部已同步')
      })
      return
    }
    setExternalBanner(externalFileEvent)
  }, [externalFileEvent, externalTick, filePath, snapshot, busy, dirty, recovery, loadSnapshot])

  React.useEffect(() => {
    if (!insertRequest || !insertRequest.token || insertRequest.token === lastInsertToken || !snapshot) return
    setDraft((current) => (current.trim() ? current + '\n\n' + insertRequest.text : insertRequest.text))
    setLastInsertToken(insertRequest.token)
    setStatus('已插入改编素材；未保存')
  }, [insertRequest, lastInsertToken, snapshot])

  async function saveDraft({ auto = false } = {}) {
    if (!snapshot || busy || recovery || (auto && autosavingRef.current)) return
    autosavingRef.current = auto
    // Recorded before the request and for a manual save too: a failure is a failure
    // whoever asked for it, and letting the autosave retry the writer's failed ⌘S
    // every two seconds is the same hammering in a different disguise.
    lastAttemptedRef.current = attemptKey
    setBusy(true)
    setStatus(auto ? '自动保存中…' : '保存中…')
    try {
      const projectPath = project && project.path
      if (!projectPath) throw new Error('缺少作品路径')
      // the Host recomputes `word_count` from the body and never
      // accepts a submitted one, so it is dropped here rather than sent and
      // ignored. Making that explicit at the call site keeps the ownership of the
      // field visible instead of leaving a stale value in the payload.
      const { word_count: _wordCount, ...submittedFrontmatter } = frontmatterData
      const request = {
        project_path: projectPath,
        files: [{
          path: snapshot.path,
          kind: spec.saveKind,
          frontmatterData: submittedFrontmatter,
          body: draft,
          baseVersion: snapshot.version,
        }],
      }
      const preview = await postStorySave(sessionId, request)
      if (Array.isArray(preview.blocking) && preview.blocking.length > 0) {
        const conflict = preview.blocking[0]
        setRecovery({
          local: draft,
          localFrontmatter: frontmatterData,
          remote: originalBody,
          remoteFrontmatter: initialFrontmatter,
          remoteVersion: snapshot.version,
          remoteContent: snapshot.content,
        })
        setStatus('检测到并发修改（' + (conflict.message || conflict.code) + '），未覆盖磁盘文件。')
        return
      }
      const applied = await postStorySave(sessionId, { ...request, confirm_token: preview.confirm_token })
      if (applied.status !== 'written') {
        throw new Error((applied.unwritten && applied.unwritten[0] && applied.unwritten[0].message) || '保存未完成')
      }
      // Re-read so the editor holds the Host's own composition: its `word_count`
      // and any field normalisation are authoritative, not this view's guess.
      const { response, value } = await requestJson(sessionId, fileUrl(snapshot.path), { headers: { accept: 'application/json' } }, '文件读取')
      if (response.ok && value.data) {
        setSnapshot(value)
        // An autosave deliberately does NOT write the file's body back into `draft`:
        // the editable region belongs to the browser and the caret sits inside it,
        // so assigning the body here would move the cursor mid-sentence, which is
        // the one thing an autosave must never do. The baseline it is compared
        // against (`snapshot.body`) is updated instead, which is what makes the
        // buffer clean again.
        if (!auto) setDraft(value.body)
        setFrontmatterData(value.data)
        setInitialFrontmatter(value.data)
      }
      const warnings = applied.warnings || []
      const savedLabel = auto ? '已自动保存' : '已保存'
      setStatus(warnings.length > 0 ? savedLabel + '（' + warnings.map((w) => w.message).join('；') + '）' : savedLabel)
    } catch (reason) {
      if (reason && reason.status === 412) {
        setStatus('检测到并发修改，未覆盖磁盘文件。')
      } else {
        setStatus((auto ? '自动保存失败：' : '保存失败：') + String(reason && reason.message ? reason.message : reason))
      }
    } finally {
      autosavingRef.current = false
      setBusy(false)
    }
  }

  const save = () => saveDraft()

  function acceptRemote() {
    if (!recovery) return
    setSnapshot({ path: filePath, content: recovery.remoteContent, version: recovery.remoteVersion })
    setDraft(recovery.remote)
    setRecovery(null)
    setStatus('已采用磁盘版本')
  }

  function keepLocal() {
    if (!recovery) return
    setSnapshot({ path: filePath, content: recovery.remoteContent, version: recovery.remoteVersion })
    setDraft(recovery.local)
    setRecovery(null)
    setStatus('保留本地草稿；下一次保存将以最新磁盘版本为基线。')
  }

  const saveState = React.useMemo(() => {
    if (!filePath) return { tone: '', label: '' }
    if (recovery) return { tone: 'danger', label: '冲突' }
    if (status.includes('保存失败')) return { tone: 'danger', label: '保存失败' }
    if (status.startsWith('读取失败')) return { tone: 'danger', label: '读取失败' }
    if (busy && status.includes('保存中')) return { tone: 'warn', label: '保存中' }
    if (busy && !snapshot) return { tone: '', label: '正在读取' }
    if (dirty) return { tone: 'warn', label: '未保存' }
    // The chip says which of the two happened, because they are different promises:
    // 已保存 is what the writer asked for, 已自动保存 is what happened while they
    // were still typing.
    if (status === '已保存' || status === '已自动保存') return { tone: 'ok', label: status }
    if (status === '外部已同步') return { tone: 'ok', label: status }
    if (status.includes('已被外部删除')) return { tone: 'warn', label: '外部删除' }
    // `version: null` is a document that does not exist on disk yet — an outline
    // event the writer has opened but not started. Reporting it as 已加载 would claim
    // a file that is not there.
    if (snapshot && snapshot.version === null) return { tone: 'warn', label: '未保存' }
    if (snapshot) return { tone: 'ok', label: '已加载' }
    return { tone: '', label: status || '' }
  }, [filePath, recovery, status, busy, snapshot, dirty])

  React.useEffect(() => {
    if (typeof onStatus !== 'function' || !saveState.label) return
    const key = saveState.tone + ':' + saveState.label
    if (lastReportedStatusRef.current !== key) {
      lastReportedStatusRef.current = key
      onStatus({ tone: saveState.tone, label: saveState.label })
    }
  }, [onStatus, saveState.tone, saveState.label])

  // Autosave: write the prose back once typing has stopped.
  //
  // The timer lives in this effect, not in `onInput`, because the effect's own
  // cleanup is what makes it "after typing stops": every keystroke re-runs the
  // effect and drops the previous timer. The extra deps beyond the text exist so
  // the pending timer is also dropped the moment the buffer stops being dirty —
  // a manual 保存, a reload, a conflict — instead of firing a redundant write a
  // second after the writer already handled it.
  //
  // Never during `busy` (a write is in flight), never during `recovery` (a conflict
  // is resolved by the writer choosing a side, not by retrying), never on a clean
  // buffer (nothing to write), and never twice for the same text (a failed attempt
  // is not retried behind the writer's back).
  React.useEffect(() => {
    if (!snapshot || !dirty || busy || recovery) return undefined
    if (lastAttemptedRef.current === attemptKey) return undefined
    if (typeof setTimeout !== 'function') return undefined
    const timer = setTimeout(() => { saveDraft({ auto: true }) }, AUTOSAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [draft, frontmatterData, filePath, snapshot, busy, recovery])

  // The other half of the same promise: closing the page with unsaved prose asks
  // first. Only closing or leaving the page fires this — the in-app 翻篇 band
  // remounts the view instead, which is the acknowledged gap this leaves.
  React.useEffect(() => {
    const win = typeof window === 'undefined' ? null : window
    if (!win || typeof win.addEventListener !== 'function') return undefined
    if (!dirty || recovery) return undefined
    const onBeforeUnload = (event) => {
      // No custom message: browsers ignore it, and the blank `returnValue` is what
      // still makes them ask.
      event.preventDefault()
      event.returnValue = ''
    }
    win.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      if (typeof win.removeEventListener === 'function') win.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [dirty, recovery])

  // The prose is prose: no Markdown, so there is nothing to parse and nothing to
  // preview. `draft` is the body as the Host will write it, and the editable region
  // is its rendering — one parse feeds the surface, the word count and 听书.
  const draftBlocks = React.useMemo(() => splitProseBody(draft).blocks, [draft])
  const speechRows = React.useMemo(() => proseSpeechBlocks(draftBlocks), [draftBlocks])
  const speechTexts = React.useMemo(() => speechRows.map((row) => row.text), [speechRows])
  // 听书 starts where the writer was writing. The caret is the only thing on the page
  // that says which paragraph they are working on, and re-listening to the two thousand
  // words above it is exactly what they do not need.
  const resolveSpeechStart = () => {
    const root = proseRootRef.current
    const selection = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null
    if (!root || !selection || selection.rangeCount === 0) return 0
    const range = selection.getRangeAt(0)
    // A selection drawn in the settings panel or the detection band is not prose: the
    // reading then starts from the top, which is what it did before there was a caret.
    if (!root.contains(range.startContainer)) return 0
    const blockIndex = proseBlockIndexOfNode(root, range.startContainer)
    if (blockIndex < 0) return 0
    // A caret in a scene break or an empty paragraph has no sentence of its own, so the
    // reading starts at the next one it does have. Nothing after the caret means there
    // is nothing to read there, and the top is the only useful answer.
    const rowIndex = speechRows.findIndex((row) => row.at >= blockIndex)
    return rowIndex < 0 ? 0 : rowIndex
  }
  // The reader is always on screen now, because the prose is: there is no mode to
  // leave, so it stays enabled and rewriting the body is what stops it.
  const speech = useChapterSpeech(speechTexts, { resolveStart: resolveSpeechStart })

  // The reference index behind the chips. Built from the catalogue the Host already
  // attached to the project, so opening a chapter costs no request. The one exception
  // is `changes`: a state change is declared by the document that records it, so
  // those pairs come from the open file's own Frontmatter rather than from `canon/`.
  const referenceCatalog = React.useMemo(() => {
    const events = (frontmatterData && frontmatterData.story_events) || {}
    const declared = Array.isArray(events.state_changes) ? events.state_changes : []
    return {
      names: {
        ...storyEventReferenceIndex(project),
        changes: new Map(declared
          .filter((change) => change && typeof change.id === 'string' && change.id.length > 0)
          .map((change) => [String(change.id), String(change.text || change.id)])),
      },
    }
  }, [project, frontmatterData])

  // The stored verdict, fetched when the open event changes. Deliberately not keyed on
  // the body: the verdict is re-anchored by the Host against the file on disk, so a
  // rewrite shows up as edited spans rather than as a vanished result, and re-fetching
  // on every keystroke would be a request per character.
  React.useEffect(() => {
    if (surface !== 'event' || !project || !project.path || !filePath) return undefined
    // The stored verdict comes from the local-only `/api/novel/zhuque` route; a LAN
    // view cannot read it, so skip the doomed request rather than log a 403.
    if (lanScopeActive()) return undefined
    let live = true
    const read = async () => {
      try {
        const { response, value } = await requestJson(
          sessionId,
          '/api/novel/zhuque?project_path=' + encodeURIComponent(project.path) + '&event_path=' + encodeURIComponent(filePath),
          { headers: { accept: 'application/json' } },
          'AI 检测结果',
        )
        if (!live || !response.ok) return
        setZhuque({ result: value.result || null, quota: value.quota || null })
      } catch {
        // A missing verdict is not an error the writer needs to see: the panel simply
        // offers the buttons.
      }
    }
    read()
    return () => { live = false }
  }, [sessionId, project, filePath, surface])

  // Draw the stored verdict onto the surface. Keyed on the surface revision because a
  // rewrite replaces the DOM the marks were drawn into; keyed on the verdict because a
  // detection is what produces new spans. Typing does not re-run this — a keystroke
  // leaves the marks where they are, and the next detection replaces them wholesale.
  React.useEffect(() => {
    const root = proseRootRef.current
    if (!root || !zhuque.result) return
    // `draft` is the body exactly as the Host will write it, so stripping its markers
    // gives the same string the Host measured the verdict against. Reading the DOM back
    // would work too, but it is a second source for one fact.
    const spans = zhuqueBlockSpans(zhuque.result.spans, stripProseAnchorsText(surfaceRef.current.body || ''))
    applyProseHighlight(root, spans)
  }, [surfaceDoc.rev, zhuque.result])

  // Everything outside the editor that replaces the body — the first load, 刷新,
  // conflict resolution, an inserted adaptation material, the re-read after a save —
  // lands here, and only here does the DOM get written again. Typing never reaches
  // this branch: `readSurface` records what it read in `surfaceRef` first, so a draft
  // that equals it came from the surface itself.
  React.useEffect(() => {
    if (draft === surfaceRef.current.body) return
    const parts = splitProseBody(draft)
    surfaceRef.current = { body: draft, lead: parts.lead, trail: parts.trail }
    setSurfaceDoc((current) => ({ rev: current.rev + 1, html: proseBodyHtml(parts.blocks, referenceCatalog) }))
  }, [draft, referenceCatalog])

  // 听书 marks the block it is reading and brings it into view: the reading is
  // hands-free, so the paragraph being read is often below the fold.
  React.useEffect(() => {
    const root = proseRootRef.current
    if (!root) return
    const row = speech.active ? speechRows[speech.index] : null
    const target = markProseBlock(root, row ? row.at : -1)
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [speech.active, speech.index, speechRows, surfaceDoc.rev])

  /** Serialise the editable region back into `draft`. */
  const readSurface = (root) => {
    const target = root || proseRootRef.current
    if (!target) return
    const body = joinProseBody({
      lead: surfaceRef.current.lead,
      trail: surfaceRef.current.trail,
      blocks: readProse(target),
    })
    surfaceRef.current = { ...surfaceRef.current, body }
    setDraft(body)
  }

  const onSurfaceInput = (event) => {
    // A composition in progress is not text yet. Reading mid-composition is what
    // breaks pinyin input: the surface would be rewritten from a half-formed run and
    // the candidate window would close under the writer.
    if (composingRef.current) return
    readSurface(event && event.currentTarget)
  }

  const onCompositionStart = () => { composingRef.current = true }

  const onCompositionEnd = (event) => {
    composingRef.current = false
    readSurface(event && event.currentTarget)
    setExternalTick((value) => value + 1)
  }

  const onSurfaceKeyDown = (event) => {
    const key = event && event.key
    // ⌘S / Ctrl+S saves here, where the prose is. Left to the browser it opens
    // "save this page", which would file the manuscript as an .html download.
    if ((event.metaKey || event.ctrlKey) && !event.altKey && String(key).toLowerCase() === 's') {
      event.preventDefault()
      if (dirty && !busy && !recovery) save()
      return
    }
    // Tab is swallowed: indentation is not part of the body's round trip, and the
    // browser would otherwise move focus out of the prose mid-sentence.
    if (key === 'Tab') {
      event.preventDefault()
      return
    }
    // Shift+Enter would be a soft break the serializer cannot distinguish from a
    // block boundary, so it is refused rather than silently collapsed on save.
    if (key === 'Enter' && event.shiftKey) {
      event.preventDefault()
      return
    }
    // Enter is left to the browser. It splits the paragraph under the caret, clones
    // the block element with its `data-dn-block`, and leaves an empty `<p>` holding
    // a `<br>` placeholder — exactly the shape `readProse` writes back as an empty
    // block, and the caret is already where the writer will type next.
    //
    // Doing it by hand is what broke it: `keydown` fires on the editable root, so
    // `event.target` is the region itself rather than the paragraph holding the
    // caret. There is no block to insert after, and the new `<p>` landed beside the
    // region instead of inside it — the writer pressed Enter and nothing appeared.
  }

  if (!filePath) {
    return h(Pane, { flush: true, ariaLabel: spec.ariaLabel },
      h(Empty, { icon: 'novel', title: '尚未选择章节', hint: '从左侧章节导航中选择一章开始编辑。' }),
    )
  }

  const chapters = projectChapters(project)
  const currentChapter = chapters.find((chapter) => chapter && chapter.path === filePath)
  const resolvedLabel = label || (currentChapter && currentChapter.title) || pathBasename(filePath)
  const wordCount = countWords(draft)

  let nonConflictNote = null
  if (!recovery && status) {
    if (status.includes('失败') || status.includes('错误')) {
      nonConflictNote = h(Note, { tone: 'danger', icon: 'alert' }, status)
    } else if (status.includes('保留本地草稿') || status.includes('已插入改编素材')) {
      nonConflictNote = h(Note, { tone: 'warn', icon: 'alert' }, status)
    } else if (status.includes('已被外部删除')) {
      nonConflictNote = h(Note, { tone: 'warn', icon: 'alert' }, status)
    } else if (status === '外部已同步') {
      nonConflictNote = h(Note, { tone: 'ok', icon: 'info' }, status)
    }
  }

  const conflictNote = recovery ? h(Note, { tone: 'danger', icon: 'conflict' },
    h('div', null, '磁盘版本与本地草稿不同。选择后才会继续保存：'),
    h('div', { className: 'flex items-center gap-2 mt-2' },
      h('button', {
        type: 'button',
        className: 'appearance-none px-2.5 py-1 rounded text-xs border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 font-medium transition-colors disabled:opacity-50',
        disabled: busy,
        onClick: acceptRemote,
      }, '采用远端版本'),
      h('button', {
        type: 'button',
        className: 'appearance-none px-2.5 py-1 rounded text-xs border border-line bg-panel text-ink-2 hover:text-ink hover:bg-raised transition-colors disabled:opacity-50',
        disabled: busy,
        onClick: keepLocal,
      }, '保留本地草稿'),
    ),
  ) : null

  // A dirty buffer is never overwritten. The banner is non-blocking and does not
  // move focus; the writer either opens the existing conflict UI or keeps typing
  // and lets the next CAS save surface the conflict through the normal route.
  const externalNote = externalBanner && !recovery ? h(Note, { tone: 'warn', icon: 'alert' },
    h('div', null, '磁盘文件已被外部修改。'),
    h('div', { className: 'flex items-center gap-2 mt-2' },
      h('button', {
        type: 'button',
        className: 'appearance-none px-2.5 py-1 rounded text-xs border border-amber/40 bg-amber/10 text-amber hover:bg-amber/20 font-medium transition-colors disabled:opacity-50',
        disabled: busy,
        onClick: () => {
          setExternalBanner(null)
          loadSnapshot(true)
        },
      }, '查看并处理冲突'),
    ),
  ) : null

  // The file actions, built once and placed by the surface: an event's page puts
  // them in the 翻篇 band, a chapter's keeps them in its header. They act on the FILE
  // (re-read the disk, write it back), which is why they travel together rather than
  // being split between two bands.
  //
  // There is no 标记 button. Markers are written by the writing seat or by the agent
  // when the prose is finalised; a writer pointing a sentence at the setting library
  // by hand is a step the rules no longer ask for, and the button was the only way
  // into a menu that produced exactly those markers.
  const fileActions = h('div', { className: 'flex items-center gap-1.5 flex-none' },
    // Frame 18 draws 刷新 before 保存: re-reading the disk is the non-destructive
    // action and the one that can change what 保存 would write, so it leads.
    h('button', {
      type: 'button',
      className: 'appearance-none whitespace-nowrap px-2 py-1 rounded border text-xs flex items-center gap-1 transition-colors duration-150 border-line bg-panel text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-50',
      disabled: busy,
      onClick: () => loadSnapshot(true),
    }, '刷新'),
    h('button', {
      type: 'button',
      className: 'appearance-none whitespace-nowrap px-2 py-1 rounded border text-xs flex items-center gap-1 transition-colors duration-150 ' + (!recovery && dirty && !busy
        ? 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 font-medium'
        : 'border-line bg-panel text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-50'),
      disabled: busy || !dirty || Boolean(recovery),
      onClick: save,
    }, '保存'),
  )

  return h(Pane, { flush: true, ariaLabel: spec.ariaLabel },
    // The 翻篇 band. An event is one sentence of an outline written in order, so the
    // event before and after it are the writer's most frequent destination; without
    // this band getting to either one meant going back to 卷与章 and finding the row
    // again. Frame 24 draws it as the first band of the page, above the prose.
    surface === 'event'
      ? h(EventPager, {
        project,
        filePath,
        onOpenEvent: onOpenEvent || undefined,
      })
      : null,
    // Frame 24 separates "which event am I writing" from "how is the file doing": the
    // identity band carries the three levels and the outline sentence, and the editor
    // header below it carries the save state and actions. Collapsing the two left the
    // page titled with a file name.
    // A phone cannot keep the title, its badge and five actions on one 64px line: the
    // title was breaking to one character per row and the actions to two lines each.
    // The header wraps there and the actions get their own row.
    //
    // Only a CHAPTER has this header. An event's identity band names it and the 翻篇
    // band carries its actions, so rendering the header there repeated the page's own
    // title one line above the prose and spent a whole band of height saying it.
    surface === 'event'
      ? null
      : h('header', { className: 'min-h-16 px-4 md:px-6 py-2 bg-panel border-b border-line flex flex-wrap items-center justify-between gap-2 flex-shrink-0' },
        // Frame 16's head is two stacked rows on the left — the title line with its
        // chips, then the facts line — and the action group on the right.
        h('div', { className: 'flex flex-col justify-center gap-1 min-w-0' },
          h('div', { className: 'flex items-center gap-3 min-w-0' },
            h('h1', { className: 'text-base font-semibold text-ink tracking-tight truncate', 'data-dn-editor-title': 'true' }, resolvedLabel),
            saveState.label ? h(Badge, { tone: saveState.tone }, saveState.label) : null,
          ),
          h('div', { className: 'flex items-center gap-4 text-xs text-ink-3' },
            h('span', { className: 'text-ink-2' }, wordCount + ' 字'),
          ),
        ),
        fileActions,
      ),
    conflictNote,
    externalNote,
    nonConflictNote,
    // the prose surface carries only prose, and the Frontmatter is
    // folded into a property bar of form controls above it. The fields are edited
    // as structured values, so the Host can compose them back with the original
    // comments and key order intact — which is impossible if the Client re-emits
    // the block as text.
    // The page is two columns: the prose is the work, and the chapter's properties
    // and structured facts are reference the writer consults. They used to be stacked
    // above the prose, so every visit began by scrolling past reference material to
    // reach the manuscript; the sidebar keeps them one glance away without ever
    // standing between the writer and the text.
    // A phone cannot hold two columns: the sidebar's own 340px floor is wider than
    // the whole workbench, so side by side it squeezed the manuscript to 48px and
    // the prose ran one character per line. Stacked, the sidebar keeps that floor
    // (it needs it) and the prose gets the width instead.
    // The two columns are decided by the workbench's OWN width, not the viewport's.
    // The workbench is a floating panel inside the host frame, and measured on this
    // machine it is 612px wide in a 1400px viewport — so `md:` (768px) always said
    // "row" and handed the manuscript 163px of a 610px column while the sidebar took
    // the rest. `.dn-chapter-split` reads the `dn-workbench` container instead, which
    // is the width the writer actually has.
    h('main', { className: 'dn-chapter-split' },
    h('div', { className: 'dn-chapter-prose' },
    // 听书 sits in frame 16's secondary toolbar band, directly above the prose, so
    // it reads as a control over the text below it. It stays mounted while the
    // prose is editable: there is no longer a mode to leave, so rewriting the body
    // is what stops the reading.
    h(ChapterReader, { blocks: speechTexts, loading: busy && !snapshot, speech, emptyNote: spec.emptyNote }),
    h('div', { className: 'dn-prose-scroll' },
    // The event's identity is the head of the prose, not a band pinned above it. Both
    // frames put the heading inside the scrolling column (frame 24's `main` is the
    // scroller), so it scrolls away with the text instead of holding a share of the
    // screen forever. Pinned, a 109-character outline sentence took the whole phone
    // and left the manuscript a 245px window.
    surface === 'event'
      ? h(EventIdentity, { project, filePath, actions: fileActions, wordCount })
      : null,
    // The detection band sits between the event's identity and the prose: it scores
    // what is below it, so it has to be adjacent to it, and the notice line only
    // appears when something went wrong or the allowance is running out.
    surface === 'event' && project && project.path
      ? h(React.Fragment, null,
        h(ZhuquePanel, {
          sessionId,
          projectPath: project.path,
          eventPath: filePath,
          proseRootRef,
          bodySignature: draft,
          result: zhuque.result,
          quota: zhuque.quota,
          onResult: (value) => { setZhuque({ result: value.result || null, quota: value.quota || null }); setZhuqueNotice('') },
          onError: (message) => setZhuqueNotice(message),
        }),
        zhuqueNotice ? h('p', { className: 'dn-zhuque-notice' }, zhuqueNotice) : null,
      )
      : null,
    // h-full + flex-col is what makes .dn-prose's own `flex: 1 1 auto` reachable:
    // in a height:auto block parent that declaration does nothing, so the surface
    // would size to its content and leave the rest of the canvas empty.
    h('div', { className: 'w-full h-full flex flex-col' },
      h('div', { className: 'dn-prose' },
        // The region is written once per external load and then belongs to the
        // browser. React never re-renders its children — a controlled
        // `contentEditable` rewrites the DOM under the caret on every keystroke,
        // which breaks both composition and the caret — so `key` is what forces a
        // fresh element when the body was replaced from outside, and `draft` follows
        // the DOM through `onInput` rather than the other way round.
        h('div', {
          key: 'surface-' + String(surfaceDoc.rev),
          ref: (node) => { proseRootRef.current = node },
          className: 'dn-prose-edit',
          contentEditable: true,
          suppressContentEditableWarning: true,
          spellCheck: false,
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': spec.bodyAria,
          'data-dn-prose': 'true',
          dangerouslySetInnerHTML: { __html: surfaceDoc.html },
          onInput: onSurfaceInput,
          onKeyDown: onSurfaceKeyDown,
          onCompositionStart,
          onCompositionEnd,
          onBlur: () => readSurface(),
        }),
      ),
    ),
    ),
    ),
    ),

  )
}
