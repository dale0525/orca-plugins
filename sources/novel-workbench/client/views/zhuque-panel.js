// Novel Workbench workbench — the AI detection panel on the event page.
//
// Zhuque (朱雀) scores a body in ~270-character blocks and answers with a label per
// block plus the proportions of human / suspected / AI text. The panel is the only
// place in the product that spends money: the free allowance is 500k tokens a month,
// cannot be purchased, and a Chinese character costs 5/3 of a token. Everything here
// is therefore explicit about when a call happens, and both buttons go dead as soon as
// re-running them could not change the answer.
//
// The two buttons answer two different questions. 检测全文 scores the whole event.
// 检测所选 scores the selection — the writer selects a paragraph they suspect and pays
// only for that. Neither is a background job: the writer presses it, waits a second,
// and sees the verdict.

/** The documented free allowance, in tokens. Display denominator only. */
const ZHUQUE_MONTHLY_TOKENS = 500000

/**
 * Tokens as the panel writes them: whole thousands are `48.2 万`, below that a count.
 * @param {number} tokens - remaining tokens.
 * @returns {string} the display string.
 */
function formatZhuqueTokens(tokens) {
  const value = Number(tokens) || 0
  if (value >= 10000) return (value / 10000).toFixed(1) + ' 万'
  return String(Math.round(value))
}

/**
 * The word a verdict is drawn with, or an empty string for human text.
 *
 * Human text gets no label: the writer asked what is AI, and labelling every healthy
 * paragraph would bury the two that matter.
 * @param {number} label - the stored label code.
 * @returns {string} the label, or '' for human.
 */
function zhuqueLabelName(label) {
  if (label === 1) return 'AI'
  if (label === 2) return '疑似 AI'
  return ''
}

/** How the panel names the three labels the provider returns. */
const ZHUQUE_LABELS = [
  { key: 'human', name: '人工', className: 'dn-flag-human' },
  { key: 'suspected', name: '疑似', className: 'dn-flag-suspected' },
  { key: 'ai', name: 'AI', className: 'dn-flag-ai' },
]

/**
 * The text a detection should be sent, plus where it starts in the whole body.
 *
 * The body is read from the editable surface with the same rules the Host applies: the
 * inline markers are dropped, because a marker is navigation rather than prose and the
 * provider would score it as content. Offsets the provider returns are relative to this
 * marker-free text, which is why the two sides have to agree on it exactly.
 *
 * @param {HTMLElement} root - the prose surface.
 * @param {boolean} selectionOnly - read only what the writer selected.
 * @returns {{text: string, offset: number}|null} the text and its offset in the body, or null when nothing is selected.
 */
function zhuqueTextOf(root, selectionOnly) {
  if (!root) return null
  // `readProse` answers with the BLOCK LIST, not a string. Passing that array to a
  // string function joins it on commas, so the detector would be sent
  // 「…七号。,步伐刚迈进玄关…」 — prose that had been rewritten between the paragraphs
  // it was asked to judge. It succeeded, cost allowance, and answered about text that
  // does not exist. Rejoin with the blank lines the document actually uses.
  const full = stripProseAnchorsText(joinProseBody({ lead: '', trail: '', blocks: readProse(root) }))
  if (!selectionOnly) return { text: full, offset: 0 }

  const selection = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  // The selection has to be inside the surface; a selection in the panel itself is not
  // prose and would be sent as if it were.
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null

  const before = range.cloneRange()
  before.selectNodeContents(root)
  before.setEnd(range.startContainer, range.startOffset)
  const prefix = stripProseAnchorsText(proseTextInFragment(before.cloneContents()))
  const text = stripProseAnchorsText(proseTextInFragment(range.cloneContents()))
  if (text.trim() === '') return null
  return { text, offset: prefix.length }
}

/**
 * Marker-free text of a detached DOM fragment.
 *
 * A clone has no `data-dn-block` parents, so `readProse` cannot be used here: it reads
 * the fragment's own children as blocks. This walks the inline nodes with the same two
 * rules that matter — a chip is skipped, a `<br>` is a newline.
 *
 * @param {DocumentFragment} fragment - the cloned range contents.
 * @returns {string} the text.
 */
function proseTextInFragment(fragment) {
  let out = ''
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { out += child.nodeValue; continue }
      if (child.nodeType !== 1) continue
      if (child.hasAttribute && child.hasAttribute('data-dn-anchor')) continue
      if (child.tagName === 'BR') { out += '\n'; continue }
      walk(child)
    }
  }
  walk(fragment)
  return out
}

