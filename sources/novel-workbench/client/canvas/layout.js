// Novel Workbench workbench V3.1 — pipeline auto-layout (Phase B0).
//
// The canvas is not a scatter plot: a work's assets arrive as a narrative
// pipeline (novel → screenplay → shots → video), placed in columns that
// read left to right in production order.
//
// Volumes are defined by the work's blueprint.yaml. When volumes are empty, the
// canvas runs in Flat mode (single vertical stream in Column 1). Volumes support
// container-relative coordinates, whole-volume moving, folding, and planned state.

// Base x-origins of the pipeline stages. The novel stage expands from its base as
// volumes are added, and the later stages shift right to stay clear of it.
const PIPELINE_COLUMNS = {
  novel: 0,
  screenplay: 900,
  production: 1380,
  video: 1860,
}


// Vertical spacing.
const PIPELINE_GAP_Y = 24

const PIPELINE_HEADER_Y = 0


// Horizontal spacing.
const VOLUME_COLUMN_GAP = 40

const PIPELINE_STAGE_GAP = 160


// ── Card metrics ───────────────────────────────────────────────────────────
// A card's height is decided here, not by whatever text it happens to carry.
// `styles.js` pins each band of the card to these same numbers and clips what the
// band cannot show, so a card can never grow past the slot the layout reserved
// for it. A card that outgrows its slot is exactly what makes two cards paint on
// top of each other and what let a chapter card cover its volume header.
const CARD_PAD_Y = 22 // 1px border × 2 + 10px padding × 2

const CARD_BAND_GAP = 6 // the card's flex gap and the body's flex gap

const CARD_HEAD_HEIGHT = 20

const CARD_SUMMARY_LINE = 18 // one 12px line at the card's 1.45 line-height

const CARD_SUMMARY_HEIGHT = CARD_SUMMARY_LINE * 2 // the two-line summary budget

const CARD_FACTS_HEIGHT = 22 // one chip row: chips ellipsise, they never wrap

// The narrative goal gets a band of its own. It used to be a chip in the
// 22px facts row, where a full sentence had room for two or three characters and
// the rest lived in a tooltip nobody opens. Two clamped lines is the smallest band
// that makes the goal readable without turning the card into a document — the
// canvas stays a summary, and the drawer stays where the whole sentence is read.
const CARD_GOAL_HEIGHT = CARD_SUMMARY_LINE * 2

const CARD_ACTIONS_HEIGHT = 26

const CARD_ADD_SLOT_HEIGHT = 44


// Container chrome. The header band sits *above* the column, so a volume header
// can never cover the first chapter card — reserving its height at the bottom
// instead is what put the header under the cards.
//
// A band is what the container reserves; the bar is what `.dn-group-head` draws
// inside it. They differ by the container's own border, which the stylesheet draws
// inside the container's box, so a band of 91 holds a 90px bar above the column.
//
// The volume bar is 90 because the three narrative fields each get their own row
// 6+6 padding, a 20px title row, a 2px line gap and three 16px narrative
// rows with the 4px gaps between them. Putting them back on one row is what left
// two or three characters visible per field.
const GROUP_BORDER = 1

const VOLUME_HEAD_BAR = 90

const VOLUME_HEAD_BAND = VOLUME_HEAD_BAR + GROUP_BORDER

const VOLUME_FOOT_HEIGHT = 48

const GROUP_PAD = 16


/**
 * Whether a card carries a narrative-goal band of its own.
 *
 * The goal used to be one more chip in the facts row, where a whole sentence had
 * room for two or three characters and the rest lived in a tooltip. It now gets a
 * two-line band, which means the card's height depends on this answer — so the
 * question is asked in exactly one function, and `nodes.js` renders from it rather
 * than from a second copy of the rule.
 *
 * A planned volume is the exception that proves it: for those, the goal IS the
 * card's summary, and drawing it twice would spend 36px to repeat one line.
 *
 * @param {{kind?: string, subtitle?: string, meta?: object}} node - node in progress.
 * @returns {boolean} true when the card must reserve and draw a goal band.
 */
function nodeHasGoalBand(node) {
  const source = node || {}
  const meta = source.meta || {}
  if (source.kind === 'chapter') return Boolean(meta.follow_goal)
  if (source.kind === 'volume') return Boolean(meta.narrative_goal) && source.subtitle !== meta.narrative_goal
  return false
}


