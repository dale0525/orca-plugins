// Novel Workbench workbench V2 — work overview stage.
//
// This is where selecting a work lands. It answers "what is this work?" and then
// gets out of the way: the work's own summary, a digest of what the work contains,
// one entry per stage, the authored contract that governs the writing, and the most
// recent edits. Editing happens in the stage that owns the material — the settings
// in 设定, the prose in 小说 — so this stage draws no form and reads no document.
//
// The three canon forms used to be stacked here (frame 06) and the outline and canon
// Markdown had their own tab strip. Both moved: the forms are the 设定 stage's own
// directory, and the outline is reached from the 画布 that draws it. A stage that
// both summarises and edits ends up doing neither job legibly, which is what made
// this page unreadable.

/**
 * The work's authored length, as a stamp.
 *
 * `chapters[].word_count` is recomputed by the Host from the chapter body on every
 * save, so summing it states the work's real length without a second read. A work
 * whose chapters carry no counts states nothing rather than printing 0 字, which
 * would read as "this work is empty".
 *
 * @param {object} project - catalogue row.
 * @returns {string} a stamp like '2 841 字', or an empty string when nothing counted.
 */
function overviewWordLabel(project) {
  const chapters = Array.isArray(project && project.chapters) ? project.chapters : []
  let total = 0
  let counted = false
  chapters.forEach((chapter) => {
    const words = Number(chapter && chapter.word_count)
    if (!Number.isFinite(words)) return
    counted = true
    total += words
  })
  if (!counted || total <= 0) return ''
  return total.toLocaleString('en-US').replace(/,/g, ' ') + ' 字'
}

/**
 * The digest: the counts the Host already computed, as cells of the frame's
 * 设定资产摘要 grid (frame 02).
 *
 * `bible_summary.counts` is the one place the work's tallies exist, so the grid
 * reads it rather than counting anything itself. A category the Host did not report
 * draws no cell at all: a 0 for a field that was never measured reads as "this work
 * has none", which is a different and false claim. A category the Host measured as
 * 0 does draw — 0 items is a real answer.
 *
 * Each cell also carries a thin proportional bar: the count's share of the largest
 * count shown. It is a true proportion of what was measured, never an invented
 * completion percentage — there is no target the work is being measured against.
 *
 * @param {{summary: object}} props - summary inputs.
 * @returns {object|null} React element, or null when nothing was measured.
 */
function OverviewDigest({ summary }) {
  const counts = (summary && summary.counts) || {}
  // 势力与空间 and 宝物与功法 each fold two Host counts into one cell. A cell whose
  // both fields are unmeasured is dropped; a cell with one measured field uses it.
  const sum = (left, right) => {
    const a = Number.isFinite(left) ? left : null
    const b = Number.isFinite(right) ? right : null
    if (a === null && b === null) return null
    return (a || 0) + (b || 0)
  }
  const cells = [
    { key: 'characters', label: '角色谱系', value: counts.characters, unit: '项' },
    { key: 'factions_locations', label: '势力与空间', value: sum(counts.factions, counts.locations), unit: '项' },
    { key: 'items_arts', label: '宝物与功法', value: sum(counts.items, counts.techniques), unit: '项' },
    { key: 'world_rules', label: '世界与法则', value: counts.worldRules, unit: '条' },
    { key: 'foreshadowing', label: '伏笔资产', value: counts.foreshadowing, unit: '条' },
    { key: 'relations', label: '人物关系', value: counts.relations, unit: '条' },
  ].filter((cell) => Number.isFinite(cell.value))
  // With nothing measured the left card would otherwise be a bare header beside a
  // populated 最近编辑 card. State the absence neutrally and fill the card, so the
  // two columns stay level.
  if (cells.length === 0) {
    return h('div', { className: 'flex-1 flex items-center justify-center px-5 py-8 font-body-sm text-body-sm text-on-surface-variant', 'data-dn-overview-digest': 'true' },
      '这部作品的设定尚未统计。')
  }
  const largest = cells.reduce((max, cell) => (cell.value > max ? cell.value : max), 0)
  return h('div', { className: 'grid grid-cols-2 sm:grid-cols-3 divide-x divide-y divide-outline-variant flex-1', 'data-dn-overview-digest': 'true' },
    cells.map((cell) => {
      const pct = largest > 0 ? Math.round((cell.value / largest) * 100) : 0
      // The 伏笔资产 cell states where its threads stand in place of the share: a
      // count alone cannot tell a planted thread from a paid-off one.
      const note = cell.key === 'foreshadowing' && summary
        ? [
          Number.isFinite(counts.resolved) ? '已回收 ' + counts.resolved : '',
          Number.isFinite(counts.advancing) ? '推进中 ' + counts.advancing : '',
        ].filter(Boolean).join(' · ')
        : ''
      return h('div', { key: cell.key, className: 'p-4 flex flex-col justify-between hover:bg-surface-container-low transition-colors duration-150' },
        h('span', { className: 'font-body-sm text-body-sm text-on-surface-variant' }, cell.label),
        h('span', { className: 'font-mono-md text-mono-md text-on-surface font-medium mt-2' }, String(cell.value) + ' ' + cell.unit),
        note
          ? h('span', { className: 'font-mono-sm text-mono-sm text-on-surface-variant mt-1' }, note)
          : h('div', { className: 'mt-2 h-1 w-full bg-surface-container rounded-full overflow-hidden', 'aria-hidden': 'true' },
            h('div', { className: 'h-full bg-accent rounded-full', 'data-dn-overview-bar-fill': 'true', style: { width: pct + '%' } }),
          ),
      )
    }),
  )
}

