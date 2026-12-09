// Novel Workbench workbench V2 — project library view.
// The workbench's landing stage: the gallery of works. Opening one lands on its
// 作品总览, and every stage is reached from there or from the top bar's chain.

/**
 * The second card line's unit, worded by the stage that owns the count (frame 02:
 * 小说 · 12 章 / 剧本 · 4 集 / 镜头板 · 6 场).
 *
 * The catalogue carries a chapter count and an episode count and nothing for
 * 镜头板 — there is no scene field to read (index.js:359-364). That stage
 * therefore prints no number rather than a made-up 场, the same rule the
 * overview's 进入创作 list follows.
 *
 * @param {object} project - catalogue row.
 * @returns {string} the count with its unit, or an empty string when the
 *   catalogue has none for this stage.
 */
function projectCountLabel(project) {
  if (project.current_stage === '02_screenplay') return project.episode_count + ' 集'
  if (project.current_stage === '03_production') return ''
  return project.chapter_count + ' 章'
}

/**
 * The work's authored length, as the design's own stamp.
 *
 * `chapters[].word_count` is recomputed by the Host from the chapter body on every
 * save (index.js:1533), so summing it states the work's real length without a
 * second read. A work whose chapters carry no counts states nothing rather than
 * printing 0 字, which would read as "this work is empty".
 *
 * @param {object} project - catalogue row.
 * @returns {string} a stamp like '2 841 字', or an empty string when nothing counted.
 */