/**
 * Strip the inline markers from text the browser produced.
 *
 * The same expression the Host uses (`PROSE_ANCHOR_PATTERN`), restated here because the
 * client bundle cannot import from the Host. Kept as one expression so the two cannot
 * drift into disagreeing about what a marker is.
 *
 * @param {string} text - text possibly carrying markers.
 * @returns {string} text without them.
 */
function stripProseAnchorsText(text) {
  return String(text ?? '').replace(/〖([a-z]+):([A-Za-z0-9_]+)(?:·([a-z]+))?〗/g, '')
}

/**
 * The blocks that carry a verdict worth jumping to.
 *
 * Only spans the detector actually flagged: a jump list that includes the human text
 * would step through the whole event to reach the one paragraph the writer cares about.
 * Order is the body's, so "next" and "previous" mean what they say.
 *
 * @param {Array<object>} spans - drawable spans from {@link zhuqueBlockSpans}.
 * @returns {Array<object>} the flagged spans, in body order.
 */
function zhuqueFlaggedSpans(spans) {
  return (Array.isArray(spans) ? spans : []).filter((span) => span && span.label !== '')
}

/**
 * Put the caret on one flagged span and bring it into view.
 *
 * Selecting rather than only scrolling: the writer's next move after seeing a flagged
 * paragraph is to fix it, and a selection means they can start typing over it. The
 * scroll uses `center` because these paragraphs are frequently at a fold edge, where
 * `start` would leave the highlight half-hidden under the band itself.
 *
 * @param {HTMLElement} root - the editable surface.
 * @param {object} span - one entry from {@link zhuqueBlockSpans}.
 * @returns {boolean} whether the span was found and selected.
 */
function zhuqueJumpToSpan(root, span) {
  if (!root || !span) return false
  const block = root.children ? root.children[span.blockIndex] : null
  if (!block) return false
  const range = rangeFromBlockOffsets(block, span.start, span.end)
  if (range === null) return false
  const selection = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null
  if (selection) {
    selection.removeAllRanges()
    selection.addRange(range)
  }
  // The block is the scroll target, not the range: a collapsed or very short range has
  // no box of its own, and `scrollIntoView` on it does nothing.
  if (typeof block.scrollIntoView === 'function') block.scrollIntoView({ behavior: 'smooth', block: 'center' })
  return true
}

/**
 * The AI detection band: two buttons, the remaining allowance, and the three-way bar.
 *
 * @param {object} props - panel props.
 * @param {string} props.sessionId - the session every request must carry.
 * @param {string} props.projectPath - `works/<作品>`.
 * @param {string} props.eventPath - project-relative event file path.
 * @param {object|null} props.proseRootRef - ref holding the editable surface.
 * @param {string} props.bodySignature - a value that changes whenever the prose changes;
 *   the buttons compare against it to know whether a result is still current.
 * @param {object|null} props.result - the stored detection, or null.
 * @param {object|null} props.quota - the month's meter.
 * @param {Function} props.onResult - receives a fresh `{result, quota}`.
 * @param {Function} props.onError - receives a message.
 * @returns {object} the band.
 */
