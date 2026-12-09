// Novel Workbench workbench — summary batch review surface (frame 08).
//
// The Host half of this feature has existed since `story-review-route.mjs`
// landed: the review state machine, the volume-following batching rule, the
// two-phase write token, and the structural human/actor boundary. What was
// missing was any caller at all — the path string appeared nowhere in the client
// tree. This fragment is that caller.
//
// Three properties are the point of the design rather than incidental:
//
// 1. **The batch is the Host's.** Review batches follow the work's real
//    `blueprint.yaml` volumes, and a Flat work is one whole-book batch. The
//    client renders the batches it is handed and never re-groups them, because a
//    fixed chapter count would ask the author to judge a unit of the book that
//    does not exist.
// 2. **Nothing is written before an explicit confirmation.** Staging decisions
//    is local state; the first request omits `confirm_token` and therefore only
//    previews; the write happens only after the writer confirms the preview.
// 3. **The client never decides that a summary is reviewed.** `summary_status`
//    is always what the Host last reported. Staging a decision is not a
//    transition, and the queue is re-read after any apply.
//
// `NovelStageView` lives in this file because it is the host for both modes of
// the 小说 stage, and the review mode is the one this slice added.

/** The filters requires, mapped to the Host's `filter` query values. */
const REVIEW_FILTERS = [
  { id: 'all', label: '全部', value: null },
  { id: 'generated', label: '待审', value: 'generated' },
  { id: 'reviewed', label: '已审阅', value: 'reviewed' },
]

/**
 * How each `summary_status` reads.
 *
 * settled that 待审 amber and 已审阅 green are already expressible with the
 * existing `--dn-warn` / `--dn-ok` aliases, so no new token was added for them.
 */
const REVIEW_STATUS_PRESENTATION = {
  empty: { label: '未写', tone: '' },
  generated: { label: '待审', tone: 'warn' },
  reviewed: { label: '已审阅', tone: 'ok' },
}

// The 40–80 budget is the contract's (`story-summary.mjs:31-32`). These are the
// *hint* bounds: `story-summary.mjs`'s `validateSummary` remains the authority,
// and this view never prevents a submit on its own.
const SUMMARY_HINT_MIN = 40
const SUMMARY_HINT_MAX = 80

/** Presentation for one summary status, with a safe fallback. */
function reviewStatusPresentation(status) {
  const key = typeof status === 'string' && status ? status : 'empty'
  return REVIEW_STATUS_PRESENTATION[key] || { label: key, tone: '' }
}

/**
 * Whether a row must carry the 「待审」 marker.
 *
 * This is the single predicate that decides it, so the marker can never drift
 * away from the status the Host reported.
 * @param {object} entry - a review queue chapter entry.
 * @returns {boolean} true when the row is awaiting review.
 */
function isPendingReview(entry) {
  return (entry && entry.summary_status) === 'generated'
}

/**
 * Count a summary the way the contract counts it.
 *
 * fixes the unit as Chinese characters, which means code points — `length`
 * would over-count anything outside the BMP and report a false overrun.
 * @param {string} text - the summary text.
 * @returns {number} the character count.
 */
function summaryLength(text) {
  return [...String(text ?? '')].length
}

/**
 * The character counter's hint for one summary.
 * @param {string} text - the summary text.
 * @returns {{length: number, min: number, max: number, inRange: boolean, hint: string}}
 */
function summaryHint(text) {
  const length = summaryLength(text)
  const inRange = length >= SUMMARY_HINT_MIN && length <= SUMMARY_HINT_MAX
  const hint = inRange
    ? length + ' / ' + SUMMARY_HINT_MAX + ' 字'
    : length + ' 字（' + SUMMARY_HINT_MIN + '–' + SUMMARY_HINT_MAX + ' 字）'
  return { length, min: SUMMARY_HINT_MIN, max: SUMMARY_HINT_MAX, inRange, hint }
}

/**
 * Reviewed-over-total progress for the work.
 *
 * The denominator is every chapter, not the current filter's selection: a filter
 * must not make the work look more finished than it is.
 * @param {object} queue - the review queue payload.
 * @returns {{reviewed: number, total: number, label: string}}
 */
function reviewProgress(queue) {
  const counts = (queue && queue.counts) || {}
  const reviewed = Number(counts.reviewed) || 0
  const total = (Number(counts.empty) || 0) + (Number(counts.generated) || 0) + reviewed
  return { reviewed, total, label: '已审阅 ' + reviewed + ' / ' + total }
}