/**
 * The volume/unit/event the writer is at, as the frame's breadcrumb trail.
 *
 * The overview's job is "where am I and what do I do next". A work is authored
 * volume → unit → event, so the deepest place that exists is the place to resume;
 * a work with no outline yet has none of the three and states that instead of
 * drawing an empty trail.
 *
 * Every chip is a real record the Host projected (`outline_events`), never a
 * reconstruction from counts: the title shown is the title in the outline.
 *
 * @param {{project: object}} props - the work.
 * @returns {object|null} React element, or null when the work has no outline.
 */
function overviewAnchorTarget(project) {
  const projection = project && project.outline_events
  const units = projection && Array.isArray(projection.units) ? projection.units : []
  const volumes = Array.isArray(project && project.volumes) ? project.volumes : []
  if (units.length === 0) return null
  const ordered = [...units].sort((a, b) => {
    const volumeOf = (unit) => {
      const volume = volumes.find((row) => row && row.id === unit.volume_id)
      return volume && Number.isFinite(Number(volume.order)) ? Number(volume.order) : 0
    }
    return volumeOf(a) - volumeOf(b) || Number(a.order || 0) - Number(b.order || 0)
  })
  const withEvents = ordered.filter((unit) => Array.isArray(unit.events) && unit.events.length > 0)
  if (withEvents.length === 0) return null
  const writtenUnit = withEvents.find((unit) => unit.events.some((event) => event.status === 'written'))
  const unit = writtenUnit || withEvents[0]
  const event = (writtenUnit ? unit.events.find((row) => row.status === 'written') : null) || unit.events[0]
  return {
    volume: volumes.find((row) => row && row.id === unit.volume_id) || null,
    unit,
    event,
    written: Boolean(writtenUnit),
  }
}

function OverviewAnchor({ project }) {
  const target = overviewAnchorTarget(project)
  if (!target) return h('div', { className: 'flex flex-wrap items-center gap-2 font-body-md text-body-md text-on-surface-variant', 'data-dn-overview-anchor': 'true' }, '这本作品还没有排定大纲。')
  const { volume, unit, event } = target
  // A fresh span per slot: rendering one element instance twice is a reconciliation
  // hazard, and the two slashes are two different separators anyway.
  const separator = (key) => h('span', { key, className: 'text-ink-3', 'aria-hidden': 'true' }, '/')
  return h('div', { className: 'flex flex-wrap items-center gap-2 font-body-md text-body-md min-w-0', 'data-dn-overview-anchor': 'true' },
    volume ? h('span', { className: 'text-on-surface-variant' }, volume.title) : null,
    volume ? separator('sep-v') : null,
    h('span', { className: 'text-on-surface-variant' }, unit.title),
    separator('sep-u'),
    h('span', { className: 'font-medium text-on-surface truncate max-w-[22em]', title: event.outline_text }, event.outline_text),
    h('span', { className: 'ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-ok/10 text-ok font-label-sm text-label-sm flex-none' },
      h('span', { className: 'w-1.5 h-1.5 rounded-full bg-ok', 'aria-hidden': 'true' }),
      h('span', null, target.written ? '当前执笔' : '起始事件'),
    ),
  )
}

