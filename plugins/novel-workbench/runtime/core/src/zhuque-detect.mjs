/**
 * Zhuque (朱雀) AIGC detection: the pure parts.
 *
 * The provider answers with `segment_labels`, each carrying `position: [start, length]`
 * — **start and length, not start and end**. Measured against the live endpoint: the
 * second segment of a 3000-character body reports `[1000, 1000]` and its text is 1000
 * characters long. Reading the second number as an end offset silently shifts every
 * segment after the first and no error is raised.
 *
 * ## Why a result outlives the text it scored
 *
 * A detection costs tokens out of a small, non-purchasable monthly allowance, so a
 * result must not be thrown away the moment a character changes. Each stored segment
 * therefore carries three things: the exact text it scored, and up to 20 characters of
 * the text either side of it. That is enough to answer three different questions about
 * a later version of the body:
 *
 * - the segment's text is still there, exactly once → same verdict, current highlight;
 * - the text is gone but both of its neighbours are still there → the writer edited
 *   inside this segment, so the span between the neighbours is highlighted as
 *   *historically flagged* rather than as a current verdict;
 * - neither → the segment no longer exists and is dropped.
 *
 * This is a best-effort relocation, not a re-scoring: it never claims the edited text
 * *is* AI-written, only that the span used to be. Re-running the detection is the only
 * way to get a current verdict, which is what the panel's buttons are for.
 */

/** How much context either side of a segment is kept for relocation. */
const CONTEXT_CHARS = 20

/** Zhuque's label codes, as the response documents them. */
export const ZHUQUE_LABEL = { human: 0, ai: 1, suspected: 2 }

/**
 * Turn one `segment_labels` entry into a stored record.
 *
 * @param {object} segment - one entry of the provider's `segment_labels`.
 * @param {number} baseOffset - the offset of the detected text within the full body,
 *   so a selection detection stores body-absolute positions.
 * @param {string} body - the full marker-stripped body the offsets refer to.
 * @returns {{start: number, end: number, label: number, conf: number, text: string, before: string, after: string}} the record.
 */
export function segmentRecord(segment, baseOffset, body) {
  const start = Number(segment?.position?.[0]) + baseOffset
  const length = Number(segment?.position?.[1])
  const text = String(segment?.text ?? '')
  // The context after the segment starts one segment-length past its start, and the
  // segment's own text is the authority on that length: relocation re-finds this
  // record by its text, so the context has to be measured against the same string.
  const end = start + (text === '' ? length : text.length)
  return {
    start,
    end,
    label: Number(segment?.label) === ZHUQUE_LABEL.ai ? ZHUQUE_LABEL.ai : Number(segment?.label) === ZHUQUE_LABEL.suspected ? ZHUQUE_LABEL.suspected : ZHUQUE_LABEL.human,
    conf: Number(segment?.conf) || 0,
    text,
    before: body.slice(Math.max(0, start - CONTEXT_CHARS), start),
    after: body.slice(end, Math.min(body.length, end + CONTEXT_CHARS)),
  }
}

/**
 * Every index at which `needle` occurs in `haystack`.
 * @param {string} haystack - the body.
 * @param {string} needle - the text to find.
 * @returns {Array<number>} start offsets, ascending.
 */
function occurrencesOf(haystack, needle) {
  if (needle === '') return []
  const found = []
  let from = 0
  for (;;) {
    const at = haystack.indexOf(needle, from)
    if (at < 0) break
    found.push(at)
    from = at + 1
  }
  return found
}

/**
 * Find the span that replaced one stored segment, using the text around it.
 *
 * A segment whose own text is gone was edited. Its `before` context still sits before
 * the edit and its `after` context after it, so the edited replacement is exactly the
 * gap between the closest such pair. A gap longer than `maxLength` means the body was
 * rewritten past recognition and the segment is treated as gone rather than claiming
 * an enormous span.
 *
 * @param {string} body - the current marker-stripped body.
 * @param {{text: string, before: string, after: string}} segment - the stored record.
 * @returns {{start: number, end: number}|null} the replacement span, or null when the segment no longer exists.
 */
export function relocatedSpan(body, segment) {
  const before = String(segment.before ?? '')
  const after = String(segment.after ?? '')
  const originalLength = Math.max(1, String(segment.text ?? '').length)
  const maxLength = originalLength * 3

  // The first segment of a body has no context before it and the last has none after,
  // so a missing anchor is normal rather than a failed lookup. Each side is matched
  // only when it is non-empty; the gap between the two ends is the edit.
  const beforeHits = before === '' ? [0] : occurrencesOf(body, before)
  const afterHits = after === '' ? [body.length] : occurrencesOf(body, after)

  // The pair has to be found in this order, and the gap between them is the edit.
  let best = null
  for (const head of beforeHits) {
    const gapStart = head + before.length
    for (const tail of afterHits) {
      if (tail < gapStart) continue
      const length = tail - gapStart
      if (length > maxLength) continue
      if (best === null || length < best.end - best.start) best = { start: gapStart, end: tail }
    }
  }
  return best
}

/**
 * Re-anchor every stored segment against a possibly edited body.
 *
 * Segments whose own text survives keep their verdict. Segments whose text was edited
 * are returned with `revised: true` so the client can draw them in the quieter
 * historical role. Segments that cannot be located at all are omitted — a highlight
 * placed by guesswork is worse than none.
 *
 * @param {Array<object>} segments - stored records, as {@link segmentRecord} built them.
 * @param {string} body - the current marker-stripped body.
 * @returns {Array<{start: number, end: number, label: number, conf: number, revised: boolean}>} spans to highlight, in body order.
 */
export function relocateSegments(segments, body) {
  const located = []
  for (const segment of Array.isArray(segments) ? segments : []) {
    const text = String(segment?.text ?? '')
    if (text === '') continue
    const hits = occurrencesOf(body, text)
    if (hits.length === 1) {
      located.push({
        start: hits[0],
        end: hits[0] + text.length,
        label: Number(segment.label),
        conf: Number(segment.conf) || 0,
        revised: false,
      })
      continue
    }
    // Two occurrences are ambiguous: the same sentence appears twice and there is no
    // way to tell which one was scored. Treat it as gone rather than pick one.
    if (hits.length > 1) continue
    const replacement = relocatedSpan(body, segment)
    if (replacement === null || replacement.end <= replacement.start) continue
    located.push({
      start: replacement.start,
      end: replacement.end,
      label: Number(segment.label),
      conf: Number(segment.conf) || 0,
      revised: true,
    })
  }
  return located.sort((a, b) => a.start - b.start)
}

/**
 * The proportions the panel's three-segment bar draws.
 *
 * Passed through from the provider unchanged when present; the response's own
 * `labels_ratio` is what the bar is for, and recomputing it here would let the bar and
 * the provider disagree.
 *
 * @param {object} ratio - the provider's `labels_ratio`.
 * @returns {{human: number, suspected: number, ai: number}} fractions in [0, 1].
 */
export function ratioOf(ratio) {
  const read = (key) => {
    const value = Number(ratio?.[key])
    return Number.isFinite(value) ? value : 0
  }
  return { human: read('0'), suspected: read('2'), ai: read('1') }
}
