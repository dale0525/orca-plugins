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
 * One work in the library gallery (frame 01).
 *
 * The card states the work rather than its address: its kind, how much of it
 * exists, who it is for, what it is about, and what it already contains. The
 * file-system path is plumbing the writer neither types nor navigates, so it stays
 * off the card. Opening the card is the whole click target, so the card has one
 * button and no separate link.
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
    className: 'group bg-surface-container-lowest border rounded-lg p-4 flex flex-col justify-between '
      + 'transition-colors hover:bg-surface-container-low '
      + (selected ? 'border-ink ring-1 ring-ink' : 'border-outline-variant'),
  },
    h('button', {
      type: 'button',
      // The frame draws this as a plain article, and preflight is off, so the UA
      // button face has to be cleared or its grey fill and padding paint over the card.
      className: 'appearance-none bg-transparent border-0 p-0 m-0 w-full text-left cursor-pointer flex flex-col justify-between h-full',
      onClick: onOpen,
      'aria-label': '打开 ' + project.title,
      'aria-current': selected ? 'true' : undefined,
    },
    h('div', null,
      h('div', { className: 'flex items-start justify-between gap-2 mb-1.5' },
        h('h2', { className: 'font-headline-sm text-headline-sm text-on-surface break-words min-w-0' }, project.title),
        genre
          ? h('span', { className: 'inline-flex items-center px-2 py-0.5 rounded-full bg-surface-container-low border border-outline-variant/60 font-label-sm text-label-sm text-on-surface-variant shrink-0' }, genre)
          : null,
      ),
      meta
        ? h('p', { className: 'font-mono-sm text-mono-sm text-on-surface-variant mb-2' }, meta)
        : null,
      book.audience
        ? h('p', { className: 'font-body-sm text-body-sm text-on-surface-variant mb-3 truncate' }, book.audience)
        : null,
      // The clamp sits on an inner paragraph, not on the padded box: clamped on the
      // box the 2-line limit is measured against the content box while overflow
      // clips at the padding box, so a third line bleeds into the bottom padding.
      book.premise
        ? h('div', { className: 'bg-surface-container-low rounded p-2.5 mb-3.5 border border-outline-variant/40' },
            h('p', { className: 'font-body-sm text-body-sm text-on-surface-variant line-clamp-2' }, book.premise))
        : null,
      canon
        ? h('p', { className: 'font-mono-sm text-mono-sm text-on-surface-variant mb-4' }, canon)
        : null,
    ),
    h('div', { className: 'pt-3 border-t border-outline-variant/60 flex items-center justify-between' },
      updated
        ? h('span', { className: 'font-body-sm text-body-sm text-on-surface-variant' }, '更新于 ' + updated)
        : h('span', { className: 'font-body-sm text-body-sm text-on-surface-variant' }),
      h('span', { className: 'font-label-md text-label-md text-on-surface group-hover:underline inline-flex items-center gap-0.5', 'aria-hidden': 'true' },
        h('span', null, '进入作品'), h('span', { className: 'text-ink-2' }, '›')),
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
 * The 最近编辑 panel (frame 01).
 *
 * It renders what the Host scanned — the four newest authoring files — as a
 * two-column table with a header, file glyph, Chinese work/chapter name, a stage
 * chip and a muted timestamp. The raw project-relative path is plumbing (a machine
 * address the writer does not type), so the frame shows the name alone. It renders
 * nothing when the Host reported no rows: an empty panel would assert "you have
 * edited nothing", which this view cannot know.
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
    className: 'bg-surface-container-lowest border border-outline-variant rounded-lg overflow-hidden',
    'data-dn-recent-edits': 'true',
    'aria-label': '最近编辑',
  },
    h('div', { className: 'px-4 py-3 border-b border-outline-variant flex items-center justify-between' },
      h('h2', { className: 'font-headline-sm text-headline-sm text-on-surface' }, '最近编辑'),
    ),
    h('div', { className: 'w-full overflow-x-auto' },
      h('table', { className: 'w-full text-left border-collapse' },
        h('thead', null,
          h('tr', { className: 'border-b border-outline-variant bg-surface-container-low/50' },
            h('th', { className: 'px-4 py-2 font-label-sm text-label-sm text-on-surface-variant', scope: 'col' }, '名称'),
            h('th', { className: 'px-4 py-2 font-label-sm text-label-sm text-on-surface-variant text-right', scope: 'col' }, '更新时间'),
          ),
        ),
        h('tbody', { className: 'divide-y divide-outline-variant' },
          merged.map((entry) => {
            const row = entry.row
            return h('tr', {
              key: entry.key,
              className: 'hover:bg-surface-container-low transition-colors',
              'data-dn-recent-row': row.path,
            },
            h('td', { className: 'px-4 py-2.5' },
              h('div', { className: 'flex items-center gap-2.5' },
                h('span', { className: 'text-on-surface-variant flex-shrink-0 flex' }, h(Icon, { name: 'reference', size: 16 })),
                h('span', { className: 'font-body-md text-body-md text-on-surface truncate', 'data-dn-recent-name': 'true' }, recentEditLabel(row)),
              ),
            ),
            h('td', { className: 'px-4 py-2.5 text-right' },
              h('div', { className: 'inline-flex items-center gap-2.5' },
                h('span', { className: 'font-mono-sm text-mono-sm text-on-surface-variant' }, recentEditStamp(row.mtime_ms)),
                h('span', { className: 'inline-flex items-center px-2 py-0.5 rounded-full bg-surface-container-low border border-outline-variant/60 font-label-sm text-label-sm text-on-surface-variant' }, recentStageChip(row.stage)),
              ),
            ),
            )
          }),
        ),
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
  // Frame 01 filters the gallery by name or genre as the writer types.
  const [query, setQuery] = React.useState('')
  // Case-insensitive: a title or genre may carry Latin letters (Sci-Fi / Cyberpunk),
  // and the writer types them in whatever case comes to hand.
  const needle = query.trim().toLowerCase()
  const filtered = needle === ''
    ? list
    : list.filter((project) => {
      const book = ((project && project.bible_summary) || {}).book || {}
      return String(project && project.title || '').toLowerCase().includes(needle)
        || String(book.genre || '').toLowerCase().includes(needle)
    })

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

  // Frame 01's document head: the title and its count on the left, the search field
  // and the create action on the right. The gallery is a document rather than a pane,
  // so its controls sit on the heading row the writer reads first.
  const head = h('div', { className: 'flex flex-col sm:flex-row sm:items-end justify-between gap-4' },
    h('div', null,
      h('h1', { className: 'font-headline-lg text-headline-lg text-on-surface' }, '作品库'),
      h('p', { className: 'font-body-sm text-body-sm text-on-surface-variant mt-1' }, '共 ' + list.length + ' 部作品'),
    ),
    h('div', { className: 'flex items-center gap-2.5 w-full sm:w-auto' },
      h('div', { className: 'relative w-full sm:w-64' },
        h('span', { className: 'absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant pointer-events-none flex', 'aria-hidden': 'true' }, h(Icon, { name: 'search', size: 16 })),
        h('input', {
          type: 'text',
          value: query,
          onChange: (event) => setQuery(event.target.value),
          placeholder: '搜索作品名或题材…',
          'aria-label': '搜索作品',
          className: 'w-full h-8 pl-8 pr-3 bg-surface-container-lowest border border-outline-variant rounded-md font-body-md text-body-md text-on-surface placeholder:text-on-surface-variant/70 focus:outline-none focus:border-ink transition-colors',
        }),
      ),
      // D8: the Agent writes the project to disk from the conversation, so the
      // library needs an explicit way to re-read the catalogue. Without it a finished
      // project stays invisible until the page is reloaded.
      h('button', {
        type: 'button',
        className: 'inline-flex items-center justify-center w-8 h-8 rounded-md bg-surface-container-lowest border border-outline-variant text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface transition-colors flex-none',
        onClick: () => { if (typeof onCatalogChanged === 'function') onCatalogChanged() },
        'aria-label': '刷新目录',
        title: '刷新目录',
      }, h(Icon, { name: 'refresh', size: 15 })),
      h('button', {
        type: 'button',
        className: 'inline-flex items-center justify-center gap-1.5 h-8 px-3.5 bg-accent text-accent-ink rounded-md font-label-md text-label-md whitespace-nowrap hover:bg-accent-hover transition-colors flex-none',
        'aria-expanded': creating ? 'true' : 'false',
        'aria-controls': 'dn-inception-wizard',
        onClick: () => setCreating((open) => !open),
      }, creating ? '收起新建向导' : '+ 新建作品'),
    ),
  )

  // An empty catalogue is its own state, not an empty search result: while the
  // wizard is open it draws nothing underneath (the wizard IS the content), and
  // otherwise it shows the "no works yet" prompt. Only a real, non-empty catalogue
  // that the search filtered down to nothing shows "没有匹配".
  const body = list.length === 0
    ? (creating
      ? null
      : h(Empty, {
        icon: 'library',
        title: '目录中暂无作品',
        hint: '在下方新建一部作品，或把已有的合规作品放到 works/ 目录下再刷新。',
      }))
    : filtered.length === 0
      ? h('div', { className: 'py-16 text-center font-body-sm text-body-sm text-on-surface-variant' }, '没有匹配「' + query + '」的作品。')
      : h('section', { className: 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4', 'data-dn-gallery': 'true' },
        filtered.map((project) => h(ProjectCard, {
          key: project.project_id,
          project,
          selected: Boolean(selectedProject && selectedProject.project_id === project.project_id),
          onOpen: () => onOpenProject(project),
        })),
      )

  return h('div', {
    className: 'flex-1 min-w-0 min-h-0 overflow-y-auto overscroll-contain',
    'aria-label': '作品库工作区',
  },
    h('div', { className: 'w-full max-w-[1120px] mx-auto px-6 pt-8 pb-14 space-y-6' },
      head,
      // The wizard opens directly under the button that opened it. Rendering it after
      // the gallery put it far down the viewport, so the click looked like it did
      // nothing. This also keeps the button's label as the visible confirmation.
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