/**
 * The vertical space one stacked card needs.
 *
 * Each figure is the CSS band of the same name, so the reserved slot is an upper
 * bound on what the card can render. A card carries a summary, a facts row and an
 * action row, minus whichever band its content does not fill.
 *
 * @param {{kind?: string, subtitle?: string, meta?: object}} node - node in progress.
 * @returns {number} reserved height in world pixels.
 */
function cardStackHeight(node) {
  const source = node || {}
  const meta = source.meta || {}
  if (meta.isAddSlot) return CARD_ADD_SLOT_HEIGHT
  const bands = []
  if (source.subtitle) bands.push(CARD_SUMMARY_HEIGHT)
  // The same predicate `nodes.js` renders the band with, so a reserved band and a
  // drawn band cannot disagree about whether this card has a goal.
  if (nodeHasGoalBand(source)) bands.push(CARD_GOAL_HEIGHT)
  bands.push(CARD_FACTS_HEIGHT)
  bands.push(CARD_ACTIONS_HEIGHT)
  const inner = bands.reduce((sum, height) => sum + height, 0) + (bands.length - 1) * CARD_BAND_GAP
  return Math.max(NODE_MIN_HEIGHT, CARD_PAD_Y + CARD_HEAD_HEIGHT + CARD_BAND_GAP + inner)
}


/**
 * The meta a node carries, including the asset's own document path.
 *
 * @param {object} asset - source asset record.
 * @param {object} [extra] - additional meta fields.
 * @returns {object} node meta.
 */
function nodeMeta(asset, extra) {
  const source = asset || {}
  const meta = { ...(source.meta || {}), ...(extra || {}) }
  const candidate = typeof source.path === 'string' && source.path !== '' ? source.path : null
  if (candidate && typeof meta.path !== 'string') meta.path = candidate
  return meta
}


/**
 * Build or normalize the stable node id for one asset.
 * Under V3.1, chapters use semantic ids (e.g. `chapter_001`) and containers use
 * `vol_<slug>`.
 *
 * @param {string} kind - node kind (`chapter`, `volume`, `screenplay`, `shot`, `video`).
 * @param {string} key - asset key or identifier.
 * @returns {string} node id.
 */
function canvasNodeId(kind, key) {
  if (!kind && !key) return ''
  const strKey = String(key || '')
  if (kind === 'chapter') {
    if (strKey.startsWith('chapter_')) return strKey
    const match = strKey.match(/chapter_(\w+)/)
    if (match) return 'chapter_' + match[1]
    if (/^\d+$/.test(strKey)) return 'chapter_' + strKey.padStart(3, '0')
    return strKey
  }
  if (kind === 'volume') {
    if (strKey.startsWith('vol_')) return strKey
    return 'vol_' + strKey
  }
  return String(kind) + ':' + strKey
}


/**
 * Strict ordinal sort for chapters with deterministic tie-break.
 *
 * @param {object} a - first chapter.
 * @param {object} b - second chapter.
 * @returns {number} sort order.
 */
function compareChapters(a, b) {
  const ao = Number(a && a.ordinal)
  const bo = Number(b && b.ordinal)
  const aValid = Number.isFinite(ao)
  const bValid = Number.isFinite(bo)
  if (aValid && bValid && ao !== bo) return ao - bo
  if (aValid && !bValid) return -1
  if (!aValid && bValid) return 1
  const aId = String((a && (a.id || a.path)) || '')
  const bId = String((b && (b.id || b.path)) || '')
  return aId.localeCompare(bId, 'zh-Hans')
}


/**
 * Strict blueprint order sort for volumes with deterministic tie-break.
 *
 * @param {object} a - first volume.
 * @param {object} b - second volume.
 * @returns {number} sort order.
 */
function compareVolumes(a, b) {
  const ao = Number(a && a.order)
  const bo = Number(b && b.order)
  const aValid = Number.isFinite(ao)
  const bValid = Number.isFinite(bo)
  if (aValid && bValid && ao !== bo) return ao - bo
  if (aValid && !bValid) return -1
  if (!aValid && bValid) return 1
  const aId = String((a && a.id) || '')
  const bId = String((b && b.id) || '')
  return aId.localeCompare(bId, 'zh-Hans')
}


