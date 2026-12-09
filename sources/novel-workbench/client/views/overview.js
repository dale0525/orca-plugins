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
 * Drop the placeholder rows a facts array contributes when it does not apply.
 *
 * A panel builds its rows inline and uses null for a row that has nothing to
 * say. Both fact arrays on this stage share one predicate so a new optional row
 * cannot be added to one of them behind a weaker guard than the other's.
 *
 * @param {{key: string, value: *}|null} fact - one candidate row.
 * @returns {boolean} true when the row has something to show.
 */
function isPresentFact(fact) {
  return fact !== null && fact !== undefined && fact.value !== undefined && fact.value !== null && fact.value !== ''
}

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
 * The digest: the counts the Host already computed, as one row per category.
 *
 * `bible_summary.counts` is the one place the work's tallies exist,
 * so the strip reads it rather than counting anything itself. A category the Host
 * did not report draws no row at all: a 0 for a field that was never measured reads
 * as "this work has none", which is a different and false claim. A category the
 * Host measured as 0 does draw — 0 items is a real, useful answer.
 *
 * The bar is the count's share of the largest count shown. It is a true proportion
 * of what was measured, never an invented completion percentage: there is no
 * target the work is being measured against, so a percentage would be fabricated.
 *
 * @param {{summary: object}} props - summary inputs.
 * @returns {object|null} React element, or null when nothing was measured.
 */
function OverviewDigest({ summary }) {
  const counts = (summary && summary.counts) || {}
  // 势力与空间 and 宝物与功法 each fold two Host counts into one row. A row whose
  // both fields are unmeasured is dropped; a row with one measured field uses it.
  const sum = (left, right) => {
    const a = Number.isFinite(left) ? left : null
    const b = Number.isFinite(right) ? right : null
    if (a === null && b === null) return null
    return (a || 0) + (b || 0)
  }
  const rows = [
    { key: 'characters', label: '角色谱系', value: counts.characters, unit: '项' },
    { key: 'factions_locations', label: '势力与空间', value: sum(counts.factions, counts.locations), unit: '项' },
    { key: 'items_arts', label: '宝物与功法', value: sum(counts.items, counts.techniques), unit: '项' },
    { key: 'world_rules', label: '世界与法则', value: counts.worldRules, unit: '条' },
    { key: 'foreshadowing', label: '伏笔资产', value: counts.foreshadowing, unit: '条' },
    { key: 'relations', label: '人物关系', value: counts.relations, unit: '条' },
  ].filter((row) => Number.isFinite(row.value))
  if (rows.length === 0) return null
  const largest = rows.reduce((max, row) => (row.value > max ? row.value : max), 0)
  return h('dl', { className: 'space-y-3 text-xs', 'data-dn-overview-digest': 'true' },
    rows.map((row) => {
      const pct = largest > 0 ? Math.round((row.value / largest) * 100) : 0
      // The 伏笔资产 row states where its threads stand in place of the share: a count
      // alone cannot tell a planted thread from a paid-off one, and the frame gives
      // that row's trailing slot to the breakdown.
      const note = row.key === 'foreshadowing' && summary
        ? [
          Number.isFinite(counts.resolved) ? '已回收 ' + counts.resolved : '',
          Number.isFinite(counts.advancing) ? '推进中 ' + counts.advancing : '',
        ].filter(Boolean).join(' · ')
        : ''
      return h('div', { key: row.key, className: 'space-y-1' },
        h('div', { className: 'flex justify-between items-center text-xs' },
          h('dt', { className: 'text-secondary' }, row.label),
          h('div', { className: 'space-x-2' },
            note
              ? h('span', { className: 'text-secondary font-mono' }, note)
              : h('span', { className: 'font-mono text-secondary' }, pct + '%'),
            h('dd', { className: 'text-primary font-medium' }, String(row.value) + ' ' + row.unit),
          ),
        ),
        h('div', { className: 'h-1.5 w-full bg-raised rounded-full overflow-hidden' },
          h('div', { className: 'h-full bg-teal rounded-full', 'data-dn-overview-bar-fill': 'true', style: { width: pct + '%' } }),
        ),
      )
    }),
  )
}

/**
 * One folded contract list: 读者承诺 / 卖点 / 连续性备注 / 写作禁区.
 *
 * The four lists are what the author committed to before writing, so they belong on
 * the work's front page. They are folded because four lists of five to six long
 * sentences is a wall of prose; the summary line states how many there are, which is
 * the fact the writer needs at a glance.
 *
 * @param {{title: string, items: Array<string>, open?: boolean}} props - row inputs.
 * @returns {object|null} React element, or null when the list is empty.
 */