function ZhuquePanel({ sessionId, projectPath, eventPath, proseRootRef, bodySignature, result, quota, onResult, onError }) {
  const [busy, setBusy] = React.useState(null)
  // Zhuque detection POSTs to the local-only `/api/novel/zhuque` route; a LAN view
  // must not spend the allowance or hit a 403, so its controls go dead and say why.
  const localOnly = lanScopeActive()
  // The signature each result was computed from. Held here rather than in the view
  // because it is the panel's own notion of "current", and it must reset when the event
  // being edited changes — `eventPath` is in the dependency list for that reason.
  const [fullStamp, setFullStamp] = React.useState(null)
  const [selectionStamp, setSelectionStamp] = React.useState(null)
  const [hasSelection, setHasSelection] = React.useState(false)
  // Which flagged span the last jump landed on. -1 means "not jumped yet", so the first
  // press of 下一个 starts at the top rather than skipping the first paragraph.
  const [jumpIndex, setJumpIndex] = React.useState(-1)

  React.useEffect(() => { setFullStamp(null); setSelectionStamp(null); setJumpIndex(-1) }, [eventPath])

  // The selection lives in the browser, so its presence has to be polled from events
  // rather than read during render. `selectionchange` fires on every caret move, which
  // is exactly when the button's availability can change.
  React.useEffect(() => {
    // The test harness installs a minimal `document` with no event target; a view must
    // render there, so the listener is attached only when the surface exists.
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
    const read = () => {
      const root = proseRootRef && proseRootRef.current
      const selection = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null
      if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) { setHasSelection(false); return }
      const range = selection.getRangeAt(0)
      setHasSelection(root.contains(range.startContainer) && root.contains(range.endContainer))
    }
    read()
    document.addEventListener('selectionchange', read)
    return () => document.removeEventListener('selectionchange', read)
  }, [proseRootRef, eventPath])

  const run = async (scope) => {
    const root = proseRootRef && proseRootRef.current
    const read = zhuqueTextOf(root, scope === 'selection')
    if (read === null) {
      onError(scope === 'selection' ? '请先在正文中选中要检测的内容' : '正文还是空的')
      return
    }
    setBusy(scope)
    try {
      const { response, value } = await requestJson(
        sessionId,
        '/api/novel/zhuque?project_path=' + encodeURIComponent(projectPath) + '&event_path=' + encodeURIComponent(eventPath),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ scope, text: read.text, offset: read.offset }),
        },
        'AI 检测',
      )
      if (!response.ok) throw new Error(readableErrorFromValue(value, 'AI 检测失败'))
      onResult(value)
      if (scope === 'full') setFullStamp(bodySignature)
      else setSelectionStamp(bodySignature)
    } catch (error) {
      onError(String(error && error.message ? error.message : error))
    } finally {
      setBusy(null)
    }
  }

  const ratio = (result && result.ratio) || null
  const fullDisabled = localOnly || busy !== null || fullStamp === bodySignature
  const selectionDisabled = localOnly || busy !== null || !hasSelection || selectionStamp === bodySignature

  // The jump list is derived from the same spans the highlight pass draws, against the
  // same body, so a jump can never land somewhere no highlight is visible.
  const root = proseRootRef && proseRootRef.current
  const flagged = zhuqueFlaggedSpans(
    result
      ? zhuqueBlockSpans(result.spans, stripProseAnchorsText(joinProseBody({ lead: '', trail: '', blocks: readProse(root) })))
      : [],
  )
  const canJump = flagged.length > 0

  /** Step to the next or previous flagged span, wrapping at both ends. */
  const jump = (step) => {
    if (!canJump) return
    const surface = proseRootRef && proseRootRef.current
    if (!surface) return
    // Wrap rather than stop: a writer pressing 下一个 on the last paragraph is asking
    // "show me another one", and the first one is the only honest answer left.
    const from = jumpIndex < 0 ? (step > 0 ? -1 : 0) : jumpIndex
    const next = (from + step + flagged.length) % flagged.length
    if (zhuqueJumpToSpan(surface, flagged[next])) setJumpIndex(next)
  }

  return h('div', { className: 'dn-zhuque', 'data-dn-zhuque': 'true' },
    localOnly ? h(Note, { tone: 'warn', icon: 'alert' }, '仅支持在本机 Orca 中操作') : null,
    h('div', { className: 'dn-zhuque-head' },
      h('span', { className: 'dn-zhuque-title' }, 'AI 文本检测'),
      h('button', {
        type: 'button',
        className: 'dn-zhuque-btn dn-zhuque-btn-primary',
        disabled: fullDisabled,
        // Why it is dead matters more than that it is dead: a writer who just pressed
        // the button and sees it greyed out should not conclude the feature broke.
        title: fullStamp === bodySignature ? '正文自上次检测后没有改动，重新检测不会得到不同结果' : '检测本事件的全部正文',
        onClick: () => run('full'),
      }, busy === 'full' ? '检测中…' : '检测全文'),
      h('button', {
        type: 'button',
        className: 'dn-zhuque-btn',
        disabled: selectionDisabled,
        title: !hasSelection
          ? '请先在正文中选中要检测的内容'
          : selectionStamp === bodySignature ? '所选内容自上次检测后没有改动' : '只检测正文中选中的部分',
        onClick: () => run('selection'),
      }, busy === 'selection' ? '检测中…' : '检测所选'),
      // The two jump buttons sit with the detection buttons because they act on the
      // same result; they are disabled until a detection has produced something to
      // step through, which is also when the bar below them stops being empty.
      // Icons rather than words: the band already carries two labelled buttons and a
      // counter, and 「上一个」/「下一个」 are the widest labels in a row that has to fit
      // the allowance readout too. The accessible name is what carries the meaning.
      h('button', {
        type: 'button',
        className: 'dn-zhuque-btn dn-zhuque-jump',
        disabled: !canJump,
        title: canJump ? '跳到上一处 AI 或疑似 AI 片段' : '正文里没有被标记为 AI 的片段',
        onClick: () => jump(-1),
        'aria-label': '上一个 AI 片段',
      }, h(Icon, { name: 'chevronUp', size: 12 })),
      h('button', {
        type: 'button',
        className: 'dn-zhuque-btn dn-zhuque-jump',
        disabled: !canJump,
        title: canJump ? '跳到下一处 AI 或疑似 AI 片段' : '正文里没有被标记为 AI 的片段',
        onClick: () => jump(1),
        'aria-label': '下一个 AI 片段',
      }, h(Icon, { name: 'chevronDown', size: 12 })),
      canJump
        ? h('span', { className: 'dn-zhuque-count' }, (jumpIndex < 0 ? 0 : jumpIndex + 1) + ' / ' + flagged.length)
        : null,
      h('span', { className: 'dn-zhuque-quota' },
        '剩余额度 ',
        h('strong', null, quota ? formatZhuqueTokens(Math.max(0, ZHUQUE_MONTHLY_TOKENS - Number(quota.tokens || 0))) : '—'),
        ' token',
      ),
    ),
    h('div', { className: 'dn-zhuque-readout' },
      h('div', { className: 'dn-zhuque-bar' },
        ZHUQUE_LABELS.map((label) => h('span', {
          key: label.key,
          className: 'dn-zhuque-seg ' + label.className,
          style: { width: ((ratio ? ratio[label.key] : 0) * 100).toFixed(2) + '%' },
        })),
      ),
      h('div', { className: 'dn-zhuque-legend' },
        ZHUQUE_LABELS.map((label) => h('span', { key: label.key, className: 'dn-zhuque-legend-item' },
          h('span', { className: 'dn-zhuque-dot ' + label.className }),
          label.name + ' ' + ((ratio ? ratio[label.key] : 0) * 100).toFixed(1) + '%',
        )),
      ),
    ),
  )
}