/**
 * One metric cell of the main entry's strip.
 *
 * @param {{label: string, children?: *}} props - cell inputs.
 * @returns {object} React element.
 */
function OverviewMetric({ label, children }) {
  return h('div', { className: 'px-5 py-3.5 space-y-1' },
    h('div', { className: 'font-label-sm text-label-sm text-on-surface-variant' }, label),
    h('div', { className: 'font-mono-md text-mono-md text-on-surface font-medium flex items-baseline gap-1.5 flex-wrap' }, children),
  )
}

/**
 * 卷与章 as the work's single main entry (frame 02).
 *
 * Selecting a work used to land on seven equal tiles, which said "pick a stage"
 * while the writer's next action is nearly always the same one: go back to the
 * chapter or event they were writing. The main entry states where writing stands,
 * offers the two ways back into it, and demotes the other stages to one row below.
 *
 * @param {{project: object, onOpenVolumes: Function, onContinue: Function}} props -
 *   the work and the two destinations.
 * @returns {object} React element.
 */
function OverviewMainEntry({ project, onOpenVolumes, onContinue }) {
  const volumes = Array.isArray(project && project.volumes) ? project.volumes : []
  const projection = (project && project.outline_events) || {}
  const units = Array.isArray(projection.units) ? projection.units : []
  const eventCount = Number(projection.event_count) || 0
  const writtenCount = Number(projection.written_count) || 0
  const words = overviewWordLabel(project)
  const chapterCount = Number(project && project.chapter_count) || 0
  const pct = eventCount > 0 ? Math.round((writtenCount / eventCount) * 1000) / 10 : 0
  // Resolve the resume target once; both the anchor and the button's disabled state
  // read this single result, so they cannot disagree.
  const target = overviewAnchorTarget(project)
  const anchor = OverviewAnchor({ project })
  return h('section', { className: 'bg-surface-container-lowest border border-outline-variant rounded-lg overflow-hidden', 'aria-label': '卷与章', 'data-dn-main-entry': 'true' },
    h('div', { className: 'px-5 py-4 space-y-4' },
      h('div', { className: 'flex items-center justify-between' },
        h('h2', { className: 'font-headline-sm text-headline-sm text-on-surface' }, '卷与章 · 当前创作坐标'),
      ),
      h('div', { className: 'flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-3.5 rounded-md bg-surface-container-low border border-outline-variant' },
        h('div', { className: 'min-w-0' }, anchor),
        h('div', { className: 'flex items-center gap-2.5 shrink-0' },
          h('button', {
            type: 'button',
            className: 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-accent text-accent-ink font-label-md text-label-md hover:bg-accent-hover transition-colors cursor-pointer select-none disabled:opacity-50',
            'data-dn-main-continue': 'true',
            disabled: !target,
            onClick: onContinue,
          }, h(Icon, { name: 'quill', size: 16 }), h('span', null, '继续执笔')),
          h('button', {
            type: 'button',
            className: 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-lowest border border-outline-variant text-on-surface font-label-md text-label-md hover:bg-surface-container-high transition-colors cursor-pointer select-none',
            'data-dn-main-open': 'true',
            onClick: onOpenVolumes,
          }, h(Icon, { name: 'book', size: 16 }), h('span', null, '打开卷与章')),
        ),
      ),
    ),
    h('div', { className: 'grid grid-cols-2 lg:grid-cols-4 border-t border-outline-variant divide-y lg:divide-y-0 lg:divide-x divide-outline-variant' },
      h(OverviewMetric, { label: '结构体量' },
        h('span', null, volumes.length + ' 卷 / ' + units.length + ' 单元 / ' + eventCount + ' 事件'),
      ),
      h(OverviewMetric, { label: '正文撰写' },
        h('span', null, words || '0 字'),
      ),
      h(OverviewMetric, { label: '事件完稿进度' },
        h('span', null, writtenCount + ' / ' + eventCount + ' 事件已完稿'),
        h('span', { className: 'font-mono-sm text-mono-sm text-ok font-medium' }, pct + '%'),
      ),
      h(OverviewMetric, { label: '已切分章节' },
        h('span', null, chapterCount + ' 章'),
      ),
    ),
  )
}

