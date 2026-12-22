// Novel Workbench story continuity — presentation layer.
//
// The pure projections live beside this file in story/radar.js, story/tracks.js
// and story/ripple.js; this fragment only renders what they computed. Two rules
// from the spec shape everything here:
//
//   1. Missing data is stated, never approximated. When the work has no story
//      bible the radar says so and shows how to add one — it does not draw a
// radar inferred from chapter events.
//   2. An optional check that could not run is listed as "未启用" with its
// reason. It is never omitted, and never shown as a pass (behaviour 2).

// The legend, in the order the spec lists it.
const STORY_TRACK_LEGEND = [
  { mark: '○', label: '埋设', detail: 'add' },
  { mark: '━', label: '沉寂', detail: 'advance 之间' },
  { mark: '◇', label: '推进', detail: 'advance' },
  { mark: '★', label: '回收', detail: 'resolve' },
  { mark: '⚠', label: '已超期未回收', detail: '超出预定回收点' },
]

const STORY_SEVERITY_LABELS = { high: '高', medium: '中', low: '低' }
const STORY_SEVERITY_ORDER = { high: 0, medium: 1, low: 2 }

/** Priority → chip tone, so a priority reads as a word and a tone, not colour alone. */
const STORY_PRIORITY_TONES = { high: 'danger', medium: 'warn', low: '' }

const STORY_RADAR_CODE_LABELS = {
  overdue: '已超期',
  dormant: '沉寂过久',
  unregistered: '未登记',
  never_advanced: '从未推进',
  resolve_without_add: '无埋设即回收',
}

// Every code `story-lint.mjs` can emit (LINT_CODES), so no group is ever headed by a
// bare code. The code itself stays visible on the group's own diagnostic line and on
// each 证据 row — a label is a reading aid, not a replacement for the identifier a
// report or a bug ticket has to quote.
const STORY_LINT_CODE_LABELS = {
  resurrected_entity: '实体已亡又登场',
  thread_left_open: '线索悬空未收',
  payoff_before_plant: '回收早于埋设',
  rule_violation_candidate: '疑似违反世界规则',
  dangling_source_file: '来源文件缺失',
  foreshadowing_action_invalid: '伏笔动作不在五阶内',
  foreshadowing_thread_unknown: '伏笔未登记',
  foreshadowing_unplanted_undeclared: '伏笔未埋设也未声明',
  foreshadowing_entities_missing: '伏笔未关联实体',
  foreshadowing_regression: '伏笔状态倒退',
  spatiotemporal_unknown: '时空锚点缺失',
  prose_anchor_unknown_kind: '正文标记类型未登记',
  prose_anchor_unknown_id: '正文标记指向不存在的设定',
  prose_anchor_unrecorded: '正文标记在本章无对应记录',
  // One code covers both reconciled kinds — a thread and a state change — so the
  // label names neither.
  prose_anchor_unlocated: '记录未在正文标出位置',
  state_change_duplicate: '状态变化 id 重复',
  state_slot_arithmetic_mismatch: '状态槽位算术漂移',
}

/**
 * The Chinese name of each entity type in the contract's closed ID namespace
 * (story-schema.mjs:112 `ID_PREFIXES`).
 *
 * `storyEntityTypeLabel` falls back to the raw value for a type outside this set,
 * which is the honest reading: an unrecognised type is a fact about the index, and
 * printing 实体 for it would hide which kind the record claims to be.
 */
const STORY_ENTITY_TYPE_LABELS = {
  character: '人物',
  faction: '势力',
  location: '地点',
  item: '物品',
  technique: '功法',
}

/**
 * The word each entity importance reads as, in the same three bands
 * `entityImportanceScore` ranks by (story/ripple.js:283).
 *
 * The chip and the ranking must agree: if a 核心 chip could sit above a 主要 one in
 * the list, the word would be telling the writer something the order contradicts.
 */
const STORY_IMPORTANCE_LABELS = {
  core: '核心', primary: '核心', protagonist: '核心', high: '核心',
  supporting: '主要', major: '主要', secondary: '主要', medium: '主要',
  background: '次要', minor: '次要', tertiary: '次要', low: '次要',
}

const STORY_LINT_UNAVAILABLE_LABELS = {
  rule_violation_candidate: '世界规则检查',
}

/**
 * Effect strengths a review can be routed with, and the word each one is chosen by.
 *
 * The values are the Host's own closed set (src/continuity-command.mjs:16
 * `REASONING_EFFORTS`) and are what the dispatch sends; only the label the writer
 * picks from is Chinese.
 */