/** The `filter` query value for a filter id. */
function reviewFilterValue(filterId) {
  const found = REVIEW_FILTERS.find((entry) => entry.id === filterId)
  return found ? found.value : null
}

/**
 * The label identifying one chapter row.
 *
 * `buildReviewEntry` defines `title` as part of a review entry, but the route
 * currently forwards only `excerpt` / `excerpt_truncated` from it, so `title` is
 * absent on the wire today. Fall back to the chapter's file name (always present
 * through `path`) and then to `id`, so the row identifies itself either way.
 * @param {object} entry - a queue entry.
 * @returns {string} the row label.
 */
function reviewEntryLabel(entry) {
  if (!entry) return ''
  if (entry.title) return entry.title
  const path = typeof entry.path === 'string' ? entry.path : ''
  if (path) return path.split('/').pop()
  return entry.id || ''
}

/**
 * The 动作 cell of frame 19's confirmation table.
 *
 * The route forwards `story-batch-write`'s own action word, so the cell rendered
 * the raw enum (`update`). The design names what the write does to the file the
 * writer is looking at, and an unrecognised action still shows its real value
 * rather than being relabelled into something the Host did not say.
 * @param {string} action - the batch write action.
 * @returns {string} the label.
 */
function reviewWriteActionLabel(action) {
  if (action === 'update') return '更新摘要'
  if (action === 'create') return '新建文件'
  if (action === 'delete') return '删除文件'
  return String(action ?? '—')
}

/**
 * Whether a row carries summary text that `accept` can legally write back.
 *
 * requires that every action the surface can issue is accepted by the Host.
 * An `accept` on a chapter with no summary text is not: `validateSummary` answers
 * `summary_missing_text` and the route refuses the whole batch with 422, so one
 * misclick on an 「未写」 row would block every other decision submitted with it
 * (blind review, P0/P1 seat, item 11). The button and the staging path share this
 * one predicate so they cannot disagree.
 *
 * @param {object} entry - the queue entry.
 * @returns {boolean} true when `accept` can be written back.
 */
function canAcceptSummary(entry) {
  return typeof (entry && entry.summary) === 'string' && entry.summary.trim().length > 0
}

/**
 * Build the decision for one row.
 *
 * `edit_and_accept` is the only action that carries text, and the Host rejects it
 * without a string (`story-summary.mjs:256-260`), so the caller must have a draft.
 * @param {object} entry - the queue entry.
 * @param {string} action - `accept` / `edit_and_accept` / `send_back`.
 * @param {string} [draft] - the edited summary for `edit_and_accept`.
 * @returns {object|null} a decision object, or null when the action cannot be issued.
 */
function reviewDecisionFor(entry, action, draft) {
  if (action === 'accept') return canAcceptSummary(entry) ? { id: entry.id, action } : null
  if (action === 'edit_and_accept') return { id: entry.id, action, summary: draft }
  return { id: entry.id, action }
}

/**
 * Stage 「接受」 for every row that can legally be accepted (frame 08's 批量接受).
 *
 * Two rules make this more than a loop. It never invents a decision for a row
 * whose summary text is absent — `canAcceptSummary` is the same predicate the
 * per-row button uses, because one such decision would make the Host refuse the
 * whole batch with 422. And it never overwrites a decision the author already
 * staged by hand: a batch action is a convenience, not an undo of explicit work.
 *
 * @param {object[]} entries - the rows currently on screen, in order.
 * @param {object} staged - the decisions already staged, keyed by chapter id.
 * @returns {object} the next staged map.
 */
function stageBatchAccept(entries, staged) {
  const next = { ...(staged || {}) }
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.id) continue
    if (next[entry.id]) continue
    const decision = reviewDecisionFor(entry, 'accept')
    if (decision) next[entry.id] = decision
  }
  return next
}

/**
 * The chapter rows of one queue, flattened in render order.
 *
 * The batch action must apply to exactly what the author is looking at, so this
 * reads the same `batches[].chapters[]` structure the list renders rather than
 * re-deriving a set from the filter.
 *
 * @param {object} queue - the review queue payload.
 * @returns {object[]} the chapter entries.
 */