/**
 * The 作品总览 stage (frame 02).
 *
 * @param {{project: object, onSelectStage: Function}} props - the work and the
 *   stage navigation.
 * @returns {object} React element.
 */
function OverviewView({ project, onSelectStage, onEditBook, onOpenVolumes, onContinue }) {
  const bibleSummary = (project && project.bible_summary) || null
  const book = (bibleSummary && bibleSummary.book) || {}
  const updated = projectUpdatedStamp(project)
  const edits = Array.isArray(project && project.recent_edits) ? project.recent_edits : []

  // Frame 02's 其他工作区 row: one tile per remaining stage. 卷与章 is the main entry
  // above, so it is not repeated here. 小说 is a tile: it is the reading doorway,
  // distinct from 卷与章 which lists what to read.
  const STAGE_ENTRY_META = {
    canon: '角色与世界',
    relations: '人物关系网',
    foreshadowing: '伏笔时间线',
    novel: '正文阅读',
    screenplay: project.episode_count > 0 ? project.episode_count + ' 集' : '分集改编',
    production: '分镜生产',
    voices: '角色配音',
  }
  const STAGE_ENTRY_TILE = WORK_STAGE_ITEMS
    .filter((item) => item.id !== 'overview' && item.id !== 'volumes')

  return h('div', { className: 'flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain', 'data-dn-overview': 'true' },
    h('div', { className: 'w-full max-w-[1120px] mx-auto px-6 pt-8 pb-14 space-y-6' },
      // 1. 作品头区
      h('section', { className: 'flex flex-col md:flex-row md:items-start justify-between gap-4', 'aria-label': '作品概要' },
        h('div', { className: 'space-y-2 max-w-3xl min-w-0' },
          h('div', { className: 'flex flex-wrap items-center gap-2.5' },
            h('h1', { className: 'font-headline-lg text-headline-lg text-on-surface break-words min-w-0' }, project.title),
            book.genre
              ? h('span', { className: 'px-2 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant font-label-sm text-label-sm' }, book.genre)
              : null,
            h('span', { className: 'px-2 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant font-label-sm text-label-sm' }, stageTitle(project.current_stage)),
          ),
          book.premise
            ? h('p', { className: 'font-body-lg text-body-lg text-on-surface-variant leading-relaxed line-clamp-4 md:line-clamp-none' }, book.premise)
            : null,
          updated
            ? h('div', { className: 'flex items-center gap-2 font-mono-sm text-mono-sm text-ink-3 pt-0.5' }, h('span', null, '更新于 ' + updated))
            : null,
        ),
        typeof onEditBook === 'function'
          ? h('div', { className: 'shrink-0' },
            h('button', {
              type: 'button',
              className: 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-lowest border border-outline-variant text-on-surface font-label-md text-label-md hover:bg-surface-container-low transition-colors',
              'data-dn-overview-edit-book': 'true',
              onClick: onEditBook,
            }, h(Icon, { name: 'book', size: 16 }), h('span', null, '编辑作品信息')),
          )
          : null,
      ),

      // 2. 卷与章 · 当前创作坐标
      h(OverviewMainEntry, {
        project,
        onOpenVolumes: () => onSelectStage('volumes'),
        onContinue: () => (onContinue ? onContinue(overviewAnchorTarget(project)) : null),
      }),

      // 3. 其他工作区
      h('section', { className: 'space-y-3', 'aria-label': '其他工作区' },
        h('div', { className: 'flex items-center justify-between' },
          h('h2', { className: 'font-headline-sm text-headline-sm text-on-surface' }, '其他工作区'),
        ),
        h('div', { className: 'grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3' },
          STAGE_ENTRY_TILE.map((item) => h('button', {
            key: item.id,
            type: 'button',
            className: 'group flex flex-col justify-between p-3.5 rounded-lg bg-surface-container-lowest border border-outline-variant hover:bg-surface-container-low transition-colors text-left',
            'data-dn-stage-action': item.id,
            onClick: () => onSelectStage(item.id),
          },
            h('div', { className: 'flex items-center justify-between mb-3' },
              h('span', { className: 'text-on-surface-variant group-hover:text-on-surface transition-colors flex-none flex' }, h(Icon, { name: item.icon, size: 18 })),
              h('span', { className: 'text-ink-3 group-hover:text-on-surface transition-colors flex-none flex', 'aria-hidden': 'true' }, h(Icon, { name: 'chevronRight', size: 14 })),
            ),
            h('div', null,
              h('div', { className: 'font-label-md text-label-md text-on-surface' }, item.label),
              STAGE_ENTRY_META[item.id]
                ? h('div', { className: 'font-body-sm text-body-sm text-on-surface-variant mt-0.5 truncate' }, STAGE_ENTRY_META[item.id])
                : null,
            ),
          )),
        ),
      ),

      // 4. 下方两列信息区
      h('section', { className: 'grid grid-cols-1 lg:grid-cols-12 gap-4' },
        h('div', { className: 'lg:col-span-6 bg-surface-container-lowest border border-outline-variant rounded-lg overflow-hidden flex flex-col', 'aria-label': '设定资产摘要' },
          h('div', { className: 'px-5 py-3.5 border-b border-outline-variant flex items-center justify-between' },
            h('h2', { className: 'font-headline-sm text-headline-sm text-on-surface' }, '设定资产摘要'),
            h('button', {
              type: 'button',
              className: 'font-label-sm text-label-sm text-on-surface-variant hover:text-on-surface transition-colors',
              onClick: () => onSelectStage('canon'),
            }, '查看全部'),
          ),
          h(OverviewDigest, { summary: bibleSummary }),
        ),
        h('div', { className: 'lg:col-span-6 bg-surface-container-lowest border border-outline-variant rounded-lg overflow-hidden flex flex-col', 'aria-label': '最近编辑' },
          h('div', { className: 'px-5 py-3.5 border-b border-outline-variant flex items-center justify-between' },
            h('h2', { className: 'font-headline-sm text-headline-sm text-on-surface' }, '最近编辑'),
            edits.length > 0 ? h('span', { className: 'font-mono-sm text-mono-sm text-ink-3' }, edits.length + ' 条记录') : null,
          ),
          edits.length === 0
            ? h('div', { className: 'px-5 py-6 font-body-sm text-body-sm text-on-surface-variant' }, '这个作品还没有编辑记录。')
            : h('div', { className: 'divide-y divide-outline-variant', 'data-dn-overview-edits': 'true' },
              edits.map((row) => h('div', {
                key: row.path,
                className: 'px-5 py-3 flex items-center justify-between hover:bg-surface-container-low transition-colors',
              },
                h('div', { className: 'flex items-center gap-2.5 min-w-0' },
                  h('span', { className: 'text-on-surface-variant flex-none flex' }, h(Icon, { name: row.stage === 'canon' ? 'character' : 'reference', size: 16 })),
                  h('span', { className: 'font-body-md text-body-md text-on-surface truncate' }, recentEditLabel(row)),
                  h('span', { className: 'px-2 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant font-label-sm text-label-sm shrink-0' }, recentStageChip(row.stage)),
                ),
                h('span', { className: 'font-mono-sm text-mono-sm text-ink-3 shrink-0 ml-4' }, recentEditStamp(row.mtime_ms)),
              )),
            ),
        ),
      ),
    ),
  )
}