/**
 * Lay out one work's assets as a pipeline of columns.
 *
 * Supports blueprint volume list, Flat mode (no volume container, Column 1 vertical
 * stream), planned volumes, and empty-stage collapse.
 *
 * @param {{chapters?: Array, volumes?: Array, blueprint?: object,
 *   screenplay?: Array, shots?: Array, video?: Array, collapsedVolumes?: Array,
 *   groups?: object}} input - work assets.
 * @returns {{nodes: Array, groups: Array, bounds: object|null}} layout.
 */
function layoutPipeline(input) {
  const source = input || {}
  const nodes = []
  const groups = []

  const collapsed = new Set(
    (Array.isArray(source.collapsedVolumes) ? source.collapsedVolumes : [])
      .map((val) => String(val))
  )
  if (source.groups && typeof source.groups === 'object') {
    for (const [key, val] of Object.entries(source.groups)) {
      if (val && val.collapsed === true) collapsed.add(String(key))
    }
  }

  // ── Novel stage: volumes or Flat mode ───────────────────────────────────────
  const rawChapters = Array.isArray(source.chapters) ? source.chapters.filter(Boolean) : []
  const sortedChapters = rawChapters.slice().sort(compareChapters)

  const rawVolumes = Array.isArray(source.volumes)
    ? source.volumes.filter(Boolean)
    : (Array.isArray(source.blueprint?.volumes) ? source.blueprint.volumes.filter(Boolean) : [])
  const sortedVolumes = rawVolumes.slice().sort(compareVolumes)

  const isFlatMode = sortedVolumes.length === 0
  const novelX = PIPELINE_COLUMNS.novel
  const volumeStride = NODE_WIDTH + VOLUME_COLUMN_GAP

  let novelColumnsCount = 0

  if (isFlatMode) {
    // Flat mode: all chapters form one global vertical stream in Column 1.
    // No outer bounding box, no group rectangle.
    if (sortedChapters.length > 0) {
      novelColumnsCount = 1
      let flatCursor = PIPELINE_HEADER_Y
      sortedChapters.forEach((chapter) => {
        const node = {
          id: chapter.id || ('chapter_' + String(chapter.ordinal).padStart(3, '0')),
          kind: 'chapter',
          key: String(chapter.id || chapter.ordinal),
          title: '第 ' + chapter.ordinal + ' 章 · ' + String(chapter.title || ''),
          subtitle: String(chapter.summary || ''),
          x: novelX,
          y: flatCursor,
          width: NODE_WIDTH,
          height: NODE_MIN_HEIGHT,
          collapsed: false,
          meta: {
            ordinal: chapter.ordinal,
            path: chapter.path || null,
            words: Number(chapter.word_count || chapter.words || 0),
            summary: chapter.summary || '',
            summary_status: chapter.summary_status || 'empty',
            follow_goal: chapter.follow_goal || '',
            volume_id: chapter.volume_id !== undefined ? chapter.volume_id : null,
          },
        }
        // A chapter that carries a summary needs a taller card; the cursor walks
        // over the height actually reserved, so a taller card pushes the next one
        // down instead of being painted over by it.
        node.height = cardStackHeight(node)
        flatCursor = node.y + node.height + PIPELINE_GAP_Y
        nodes.push(node)
      })

      // Action slot at the end of Column 1
      nodes.push({
        id: 'action:add-chapter-flat',
        kind: 'chapter',
        key: 'action:add-chapter-flat',
        title: '+ 新增章节',
        subtitle: '',
        x: novelX,
        y: flatCursor,
        width: NODE_WIDTH,
        height: CARD_ADD_SLOT_HEIGHT,
        collapsed: false,
        meta: {
          isAddSlot: true,
          volume_id: null,
        },
      })
    }
  } else {
    // Multi-volume Mode: one column per volume, ordered by blueprint `order`
    novelColumnsCount = sortedVolumes.length

    const volumeChaptersMap = new Map()
    for (const vol of sortedVolumes) {
      volumeChaptersMap.set(vol.id, [])
    }
    const overflowChapters = []
    // Two different faults land in the staging column, and 06-canvas-volume-states.html
    // draws them apart: a chapter with no volume assigned yet (待整理) and a chapter
    // naming a volume id the blueprint does not declare (a broken reference that needs
    // the volume created first). The Ledger already counts the second one separately
    // (story-ledger.mjs unknown_volume_chapters), so collapsing both into one container
    // hid the only one the writer has to act on. The count is taken here, where the
    // volume set is already in hand, rather than re-derived by the renderer.
    let unknownVolumeCount = 0

    for (const chapter of sortedChapters) {
      if (chapter.volume_id && volumeChaptersMap.has(chapter.volume_id)) {
        volumeChaptersMap.get(chapter.volume_id).push(chapter)
      } else {
        if (chapter.volume_id) unknownVolumeCount += 1
        overflowChapters.push(chapter)
      }
    }

    sortedVolumes.forEach((volume, volumeOffset) => {
      const volumeColumn = novelX + volumeOffset * volumeStride
      const volChapters = volumeChaptersMap.get(volume.id) || []
      const isPlanned = volume.status === 'planned'
      // renders an outline-only volume through the collapsed-summary
      // card path with a chapter count of 0 — which is the honest count for a
      // volume that has no chapters yet. Forcing the collapse for every planned
      // volume went further than the rule says and hid real chapters: a chapter
      // whose Frontmatter points at a planned volume was not placed as a node at
      // all, so it vanished from the canvas while the card claimed "0 章". A
      // planned volume that has acquired chapters therefore renders normally, so
      // the author can see what it now contains.
      const isCollapsed = (isPlanned && volChapters.length === 0)
        || collapsed.has(volume.id)
        || collapsed.has(String(volume.order))

      const totalWords = volChapters.reduce((sum, ch) => sum + Number(ch.word_count || ch.words || 0), 0)
      const fromOrdinal = volChapters[0] ? volChapters[0].ordinal : 0
      const toOrdinal = volChapters[volChapters.length - 1] ? volChapters[volChapters.length - 1].ordinal : 0
      const chapterRangeText = volChapters.length > 0 ? ('第 ' + fromOrdinal + ' – ' + toOrdinal + ' 章') : ''

      if (isCollapsed) {
        // Collapsed-volume summary card path (reused for planned volumes)
        const summaryNode = {
          id: volume.id,
          kind: 'volume',
          key: volume.id,
          title: volume.title,
          subtitle: isPlanned
            ? (volume.narrative_goal || volume.summary || '大纲预规划卷')
            : (chapterRangeText ? (chapterRangeText + ' · ' + volChapters.length + ' 章') : (volume.summary || '')),
          // Reported separately so a planned volume that has acquired chapters
          // still declares itself pre-planned without lying about its contents.
          x: volumeColumn,
          y: PIPELINE_HEADER_Y,
          width: NODE_WIDTH,
          height: NODE_MIN_HEIGHT,
          collapsed: true,
          meta: {
            volume_id: volume.id,
            volumeIndex: volume.order ?? (volumeOffset + 1),
            from: fromOrdinal,
            to: toOrdinal,
            chapterCount: volChapters.length,
            words: totalWords,
            planned: isPlanned,
            status: volume.status || 'active',
            narrative_goal: volume.narrative_goal || '',
          },
        }
        summaryNode.height = cardStackHeight(summaryNode)
        nodes.push(summaryNode)

        groups.push({
          id: volume.id,
          kind: 'volume',
          volume_id: volume.id,
          volumeIndex: volume.order ?? (volumeOffset + 1),
          title: volume.title,
          from: fromOrdinal,
          to: toOrdinal,
          chapterCount: volChapters.length,
          planned: isPlanned,
          wordCount: totalWords,
          subtitle: isPlanned ? '预规划 · 0 章' : (chapterRangeText + ' · ' + volChapters.length + ' 章 · ' + totalWords + ' 字'),
          narrative_goal: volume.narrative_goal || '',
          ending_hook: volume.ending_hook || '',
          climax_payoff: volume.climax_payoff || null,
          x: volumeColumn - GROUP_PAD,
          y: PIPELINE_HEADER_Y - VOLUME_HEAD_BAND,
          width: NODE_WIDTH + GROUP_PAD * 2,
          height: VOLUME_HEAD_BAND + summaryNode.height + GROUP_PAD,
          headHeight: VOLUME_HEAD_BAND,
          footHeight: 0,
          collapsed: true,
        })
      } else {
        // Expanded volume column. The column starts at the pipeline header and the
        // container's header band is reserved *above* it, so the band can never be
        // painted over by the first chapter card.
        let columnCursor = PIPELINE_HEADER_Y
        volChapters.forEach((chapter) => {
          const node = {
            id: chapter.id || ('chapter_' + String(chapter.ordinal).padStart(3, '0')),
            kind: 'chapter',
            key: String(chapter.id || chapter.ordinal),
            title: '第 ' + chapter.ordinal + ' 章 · ' + String(chapter.title || ''),
            subtitle: String(chapter.summary || ''),
            x: volumeColumn,
            y: columnCursor,
            width: NODE_WIDTH,
            height: NODE_MIN_HEIGHT,
            collapsed: false,
            meta: {
              ordinal: chapter.ordinal,
              path: chapter.path || null,
              words: Number(chapter.word_count || chapter.words || 0),
              summary: chapter.summary || '',
              summary_status: chapter.summary_status || 'empty',
              follow_goal: chapter.follow_goal || '',
              volume_id: volume.id,
              volumeIndex: volume.order ?? (volumeOffset + 1),
            },
          }
          node.height = cardStackHeight(node)
          columnCursor = node.y + node.height + PIPELINE_GAP_Y
          nodes.push(node)
        })

        const contentBottom = volChapters.length > 0 ? (columnCursor - PIPELINE_GAP_Y) : PIPELINE_HEADER_Y
        groups.push({
          id: volume.id,
          kind: 'volume',
          volume_id: volume.id,
          volumeIndex: volume.order ?? (volumeOffset + 1),
          title: volume.title,
          from: fromOrdinal,
          to: toOrdinal,
          chapterCount: volChapters.length,
          // The planned state is a property of the outline, not of how the column
          // is drawn, so an expanded planned volume still declares it —
          // rule 5 wants the author to see that the volume is pre-planned.
          planned: isPlanned,
          status: volume.status || 'active',
          narrative_goal: volume.narrative_goal || '',
          ending_hook: volume.ending_hook || '',
          climax_payoff: volume.climax_payoff || null,
          wordCount: totalWords,
          subtitle: (chapterRangeText ? (chapterRangeText + ' · ') : '') + volChapters.length + ' 章 · ' + totalWords + ' 字',
          x: volumeColumn - GROUP_PAD,
          y: PIPELINE_HEADER_Y - VOLUME_HEAD_BAND,
          width: NODE_WIDTH + GROUP_PAD * 2,
          height: VOLUME_HEAD_BAND + (contentBottom - PIPELINE_HEADER_Y) + VOLUME_FOOT_HEIGHT,
          headHeight: VOLUME_HEAD_BAND,
          footHeight: VOLUME_FOOT_HEIGHT,
          collapsed: false,
        })
      }
    })

    // Overflow column for unassigned chapters
    if (overflowChapters.length > 0) {
      const overflowOffset = sortedVolumes.length
      const overflowColumn = novelX + overflowOffset * volumeStride
      novelColumnsCount += 1
      let overflowCursor = PIPELINE_HEADER_Y

      overflowChapters.forEach((chapter) => {
        const node = {
          id: chapter.id || ('chapter_' + String(chapter.ordinal).padStart(3, '0')),
          kind: 'chapter',
          key: String(chapter.id || chapter.ordinal),
          title: '第 ' + chapter.ordinal + ' 章 · ' + String(chapter.title || ''),
          subtitle: String(chapter.summary || ''),
          x: overflowColumn,
          y: overflowCursor,
          width: NODE_WIDTH,
          height: NODE_MIN_HEIGHT,
          collapsed: false,
          meta: {
            ordinal: chapter.ordinal,
            path: chapter.path || null,
            words: Number(chapter.word_count || chapter.words || 0),
            summary: chapter.summary || '',
            summary_status: chapter.summary_status || 'empty',
            follow_goal: chapter.follow_goal || '',
            volume_id: null,
            warning: '未定卷',
          },
        }
        node.height = cardStackHeight(node)
        overflowCursor = node.y + node.height + PIPELINE_GAP_Y
        nodes.push(node)
      })

      const overflowBottom = overflowCursor - PIPELINE_GAP_Y
      groups.push({
        id: 'vol_overflow',
        kind: 'volume',
        volume_id: 'vol_overflow',
        volumeIndex: overflowOffset + 1,
        title: '未定卷暂存区',
        from: overflowChapters[0].ordinal,
        to: overflowChapters[overflowChapters.length - 1].ordinal,
        chapterCount: overflowChapters.length,
        subtitle: '待整理 · ' + overflowChapters.length + ' 章',
        // 06-canvas-volume-states.html draws a red alert strip above the container
        // naming the fault that has to be fixed before the container can be emptied.
        // It is set only when at least one chapter names a volume the blueprint does
        // not declare: a container holding merely unassigned chapters is the normal
        // 待整理 state and needs no alarm.
        alert: unknownVolumeCount > 0
          ? '存在 ' + unknownVolumeCount + ' 个章节引用了不存在的卷 id，请先创建对应的卷。'
          : null,
        x: overflowColumn - GROUP_PAD,
        y: PIPELINE_HEADER_Y - VOLUME_HEAD_BAND,
        width: NODE_WIDTH + GROUP_PAD * 2,
        height: VOLUME_HEAD_BAND + (overflowBottom - PIPELINE_HEADER_Y) + VOLUME_FOOT_HEIGHT,
        headHeight: VOLUME_HEAD_BAND,
        footHeight: VOLUME_FOOT_HEIGHT,
        collapsed: false,
        warning: true,
      })
    }
  }

  // novelWidth depends only on the number of volume columns, not on height
  const novelWidth = novelColumnsCount > 0
    ? novelColumnsCount * volumeStride - VOLUME_COLUMN_GAP
    : 0

  // ── Downstream stage geometry & Empty-stage collapse ─────────
  const screenplayX = novelWidth > 0
    ? novelX + novelWidth + PIPELINE_STAGE_GAP
    : novelX

  const screenplay = Array.isArray(source.screenplay) ? source.screenplay.filter(Boolean) : []
  const hasScreenplay = screenplay.length > 0
  const screenplayWidth = hasScreenplay ? NODE_WIDTH : 0

  const productionX = screenplayX + screenplayWidth + PIPELINE_STAGE_GAP

  const shots = Array.isArray(source.shots) ? source.shots.filter(Boolean) : []
  const hasProduction = shots.length > 0
  const productionWidth = hasProduction ? NODE_WIDTH : 0

  const videoX = productionX + productionWidth + PIPELINE_STAGE_GAP

  const video = Array.isArray(source.video) ? source.video.filter(Boolean) : []

  // Place screenplay nodes or empty-stage placeholder card
  if (hasScreenplay) {
    let sceneCursor = PIPELINE_HEADER_Y
    screenplay.forEach((scene, index) => {
      const node = {
        id: scene.id || canvasNodeId('screenplay', scene.path || index),
        kind: 'screenplay',
        key: String(scene.id || scene.path || index),
        title: String(scene.title || '未命名场次'),
        subtitle: String(scene.summary || ''),
        x: screenplayX,
        y: sceneCursor,
        width: NODE_WIDTH,
        height: NODE_MIN_HEIGHT,
        collapsed: false,
        meta: nodeMeta(scene),
      }
      node.height = cardStackHeight(node)
      sceneCursor = node.y + node.height + PIPELINE_GAP_Y
      nodes.push(node)
    })
  } else if (novelWidth > 0) {
    nodes.push({
      id: 'placeholder:screenplay',
      kind: 'screenplay',
      key: 'placeholder:screenplay',
      title: '+ 发起剧本改编',
      subtitle: '根据小说章节改编为剧本',
      x: screenplayX,
      y: PIPELINE_HEADER_Y,
      width: 48,
      height: NODE_MIN_HEIGHT,
      collapsed: false,
      placeholder: true,
      // 06-canvas-volume-states.html labels each collapsed downstream stage with
      // the readiness word for that stage, below the vertical title. Without the
      // word the card only said what it would create, never whether the pipeline
      // had reached it. The screenplay stage is reached from the novel stage, and
      // this branch only runs once that exists, so it is always 待启动.
      meta: { placeholder: true, stage: 'screenplay', status: '待启动' },
    })
  }

  // Place shot nodes or empty-stage placeholder card
  if (hasProduction) {
    let shotCursor = PIPELINE_HEADER_Y
    shots.forEach((shot, index) => {
      const node = {
        id: canvasNodeId('shot', shot.id || shot.shot_id || index),
        kind: 'shot',
        key: String(shot.id || shot.shot_id || index),
        title: String(shot.title || shot.shot_id || '未命名镜头'),
        subtitle: String(shot.prompt || ''),
        x: productionX,
        y: shotCursor,
        width: NODE_WIDTH,
        height: NODE_MIN_HEIGHT,
        collapsed: false,
        meta: nodeMeta(shot),
      }
      node.height = cardStackHeight(node)
      shotCursor = node.y + node.height + PIPELINE_GAP_Y
      nodes.push(node)
    })
  } else if (hasScreenplay) {
    nodes.push({
      id: 'placeholder:production',
      kind: 'shot',
      key: 'placeholder:production',
      title: '+ 创建分镜',
      subtitle: '根据剧本场次拆解生成镜头',
      x: productionX,
      y: PIPELINE_HEADER_Y,
      width: 48,
      height: NODE_MIN_HEIGHT,
      collapsed: false,
      placeholder: true,
      meta: { placeholder: true, stage: 'production', status: '待规划' },
    })
  }

  // Place video
  let videoCursor = PIPELINE_HEADER_Y
  video.forEach((clip, index) => {
    const node = {
      id: canvasNodeId('video', clip.id || clip.path || index),
      kind: 'video',
      key: String(clip.id || clip.path || index),
      title: String(clip.title || '成片'),
      subtitle: String(clip.subtitle || ''),
      x: videoX,
      y: videoCursor,
      width: NODE_WIDTH,
      height: NODE_MIN_HEIGHT,
      collapsed: false,
      meta: nodeMeta(clip),
    }
    node.height = cardStackHeight(node)
    videoCursor = node.y + node.height + PIPELINE_GAP_Y
    nodes.push(node)
  })

  // Bounds
  if (nodes.length === 0 && groups.length === 0) {
    return { nodes: [], groups: [], bounds: null }
  }

  const framed = groups.length > 0
    ? nodes.concat(groups.map((group) => ({
      x: group.x,
      y: group.y,
      width: group.width,
      height: group.height,
    })))
    : nodes

  // 09-canvas-flat-and-chapter-ops.html draws a summary strip above a flat-mode
  // column — 全书 N 章 · N 字 · N 个未闭合伏笔 — plus the 拆分添加卷纲 control that
  // converts the flat stream into volumes. The first two are properties of the
  // pipeline decision this function already made, so they are published here rather
  // than recomputed by the view from the same inputs. (The third count comes from the
  // story index, which this function never sees.)
  // A chapter card carrying meta.isAddSlot is the 新增章节 control, not a chapter: it is
  // drawn at chapter size in the same column, and counting it would make the strip
  // report one more chapter than the book has.
  const chapterNodes = nodes.filter((node) => node.kind === 'chapter' && !(node.meta && node.meta.isAddSlot))
  const wordTotal = chapterNodes.reduce((sum, node) => sum + (Number(node.meta && node.meta.words) || 0), 0)

  // 09-canvas-flat-and-chapter-ops.html's footer reports whether the chapter ordinals run
  // 1..N without a hole — the condition 修复序号空洞 exists to restore, so the writer can
  // see whether the control is needed before pressing it. It is derived from the same
  // chapter nodes the cards were built from, so the strip and the canvas can never
  // disagree. The schema makes ordinal the one ordering truth across the whole book, so
  // contiguity is asked of the whole set rather than per volume.
  const ordinals = chapterNodes
    .map((node) => Number(node.meta && node.meta.ordinal))
    .filter((ordinal) => Number.isFinite(ordinal))
    .sort((a, b) => a - b)
  const ordinalGap = ordinals.some((ordinal, index) => ordinal !== index + 1)

  return {
    nodes,
    groups,
    bounds: boundsOfRects(framed),
    flatMode: isFlatMode,
    chapterCount: chapterNodes.length,
    wordTotal,
    ordinalGap,
  }
}