function reviewQueueEntries(queue) {
  const out = []
  for (const batch of (queue && Array.isArray(queue.batches)) ? queue.batches : []) {
    for (const chapter of (batch && Array.isArray(batch.chapters)) ? batch.chapters : []) {
      if (chapter && chapter.id) out.push(chapter)
    }
  }
  return out
}

/**
 * Render the review queue as a plain-text checklist (frame 08's 导出清单).
 *
 * The export is text, not JSON: readability direction is that the author
 * reads these files, and this list exists to be pasted or diffed outside the app.
 *
 * @param {object} queue - the review queue payload.
 * @returns {string} one line per chapter, with status and summary text.
 */
function reviewQueueChecklist(queue) {
  const lines = []
  for (const batch of (queue && Array.isArray(queue.batches)) ? queue.batches : []) {
    lines.push('# ' + (batch.title || ''))
    for (const chapter of (batch && Array.isArray(batch.chapters)) ? batch.chapters : []) {
      const presentation = reviewStatusPresentation(chapter.summary_status)
      lines.push('- [' + presentation.label + '] ' + (chapter.id || '') + ' ' + (chapter.summary || '').trim())
    }
  }
  return lines.join('\n')
}

/**
 * The summary batch review surface.
 * @param {{sessionId: string, project: object, onStatus?: Function, onOpenChapter?: Function}} props
 * @returns {object} React element.
 */