const STORY_EFFORT_OPTIONS = ['minimal', 'low', 'medium', 'high']
const STORY_EFFORT_LABELS = { minimal: '最低', low: '低', medium: '中', high: '高' }

/**
 * Present one story entity compactly.
 * @param {object|null} entity - index entity record.
 * @returns {string} display name.
 */
function storyEntityLabel(entity) {
  if (!entity) return '未知实体'
  return String(entity.name || entity.id || '未知实体')
}

/** The type word shown beside an entity name. */
function storyEntityTypeLabel(type) {
  if (!type) return '实体'
  return STORY_ENTITY_TYPE_LABELS[type] || String(type)
}

/**
 * The foreshadowing track layer, drawn in canvas world coordinates.
 *
 * It renders inside `.dn-canvas-world`, so every coordinate below is a world
 * coordinate and the camera transform applies to it for free. Tracks sit in one
 * horizontal band beneath the chapter columns and never run across columns,
 * which is what keeps a 150-chapter book readable instead of a plate of spaghetti.
 *
 * @param {{tracks: object, soloThreadId?: string|null, onSelectThread?: Function}} props - layer inputs.
 * @returns {object|null} React element.
 */
function CanvasTrackLayer({ tracks, soloThreadId = null, onSelectThread }) {
  if (!tracks || tracks.unavailable || !Array.isArray(tracks.bands) || tracks.bands.length === 0) return null
  const bands = tracks.bands
  // The band spans whatever the markers actually occupy, padded so the end
  // markers are not clipped by the layer edge.
  let minX = Infinity
  let maxX = -Infinity
  for (const band of bands) {
    for (const marker of band.markers) {
      if (marker.x < minX) minX = marker.x
      if (marker.x > maxX) maxX = marker.x
    }
    for (const segment of band.segments) {
      if (segment.x1 < minX) minX = segment.x1
      if (segment.x2 < minX) minX = segment.x2
      if (segment.x1 > maxX) maxX = segment.x1
      if (segment.x2 > maxX) maxX = segment.x2
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null
  const pad = 40
  const left = minX - pad
  const width = (maxX - left) + pad
  const top = tracks.bandTop
  const height = tracks.bandHeight
  return h('div', {
    className: 'dn-track-layer',
    'data-dn-track-layer': 'true',
    'data-dn-track-count': String(bands.length),
    style: { position: 'absolute', left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' },
  },
  h('div', { className: 'dn-track-band-label' }, '伏笔轨'),
  h('svg', {
    className: 'dn-track-svg',
    width,
    height,
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'group',
    'aria-label': '伏笔地铁轨',
  },
  bands.map((band) => {
    const soloed = soloThreadId === band.threadId
    const dimmed = soloThreadId !== null && soloThreadId !== band.threadId
    const className = 'dn-track'
      + ' is-' + String(band.priority || 'low')
      + (band.overdue ? ' is-overdue' : '')
      + (soloed ? ' is-solo' : '')
      + (dimmed ? ' is-dimmed' : '')
    const localX = (x) => x - left
    return h('g', {
      key: band.threadId,
      className,
      'data-dn-track': band.threadId,
      'data-dn-track-priority': String(band.priority || 'low'),
      'data-dn-track-registered': band.registered ? 'true' : 'false',
      'data-dn-track-overdue': band.overdue ? 'true' : 'false',
      role: 'button',
      tabIndex: 0,
      'aria-label': band.label,
      onClick: onSelectThread ? () => onSelectThread(band.threadId) : undefined,
      onKeyDown: onSelectThread
        ? (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          onSelectThread(band.threadId)
        }
        : undefined,
    },
    h('title', null, band.label + (band.overdue ? '（已超期未回收）' : '')),
    band.segments.map((segment, index) => h('rect', {
      key: 'seg-' + index,
      className: 'dn-track-segment',
      x: localX(segment.x1),
      y: segment.y1 - top,
      width: Math.max(1, segment.x2 - segment.x1),
      height: 3,
      rx: 1.5,
    })),
    band.markers.map((marker, index) => {
      const cx = localX(marker.x)
      const cy = marker.y - top
      if (marker.kind === 'advance') {
        return h('rect', {
          key: 'mark-' + index,
          className: 'dn-track-marker dn-track-marker-advance',
          x: cx - 5,
          y: cy - 5,
          width: 10,
          height: 10,
          transform: 'rotate(45 ' + cx + ' ' + cy + ')',
          'data-dn-marker-kind': 'advance',
        })
      }
      if (marker.kind === 'resolve') {
        return h('circle', {
          key: 'mark-' + index,
          className: 'dn-track-marker dn-track-marker-resolve',
          cx,
          cy,
          r: 6,
          'data-dn-marker-kind': 'resolve',
        })
      }
      return h('circle', {
        key: 'mark-' + index,
        className: 'dn-track-marker dn-track-marker-add',
        cx,
        cy,
        r: 5,
        'data-dn-marker-kind': 'add',
      })
    }),
    )
  }),
  )
  )
}

/**
 * The encoding legend.
 * @returns {object} React element.
 */
function StoryTracksLegend() {
  return h('div', { className: 'dn-track-legend', 'data-dn-track-legend': 'true' },
    STORY_TRACK_LEGEND.map((entry) => h('span', { key: entry.label, className: 'dn-track-legend-item' },
      h('span', { className: 'dn-track-legend-mark', 'aria-hidden': 'true' }, entry.mark),
      h('span', null, entry.label),
    )),
  )
}

/**
 * The 伏笔雷达 panel.
 *
 * It always reports how many threads are already resolved, because a panel that
 * only ever lists problems misleads about the state of the book.
 *
 * @param {{radar: object, index: object, threshold: number, onThresholdChange: Function,
 *   soloThreadId?: string|null, onSelectThread: Function, onOpenChapter: Function}} props - panel inputs.
 * @returns {object} React element.
 */
function StoryRadarPanel({ radar, index, threshold, onThresholdChange, soloThreadId = null, onSelectThread, onOpenChapter }) {
  if (!radar) return h(Pane, { title: '伏笔雷达', narrow: true }, h(Empty, { icon: 'info', title: '正在读取故事索引…' }))

  // 10-canvas-index-and-story-dock.html draws the radar's totals as four labelled
  // capsules — 回收进度 / 活跃在途 / 异常告警 / 沉寂阈值 — rather than as a row of
  // unlabelled badges: 已回收 1 / 共 3 is a ratio, 未回收 2 is a backlog and 超期 1 is an
  // alarm, and without the captions the three read as one undifferentiated strip.
  // The threshold input moves into the fourth capsule so the control sits with the
  // number it governs instead of on its own row below.
  const head = h('div', { className: 'dn-radar-summary', 'data-dn-radar-summary': 'true' },
    h('div', { className: 'dn-radar-capsule' },
      h('span', { className: 'dn-radar-capsule-label' }, '回收进度'),
      h('span', { className: 'dn-radar-capsule-value is-ok' }, '已回收 ' + radar.resolvedCount + ' / 共 ' + radar.total),
    ),
    h('div', { className: 'dn-radar-capsule' },
      h('span', { className: 'dn-radar-capsule-label' }, '活跃在途'),
      h('span', { className: 'dn-radar-capsule-value' + (radar.openCount > 0 ? ' is-warn' : ' is-ok') }, '未回收 ' + radar.openCount),
    ),
    h('div', { className: 'dn-radar-capsule' },
      h('span', { className: 'dn-radar-capsule-label' }, '异常告警'),
      h('span', { className: 'dn-radar-capsule-value' + (radar.byCode && radar.byCode.overdue > 0 ? ' is-danger' : '') },
        '超期 ' + (radar.byCode ? radar.byCode.overdue : 0)),
    ),
    h('div', { className: 'dn-radar-capsule' },
      h('label', { className: 'dn-radar-capsule-label', htmlFor: 'dn-radar-threshold' }, '沉寂阈值'),
      h('input', {
        id: 'dn-radar-threshold',
        className: 'dn-field dn-radar-capsule-input',
        type: 'number',
        min: 1,
        step: 10,
        value: String(threshold),
        onChange: (event) => {
          const next = Number(event.target.value)
          onThresholdChange(Number.isFinite(next) && next > 0 ? Math.round(next) : 1)
        },
        'aria-label': '伏笔沉寂阈值（章）',
      }),
    ),
  )

  if (radar.unavailable) {
    return h(Pane, {
      title: '伏笔雷达',
      subtitle: '本作品尚不可用',
      narrow: true,
      actions: head,
    },
    h(Empty, {
      icon: 'alert',
      title: radar.unavailable.reason,
      hint: '补齐方式：' + radar.unavailable.howToComplete,
    }),
    )
  }

  const entries = Array.isArray(radar.entries) ? radar.entries : []
  const unregistered = Array.isArray(radar.unregistered) ? radar.unregistered : []

  return h(Pane, {
    title: '伏笔雷达',
    subtitle: '沉寂阈值 ' + radar.dormantThreshold + ' 章',
    narrow: true,
    actions: head,
  },

  entries.length === 0
    ? h(Note, { tone: 'ok', icon: 'check' }, '没有需要预警的伏笔：', h('div', null, '未回收的 ' + radar.openCount + ' 条伏笔都在阈值内，且没有超过预定回收点。'))
    : h('div', { className: 'dn-radar-content' },
        h(StoryRadarChart, { entries, soloThreadId, onSelectThread }),
        h('div', { className: 'dn-radar-list', 'data-dn-radar-list': 'true' },
          entries.map((entry) => h('button', {
            key: entry.threadId,
            type: 'button',
            className: 'dn-radar-item' + (soloThreadId === entry.threadId ? ' is-active' : '') + ' is-' + entry.severity,
            'data-dn-radar-item': entry.threadId,
            'data-dn-radar-severity': entry.severity,
            onClick: () => onSelectThread(entry.threadId),
          },
      h('div', { className: 'dn-radar-item-head' },
        h(Badge, { tone: entry.severity === 'high' ? 'danger' : entry.severity === 'medium' ? 'warn' : '' }, '严重度 ' + (STORY_SEVERITY_LABELS[entry.severity] || entry.severity)),
        entry.codes.map((code) => h(Badge, { key: code, tone: '' }, STORY_RADAR_CODE_LABELS[code] || code)),
        h(Badge, { tone: STORY_PRIORITY_TONES[entry.priority] || '' }, '优先级 ' + (STORY_SEVERITY_LABELS[entry.priority] || entry.priority || '未知')),
        (entry.expected_before_chapter != null || entry.targetPayoffChapter != null)
          ? h(Badge, { tone: '' }, '预定回收 第 ' + (entry.expected_before_chapter ?? entry.targetPayoffChapter) + ' 章')
          : (entry.expected_before_volume != null ? h(Badge, { tone: '' }, '预定回收 第 ' + entry.expected_before_volume + ' 卷') : null),
      ),
      h('div', { className: 'dn-radar-item-text' }, entry.title || entry.text),
      h('div', { className: 'dn-meta' },
        '埋设 第 ' + ((entry.first_planted_chapter ?? entry.introducedChapter) === null ? '未知' : (entry.first_planted_chapter ?? entry.introducedChapter)) + ' 章 · '
        + '最近推进 第 ' + ((entry.last_advanced_chapter ?? entry.lastEventChapter) === null ? '无事件' : (entry.last_advanced_chapter ?? entry.lastEventChapter)) + ' 章 · '
        + '沉寂 ' + ((entry.dormant_chapters ?? entry.dormantFor) === null ? '未知' : (entry.dormant_chapters ?? entry.dormantFor)) + ' 章',
      ),
      (entry.first_planted_chapter ?? entry.introducedChapter)
        ? h('span', {
          className: 'dn-link',
          role: 'button',
          tabIndex: 0,
          onClick: (event) => { event.stopPropagation(); onOpenChapter(entry.first_planted_chapter ?? entry.introducedChapter) },
          onKeyDown: (event) => { if (event.key === 'Enter') { event.stopPropagation(); onOpenChapter(entry.first_planted_chapter ?? entry.introducedChapter) } },
        }, '跳转到第 ' + (entry.first_planted_chapter ?? entry.introducedChapter) + ' 章')
        : null,
      )),
    ),
  ),
  unregistered.length > 0
    ? h('div', { className: 'dn-radar-unregistered', 'data-dn-radar-unregistered': 'true' },
      h('div', { className: 'dn-section-label' }, '未登记（' + unregistered.length + '）'),
      h('div', { className: 'dn-meta' }, '章节事件引用了登记表中不存在的伏笔 id。轨道仍会绘制，但生命周期只能从事件推断。'),
      unregistered.map((row) => h('div', { key: row.id, className: 'dn-radar-item is-medium' },
        h('div', { className: 'dn-radar-item-text' }, row.id),
        h('div', { className: 'dn-meta' }, '出现于 ' + (row.chapters || []).map((n) => '第 ' + n + ' 章').join('、')),
      )),
    )
    : null,
  )
}

/**
 * The 连续性巡检 panel: deterministic findings plus the explicitly-disabled checks.
 * @param {{report: object|null, loading: boolean, error: string, projectPath: string,
 *   onOpenChapter: Function, onSoloThread: Function}} props - panel inputs.
 * @returns {object} React element.
 */
function StoryLintPanel({ report, loading, error, projectPath, onOpenChapter, onSoloThread }) {
  if (loading) return h(Pane, { title: '连续性巡检', narrow: true }, h(Empty, { icon: 'info', title: '正在运行确定性巡检…' }))
  if (error) return h(Pane, { title: '连续性巡检', narrow: true }, h(Note, { tone: 'danger', icon: 'alert' }, error))
  if (!report || !projectPath) return h(Pane, { title: '连续性巡检', narrow: true }, h(Empty, { icon: 'reference', title: '选择一个作品后运行巡检。' }))

  const findings = Array.isArray(report.findings) ? report.findings : []
  const unavailable = Array.isArray(report.unavailable) ? report.unavailable : []
  const grouped = new Map()
  for (const finding of findings) {
    if (!grouped.has(finding.code)) grouped.set(finding.code, [])
    grouped.get(finding.code).push(finding)
  }
  const codes = [...grouped.keys()].sort((a, b) => {
    const left = grouped.get(a)[0]
    const right = grouped.get(b)[0]
    const order = (STORY_SEVERITY_ORDER[left.severity] ?? 9) - (STORY_SEVERITY_ORDER[right.severity] ?? 9)
    return order !== 0 ? order : String(a).localeCompare(String(b))
  })

  return h(Pane, {
    title: '连续性巡检',
    subtitle: '确定性规则 · 只读，不改稿',
    narrow: true,
    actions: h(Badge, { tone: findings.length > 0 ? 'warn' : 'ok' }, findings.length + ' 条发现'),
  },
  unavailable.length > 0
    ? h('div', { className: 'dn-lint-unavailable', 'data-dn-lint-unavailable': 'true' },
      h('div', { className: 'dn-section-label' }, '未启用的检查'),
      h('div', { className: 'dn-meta' }, '这些检查因本作品缺少对应数据而无法运行，不代表通过。'),
      unavailable.map((row) => h('div', { key: row.code, className: 'dn-lint-unavailable-row', 'data-dn-lint-unavailable-code': row.code },
        h(Icon, { name: 'alert', size: 14 }),
        h('span', { className: 'dn-lint-code' }, STORY_LINT_UNAVAILABLE_LABELS[row.code] || row.code),
        h('span', { className: 'dn-meta' }, '未启用：' + row.reason),
      )),
    )
    : null,
  findings.length === 0
    ? h(Note, { tone: 'ok', icon: 'check' }, '确定性规则没有发现结构矛盾。')
    : codes.map((code) => h('section', { key: code, className: 'dn-lint-group' },
      h('div', { className: 'dn-lint-group-head' },
        h('span', { className: 'dn-section-label' }, STORY_LINT_CODE_LABELS[code] || code),
        h(Badge, { tone: '' }, grouped.get(code).length + ' 条'),
        h('span', { className: 'dn-meta dn-mono' }, code),
      ),
      grouped.get(code).map((finding, index) => h('div', {
        key: code + '-' + index,
        className: 'dn-lint-finding is-' + finding.severity,
        'data-dn-lint-finding': code,
      },
      h('div', { className: 'dn-lint-finding-head' },
        h(Badge, { tone: finding.severity === 'high' ? 'danger' : finding.severity === 'medium' ? 'warn' : '' }, '严重度 ' + (STORY_SEVERITY_LABELS[finding.severity] || finding.severity)),
        (finding.chapters || []).slice(0, 12).map((chapter) => h('button', {
          key: 'ch-' + chapter,
          type: 'button',
          className: 'dn-link',
          onClick: () => onOpenChapter(chapter),
        }, '第 ' + chapter + ' 章')),
        (finding.chapters || []).length > 12 ? h('span', { className: 'dn-meta' }, '…共 ' + finding.chapters.length + ' 章') : null,
        finding.threadId && onSoloThread
          ? h('button', { type: 'button', className: 'dn-link', onClick: () => onSoloThread(finding.threadId) }, '定位伏笔')
          : null,
      ),
      h('div', { className: 'dn-lint-finding-message' }, finding.message),
      h('div', { className: 'dn-lint-evidence', 'data-dn-lint-evidence': 'true' },
        h('span', { className: 'dn-meta' }, '证据'),
        (finding.evidence || []).slice(0, 6).map((item, evidenceIndex) => h('code', {
          key: 'ev-' + evidenceIndex,
          className: 'dn-lint-evidence-item',
        }, (item.chapter === null || item.chapter === undefined ? '' : '第 ' + item.chapter + ' 章 · ') + item.field + ': ' + item.value)),
        (finding.evidence || []).length > 6 ? h('span', { className: 'dn-meta' }, '…') : null,
      ),
      )),
    )),
  )
}

/**
 * The 设定影响波纹 panel (W1: read-only).
 *
 * W1 answers "what would this entity touch?" without editing anything: its
 * neighbour entities, the chapters that use it, and the threads tied to it. That
 * is useful on its own, and it is the preview W2 will reuse.
 *
 * @param {{index: object, selectedEntityId: string|null, ripple: object|null, query: string,
 *   onQuery: Function, onSelectEntity: Function, onOpenChapter: Function, onSoloThread: Function,
 *   onPreview: Function, onApply: Function, write: object}} props - panel inputs.
 * @returns {object} React element.
 */
function StoryRipplePanel({ index, selectedEntityId, ripple, query, onQuery, onSelectEntity, onOpenChapter, onSoloThread }) {
  if (!index) return h(Pane, { title: '设定影响波纹', narrow: true }, h(Empty, { icon: 'info', title: '正在读取故事索引…' }))

  const graphItem = (index.completeness && Array.isArray(index.completeness.items))
    ? index.completeness.items.find((item) => item.key === 'setting_graph')
    : null
  if (graphItem && !graphItem.present) {
    return h(Pane, { title: '设定影响波纹', subtitle: '本作品尚不可用', narrow: true },
      h(Empty, { icon: 'alert', title: '本作品尚无设定关系图，因此影响波纹暂不可用。', hint: '补齐方式：' + graphItem.howToComplete }),
    )
  }

  const results = searchEntities(index, query, { limit: 40 })
  return h(Pane, { title: '设定影响波纹', subtitle: '只读查询：关系网 · 出场章节 · 关联伏笔', narrow: true },
    h(TextField, { label: '搜索实体', value: query, onChange: onQuery, placeholder: '输入人物、势力或地点…', grow: true }),
    h('div', { className: 'dn-ripple-results', 'data-dn-ripple-results': 'true' },
      results.length === 0
        ? h('div', { className: 'dn-meta', style: { padding: '8px 0' } }, '没有匹配的实体。')
        : results.map((row) => h('button', {
          key: row.id,
          type: 'button',
          className: 'dn-nav-item' + (selectedEntityId === row.id ? ' is-active' : ''),
          'data-dn-ripple-entity': row.id,
          onClick: () => onSelectEntity(row.id),
        },
        h('span', { className: 'dn-nav-text' }, row.name),
        h('span', { className: 'dn-nav-meta' }, storyEntityTypeLabel(row.type) + ' · 出场 ' + row.appearsInCount + ' 章 · 伏笔 ' + row.threadCount),
        )),
    ),
    !ripple || !ripple.entity
      ? h('div', { className: 'dn-meta', style: { padding: '8px 0' } }, '选择一个实体，查看它的关系网、出场章节与关联伏笔。')
      : h('div', { className: 'dn-ripple-detail', 'data-dn-ripple-detail': ripple.entity.id },
        h('div', { className: 'dn-ripple-summary' },
          h('div', { className: 'dn-ripple-entity-name' }, storyEntityLabel(ripple.entity)),
          h(Badge, { tone: '' }, storyEntityTypeLabel(ripple.entity.type)),
          ripple.entity.importance
            ? h(Badge, { tone: '' }, '重要度 ' + (STORY_IMPORTANCE_LABELS[String(ripple.entity.importance).toLowerCase()] || ripple.entity.importance))
            : null,
          h(Badge, { tone: '' }, ripple.summary.neighborCount + ' 个邻居'),
          h(Badge, { tone: '' }, ripple.summary.chapterCount + ' 章出场'),
          h(Badge, { tone: '' }, ripple.summary.threadCount + ' 条伏笔'),
        ),
        ripple.entity.summary ? h('div', { className: 'dn-ripple-entity-summary' }, ripple.entity.summary) : null,
        h('div', { className: 'dn-section-label' }, '关系网（' + ripple.depth + ' 度）'),
        ripple.neighbors.length === 0
          ? h('div', { className: 'dn-meta' }, '该实体在关系图中没有相邻实体。')
          : h('div', { className: 'dn-ripple-neighbors' },
            ripple.neighbors.map((neighbor) => h('div', { key: neighbor.id, className: 'dn-ripple-neighbor' },
              h('span', { className: 'dn-ripple-neighbor-name' }, neighbor.name),
              h(Badge, { tone: '' }, storyEntityTypeLabel(neighbor.type)),
              neighbor.via && neighbor.via.label ? h('span', { className: 'dn-meta' }, neighbor.via.label) : null,
              neighbor.via && neighbor.via.type
                ? h('span', { className: 'dn-meta' }, RELATION_TYPE_LABELS[neighbor.via.type] || neighbor.via.type)
                : null,
            )),
          ),
        h('div', { className: 'dn-section-label' }, '出场章节（' + ripple.chapters.length + '）'),
        ripple.chapters.length === 0
          ? h('div', { className: 'dn-meta' }, '章节状态数据中没有出现该实体。')
          : h('div', { className: 'dn-ripple-chapters' },
            ripple.chapters.slice(0, 60).map((row) => h('button', {
              key: 'rc-' + row.ordinal,
              type: 'button',
              className: 'dn-chip',
              title: row.reason,
              onClick: () => onOpenChapter(row.ordinal),
            }, '第 ' + row.ordinal + ' 章')),
            ripple.chapters.length > 60 ? h('span', { className: 'dn-meta' }, '…共 ' + ripple.chapters.length + ' 章') : null,
          ),
        // the influence matrix. Derived entirely from the index through
        // `buildRipple` (one call per row), so this adds no Host request; the
        // panel's own empty state above already handles "no entity selected".
        h(StoryRippleMatrix, {
          matrix: buildInfluenceMatrix(index, selectedEntityId),
          onOpenChapter,
        }),
        h('div', { className: 'dn-section-label' }, '关联伏笔（' + ripple.threads.length + '）'),
        ripple.threads.length === 0
          ? h('div', { className: 'dn-meta' }, '没有伏笔登记引用该实体。')
          : ripple.threads.map((thread) => h('div', {
            key: thread.threadId,
            className: 'dn-ripple-thread',
            // The row is a container now that the action is its own button, so the
            // whole-row pointer cursor and top alignment of the button styling are
            // overridden here rather than by a new stylesheet rule.
            style: { alignItems: 'center', cursor: 'default' },
          },
          // The priority chip stays 高/中/低: the contract's foreshadowing_priority
          // scale is low/medium/high (story-schema.mjs:213), so the frame's P0/P1 is
          // not a vocabulary this contract has.
          h(Badge, { tone: STORY_PRIORITY_TONES[thread.priority] || '' }, STORY_SEVERITY_LABELS[thread.priority] || thread.priority || '未知'),
          h('span', { className: 'dn-ripple-thread-text', style: { flex: '1 1 auto' } }, thread.text),
          // The frame puts the action on an explicit right-hand 跳转 rather than the
          // whole row (docs/design/stitch/16-relational-lens-and-ripple.html:730-745).
          h('button', {
            type: 'button',
            className: 'dn-link',
            'data-dn-ripple-thread-jump': thread.threadId,
            'aria-label': '定位伏笔：' + thread.text,
            onClick: () => onSoloThread(thread.threadId),
          }, '跳转'),
          )),
      ),
  )
}

/**
 * The AI 巡检配置 panel: two tiers, each with a model and a reasoning effort.
 *
 * The Host validates the routing against the workspace's real
 * `subagent-model-selection` allowlist before anything is dispatched, and this
 * panel shows the model and effort a review actually ran with — a review whose
 * provenance is invisible cannot be judged.
 *
 * @param {{settings: object, onSettingsChange: Function, tier: string, onTierChange: Function,
 *   preview: object|null, running: boolean, error: string, degradedNote: string,
 *   lastResult: object|null, disabled: boolean, onRun: Function, onConfirm: Function}} props - panel inputs.
 * @returns {object} React element.
 */
function StoryRoutingPanel({
  settings,
  onSettingsChange,
  tier,
  onTierChange,
  preview,
  running,
  error,
  degradedNote,
  lastResult,
  disabled,
  onRun,
  onConfirm,
}) {
  const [copied, setCopied] = React.useState('')
  // Continuity preview and dispatch both hit the local-only `/continuity-command`
  // route; from a LAN view they are dead and say why instead of failing silently.
  const localOnly = lanScopeActive()
  const overrides = (settings && settings.overrides) || {}
  const current = { ...(overrides[tier] || {}) }
  const instruction = preview && preview.instruction ? preview.instruction : ''

  const updateOverride = (patch) => {
    onSettingsChange({
      ...settings,
      overrides: { ...overrides, [tier]: { ...current, ...patch } },
    })
  }

  const copyInstruction = async () => {
    if (!instruction) return
    const copiedNow = await copyStandaloneText(instruction)
    setCopied(copiedNow ? '已复制；请粘贴到 Orca Chat 执行。' : '无法自动复制，请手动选择文本。')
  }

  const tierDefaults = {
    t1: { provider: '', model: '', reasoning_effort: 'medium' },
    t2: { provider: '', model: '', reasoning_effort: 'high' },
  }
  const fallback = tierDefaults[tier] || tierDefaults.t1
  const effective = {
    provider: current.provider ?? fallback.provider,
    model: current.model ?? fallback.model,
    reasoning_effort: current.reasoning_effort || fallback.reasoning_effort,
  }

  return h(Pane, { title: 'AI 巡检', subtitle: '留空继承当前会话路由，也可按需覆写模型与思考强度', narrow: true },
    localOnly ? h(Note, { tone: 'warn', icon: 'alert' }, '仅支持在本机 Orca 中操作') : null,
    h('div', { className: 'dn-routing-tiers' },
      h('button', {
        type: 'button',
        className: 'dn-hud-filter' + (tier === 't1' ? ' is-active' : ''),
        onClick: () => onTierChange('t1'),
      }, 'T1 · 快速局部巡检'),
      h('button', {
        type: 'button',
        className: 'dn-hud-filter' + (tier === 't2' ? ' is-active' : ''),
        onClick: () => onTierChange('t2'),
      }, 'T2 · 深度全书终审'),
    ),
    h('div', { className: 'dn-meta' }, tier === 't1' ? '范围：本章 + 前后各 2 章 + 命中实体。目标秒级。' : '范围：全书结构化事件 / 账本聚合 + 故事圣经全文 + 全部伏笔轨。目标十秒级。'),
    h('div', { className: 'dn-field-grid' },
      h(TextField, {
        label: 'provider',
        value: effective.provider,
        onChange: (value) => updateOverride({ provider: value }),
        placeholder: '留空继承当前会话路由',
        grow: true,
      }),
      h(TextField, {
        label: 'model',
        value: effective.model,
        onChange: (value) => updateOverride({ model: value }),
        placeholder: '留空继承当前会话路由',
        grow: true,
      }),
      h(SelectField, {
        label: '思考强度',
        value: effective.reasoning_effort,
        onChange: (value) => updateOverride({ reasoning_effort: value }),
        options: STORY_EFFORT_OPTIONS.map((value) => ({ value, label: STORY_EFFORT_LABELS[value] || value })),
      }),
    ),
    h('div', { className: 'dn-action-row' },
      h('button', {
        type: 'button',
        className: 'dn-btn dn-btn-primary',
        disabled: disabled || running || localOnly,
        onClick: () => onRun({ tier, ...effective }),
      }, running ? '校验中…' : '生成巡检指令'),
      lastResult && lastResult.actual
        ? h(Badge, { tone: 'ok' }, '实际使用：' + (lastResult.actual.provider && lastResult.actual.model ? (lastResult.actual.provider + '/' + lastResult.actual.model) : '继承当前会话路由') + ' · ' + lastResult.actual.reasoning_effort)
        : null,
    ),
    degradedNote ? h(Note, { tone: 'warn', icon: 'alert' }, '已降级：', h('div', null, degradedNote)) : null,
    error ? h(Note, { tone: 'danger', icon: 'alert' }, error) : null,
    preview
      ? h('div', { className: 'dn-routing-preview', 'data-dn-routing-preview': 'true' },
        h('div', { className: 'dn-section-label' }, '指令预览（确认前不会执行）'),
        h('pre', { className: 'dn-routing-payload' }, JSON.stringify(preview.dispatch || {}, null, 2)),
        h('textarea', {
          className: 'dn-field',
          style: { minHeight: '120px', resize: 'vertical' },
          readOnly: true,
          value: instruction,
          'aria-label': 'Orca Chat 巡检指令',
        }),
        h('div', { className: 'dn-action-row' },
          h('button', { type: 'button', className: 'dn-btn', onClick: copyInstruction }, '复制到 Orca Chat'),
          h('button', { type: 'button', className: 'dn-btn dn-btn-primary', onClick: onConfirm, disabled: running || localOnly }, '确认并派发'),
          copied ? h('div', { className: 'dn-meta', 'aria-live': 'polite' }, copied) : null,
        ),
      )
      : null,
    h('div', { className: 'dn-meta' }, '留空则由 subagent 继承当前会话路由；若显式指定 provider 与 model，白名单外的模型会被拒绝而不是静默回退。'),
  )
}