/**
 * Turn body-absolute span offsets into the per-block offsets the surface draws.
 *
 * `splitProseBody` cuts the body on blank lines, so block N starts at the sum of the
 * earlier blocks plus two characters of separator each. A span is clipped to the block
 * it starts in: the detector returns ranges that end mid-block, and a highlight must
 * not bleed across a paragraph boundary the writer can see.
 * @param {Array<{start: number, end: number, label: number, conf: number, revised: boolean}>} spans - stored spans.
 * @param {string} body - the marker-free body they were measured against.
 * @returns {Array<{blockIndex: number, start: number, end: number, id: string, revised: boolean}>} drawable spans.
 */
function zhuqueBlockSpans(spans, body) {
  if (!Array.isArray(spans) || spans.length === 0) return []
  const parts = splitProseBody(body)
  const blocks = parts.blocks
  const starts = []
  // The detector's offsets are measured against the whole body, which starts with the
  // newline after the frontmatter fence. Starting the cursor at zero would put every
  // highlight that many characters early, and a first paragraph would land on nothing.
  let cursor = parts.lead.length
  blocks.forEach((block) => { starts.push(cursor); cursor += block.length + 2 })

  const drawn = []
  spans.forEach((span, index) => {
    const at = Number(span.start)
    const until = Number(span.end)
    if (!Number.isFinite(at) || !Number.isFinite(until) || until <= at) return
    // The last block whose start is at or before this offset.
    let blockIndex = -1
    for (let scan = 0; scan < starts.length; scan += 1) {
      if (starts[scan] <= at) blockIndex = scan
      else break
    }
    if (blockIndex < 0) return
    const from = at - starts[blockIndex]
    const to = Math.min(until - starts[blockIndex], blocks[blockIndex].length)
    if (!(to > from)) return
    drawn.push({
      blockIndex,
      start: from,
      end: to,
      id: 'zq' + index + '-' + at,
      revised: Boolean(span.revised),
      // The block's verdict, worded as the panel words it. Attached here rather than in
      // the surface so the wording stays in one place.
      label: zhuqueLabelName(span.label),
    })
  })
  return drawn
}