function SummaryReviewView({ sessionId, project, onStatus, onOpenChapter }) {
  const projectPath = project ? project.path : ''
  const [queue, setQueue] = React.useState(null)
  const [filterId, setFilterId] = React.useState('all')
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState('')
  // Staged decisions, keyed by chapter id. Local state only: staging is not a
  // transition and writes nothing.
  const [staged, setStaged] = React.useState({})
  const [editingId, setEditingId] = React.useState(null)
  const [draft, setDraft] = React.useState('')
  const [preview, setPreview] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const requestState = React.useState({ current: 0 })[0]

  const loadQueue = React.useCallback(async (nextFilterId) => {
    if (!projectPath) return
    const requestId = ++requestState.current
    setLoading(true)
    setError('')
    try {
      const payload = await fetchReviewQueue(sessionId, projectPath, reviewFilterValue(nextFilterId))
      if (requestId !== requestState.current) return
      setQueue(payload)
    } catch (reason) {
      if (requestId !== requestState.current) return
      setQueue(null)
      setError(String((reason && reason.message) || reason))
    } finally {
      if (requestId === requestState.current) setLoading(false)
    }
  }, [sessionId, projectPath, requestState])

  React.useEffect(() => { loadQueue(filterId) }, [loadQueue, filterId])

  const stage = (entry, action, text) => {
    const decision = reviewDecisionFor(entry, action, text)
    if (!decision) return
    setStaged((previous) => ({ ...previous, [entry.id]: decision }))
  }

  const decisions = Object.keys(staged).map((id) => staged[id])

  const commit = async (token) => {
    setBusy(true)
    setError('')
    try {
      const payload = { project_path: projectPath, decisions }
      if (token) payload.confirm_token = token
      const result = await postReviewDecisions(sessionId, payload)
      if (result && result.confirmation_required) {
        // Phase one: the Host issued a token and wrote nothing. The writer now has
        // to confirm the exact set of files before anything lands on disk.
        setPreview(result)
        return
      }
      setPreview(null)
      setStaged({})
      setEditingId(null)
      const written = Array.isArray(result && result.written) ? result.written.length : 0
      const skipped = Array.isArray(result && result.skipped) ? result.skipped.length : 0
      if (onStatus) onStatus({ label: '审阅已写入 ' + written + ' 个文件' + (skipped ? '，跳过 ' + skipped + ' 个未变更项' : ''), tone: 'ok' })
      await loadQueue(filterId)
    } catch (reason) {
      const message = String((reason && reason.message) || reason)
      setError(message)
      if (onStatus) onStatus({ label: '审阅提交失败：' + message, tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const batches = (queue && Array.isArray(queue.batches)) ? queue.batches : []
  const progress = reviewProgress(queue)
  // The filter is applied by the Host, so the payload this view holds already IS
  // what the author sees. Both batch actions therefore read the same object the
  // list renders from, and can never touch a row that is filtered out.
  const visibleQueue = queue
  const visibleEntries = reviewQueueEntries(queue)
  // Staging is keyed by chapter id and outlives a filter change, so the two counts
  // are computed from that one map and the rows on screen.
  const visibleSelectedCount = visibleEntries.filter((entry) => Boolean(staged[entry.id])).length
  const stagedOutsideFilter = decisions.length - visibleSelectedCount

  return h(Pane, {
    title: '摘要批量审阅',
    subtitle: queue && queue.batch_rule ? queue.batch_rule : '按 blueprint.yaml 的实际卷结构分批',
    ariaLabel: '摘要批量审阅',
  },
  h('div', { className: 'dn-review-toolbar' },
    h('div', { className: 'dn-seg', role: 'group', 'aria-label': '摘要状态筛选' },
      REVIEW_FILTERS.map((filter) => h('button', {
        key: filter.id,
        type: 'button',
        className: 'dn-seg-btn' + (filterId === filter.id ? ' is-active' : ''),
        'aria-pressed': filterId === filter.id,
        'data-dn-review-filter': filter.id,
        onClick: () => setFilterId(filter.id),
      }, filter.label)),
    ),
    h('div', { className: 'dn-spacer' }),
    h('div', { className: 'dn-review-progress' },
      h(Progress, { value: progress.reviewed, max: progress.total || 1, label: progress.label }),
    ),
    h('button', {
      type: 'button',
      className: 'dn-btn',
      disabled: busy || decisions.length === 0,
      'data-dn-review-submit': 'true',
      onClick: () => commit(null),
    }, decisions.length > 0 ? '提交审阅（' + decisions.length + '）' : '提交审阅'),
  ),
  error ? h(Note, { tone: 'danger', icon: 'alert' }, error) : null,
  loading && !queue ? h(Empty, { icon: 'info', title: '正在读取审阅队列…' }) : null,
  !loading && queue && batches.length === 0
    ? h(Empty, { icon: 'reference', title: '当前筛选下没有章节', hint: '换一个筛选，或在蓝图中补充分卷。' })
    : null,
  batches.map((batch) => h('section', {
    key: batch.key,
    className: 'dn-review-batch',
    'data-dn-review-batch': batch.key,
  },
  h('header', { className: 'dn-review-batch-head' },
    h('span', { className: 'dn-review-batch-title' }, batch.title),
    batch.volume_status === 'planned' ? h(Badge, { tone: '' }, '计划中') : null,
    h('span', { className: 'dn-meta' }, String((batch.chapters || []).length) + ' 章'),
  ),
  (batch.chapters || []).length === 0
    ? h('div', { className: 'dn-meta' }, '本卷还没有章节。')
    : (batch.chapters || []).map((entry) => {
      const presentation = reviewStatusPresentation(entry.summary_status)
      const decision = staged[entry.id]
      const isEditing = editingId === entry.id
      return h('article', {
        key: entry.id,
        className: 'dn-review-row',
        'data-dn-review-row': entry.id,
        'data-dn-review-status': entry.summary_status || 'empty',
        // The machine-checkable half of the 「待审」 requirement, kept as an
        // attribute so the visible surface stays a single badge (see below).
        'data-dn-review-pending': isPendingReview(entry) ? 'true' : undefined,
      },
      h('header', { className: 'dn-review-row-head' },
        h(Badge, { tone: '' }, '第 ' + (entry.ordinal ?? '?') + ' 章'),
        h('span', { className: 'dn-review-row-title' }, reviewEntryLabel(entry)),
        // a `generated` row MUST be marked 待审 — and it is,
        // by this badge, because `REVIEW_STATUS_PRESENTATION.generated.label` is
        // already '待审'. A second marker badge next to it rendered two identical
        // 「待审」 chips on one row (blind review, P0/P1 seat, item 2), so the
        // status badge is the single visible source of that word.
        h(Badge, {
          tone: presentation.tone,
          title: isPendingReview(entry) ? '等待人工审阅' : undefined,
        }, presentation.label),
        decision ? h(Badge, { tone: 'ok' }, '已选：' + decision.action) : null,
        h('div', { className: 'dn-spacer' }),
        onOpenChapter && entry.path
          ? h('button', {
            type: 'button',
            className: 'dn-btn is-ghost',
            onClick: () => onOpenChapter(entry.path),
          }, '查看章节')
          : null,
      ),
      h('div', { className: 'dn-review-summary' },
        entry.summary ? h('p', null, entry.summary) : h('p', { className: 'dn-meta' }, '（无摘要文本）'),
      ),
      entry.excerpt
        ? h('details', { className: 'dn-review-excerpt' },
          h('summary', null, '正文摘录' + (entry.excerpt_truncated ? '（已截断）' : '')),
          h('p', null, entry.excerpt),
        )
        : null,
      Array.isArray(entry.issues) && entry.issues.length > 0
        ? h('ul', { className: 'dn-review-issues' }, entry.issues.map((issue, index) => h('li', {
          key: index,
          className: 'dn-review-issue is-' + (issue.severity || 'info'),
        }, issue.message)))
        : null,
      isEditing
        ? h('div', { className: 'dn-review-edit' },
          h(TextArea, {
            label: '修改摘要',
            value: draft,
            rows: 4,
            onChange: setDraft,
          }),
          h('div', { className: 'dn-review-edit-foot' },
            h('span', { className: 'dn-meta', 'data-dn-review-counter': entry.id }, summaryHint(draft).hint),
            h('div', { className: 'dn-spacer' }),
            h('button', {
              type: 'button',
              className: 'dn-btn is-ghost',
              onClick: () => { setEditingId(null); setDraft('') },
            }, '取消'),
            h('button', {
              type: 'button',
              className: 'dn-btn',
              'data-dn-review-confirm-edit': entry.id,
              onClick: () => { stage(entry, 'edit_and_accept', draft); setEditingId(null); setDraft('') },
            }, '修改并接受'),
          ),
        )
        : h('div', { className: 'dn-review-actions' },
          h('button', {
            type: 'button',
            className: 'dn-btn',
            'data-dn-review-accept': entry.id,
            // A chapter with no summary text cannot be accepted: the Host would
            // refuse the whole batch (see `canAcceptSummary`).
            disabled: !canAcceptSummary(entry),
            title: canAcceptSummary(entry) ? undefined : '本章还没有摘要文本，请先「修改并接受」写一段',
            onClick: () => stage(entry, 'accept'),
          }, '接受'),
          h('button', {
            type: 'button',
            className: 'dn-btn',
            'data-dn-review-edit': entry.id,
            onClick: () => { setEditingId(entry.id); setDraft(entry.summary || '') },
          }, '修改并接受'),
          h('button', {
            type: 'button',
            className: 'dn-btn is-ghost',
            'data-dn-review-sendback': entry.id,
            onClick: () => stage(entry, 'send_back'),
          }, '退回重生成'),
        ),
      )
    }),
  )),
  // Frame 08's sticky footer. 批量接受 exists because a generated summary is the
  // common case and confirming it one row at a time is the bottleneck the whole
  // surface was built to remove; 导出清单 exists so the queue can leave the app.
  // Both act on the rows actually rendered, never on the unfiltered queue.
  h('div', { className: 'dn-review-footer', 'data-dn-review-footer': 'true' },
    // Both numbers describe the rows on screen. Staged decisions survive a filter
    // change (they are keyed by chapter id and submitted together), so counting
    // every staged decision against the visible row count could print 已选 5 / 1 章
    // — a numerator larger than its own denominator.
    h('span', { className: 'dn-meta', 'data-dn-review-selected': String(visibleSelectedCount) },
      '已选 ' + String(visibleSelectedCount) + ' / ' + String(visibleEntries.length) + ' 章'),
    // A staged decision outside the current filter is still real and still gets
    // written, so it is reported rather than hidden.
    stagedOutsideFilter > 0
      ? h('span', { className: 'dn-meta', 'data-dn-review-offscreen': String(stagedOutsideFilter) },
        '另有 ' + String(stagedOutsideFilter) + ' 章已选但不在当前筛选')
      : null,
    h('div', { className: 'dn-spacer' }),
    h('button', {
      type: 'button',
      className: 'dn-btn',
      disabled: busy || visibleEntries.length === 0,
      'data-dn-review-batch-accept': 'true',
      onClick: () => {
        const next = stageBatchAccept(visibleEntries, staged)
        setStaged(next)
        if (onStatus) {
          const added = Object.keys(next).length - Object.keys(staged).length
          onStatus({ label: added > 0 ? '已批量接受 ' + added + ' 章，确认后写盘' : '没有可批量接受的章节', tone: added > 0 ? 'ok' : '' })
        }
      },
    }, '批量接受'),
    h('button', {
      type: 'button',
      className: 'dn-btn is-ghost',
      disabled: visibleEntries.length === 0,
      'data-dn-review-export': 'true',
      onClick: () => {
        const text = reviewQueueChecklist(visibleQueue)
        // A Blob download keeps the export local: the client never posts the
        // queue anywhere, which is the same boundary the write path respects.
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = 'summary-review.txt'
        document.body.appendChild(anchor)
        anchor.click()
        document.body.removeChild(anchor)
        URL.revokeObjectURL(url)
        if (onStatus) onStatus({ label: '已导出审阅清单', tone: 'ok' })
      },
    }, '导出清单'),
  ),
  preview
    ? h(Modal, {
      title: '确认写入',
      width: 560,
      onClose: () => setPreview(null),
      actions: h('div', { className: 'dn-row' },
        h('button', { type: 'button', className: 'dn-btn is-ghost', onClick: () => setPreview(null) }, '取消'),
        h('button', {
          type: 'button',
          className: 'dn-btn',
          disabled: busy,
          'data-dn-review-apply': 'true',
          onClick: () => commit(preview.confirm_token),
        }, '确认写入'),
      ),
      children: h('div', null,
        // Frame 19 words this as the batch command the writer is about to
        // authorise; the token below is the exact string the Host checks.
        h('p', { className: 'dn-meta' }, '即将把人工审阅通过的摘要元数据回写至工程文件，请确认以下文件变更：'),
        h(Table, {
          ariaLabel: '待写入文件',
          columns: [
            { key: 'path', label: '文件', mono: true },
            { key: 'action', label: '动作', align: 'right' },
          ],
          rows: (preview.files || []).map((file) => ({
            id: file.path,
            path: file.path,
            action: reviewWriteActionLabel(file.action),
          })),
          empty: '没有需要写入的文件',
        }),
        h('div', { className: 'dn-row', 'data-dn-review-token': 'true' },
          h('span', { className: 'dn-meta' }, '原子批处理指令：'),
          h('code', { className: 'dn-mono dn-chip' }, preview.confirm_token || ''),
        ),
        // the human boundary is the Host's — nextSummaryState refuses a
        // non-human transition to reviewed with review_requires_human. Stating it
        // here is what keeps the writer from expecting the AI to be able to do it.
        h(Note, { tone: 'warn', icon: 'alert' },
          '只有人类审阅者可标记摘要为已审阅，AI Agent 或自动化脚本发起的标记操作将被系统强制拒绝。',
        ),
      ),
    })
    : null,
  )
}

/**
 * The 小说 stage: chapter editing or the summary review surface.
 *
 * The two share the stage because they are the same writing line — the review
 * queue exists to judge the summaries of the chapters the editor writes — and
 * because asked for the review surface to be a sub-view here rather than a
 * separate top-level stage.
 * @param {{sessionId: string, project: object, filePath?: string, onStatus?: Function}} props
 * @returns {object} React element.
 */
function NovelStageView({ sessionId, project, filePath, onStatus, onOpenChapter, externalFileEvent = null }) {
  const [mode, setMode] = React.useState('edit')
  const projectId = project ? project.project_id : ''
  return h('div', { className: 'dn-novel-stage' },
    h('div', { className: 'dn-novel-stage-bar' },
      h('div', { className: 'dn-seg', role: 'group', 'aria-label': '小说阶段视图' },
        h('button', {
          type: 'button',
          className: 'dn-seg-btn' + (mode === 'edit' ? ' is-active' : ''),
          'aria-pressed': mode === 'edit',
          'data-dn-novel-mode': 'edit',
          onClick: () => setMode('edit'),
        }, '章节编辑'),
        h('button', {
          type: 'button',
          className: 'dn-seg-btn' + (mode === 'review' ? ' is-active' : ''),
          'aria-pressed': mode === 'review',
          'data-dn-novel-mode': 'review',
          onClick: () => setMode('review'),
        }, '摘要审阅'),
      ),
    ),
    h('div', { className: 'dn-novel-stage-body' },
      mode === 'review'
        // the reviewer must be able to open the chapter a summary
        // belongs to. `onOpenChapter` is threaded from the workbench down to here;
        // opening a file changes the workbench's `activeFilePath`, which is part of
        // this view's key, so the remount lands the author in the editor rather
        // than leaving a review row selected over an invisible document.
        ? h(SummaryReviewView, { key: projectId + ':review', sessionId, project, onStatus, onOpenChapter })
        : h(NovelView, { key: projectId + ':novel:' + (filePath || ''), sessionId, project, filePath, onStatus, externalFileEvent }),
    ),
  )
}