function ContractRow({ title, items, open }) {
  const list = Array.isArray(items) ? items.filter((item) => typeof item === 'string' && item.trim() !== '') : []
  if (list.length === 0) return null
  return h('details', {
    className: 'border border-border rounded-md bg-raised overflow-hidden',
    'data-dn-contract-row': title,
    open: Boolean(open),
  },
    h('summary', {
      className: 'flex items-center justify-between px-3.5 py-2.5 cursor-pointer '
        + 'bg-raised/80 hover:bg-raised transition-colors list-none '
        + (open ? 'border-b border-border/60' : ''),
    },
      h('div', { className: 'flex items-center space-x-2' },
        h('span', { className: 'w-3.5 h-3.5 text-secondary flex-none flex' }, h(Icon, { name: open ? 'chevronDown' : 'chevronRight', size: 14 })),
        h('span', { className: 'font-medium text-primary' }, title),
      ),
      h('span', { className: 'text-secondary font-mono' }, list.length + ' 条'),
    ),
    h('div', { className: 'p-3.5 space-y-2.5 bg-panel/60' },
      h('ul', { className: 'space-y-2.5' },
        list.map((item, index) => h('li', {
          key: index,
          className: 'flex items-start space-x-2.5 text-secondary leading-relaxed',
        },
          h('span', { className: 'w-1.5 h-1.5 rounded-full bg-teal flex-none mt-1.5' }),
          h('span', null, item),
        )),
      ),
    ),
  )
}

/**
 * The volume/unit/event the writer is at, as a breadcrumb of three chips.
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
  // The deepest written event is where writing left off; with nothing written yet,
  // the first planned event is where it starts. Both are real outline entries.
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
    // The chip and the button resolve through this one function, so the trail the
    // writer reads and the document 继续执笔 opens cannot disagree.
    written: Boolean(writtenUnit),
  }
}

function OverviewAnchor({ project }) {
  const target = overviewAnchorTarget(project)
  if (!target) return null
  const { volume, unit, event } = target
  return h('div', { className: 'flex flex-wrap items-center gap-2 text-xs', 'data-dn-overview-anchor': 'true' },
    h('span', { className: 'text-ink-3' }, '当前所在：'),
    volume
      ? h('span', { className: 'px-2 py-0.5 rounded border border-line bg-raised text-ink-2' }, volume.title)
      : null,
    h('span', { className: 'text-ink-3' }, '/'),
    h('span', { className: 'px-2 py-0.5 rounded border border-line bg-raised text-ink-2' }, unit.title),
    h('span', { className: 'text-ink-3' }, '/'),
    h('span', { className: 'px-2 py-0.5 rounded border border-accent/40 bg-accent/10 text-accent font-medium flex items-center gap-1.5' },
      h('span', { className: 'w-1.5 h-1.5 rounded-full bg-accent flex-none' }),
      h('span', { className: 'truncate max-w-[22em]', title: event.outline_text }, event.outline_text),
    ),
  )
}

/**
 * One metric cell of the main entry's strip.
 *
 * @param {{label: string, children?: *, accent?: boolean}} props - cell inputs.
 * @returns {object} React element.
 */
function OverviewMetric({ label, children, accent }) {
  return h('div', { className: 'p-3 rounded border border-line bg-bg space-y-1' },
    h('div', { className: 'text-[11px] text-ink-3' }, label),
    h('div', { className: 'text-sm font-semibold flex items-baseline gap-1.5 ' + (accent ? 'text-accent' : 'text-ink') }, children),
  )
}