function projectWordLabel(project) {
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
 * The work's volume count, from the blueprint the canvas already reads.
 *
 * @param {object} project - catalogue row.
 * @returns {string} a stamp like '8 卷', or an empty string when the work has none.
 */
function projectVolumeLabel(project) {
  const volumes = Array.isArray(project && project.volumes) ? project.volumes : []
  return volumes.length > 0 ? volumes.length + ' 卷' : ''
}

/**
 * When the work was last touched, as a short stamp.
 *
 * The Host caps the recent-edit list at four newest rows per work (index.js:349),
 * so the newest row IS the newest edit and the card needs no second read to state
 * it. A work with no recorded edit states nothing rather than inventing a date.
 *
 * @param {object} project - catalogue row.
 * @returns {string} a short Chinese stamp, or an empty string.
 */
function projectUpdatedStamp(project) {
  const edits = Array.isArray(project && project.recent_edits) ? project.recent_edits : []
  const newest = edits.reduce((latest, row) => {
    const mtime = Number(row && row.mtime_ms)
    if (!Number.isFinite(mtime)) return latest
    return latest === null || mtime > latest ? mtime : latest
  }, null)
  return newest === null ? '' : recentEditStamp(newest)
}

/**
 * The card's tally strip: what the work already contains, in canon terms.
 *
 * Only categories the Host actually measured are named. A category with no count
 * is omitted rather than printed as 0, because 0 for a field that was never read
 * is the false claim "this work has none" — the same rule the overview's digest
 * follows. A work that measured nothing prints no strip at all.
 *
 * @param {object} summary - the work's bible_summary.
 * @returns {string} a strip like '角色 11 · 势力 2 · 地点 5 · 伏笔 2', or empty.
 */
function projectCanonLabel(summary) {
  const counts = (summary && summary.counts) || {}
  const parts = []
  const slots = [
    ['角色', counts.characters],
    ['势力', counts.factions],
    ['地点', counts.locations],
    ['伏笔', counts.foreshadowing],
  ]
  slots.forEach((slot) => {
    const numeric = Number(slot[1])
    if (!Number.isFinite(numeric) || numeric <= 0) return
    parts.push(slot[0] + ' ' + numeric)
  })
  return parts.join(' · ')
}

/**
 * The card's tally slots as label/value pairs, for the phone card's boxed strip.
 *
 * Same rule as projectCanonLabel: a category the Host never measured is omitted
 * rather than printed as 0, because 0 for a field that was never read is the
 * false claim "this work has none".
 *
 * @param {object} summary - the work's bible_summary.
 * @returns {Array<{label: string, value: number}>} measured slots, in frame order.
 */
function projectCanonSlots(summary) {
  const counts = (summary && summary.counts) || {}
  const slots = [
    ['角色', counts.characters],
    ['势力', counts.factions],
    ['地点', counts.locations],
    ['伏笔', counts.foreshadowing],
  ]
  return slots
    .filter((slot) => Number.isFinite(Number(slot[1])) && Number(slot[1]) > 0)
    .map((slot) => ({ label: slot[0], value: Number(slot[1]) }))
}

/**
 * One work in the library gallery.
 *
 * The card is the work's whole representation on the landing page, so it states
 * the work rather than its address: its kind, how much of it exists, who it is
 * for, what it is about, and what it already contains. The file-system path is
 * plumbing the writer neither types nor navigates, so it stays off the card.
 *
 * @param {{project: object, selected: boolean, onOpen: Function}} props - card inputs.
 * @returns {object} React element.
 */
function ProjectCard({ project, selected, onOpen }) {
  const summary = (project && project.bible_summary) || {}
  const book = summary.book || {}
  const genre = book.genre || ''
  const updated = projectUpdatedStamp(project)
  const canon = projectCanonLabel(summary)
  // The stage word leads because it says what the work is right now; the counts
  // follow because they say how far along it is.
  const meta = [
    stageTitle(project.current_stage),
    projectCountLabel(project),
    projectWordLabel(project),
    projectVolumeLabel(project),
  ].filter(Boolean).join(' · ')

  return h('article', {
    'data-dn-card': 'true',
    className: 'bg-panel border border-borderHairline rounded-lg p-4 md:p-5 flex flex-col justify-between '
      + 'hover:border-tertiaryText transition-colors group'
      + (selected ? ' border-accent' : ''),
  },
    h('button', {
      type: 'button',
      // The frame draws this as a plain block, and preflight is off, so the UA button
      // face has to be cleared or its grey fill and padding paint over the card.
      className: 'appearance-none bg-transparent border-0 p-0 m-0 w-full text-left cursor-pointer',
      onClick: onOpen,
      'aria-label': '打开 ' + project.title,
      'aria-current': selected ? 'true' : undefined,
    },
    h('div', { className: 'space-y-3.5' },
      h('div', { className: 'flex flex-wrap items-start justify-between gap-2 md:flex-nowrap md:gap-3' },
        h('h2', { className: 'text-lg font-bold text-primaryText tracking-tight group-hover:text-accent transition-colors' }, project.title),
        genre
          ? h('span', { className: 'inline-block px-2.5 py-0.5 rounded bg-raised border border-borderHairline text-xs text-accent font-medium' }, genre)
          : null,
      ),
      meta
        ? h('div', { className: 'text-xs text-secondaryText font-mono tracking-tight flex items-center flex-wrap gap-1.5 pb-2.5 mb-3 border-b border-borderHairline md:pb-0 md:mb-0 md:border-b-0' }, h('span', null, meta))
        : null,
      // The phone frame labels these two blocks; the desktop card left them unlabelled
      // because its own column already names them. The label is phone-only so the
      // desktop card keeps the shape it was drawn with.
      book.audience
        ? h('div', null,
            h('div', { className: 'text-[10px] text-tertiaryText mb-1 md:hidden' }, '受众与定位'),
            h('div', { className: 'text-xs text-secondaryText line-clamp-1 leading-relaxed' }, book.audience))
        : null,
      // The clamp sits on an inner span, not on the padded box: clamped on the box the
      // 2-line limit is measured against the content box while overflow clips at the
      // padding box, so a third line bleeds into the bottom padding. The box keeps the
      // mockup's own classes; only the clamp moves inward.
      book.premise
        ? h('div', null,
            h('div', { className: 'text-[10px] text-tertiaryText mb-1 md:hidden' }, '核心梗概'),
            h('div', { className: 'bg-raised/50 p-2.5 rounded border border-borderHairline/60' },
              h('span', { className: 'text-xs text-primaryText/90 line-clamp-2 leading-relaxed' }, book.premise)))
        : null,
    ),
    h('div', { className: 'mt-4 pt-3.5 border-t border-borderHairline space-y-3' },
      canon
        ? h('div', { className: 'grid grid-cols-4 gap-2 md:hidden' },
            projectCanonSlots(summary).map((slot) => h('div', {
              key: slot.label,
              className: 'bg-raised/50 border border-borderHairline/60 rounded py-1.5 text-center',
            },
            h('div', { className: 'text-[10px] text-tertiaryText' }, slot.label),
            h('div', { className: 'text-sm font-semibold text-primaryText' }, String(slot.value)),
            )))
        : null,
      canon ? h('div', { className: 'hidden md:flex text-[11px] text-tertiaryText font-mono items-center justify-between px-1' }, h('span', null, canon)) : null,
      h('div', { className: 'flex items-center justify-between text-xs pt-1' },
        updated ? h('span', { className: 'text-tertiaryText' }, '更新于 ' + updated) : null,
        h('span', { className: 'text-accent group-hover:translate-x-0.5 transition-transform flex items-center gap-0.5 font-medium', 'aria-hidden': 'true' }, '进入作品 ›'),
      ),
    ),
    ),
  )
}

/**
 * Derive a display label for one recent edit row (frame 04).
 * Strips the machine prefix chapter_<digits>_ from chapter authoring files.
 * Preserves row.name verbatim for non-chapter files.
 *
 * @param {object|null} row - edit item from project.recent_edits.
 * @returns {string} Chinese display name or raw name.
 */
function recentEditLabel(row) {
  if (!row || typeof row.name !== 'string') return ''
  const isChapter = typeof row.path === 'string' && row.path.startsWith('01_novel/chapters/')
  if (isChapter) {
    return row.name.replace(/^chapter_\d+_/, '')
  }
  return row.name
}

/**
 * The stage chip's wording for a 最近编辑 row (frame 02: 小说 / 剧本 / 镜头板).
 *
 * `stageLabel` words the same field for the reading context (小说正文 /
 * 剧本改编 / 视频生产) and is asserted by the frame-04 tests, so this panel
 * carries the frame's own vocabulary and falls back to the shared label for a
 * stage token the frame never drew.
 *
 * @param {string} stage - the row's stage token.
 * @returns {string} Chinese chip text.
 */
function recentStageChip(stage) {
  // A settings file is not prose: canon keeps its own word (frame 04).
  if (stage === 'canon') return '设定'
  return STAGE_TITLES[stage] || stageLabel(stage)
}

/**
 * The 最近编辑 panel (frame 04).
 *
 * It renders what the Host scanned — the four newest authoring files — as a
 * two-column table with a header, file glyph, Chinese work/chapter name,
 * muted timestamp, and stage chip. It never sorts or truncates on its own, so the
 * panel and the payload cannot disagree. It renders nothing at all when the Host
 * reported no rows: an empty panel asserts "you have edited nothing", which is a
 * claim this view cannot make.
 *
 * @param {{project?: object, entries?: Array}} props - the selected work, or
 *   rows already merged across works for the landing state.
 * @returns {object|null} React element, or null when there is nothing to show.
 */
function RecentEditsPanel({ project }) {
  const merged = ((project && Array.isArray(project.recent_edits)) ? project.recent_edits : [])
    .map((row) => ({ key: row.path, row, title: '' }))
  if (merged.length === 0) return null
  return h('section', {
    className: 'bg-panel border border-borderHairline rounded-lg overflow-hidden',
    'data-dn-recent-edits': 'true',
    'aria-label': '最近编辑',
  },
    h('div', { className: 'px-5 py-3 border-b border-borderHairline bg-panel' },
      h('h2', { className: 'text-xs font-semibold text-primaryText tracking-wide' }, '最近编辑'),
    ),
    h('table', { className: 'w-full text-left border-collapse text-xs' },
      h('thead', null,
        h('tr', { className: 'border-b border-borderHairline text-tertiaryText bg-raised/30 font-medium' },
          h('th', { className: 'py-2.5 px-5 font-normal' }, '名称'),
          h('th', { className: 'py-2.5 px-5 text-right font-normal' }, '更新时间'),
        ),
      ),
      h('tbody', { className: 'divide-y divide-borderHairline font-sans' },
        merged.map((entry) => {
          const row = entry.row
          const isChapter = typeof row.path === 'string' && row.path.startsWith('01_novel/chapters/')
          return h('tr', {
            key: entry.key,
            className: 'hover:bg-raised/40 transition-colors',
            'data-dn-recent-row': row.path,
          },
          h('td', { className: 'py-2.5 px-5' },
            h('div', { className: 'flex items-center gap-2.5' },
              h('span', { className: 'text-secondaryText flex-shrink-0 flex' }, h(Icon, { name: 'reference', size: 14 })),
              h('span', { className: 'text-primaryText font-medium', 'data-dn-recent-name': 'true' }, recentEditLabel(row)),
              !isChapter && row.path ? h('span', { className: 'font-mono text-tertiaryText text-[11px]' }, row.path) : null,
            ),
          ),
          h('td', { className: 'py-2.5 px-5 text-right' },
            h('div', { className: 'inline-flex items-center justify-end gap-3' },
              h('span', { className: 'text-secondaryText font-mono' }, recentEditStamp(row.mtime_ms)),
              h('span', { className: 'px-2 py-0.5 rounded bg-raised border border-borderHairline text-[11px] text-secondaryText' }, recentStageChip(row.stage)),
            ),
          ),
          )
        }),
      ),
    ),
  )
}

/**
 * Render a modification time as a short local stamp.
 *
 * Relative wording is used for the recent past because that is the question the
 * panel answers ("what was I just doing?"); anything older gets a date, since
 * "3 天前" and "2 个月前" stop being informative.
 *
 * @param {number} mtimeMs - epoch milliseconds from the Host.
 * @param {Date} [now] - injectable clock, for tests.
 * @returns {string} a short Chinese stamp, or an empty string when unusable.
 */
function recentEditStamp(mtimeMs, now) {
  if (!Number.isFinite(mtimeMs)) return ''
  const reference = now instanceof Date ? now : new Date()
  const deltaMs = reference.getTime() - mtimeMs
  if (deltaMs < 0) return '刚刚'
  const minutes = Math.floor(deltaMs / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时前'
  const days = Math.floor(hours / 24)
  if (days < 30) return days + ' 天前'
  const date = new Date(mtimeMs)
  const pad = (value) => (value < 10 ? '0' + value : String(value))
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}

/**
 * The 作品库 stage.
 * @param {{sessionId: string, projects: Array, selectedProject: object|null, onOpenProject: Function, onCatalogChanged?: Function, onCreated?: Function, onLaunch?: Function, onStatus?: Function}} props - view inputs.
 * @returns {object} React element.
 */
function LibraryView({ sessionId, projects, selectedProject, onOpenProject, onCatalogChanged, onCreated, onLaunch, onStatus }) {
  const list = Array.isArray(projects) ? projects : []
  const [creating, setCreating] = React.useState(false)

  // Delegate creation to InceptionWizard.
  // LibraryView performs the scaffold request and surfaces reports to the parent.
  const handleScaffoldSubmit = React.useCallback(async (payload) => {
    const { response, value } = await requestJson(sessionId, SCAFFOLD_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    }, '创建作品')
    if (!response.ok) {
      const err = new Error((value && value.error) || '创建作品失败')
      err.status = response.status
      err.code = (value && value.code) || (response.status === 409 ? 'project_exists' : response.status === 422 ? 'invalid_slug' : 'scaffold_failed')
      err.issues = value && value.issues
      throw err
    }
    return value
  }, [sessionId])

  const handleCreated = React.useCallback((payload, report) => {
    setCreating(false)
    if (typeof onCatalogChanged === 'function') onCatalogChanged()
    if (typeof onCreated === 'function') onCreated(report || payload)
    if (typeof console !== 'undefined' && report && report.projectPath) {
      console.info('[novel] created ' + report.projectPath)
    }
  }, [onCatalogChanged, onCreated])

  // 关闭时序: a successful launch unmounts the wizard, so its terminal
  // message has to be written to the workbench status bar, which outlives it.
  // A degraded or failed launch keeps the wizard open and shows the reason there.
  //
  // The status bar reads { label, tone } (WorkbenchTopBar renders status.label),
  // so a bare string would be accepted and then silently dropped.
  const handleLaunched = React.useCallback(() => {
    setCreating(false)
    if (typeof onStatus === 'function') onStatus({ label: '立项指令已发送到对话，请在右侧继续', tone: 'ok' })
  }, [onStatus])

  // A degraded or failed launch keeps the wizard open, so its message is shown
  // inside the wizard. The status bar carries the same wording so the outcome is
  // still recorded if the author closes the wizard afterwards.
  const handleLaunchOutcome = React.useCallback((message) => {
    if (typeof onStatus === 'function') onStatus({ label: message, tone: 'danger' })
  }, [onStatus])

  // The page's own head carries the stage's controls: the gallery is a document
  // rather than a pane, so its count, its re-read and its create action sit on the
  // heading row the writer reads first, not in a footer below the fold.
  const head = h('section', { className: 'flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2 border-b border-borderHairline' },
    h('div', { className: 'space-y-1.5' },
      h('h1', { className: 'text-2xl font-bold tracking-tight text-primaryText' }, '进入创作现场'),
      h('p', { className: 'text-xs text-secondaryText leading-relaxed' }, '工作台占据中间区域，Orca 对话保留在右侧列；两侧都可以随时收起。'),
    ),
    h('div', { className: 'flex items-center flex-wrap gap-2.5 md:flex-shrink-0' },
      list.length > 0
        ? h('div', { className: 'px-2.5 py-1.5 rounded bg-raised border border-borderHairline text-xs font-mono text-secondaryText' }, list.length + ' 个作品')
        : null,
      // D8: the Agent writes the project to disk from the conversation, so
      // the library needs an explicit way to re-read the catalogue. Without it a
      // finished project stays invisible until the page is reloaded.
      h('button', {
        type: 'button',
        className: 'px-3 py-1.5 rounded bg-panel border border-borderHairline text-xs text-secondaryText '
          + 'hover:text-primaryText hover:bg-raised transition-colors flex items-center gap-1.5',
        onClick: () => { if (typeof onCatalogChanged === 'function') onCatalogChanged() },
        'aria-label': '刷新目录',
      }, '刷新目录'),
      h('button', {
        type: 'button',
        className: 'px-3.5 py-1.5 rounded bg-accent text-accent-ink font-medium text-xs hover:bg-accent-hover transition-colors flex items-center gap-1.5',
        'aria-expanded': creating ? 'true' : 'false',
        'aria-controls': 'dn-inception-wizard',
        onClick: () => setCreating((open) => !open),
      }, creating ? '收起新建向导' : '新建作品'),
    ),
  )

  const body = list.length === 0 && !creating
    ? h(Empty, {
      icon: 'library',
      title: '目录中暂无作品',
      hint: '在下方新建一部作品，或把已有的合规作品放到 works/ 目录下再刷新。',
    })
    : h('section', { className: 'grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-5', 'data-dn-gallery': 'true' },
      list.map((project) => h(ProjectCard, {
        key: project.project_id,
        project,
        selected: Boolean(selectedProject && selectedProject.project_id === project.project_id),
        onOpen: () => onOpenProject(project),
      })),
    )

  return h('div', {
    className: 'flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain px-4 py-6 md:px-8 md:py-7',
    'aria-label': '作品库工作区',
  },
    h('div', { className: 'flex flex-col gap-7 min-w-0 max-w-7xl mx-auto' },
      head,
      // The wizard opens directly under the button that opened it. Rendering it
      // after the gallery put it 1325px down a 860px viewport, so the click looked
      // like it did nothing. This also keeps the button's label and expanded state
      // as the visible confirmation that the panel is open.
      creating
        ? h('div', { id: 'dn-inception-wizard', 'data-dn-inception-wizard': 'true' },
          h(InceptionWizard, {
            sessionId,
            onCancel: () => setCreating(false),
            onCreated: handleCreated,
            onSubmit: handleScaffoldSubmit,
            onLaunch,
            onLaunched: handleLaunched,
            onLaunchOutcome: handleLaunchOutcome,
          }))
        : null,
      body,
      list.length > 0 && !creating ? h(RecentEditsPanel, { project: selectedProject || list[0] }) : null,
    ),
  )
}