/**
 * 卷与章 as the work's single main entry.
 *
 * Selecting a work used to land on seven equal tiles, which said "pick a stage"
 * while the writer's next action is nearly always the same one: go back to the
 * chapter or event they were writing. The main entry states where writing stands,
 * offers the two ways back into it, and demotes the other stages to one row below —
 * which is what the frame draws and what the page's own purpose asks for.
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
  const pct = eventCount > 0 ? Math.round((writtenCount / eventCount) * 1000) / 10 : 0
  const anchor = OverviewAnchor({ project })
  return h('section', { className: 'border border-accent/40 rounded-lg bg-panel overflow-hidden', 'aria-label': '卷与章', 'data-dn-main-entry': 'true' },
    h('div', { className: 'flex items-center justify-between px-4 py-2.5 bg-accent/5 border-b border-accent/20' },
      h('div', { className: 'flex items-center gap-2 text-sm font-bold text-ink' },
        h('span', { className: 'w-1 h-3.5 bg-accent rounded-full' }),
        h('span', null, '卷与章'),
        h('span', { className: 'px-1.5 py-0.5 rounded border border-accent/40 bg-accent/10 text-accent text-[10px] font-medium' }, '核心创作坐标'),
      ),
    ),
    h('div', { className: 'p-4 space-y-4' },
      h('div', { className: 'border border-line rounded bg-bg p-3 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between' },
        h('div', { className: 'space-y-2 min-w-0' },
          h('div', { className: 'text-xs text-ink-3 flex items-center gap-1.5' },
            h('span', { className: 'w-3.5 h-3.5 flex-none flex text-accent' }, h(Icon, { name: 'outline', size: 14 })),
            h('span', null, '正在执笔锚点'),
          ),
          anchor || h('div', { className: 'text-xs text-ink-3' }, '这本作品还没有排定大纲。'),
        ),
        h('div', { className: 'flex items-center gap-2 flex-none' },
          h('button', {
            type: 'button',
            className: 'appearance-none h-9 px-4 rounded bg-accent text-bg font-bold text-xs flex items-center gap-2 '
              + 'hover:opacity-90 transition-opacity cursor-pointer select-none disabled:opacity-50',
            'data-dn-main-continue': 'true',
            disabled: !anchor,
            onClick: onContinue,
          }, h(Icon, { name: 'quill', size: 14 }), h('span', null, '继续执笔')),
          h('button', {
            type: 'button',
            className: 'appearance-none h-9 px-3.5 rounded border border-line bg-raised text-ink text-xs font-medium '
              + 'flex items-center gap-2 hover:bg-panel transition-colors cursor-pointer select-none',
            'data-dn-main-open': 'true',
            onClick: onOpenVolumes,
          }, h(Icon, { name: 'book', size: 14 }), h('span', null, '打开卷与章')),
        ),
      ),
      h('div', { className: 'grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-4' },
        h(OverviewMetric, { label: '结构体量' },
          h('span', null, volumes.length + ' 卷'),
          h('span', { className: 'text-ink-3 text-xs font-normal' }, '/'),
          h('span', null, units.length + ' 单元'),
          h('span', { className: 'text-ink-3 text-xs font-normal' }, '/'),
          h('span', null, eventCount + ' 事件'),
        ),
        h(OverviewMetric, { label: '正文撰写', accent: true },
          h('span', { className: 'text-base font-bold' }, words || '0 字'),
        ),
        h(OverviewMetric, { label: '事件完稿进度' },
          h('span', null, writtenCount),
          h('span', { className: 'text-ink-3 text-xs font-normal' }, '/ ' + eventCount + ' 事件已完稿'),
          h('span', { className: 'text-[11px] text-ink-3 font-normal ml-auto' }, pct + '%'),
        ),
        h(OverviewMetric, { label: '章节' },
          h('span', null, (Number(project && project.chapter_count) || 0) + ' 章'),
          h('span', { className: 'text-ink-3 text-xs font-normal' }, words ? '· ' + words : ''),
        ),
      ),
    ),
  )
}

/**
 * The 作品总览 stage.
 *
 * @param {{project: object, onSelectStage: Function}} props - the work and the
 *   stage navigation.
 * @returns {object} React element.
 */
function OverviewView({ project, onSelectStage, onEditBook, onOpenVolumes, onContinue }) {
  const bibleSummary = (project && project.bible_summary) || null
  const book = (bibleSummary && bibleSummary.book) || {}
  const config = (project && project.config) || {}
  const edits = Array.isArray(project && project.recent_edits) ? project.recent_edits : []
  const updated = projectUpdatedStamp(project)
  const words = overviewWordLabel(project)
  const volumes = Array.isArray(project && project.volumes) ? project.volumes : []

  // 作品信息 states the work's own configuration. 分集 is not repeated here: the
  // 章节 row already carries the work's extent, and the catalogue's episode count is
  // the same number the 剧本 stage opens on. 目录 is not repeated either — it is
  // plumbing, and the card and this page both reach the work without it.
  const facts = [
    { key: '作品 ID', value: project.project_id, mono: true },
    { key: '当前阶段', value: stageTitle(project.current_stage) },
    { key: '章节', value: [project.chapter_count + ' 章', words].filter(Boolean).join(' · ') },
    { key: '分卷', value: volumes.length > 0 ? volumes.length + ' 卷' : '' },
    { key: '画幅', value: [project.aspect_ratio || '', config.video_orientation === 'portrait' ? '竖屏' : (config.video_orientation ? '横屏' : '')].filter(Boolean).join(' · ') },
    { key: '默认引擎', value: config.default_engine || '', mono: true },
  ].filter(isPresentFact)

  // One entry per remaining stage, each naming the stage and what it opens. Only the
  // counts the catalogue actually carries are shown — the frame's Matrix / 6 场 / 8 音
  // have no field behind them, and a tile that printed a made-up number would be worse
  // than one that prints none.
  const STAGE_ENTRY_META = {
    volumes: '卷与章的结构与时间线',
    canon: '世界、法则与角色',
    relations: '实体关系网络',
    foreshadowing: '伏笔的埋设与回收',
    screenplay: project.episode_count > 0 ? project.episode_count + ' 集' : '改编与场次',
    production: '分镜与生成',
    voices: '音色与绑定',
  }

  return h('div', { className: 'flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain px-4 py-6 space-y-5 md:px-8 md:py-7 md:space-y-6', 'data-dn-overview': 'true' },
    h('section', { className: 'border border-border rounded-lg bg-panel p-4 md:p-5 space-y-3', 'aria-label': '作品概要' },
      h('div', { className: 'flex flex-wrap items-start justify-between gap-2' },
        h('div', { className: 'flex flex-wrap items-center gap-2 md:space-x-3' },
          h('h1', { className: 'text-2xl font-bold text-primary tracking-tight' }, project.title),
          book.genre
            ? h('span', { className: 'px-2 py-0.5 border border-teal/40 bg-teal/10 text-teal text-xs rounded font-medium' }, book.genre)
            : null,
          book.audience
            ? h('span', { className: 'px-2 py-0.5 border border-border bg-raised text-secondary text-xs rounded' }, book.audience)
            : null,
        ),
        updated ? h('div', { className: 'text-xs text-secondary' }, '更新于 ' + updated) : null,
      ),
      // The desktop frame runs the premise the full height of the hero, and it has the
      // width for that. A phone does not: the same paragraph pushed the stage grid and
      // everything under it below the fold, so the hero stops being a summary. Clamped
      // only under `md`, which leaves the desktop frame exactly as drawn.
      book.premise
        ? h('p', { className: 'text-sm text-secondary leading-relaxed max-w-5xl line-clamp-4 md:line-clamp-none' }, book.premise)
        : null,
    ),

    // 卷与章 leads the page as its own panel, and the other stages are demoted to one
    // flat row below it. Seven equal tiles said "pick a stage"; what the writer
    // actually does on arriving is go back to where they were writing, so that
    // destination gets the page's only emphasised panel.
    h(OverviewMainEntry, {
      project,
      onOpenVolumes: () => onSelectStage('volumes'),
      // 继续执笔 opens the event the anchor names, through the same two routes the
      // stage itself uses — a written event's prose, or 卷与章 when nothing is
      // written yet. The callback comes from the workbench because only it owns the
      // document slots.
      onContinue: () => (onContinue ? onContinue(overviewAnchorTarget(project)) : null),
    }),

    h('section', { className: 'space-y-2', 'aria-label': '次级功能模块' },
      h('div', { className: 'text-xs text-ink-3 px-0.5' }, '次级功能模块'),
      h('div', { className: 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6' },
        // 卷与章 is not in this row: it is the page's main entry above, so repeating
        // it here would draw the same doorway twice with different weights.
        //
        // 小说 draws no tile either: a chapter is opened from 卷与章, which is where
        // chapters are listed, so a second doorway to the same editor only asked the
        // writer to know which one they had come through. The stage itself is still
        // reachable — the review queue's 查看章节 opens a chapter in it.
        WORK_STAGE_ITEMS
          .filter((item) => item.id !== 'overview' && item.id !== 'novel' && item.id !== 'volumes')
          .map((item) => h('button', {
          key: item.id,
          type: 'button',
          className: 'border border-border rounded bg-panel hover:bg-raised hover:border-line p-3 flex flex-col '
            + 'justify-between h-20 cursor-pointer transition-colors group text-left',
          'data-dn-stage-action': item.id,
          onClick: () => onSelectStage(item.id),
        },
          h('div', { className: 'flex items-center justify-between w-full' },
            h('div', { className: 'flex items-center gap-1.5' },
              h('span', { className: 'w-3.5 h-3.5 text-muted group-hover:text-teal transition-colors flex-none flex' }, h(Icon, { name: item.icon, size: 14 })),
              h('span', { className: 'text-xs font-medium text-primary group-hover:text-teal transition-colors' }, item.label),
            ),
            h('span', {
              className: 'w-3 h-3 text-muted group-hover:text-secondary transition-colors flex-none flex',
              'aria-hidden': 'true',
            }, h(Icon, { name: 'chevronRight', size: 12 })),
          ),
          STAGE_ENTRY_META[item.id]
            ? h('div', { className: 'text-[11px] text-ink-3 truncate' }, STAGE_ENTRY_META[item.id])
            : null,
        )),
      ),
    ),

    h('div', { className: 'grid grid-cols-1 gap-4 md:grid-cols-2' },
      h('section', {
        className: 'border border-border rounded-lg bg-panel p-4 flex flex-col justify-between space-y-4',
        'aria-label': '作品信息',
      },
        h('div', { className: 'flex items-center space-x-2 text-xs font-semibold text-primary' },
          h('span', { className: 'w-1 h-3.5 bg-teal rounded-full' }),
          h('span', null, '作品信息'),
        ),
        h('dl', { className: 'space-y-2.5 text-xs' },
          facts.map((fact) => h('div', {
            key: fact.key,
            className: 'flex items-center justify-between py-1 border-b border-border/50 last:border-b-0',
            'data-dn-fact': fact.key,
          },
            h('dt', { className: 'text-secondary' }, fact.key),
            h('dd', {
              className: fact.mono
                ? 'font-mono text-primary bg-raised px-2 py-0.5 rounded border border-border'
                : 'text-primary',
            }, fact.value),
          )),
        ),
      ),
      h('section', {
        className: 'border border-border rounded-lg bg-panel p-4 flex flex-col justify-between space-y-4',
        'aria-label': '设定进度',
      },
        h('div', { className: 'flex items-center space-x-2 text-xs font-semibold text-primary' },
          h('span', { className: 'w-1 h-3.5 bg-teal rounded-full' }),
          h('span', null, '设定进度'),
        ),
        h(OverviewDigest, { summary: bibleSummary }),
      ),
    ),

    h('section', { className: 'border border-border rounded-lg bg-panel p-4 space-y-4', 'aria-label': '创作契约' },
      // The four contract lists live in book.yaml, so the panel's own head is where
      // the frame puts the way into that record.
      h('div', { className: 'flex items-center justify-between' },
        h('div', { className: 'flex items-center space-x-2 text-xs font-semibold text-primary' },
          h('span', { className: 'w-1 h-3.5 bg-teal rounded-full' }),
          h('span', null, '创作契约'),
        ),
        typeof onEditBook === 'function'
          ? h('button', {
            type: 'button',
            className: 'px-2.5 py-1 text-xs text-secondary hover:text-primary border border-border '
              + 'hover:border-slate-600 rounded-[6px] bg-raised transition-colors flex items-center space-x-1.5',
            'data-dn-overview-edit-book': 'true',
            onClick: onEditBook,
          }, h('span', null, '编辑作品信息'))
          : null,
      ),
      h('div', { className: 'space-y-2 text-xs' },
        h(ContractRow, { title: '读者承诺', items: book.reader_promises, open: true }),
        h(ContractRow, { title: '卖点', items: book.selling_points }),
        h(ContractRow, { title: '连续性备注', items: bibleSummary && bibleSummary.continuityNotes }),
        h(ContractRow, { title: '写作禁区', items: book.writing_constraints && book.writing_constraints.taboo }),
      ),
    ),

    h('section', { className: 'border border-border rounded-lg bg-panel p-4 space-y-3', 'aria-label': '最近编辑' },
      h('div', { className: 'flex items-center space-x-2 text-xs font-semibold text-primary' },
        h('span', { className: 'w-1 h-3.5 bg-teal rounded-full' }),
        h('span', null, '最近编辑'),
      ),
      edits.length === 0
        ? h('div', { className: 'text-xs text-secondary' }, '这个作品还没有编辑记录。')
        : h('div', { className: 'divide-y divide-border/60 text-xs', 'data-dn-overview-edits': 'true' },
          edits.map((row) => h('div', {
            key: row.path,
            className: 'flex items-center justify-between py-2.5 hover:bg-raised/40 px-2 rounded transition-colors',
          },
            h('div', { className: 'flex items-center space-x-3' },
              h('span', { className: 'w-4 h-4 text-secondary flex-none flex' }, h(Icon, { name: 'reference', size: 14 })),
              h('span', { className: 'font-bold text-primary' }, recentEditLabel(row)),
              h('span', { className: 'font-mono text-secondary' }, row.path),
            ),
            h('div', { className: 'flex items-center space-x-4' },
              h('span', { className: 'text-secondary' }, recentEditStamp(row.mtime_ms)),
              h('span', { className: 'px-2 py-0.5 border border-border bg-raised text-secondary rounded text-[11px]' }, recentStageChip(row.stage)),
            ),
          )),
        ),
    ),
  )
}
