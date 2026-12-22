// Novel Workbench workbench V3 — Novel Inception Wizard (Phase 2).
// Controlled component collecting, validating, previewing, and handing structured
// inception payloads to LibraryView for scaffolding.

const INCEPTION_DRAFT_KEY_PREFIX = 'NOVEL_WORKBENCH_INCEPTION_DRAFT::'

// Preset data (templates / scales / genres / tag pools / prompt compiler) lives
// in the sibling `views/inception/*.js` fragments, which build.mjs concatenates
// ahead of this one (single-source table). This file owns no
// catalogue.

// The four tag dimensions are a UI grouping only: they never travel to
// the Agent, and `tone` / `pov` are shared across every main category. The names
// are frame 04's four literal words — the disclosure row prints them as one line,
// so they are the contract's own labels and are not paraphrased here.
const TAG_DIMENSIONS = [
  { key: 'mechanic', label: '金手指', question: '主角靠什么打破现状' },
  { key: 'trope', label: '流派机制', question: '这本书按哪种套路推进' },
  { key: 'tone', label: '情绪基调', question: '读者想获得什么体验' },
  { key: 'pov', label: '关系视角', question: '谁在讲故事、和谁一起' },
]

// Frame 04 names the wizard once, on the dialog head; frame 03 names it in the
// main panel. One constant keeps the two from drifting.
const INCEPTION_WIZARD_TITLE = '新建作品 · 五步立项向导'

// The three starting modes, as the right-hand comparison column of frame 03 lists
// them. Each dot reuses the canvas node accent that already carries the same kind
// in the workbench, so the three modes read as one colour language rather than as
// three new literals.
const MODE_COMPARE = [
  { id: 'A', dot: 'var(--dn-node-canon)', title: '模式 A：灵感立项', note: '一个输入框直接交给 Agent 推演，不预设题材与体量。' },
  { id: 'B', dot: 'var(--dn-node-chapter)', title: '模式 B：题材模板', note: '从预设题材模板起步，仅确定读者契约。' },
  { id: 'C', dot: 'var(--dn-node-screenplay)', title: '模式 C：专家向导', note: '五步精细配置：定位、前提、主角、分卷、预览。' },
]

// Field responsibility boundary hints (anti-overlap guide).
const RESPONSIBILITY_HINTS = [
  { field: 'book.premise (一句话前提)', answers: '这本书是什么（一句话故事）', scope: '全书粒度', counter: '反例：写具体招式名或第3卷细节' },
  { field: 'book.strategic_spine (战略主轴)', answers: '全书靠什么持续往前推（故事发动机）', scope: '全书粒度', counter: '反例：把单卷支线写成主轴' },
  { field: 'book.selling_points (卖点)', answers: '读者为什么选这本而不是同类里的另一本（差异化理由）', scope: '全书粒度', counter: '反例：写长段剧情梗概、机制说明或爽点清单；只写「好看」「爽」不算' },
  { field: 'book.reader_promises (读者承诺)', answers: '作者向读者保证会兑现什么', scope: '全书粒度', counter: '反例：写具体承诺的兑现章节号' },
  { field: 'book.continuity_notes (连续性备注)', answers: '跨卷生效、会与后续章节冲突的硬口径（时间线锚点、人物活动范围、规则例外、篇幅与结构前提）', scope: '跨卷粒度', counter: '反例：写单卷剧情、人物小传、关系弧光、世界规则条文或读者承诺——它们各有其家' },
  { field: 'book.audience (目标受众)', answers: '写给谁看（读者画像）', scope: '全书粒度', counter: '反例：单纯重复题材分类词' },
  { field: 'volumes[i].narrative_goal (分卷目标)', answers: '本卷要完成什么（阶段里程碑）', scope: '单卷粒度', counter: '反例：直接写全书终极目标' },
  { field: 'chapter.follow_goal (首章追读意图)', answers: '本章让读者产生什么追读冲动', scope: '单章粒度', counter: '反例：空泛写剧情概况' },
]

// Common character pinyin transliteration table for safe id synthesis.
const PINYIN_LOOKUP = {
  陆: 'lu', 沉: 'chen', 周: 'zhou', 明: 'ming', 远: 'yuan',
  顾: 'gu', 临: 'lin', 萧: 'xiao', 羽: 'yu', 林: 'lin',
  陈: 'chen', 李: 'li', 张: 'zhang', 王: 'wang', 赵: 'zhao',
  白: 'bai', 苏: 'su', 叶: 'ye', 楚: 'chu', 秦: 'qin',
  韩: 'han', 姜: 'jiang', 洛: 'luo', 唐: 'tang', 龙: 'long',
  天: 'tian', 剑: 'jian', 仙: 'xian', 魔: 'mo', 神: 'shen',
  道: 'dao', 破: 'po', 苍: 'cang', 澜: 'lan', 宗: 'zong',
  古: 'gu', 镜: 'jing', 算: 'suan', 帝: 'di', 尊: 'zun',
}

function transliterateText(text) {
  if (!text || typeof text !== 'string') return ''
  let out = ''
  for (const ch of text) {
    if (PINYIN_LOOKUP[ch]) {
      out += (out ? '_' : '') + PINYIN_LOOKUP[ch]
    } else if (/[a-zA-Z0-9]/.test(ch)) {
      out += ch.toLowerCase()
    } else if (/[\s\-_]/.test(ch)) {
      if (out && !out.endsWith('_')) out += '_'
    }
  }
  return out.replace(/_+/g, '_').replace(/^_|_$/g, '')
}

function toAsciiSlug(text, fallback) {
  const transliterated = transliterateText(text)
  const cleaned = transliterated.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
  if (cleaned.length > 0 && /^[a-z]/.test(cleaned)) return cleaned
  if (cleaned.length > 0) return 's_' + cleaned
  return fallback
}

function splitListInput(val) {
  if (Array.isArray(val)) return val.map((s) => String(s || '').trim()).filter(Boolean)
  if (typeof val === 'string') {
    return val.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean)
  }
  return []
}

/**
 * Novel Inception Wizard component.
 * Controlled component: collects, validates, previews and passes creation payload up.
 */
function InceptionWizard(props) {
  const { sessionId, onCancel, onCreated, onSubmit, onLaunch, onLaunched, onLaunchOutcome, workspaceKey = 'default' } = props || {}
  // Launching compiles the prompt and hands it to the conversation through the
  // bridge, which is local-only; a LAN view disables the entry and explains why.
  const localOnly = lanScopeActive()
  const draftStorageKey = INCEPTION_DRAFT_KEY_PREFIX + workspaceKey

  // Start mode: 'A' 灵感立项（对话）, 'B' 题材模板, 'C' 专家向导.
  // Frame 03 draws 新建作品 with the first pill active in teal, so A is the entry
  // state; the expert wizard (frame 04) is reached by switching, not by default.
  const [startMode, setStartMode] = React.useState('A')
  const [step, setStep] = React.useState(1)

  // Mode A input & state. `launchNotice` carries the launch outcome shown inside
  // the wizard while it is still mounted (degraded / failed paths only).
  const [inspirationText, setInspirationText] = React.useState('')
  const [launchNotice, setLaunchNotice] = React.useState(null)

  // Mode B selection
  const [selectedTemplateId, setSelectedTemplateId] = React.useState(null)

  // Target volume scale (for derivation suggestions)
  const [targetScale, setTargetScale] = React.useState('standard')
  const [volumeMode, setVolumeMode] = React.useState('custom')
  // Set while the last applied template was depth 'contract': it drives
  // the three visible "已切换为单卷（Flat）模式" notices.
  const [volumeNotice, setVolumeNotice] = React.useState(false)

  // Step 1: Book positioning
  const [bookTitle, setBookTitle] = React.useState('')
  const [bookSubtitle, setBookSubtitle] = React.useState('')
  const [slug, setSlug] = React.useState('')
  const [slugTouched, setSlugTouched] = React.useState(false)
  const [genreMain, setGenreMain] = React.useState('玄幻仙侠')
  const [genreTags, setGenreTags] = React.useState('')
  // Four-dimension tag pool starts folded and never persists.
  const [tagPoolOpen, setTagPoolOpen] = React.useState(false)

  // Step 2: Premise & reader contract
  const [premise, setPremise] = React.useState('')
  const [strategicSpine, setStrategicSpine] = React.useState('')
  const [audience, setAudience] = React.useState('')
  const [readerPromises, setReaderPromises] = React.useState('')
  const [sellingPoints, setSellingPoints] = React.useState('')
  const [taboo, setTaboo] = React.useState('')
  const [grandHookEnabled, setGrandHookEnabled] = React.useState(false)
  const [grandHookTitle, setGrandHookTitle] = React.useState('')
  const [grandHookDescription, setGrandHookDescription] = React.useState('')

  // Step 3: Protagonist (hard-required) + starters
  const [protagonistName, setProtagonistName] = React.useState('')
  const [protagonistRole, setProtagonistRole] = React.useState('')
  const [protagonistCapabilities, setProtagonistCapabilities] = React.useState('')
  const [protagonistAliases, setProtagonistAliases] = React.useState('')
  const [protagonistPersonality, setProtagonistPersonality] = React.useState('')
  const [protagonistAppearance, setProtagonistAppearance] = React.useState('')
  const [protagonistSpeechStyle, setProtagonistSpeechStyle] = React.useState('')

  // Starter Item
  const [starterItemEnabled, setStarterItemEnabled] = React.useState(false)
  const [starterItemName, setStarterItemName] = React.useState('')
  const [starterItemTier, setStarterItemTier] = React.useState('mortal')
  const [starterItemCategory, setStarterItemCategory] = React.useState('tool')
  const [starterItemCaps, setStarterItemCaps] = React.useState('')
  const [starterItemConstraints, setStarterItemConstraints] = React.useState('')
  const [starterItemDesc, setStarterItemDesc] = React.useState('')

  // Starter Art
  const [starterArtEnabled, setStarterArtEnabled] = React.useState(false)
  const [starterArtName, setStarterArtName] = React.useState('')
  const [starterArtTier, setStarterArtTier] = React.useState('yellow')
  const [starterArtCost, setStarterArtCost] = React.useState('')
  const [starterArtCounter, setStarterArtCounter] = React.useState('')
  const [starterArtDesc, setStarterArtDesc] = React.useState('')

  // Step 4: Volumes & first chapter
  const [volumes, setVolumes] = React.useState([
    {
      id: 'vol_01',
      title: '第一卷 启程破局',
      narrative_goal: '建立开局立足点，化解第一重生死危机',
      ending_hook: '暗线势力现身，埋下跨卷悬念',
      climax_promise: '当众战胜首个压迫者',
      climax_stakes: '赢则取得立足资格，输则退无可退',
      climax_range: '15-20',
    },
    {
      id: 'vol_02',
      title: '第二卷 锋芒初试',
      narrative_goal: '扩张势力或实力阶梯，涉足更高层级冲突',
      ending_hook: '核心秘密初现端倪，引动四方瞩目',
      climax_promise: '在重大试炼或战役中确立主导地位',
      climax_stakes: '赢则声名鹊起，输则遭全面围堵',
      climax_range: '35-42',
    },
    {
      id: 'vol_03',
      title: '第三卷 苍穹之变',
      narrative_goal: '决战终极宿敌，解开全书核心战略主轴',
      ending_hook: '终局收束，新纪元开启',
      climax_promise: '彻底终结开篇以来的宿命羁绊',
      climax_stakes: '赢则登峰造极，输则万劫不复',
      climax_range: '60-70',
    },
  ])
  const [firstChapterTitle, setFirstChapterTitle] = React.useState('序章 穿越与危机')
  const [firstChapterGoal, setFirstChapterGoal] = React.useState('让读者急迫想看主角如何用特有手段打破生死僵局')

  // UI status and drafts
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [issues, setIssues] = React.useState([])
  const [draftRestoredPrompt, setDraftRestoredPrompt] = React.useState(false)
  const [focusedField, setFocusedField] = React.useState(null)

  // Auto-sync slug from title if user hasn't explicitly edited it.
  const handleTitleChange = (val) => {
    setBookTitle(val)
    if (!slugTouched) {
      const derived = toAsciiSlug(val, '')
      if (derived) setSlug(derived)
    }
  }

  // ── Tag chips ────────────────────────────────────────────────
  // Secondary sub-genres and the four-dimension pool share one append/strip
  // path and one `genreTags` field; only their visibility differs.
  const selectedTagKeys = new Set(normalizeTagList(genreTags).map((tag) => tag.toLowerCase()))
  const renderTagChip = (tag) => {
    const selected = selectedTagKeys.has(String(tag).toLowerCase())
    return h('button', {
      key: 'tag-' + tag,
      type: 'button',
      className: 'dn-btn' + (selected ? ' dn-btn-primary' : ''),
      style: { fontSize: 12, padding: '2px 10px' },
      onClick: () => setGenreTags(toggleTag(genreTags, tag)),
      'aria-pressed': selected,
      'aria-label': (selected ? '移除标签 ' : '添加标签 ') + tag,
    }, (selected ? '✓ ' : '+ ') + tag)
  }

  // ── Craft preset chips ─────────────────────────────────────────────
  // The protagonist's free-text fields offer the same vocabulary the canon form
  // does, from the one pool in `views/craft-presets.js`. These fields are
  // comma-separated rather than lists, so a chip appends its text as one more item
  // and dims once that text is already in the value.
  const appendItem = (current, value) => {
    const parts = String(current || '').split(',').map((part) => part.trim()).filter(Boolean)
    if (parts.includes(value)) return current
    return parts.concat([value]).join(', ')
  }
  const renderCraftChips = (groups, current, onPick) => h('div', { className: 'dn-preset-groups' },
    groups.map((group) => h('div', { key: group.group, className: 'dn-preset-group' },
      h('span', { className: 'dn-preset-group-label' }, group.group),
      ...group.items.map((item) => {
        const label = typeof item === 'string' ? item : item.label
        const text = typeof item === 'string' ? item : item.text
        const used = String(current || '').split(',').map((part) => part.trim()).includes(text)
        return h('button', {
          key: label,
          type: 'button',
          className: 'dn-preset-chip' + (used ? ' is-used' : ''),
          disabled: used || busy,
          title: used ? '已采用' : text,
          onClick: () => onPick(appendItem(current, text)),
        }, label)
      })
    ))
  )

  // ── Launch ─────────────────────────────────────────────
  // One launch path serves both modes. The only difference is the `known` block:
  // Mode A passes `null` unconditionally, while Mode B/C hand over the fields the
  // author already filled so the Agent deepens her draft instead of replacing it.
  //
  // A degraded or failed launch keeps the wizard mounted with the text still in
  // the box, so the author can retry without retyping anything.

  // The exact state object `readKnownFields` reads. Keeping one shape means the
  // form and the `known` projection can never disagree about a field name.
  const wizardState = () => ({
    bookTitle, genreMain, genreTags, targetScale, selectedTemplateId,
    inspirationText, premise, strategicSpine, audience, sellingPoints,
    readerPromises, taboo, grandHookEnabled, grandHookTitle, grandHookDescription,
    protagonistName, protagonistRole, protagonistCapabilities, protagonistAliases,
    protagonistPersonality, protagonistAppearance, protagonistSpeechStyle,
    starterItemEnabled, starterItemName, starterItemTier, starterItemCategory,
    starterItemCaps, starterItemConstraints, starterItemDesc,
    starterArtEnabled, starterArtName, starterArtTier, starterArtCost,
    starterArtCounter, starterArtDesc, volumes, volumeMode,
    firstChapterTitle, firstChapterGoal, slug, slugTouched,
  })

  const runLaunch = (known) => {
    if (typeof onLaunch !== 'function') {
      setLaunchNotice({ tone: 'danger', text: '发送失败：当前环境不支持对话发射；请手动复制灵感' })
      return
    }
    setBusy(true)
    setLaunchNotice(null)
    Promise.resolve(onLaunch(compileInceptionPrompt({ inspirationText: inspirationText.trim(), known })))
      .then((result) => {
        const outcome = result || {}
        if (outcome.ok) {
          // Success unmounts the wizard, so the terminal message is carried by the
          // workbench status bar (LibraryView.onStatus), not by this component.
          if (typeof onLaunched === 'function') onLaunched(outcome)
          return
        }
        // Degraded / failed: the wizard stays mounted with the text still in the
        // box, and the same wording goes to the status bar so the outcome is
        // recorded even if the author closes the wizard.
        const message = outcome.reason === 'local_only'
          ? (outcome.message || LOCAL_ONLY_MESSAGE)
          : outcome.copied
            ? '未能自动发送到对话，指令已复制——请在对话中粘贴'
            : '发送失败：' + (outcome.reason || '未知原因') + '；指令已复制，请手动粘贴'
        setLaunchNotice({ tone: 'danger', text: message })
        if (typeof onLaunchOutcome === 'function') onLaunchOutcome(message)
      })
      .catch((err) => {
        const message = '发送失败：' + (err && err.message ? err.message : String(err))
        setLaunchNotice({ tone: 'danger', text: message })
        if (typeof onLaunchOutcome === 'function') onLaunchOutcome(message)
      })
      .finally(() => setBusy(false))
  }

  // invariant: Mode A passes `known: null`, never `wizardState()`. The form
  // always holds a default `genreMain` / `targetScale`, and handing those to the
  // compiler would smuggle a choice the author never made into the task (F3).
  const launchModeA = () => {
    if (!inspirationText.trim()) {
      setLaunchNotice({ tone: 'danger', text: '请先写下你的灵感' })
      return
    }
    runLaunch(null)
  }

  // Phase 6: deepen an already-filled draft. The author's fields travel as
  // `known` and the task tells the Agent to keep them and fill only the gaps.
  const launchDeepen = () => runLaunch(readKnownFields(wizardState()))

  // Load draft from localStorage on mount.
  React.useEffect(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem(draftStorageKey)
        if (raw) {
          const draft = JSON.parse(raw)
          if (draft && typeof draft === 'object' && draft.bookTitle) {
            setDraftRestoredPrompt(true)
          }
        }
      }
    } catch {}
  }, [draftStorageKey])

  const restoreDraft = () => {
    try {
      const raw = window.localStorage.getItem(draftStorageKey)
      if (!raw) return
      const draft = JSON.parse(raw)
      if (draft.startMode) setStartMode(draft.startMode)
      if (draft.step) setStep(draft.step)
      if (draft.bookTitle !== undefined) setBookTitle(draft.bookTitle)
      if (draft.bookSubtitle !== undefined) setBookSubtitle(draft.bookSubtitle)
      if (draft.slug !== undefined) setSlug(draft.slug)
      if (draft.slugTouched !== undefined) setSlugTouched(draft.slugTouched)
      if (draft.genreMain !== undefined) setGenreMain(draft.genreMain)
      if (draft.genreTags !== undefined) setGenreTags(draft.genreTags)
      if (draft.premise !== undefined) setPremise(draft.premise)
      if (draft.strategicSpine !== undefined) setStrategicSpine(draft.strategicSpine)
      if (draft.audience !== undefined) setAudience(draft.audience)
      if (draft.readerPromises !== undefined) setReaderPromises(draft.readerPromises)
      if (draft.sellingPoints !== undefined) setSellingPoints(draft.sellingPoints)
      if (draft.taboo !== undefined) setTaboo(draft.taboo)
      if (draft.grandHookEnabled !== undefined) setGrandHookEnabled(draft.grandHookEnabled)
      if (draft.grandHookTitle !== undefined) setGrandHookTitle(draft.grandHookTitle)
      if (draft.grandHookDescription !== undefined) setGrandHookDescription(draft.grandHookDescription)
      if (draft.protagonistName !== undefined) setProtagonistName(draft.protagonistName)
      if (draft.protagonistRole !== undefined) setProtagonistRole(draft.protagonistRole)
      if (draft.protagonistCapabilities !== undefined) setProtagonistCapabilities(draft.protagonistCapabilities)
      if (draft.protagonistAliases !== undefined) setProtagonistAliases(draft.protagonistAliases)
      if (draft.protagonistPersonality !== undefined) setProtagonistPersonality(draft.protagonistPersonality)
      if (draft.protagonistAppearance !== undefined) setProtagonistAppearance(draft.protagonistAppearance)
      if (draft.protagonistSpeechStyle !== undefined) setProtagonistSpeechStyle(draft.protagonistSpeechStyle)
      if (draft.starterItemEnabled !== undefined) setStarterItemEnabled(draft.starterItemEnabled)
      if (draft.starterItemName !== undefined) setStarterItemName(draft.starterItemName)
      if (draft.starterItemTier !== undefined) setStarterItemTier(draft.starterItemTier)
      if (draft.starterItemCategory !== undefined) setStarterItemCategory(draft.starterItemCategory)
      if (draft.starterItemCaps !== undefined) setStarterItemCaps(draft.starterItemCaps)
      if (draft.starterItemConstraints !== undefined) setStarterItemConstraints(draft.starterItemConstraints)
      if (draft.starterItemDesc !== undefined) setStarterItemDesc(draft.starterItemDesc)
      if (draft.starterArtEnabled !== undefined) setStarterArtEnabled(draft.starterArtEnabled)
      if (draft.starterArtName !== undefined) setStarterArtName(draft.starterArtName)
      if (draft.starterArtTier !== undefined) setStarterArtTier(draft.starterArtTier)
      if (draft.starterArtCost !== undefined) setStarterArtCost(draft.starterArtCost)
      if (draft.starterArtCounter !== undefined) setStarterArtCounter(draft.starterArtCounter)
      if (draft.starterArtDesc !== undefined) setStarterArtDesc(draft.starterArtDesc)
      if (draft.volumes !== undefined) setVolumes(draft.volumes)
      if (draft.volumeMode !== undefined) setVolumeMode(draft.volumeMode)
      if (draft.firstChapterTitle !== undefined) setFirstChapterTitle(draft.firstChapterTitle)
      if (draft.firstChapterGoal !== undefined) setFirstChapterGoal(draft.firstChapterGoal)
      setDraftRestoredPrompt(false)
    } catch {}
  }

  const discardDraft = () => {
    try {
      window.localStorage.removeItem(draftStorageKey)
    } catch {}
    setDraftRestoredPrompt(false)
  }

  // Save draft on changes (excluding sensitive errors)
  React.useEffect(() => {
    if (draftRestoredPrompt) return
    try {
      const draft = {
        startMode, step, bookTitle, bookSubtitle, slug, slugTouched,
        genreMain, genreTags, premise, strategicSpine, audience,
        readerPromises, sellingPoints, taboo, grandHookEnabled,
        grandHookTitle, grandHookDescription, protagonistName,
        protagonistRole, protagonistCapabilities, protagonistAliases,
        protagonistPersonality, protagonistAppearance, protagonistSpeechStyle,
        starterItemEnabled, starterItemName, starterItemTier, starterItemCategory,
        starterItemCaps, starterItemConstraints, starterItemDesc,
        starterArtEnabled, starterArtName, starterArtTier, starterArtCost,
        starterArtCounter, starterArtDesc, volumes, volumeMode,
        firstChapterTitle, firstChapterGoal,
      }
      window.localStorage.setItem(draftStorageKey, JSON.stringify(draft))
    } catch {}
  }, [
    draftStorageKey, draftRestoredPrompt, startMode, step, bookTitle, bookSubtitle,
    slug, slugTouched, genreMain, genreTags, premise, strategicSpine, audience,
    readerPromises, sellingPoints, taboo, grandHookEnabled, grandHookTitle,
    grandHookDescription, protagonistName, protagonistRole, protagonistCapabilities,
    protagonistAliases, protagonistPersonality, protagonistAppearance,
    protagonistSpeechStyle, starterItemEnabled, starterItemName, starterItemTier,
    starterItemCategory, starterItemCaps, starterItemConstraints, starterItemDesc,
    starterArtEnabled, starterArtName, starterArtTier, starterArtCost,
    starterArtCounter, starterArtDesc, volumes, volumeMode, firstChapterTitle,
    firstChapterGoal,
  ])

  // Apply a template into the form (dispatch table).
  //
  // depth 'full' writes the protagonist / item / art / volume plan it carries.
  // depth 'contract' carries only the reader contract, so every structural field
  // is cleared and the volume mode is forced to flat: that is the defence line
  // against a full → contract switch leaving the previous template's volumes and
  // cast behind (R6). The cleared state is legal (`volumePlan: []`) and one click
  // away from a generated skeleton, but the author has to see it happen.
  const applyTemplate = (tpl) => {
    setSelectedTemplateId(tpl.id)
    setGenreMain(tpl.genreMain)
    setGenreTags(tpl.genreTags)
    setTargetScale(tpl.targetScale)
    setSellingPoints(tpl.selling_points.join(', '))
    setReaderPromises(tpl.reader_promises.join('\n'))
    setTaboo(tpl.taboo.join(', '))
    setStrategicSpine(tpl.strategic_spine)
    setPremise(tpl.premise)
    setAudience(tpl.audience)

    if (tpl.grandHook) {
      setGrandHookEnabled(true)
      setGrandHookTitle(tpl.grandHook.title)
      setGrandHookDescription(tpl.grandHook.description)
    }

    if (tpl.protagonist) {
      setProtagonistName(tpl.protagonist.name)
      setProtagonistRole(tpl.protagonist.role)
      setProtagonistCapabilities(tpl.protagonist.capabilities.join(', '))
      setProtagonistAliases((tpl.protagonist.aliases || []).join(', '))
      setProtagonistPersonality((tpl.protagonist.personality || []).join(', '))
      setProtagonistAppearance(tpl.protagonist.appearance || '')
      setProtagonistSpeechStyle(tpl.protagonist.speech_style || '')
    }

    if (tpl.starterItem) {
      setStarterItemEnabled(true)
      setStarterItemName(tpl.starterItem.name)
      setStarterItemTier(tpl.starterItem.tier)
      setStarterItemCategory(tpl.starterItem.category)
      setStarterItemCaps((tpl.starterItem.capabilities || []).join(', '))
      setStarterItemConstraints((tpl.starterItem.constraints || []).join(', '))
      setStarterItemDesc(tpl.starterItem.description || '')
    }

    if (tpl.starterArt) {
      setStarterArtEnabled(true)
      setStarterArtName(tpl.starterArt.name)
      setStarterArtTier(tpl.starterArt.tier)
      setStarterArtCost((tpl.starterArt.cost || []).join(', '))
      setStarterArtCounter((tpl.starterArt.counter || []).join(', '))
      setStarterArtDesc(tpl.starterArt.description || '')
    }

    if (tpl.depth === 'contract') {
      setVolumes([])
      setVolumeMode('flat')
      setProtagonistName('')
      setProtagonistRole('')
      setProtagonistCapabilities('')
      setProtagonistAliases('')
      setProtagonistPersonality('')
      setProtagonistAppearance('')
      setProtagonistSpeechStyle('')
      setStarterItemEnabled(false)
      setStarterItemName('')
      setStarterItemCaps('')
      setStarterItemConstraints('')
      setStarterItemDesc('')
      setStarterArtEnabled(false)
      setStarterArtName('')
      setStarterArtCost('')
      setStarterArtCounter('')
      setStarterArtDesc('')
      setVolumeNotice(true)
    } else {
      setVolumeNotice(false)
      if (tpl.volumePlan && tpl.volumePlan.length) {
        setVolumeMode('custom')
        setVolumes(tpl.volumePlan.map((vp, idx) => ({
          id: 'vol_' + String(idx + 1).padStart(2, '0'),
          title: vp.title,
          narrative_goal: vp.narrative_goal,
          ending_hook: vp.ending_hook,
          climax_promise: vp.climax_promise,
          climax_stakes: vp.climax_stakes,
          climax_range: vp.climax_range,
        })))
      }
    }

    if (tpl.firstChapter) {
      setFirstChapterTitle(tpl.firstChapter.title)
      setFirstChapterGoal(tpl.firstChapter.follow_goal)
    }

    // Advance to Step 1 smoothly
    setStep(1)
  }

  // "自定义" after a contract template builds a skeleton from THAT
  // template's targetScale, not from some default tier, so targetScale is never
  // a dead field.
  const buildVolumesFromScale = (scaleId) => {
    const scale = scaleById(scaleId) || scaleById('standard')
    const count = Math.max(1, scale.volumes)
    setVolumes(Array.from({ length: count }, (_, index) => ({
      id: 'vol_' + String(index + 1).padStart(2, '0'),
      title: '第' + (index + 1) + '卷',
      narrative_goal: '',
      ending_hook: '',
      climax_promise: '',
      climax_stakes: '',
      climax_range: '',
    })))
    setVolumeMode('custom')
    setVolumeNotice(false)
  }

  // Pre-flight validation against 5 hard-required fields.
  const validateForm = () => {
    const errs = []
    const cleanTitle = bookTitle.trim()
    const cleanSlug = slug.trim()
    const cleanName = protagonistName.trim()
    const cleanRole = protagonistRole.trim()
    const cleanCaps = splitListInput(protagonistCapabilities)

    if (!cleanTitle) {
      errs.push({ field: 'bookTitle', step: 1, message: '书名 (book.title) 不能为空' })
    }
    if (!cleanSlug) {
      errs.push({ field: 'slug', step: 1, message: '目录名 (slug) 不能为空' })
    } else if (/[/\\]/.test(cleanSlug)) {
      errs.push({ field: 'slug', step: 1, message: '目录名不能包含路径分隔符 (/) 或 (\\)' })
    } else if (!/^[a-zA-Z0-9_-]+$/.test(cleanSlug)) {
      errs.push({ field: 'slug', step: 1, message: '目录名只允许字母、数字、下划线与中划线' })
    }

    if (!cleanName) {
      errs.push({ field: 'protagonistName', step: 3, message: '主角姓名 (protagonist.name) 为必填项' })
    }
    if (!cleanRole) {
      errs.push({ field: 'protagonistRole', step: 3, message: '主角身份定位 (protagonist.role) 为必填项' })
    }
    if (!cleanCaps || cleanCaps.length === 0) {
      errs.push({ field: 'protagonistCapabilities', step: 3, message: '主角核心能力/金手指 (protagonist.capabilities) 为必填项' })
    }

    return errs
  }

  // Build the Host payload.
  const assemblePayload = () => {
    const cleanTitle = bookTitle.trim()
    const cleanSlug = slug.trim()
    const cleanName = protagonistName.trim()
    const pSlug = toAsciiSlug(cleanName, 'protagonist')
    // Strip a leading `char_` so a name typed as an id cannot double the prefix
    // and trip `id_prefix_invalid` (story-schema rule 3).
    const protagId = 'char_' + (pSlug.startsWith('char_') ? pSlug.slice(5) : pSlug)

    // Combine genre string with separator (single string joined by '')
    const tagList = splitListInput(genreTags)
    const genreParts = [genreMain.trim()].concat(tagList).filter(Boolean)
    const combinedGenre = genreParts.join(' / ')

    const cleanPromises = splitListInput(readerPromises)
    const cleanSelling = splitListInput(sellingPoints)
    const cleanTaboo = splitListInput(taboo)

    const payload = {
      slug: cleanSlug,
      title: cleanTitle,
      book: {
        title: cleanTitle,
        subtitle: bookSubtitle.trim(),
        slug: cleanSlug,
        genre: combinedGenre,
        premise: premise.trim(),
        strategic_spine: strategicSpine.trim(),
        audience: audience.trim(),
        reader_promises: cleanPromises,
        selling_points: cleanSelling,
        taboo: cleanTaboo,
        writing_constraints: {
          taboo: cleanTaboo,
        },
      },
      protagonist: {
        id: protagId,
        name: cleanName,
        role: protagonistRole.trim(),
        aliases: splitListInput(protagonistAliases),
        profile: {
          capabilities: splitListInput(protagonistCapabilities),
          personality: splitListInput(protagonistPersonality),
          appearance: protagonistAppearance.trim(),
          speech_style: protagonistSpeechStyle.trim(),
        },
      },
      volumePlan: volumeMode === 'flat' ? [] : volumes.map((v, i) => {
        const volSlug = toAsciiSlug(v.title, 'vol_' + String(i + 1).padStart(2, '0'))
        const volId = 'vol_' + (volSlug.startsWith('vol_') ? volSlug.slice(4) : volSlug)
        const ranges = String(v.climax_range || '').split(/[-–—,]/).map((n) => Number.parseInt(n.trim(), 10)).filter(Number.isInteger)
        return {
          id: volId,
          title: v.title.trim() || `第${i + 1}卷`,
          narrative_goal: (v.narrative_goal || '').trim(),
          ending_hook: (v.ending_hook || '').trim(),
          status: i === 0 ? 'active' : 'planned',
          climax_payoff: v.climax_promise ? {
            promise: v.climax_promise.trim(),
            stakes: (v.climax_stakes || '').trim(),
            target_chapter_range: ranges.length ? ranges : [15, 20],
            status: 'active',
          } : undefined,
        }
      }),
      firstChapter: {
        title: firstChapterTitle.trim() || '序章',
        follow_goal: firstChapterGoal.trim(),
      },
    }

    // Optional grand hook
    if (grandHookEnabled && grandHookTitle.trim()) {
      const hookSlug = toAsciiSlug(grandHookTitle.trim(), 'grand_hook')
      payload.grandHook = {
        id: 'fs_' + (hookSlug.startsWith('fs_') ? hookSlug.slice(3) : hookSlug),
        title: grandHookTitle.trim(),
        description: grandHookDescription.trim(),
        category: 'mystery',
        priority: 'high',
        declared_not_planted: true,
      }
    }

    // Optional starter item
    if (starterItemEnabled && starterItemName.trim()) {
      const itemSlug = toAsciiSlug(starterItemName.trim(), 'starter')
      payload.starterItem = {
        id: 'item_' + (itemSlug.startsWith('item_') ? itemSlug.slice(5) : itemSlug),
        name: starterItemName.trim(),
        tier: starterItemTier,
        category: starterItemCategory,
        capabilities: splitListInput(starterItemCaps),
        constraints: splitListInput(starterItemConstraints),
        description: starterItemDesc.trim(),
        status: 'active',
      }
    }

    // Optional starter art
    if (starterArtEnabled && starterArtName.trim()) {
      const artSlug = toAsciiSlug(starterArtName.trim(), 'starter')
      payload.starterArt = {
        id: 'art_' + (artSlug.startsWith('art_') ? artSlug.slice(4) : artSlug),
        name: starterArtName.trim(),
        tier: starterArtTier,
        cost: splitListInput(starterArtCost),
        counter: splitListInput(starterArtCounter),
        description: starterArtDesc.trim(),
      }
    }

    return payload
  }

  // Handle final submission with in-place error recovery.
  const handleSubmit = () => {
    const errs = validateForm()
    if (errs.length > 0) {
      setError(errs[0].message)
      setStep(errs[0].step)
      setFocusedField(errs[0].field)
      return
    }

    setBusy(true)
    setError(null)
    setIssues([])

    const payload = assemblePayload()

    const submitAction = typeof onSubmit === 'function'
      ? onSubmit(payload)
      : postJson(sessionId, SCAFFOLD_URL, payload, '创建作品')

    Promise.resolve(submitAction)
      .then((report) => {
        // Clear saved draft upon verified creation
        discardDraft()
        if (typeof onCreated === 'function') {
          onCreated(payload, report)
        }
      })
      .catch((err) => {
        const code = err && err.code ? err.code : ''
        const msg = String(err && err.message ? err.message : err)
        if (code === 'project_exists' || err.status === 409 || /already exists|目录已存在/i.test(msg)) {
          setStep(1)
          setFocusedField('slug')
          setError('目录已存在 (project_exists)，请在 Step 1 更换目录名。您的其它输入已全部保留。')
        } else if (code === 'invalid_slug' || (err.status === 422 && /slug/i.test(msg))) {
          setStep(1)
          setFocusedField('slug')
          setError('目录名格式非法 (invalid_slug)，仅支持单个目录名，不能包含路径分隔符。')
        } else if (code === 'missing_protagonist' || (err.status === 422 && /主角/i.test(msg))) {
          setStep(3)
          if (!protagonistName.trim()) setFocusedField('protagonistName')
          else if (!protagonistRole.trim()) setFocusedField('protagonistRole')
          else setFocusedField('protagonistCapabilities')
          setError('必须设定核心主角（姓名、身份定位、核心能力）方可完成立项。')
        } else if (code === 'scaffold_invalid' || err.status === 400 || (err && Array.isArray(err.issues))) {
          setError('脚手架生成规范校验失败：')
          setIssues(Array.isArray(err.issues) ? err.issues : [msg])
        } else {
          setError(msg || '创建作品失败')
        }
      })
      .finally(() => setBusy(false))
  }

  // Live preview element generator (Step 5)
  const renderPreview = () => {
    const payload = assemblePayload()
    return h('div', { className: 'dn-block', style: { border: '1px solid var(--dn-border)', borderRadius: 8, padding: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
      h('div', { className: 'dn-row', style: { justifyContent: 'space-between', marginBottom: 'var(--dn-gap-sm)' } },
        h('div', { style: { fontWeight: 700, fontSize: 16 } }, '正典资产实时预览 (Live Preview)'),
        h(Badge, { tone: 'ok' }, '0 校验错误预检'),
      ),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--dn-gap-sm)' } },
        volumeNotice
          ? h(Note, { tone: 'danger', icon: 'alert' },
            '本模板未规划分卷，已切换为单卷（Flat）模式；如需分卷请到 Step 4 点『自定义』。')
          : null,
        // Book card
        h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-sm)', background: 'var(--dn-bg-surface)' } },
          h('div', { className: 'dn-card-title' }, '📖 ' + (payload.book.title || '（未命名作品）')),
          h('div', { className: 'dn-meta-mono' }, 'works/' + (payload.slug || 'slug') + '/canon/book.yaml'),
          h('div', { className: 'dn-meta', style: { marginTop: 4 } },
            '题材：' + (payload.book.genre || '未设') + (payload.book.subtitle ? ' · 副标：' + payload.book.subtitle : ''),
          ),
          payload.book.premise ? h('div', { style: { fontSize: 12, marginTop: 4, color: 'var(--dn-ink-2)' } }, '前提：' + payload.book.premise) : null,
          payload.book.strategic_spine ? h('div', { style: { fontSize: 12, marginTop: 2, color: 'var(--dn-ink-2)' } }, '发动机：' + payload.book.strategic_spine) : null,
        ),
        // Protagonist card
        h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-sm)', background: 'var(--dn-bg-surface)' } },
          h('div', { className: 'dn-row', style: { justifyContent: 'space-between' } },
            h('div', { style: { fontWeight: 600 } }, '👤 主角：' + (payload.protagonist.name || '（未命名）')),
            h('span', { className: 'dn-chip' }, payload.protagonist.id),
          ),
          h('div', { className: 'dn-meta', style: { marginTop: 4 } }, '定位：' + (payload.protagonist.role || '未定')),
          h('div', { className: 'dn-meta', style: { marginTop: 2 } }, '能力：' + (payload.protagonist.profile.capabilities.join(' · ') || '未定')),
          payload.protagonist.profile.personality.length ? h('div', { className: 'dn-meta', style: { marginTop: 2 } }, '性格：' + payload.protagonist.profile.personality.join(', ')) : null,
        ),
        // Assets & Hook
        payload.grandHook || payload.starterItem || payload.starterArt
          ? h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-sm)', background: 'var(--dn-bg-surface)' } },
            h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } }, '⚔️ 初始正典资产与悬念'),
            payload.grandHook ? h('div', { className: 'dn-meta', style: { marginBottom: 2 } }, '🔮 终极悬念 [' + payload.grandHook.id + ']：' + payload.grandHook.title) : null,
            payload.starterItem ? h('div', { className: 'dn-meta', style: { marginBottom: 2 } }, '🗡️ 初始法宝 [' + payload.starterItem.id + ']：' + payload.starterItem.name + ' (' + payload.starterItem.tier + ')') : null,
            payload.starterArt ? h('div', { className: 'dn-meta' }, '📜 初始功法 [' + payload.starterArt.id + ']：' + payload.starterArt.name + ' (' + payload.starterArt.tier + ')') : null,
          )
          : null,
        // Volumes summary
        h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-sm)', background: 'var(--dn-bg-surface)' } },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 4 } },
            '📑 结构规划：' + (payload.volumePlan.length ? payload.volumePlan.length + ' 卷大纲' : '暂不分卷 (Flat 模式)'),
          ),
          payload.volumePlan.map((vp) => h('div', { key: vp.id, className: 'dn-meta', style: { marginTop: 2 } },
            '• ' + vp.title + (vp.climax_payoff ? ' （核心兑现：' + vp.climax_payoff.promise + '）' : ''),
          )),
          h('div', { className: 'dn-meta', style: { marginTop: 4, color: 'var(--dn-ink-2)' } },
            '首章：' + payload.firstChapter.title + (payload.firstChapter.follow_goal ? '（追读意图：' + payload.firstChapter.follow_goal + '）' : ''),
          ),
        ),
      ),
    )
  }

  const wizardBody = h('div', { className: 'dn-block', style: { maxWidth: '58em', margin: '0 auto', paddingBottom: 'var(--dn-gap-lg)' } },
    // Draft restore banner
    draftRestoredPrompt
      ? h('div', { style: { marginBottom: 'var(--dn-gap-md)' } },
        h(Note, { tone: 'ok', icon: 'info' },
          h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'center' } },
            h('span', null, '检测到此前未完成的立项草稿，是否恢复？'),
            h('div', { className: 'dn-row', style: { gap: 'var(--dn-gap-xs)' } },
              h('button', { type: 'button', className: 'dn-btn dn-btn-primary', onClick: restoreDraft }, '恢复草稿'),
              h('button', { type: 'button', className: 'dn-btn', onClick: discardDraft }, '放弃草稿'),
            ),
          ),
        ),
      )
      : null,

    // Header with mode selector pills. Frame 04 puts the wizard's title on the
    // dialog head, so in modes B/C — where the wizard IS that dialog — only the
    // mode switch stays in the body; frame 03 keeps the inline title for mode A.
    h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 'var(--dn-gap-sm)', marginBottom: 'var(--dn-gap-md)' } },
      startMode === 'A'
        ? h('div', null,
          h('div', { style: { fontSize: 20, fontWeight: 700 } }, INCEPTION_WIZARD_TITLE),
          h('div', { className: 'dn-meta', style: { marginTop: 2 } }, '从零打造高完成度正典工程，支持一句话灵感立项、题材模板与专家精细配置。'),
        )
        : null,
      h('div', { className: 'dn-row', style: { gap: 4 } },
        h('button', {
          type: 'button',
          className: 'dn-btn is-pill' + (startMode === 'A' ? ' dn-btn-primary' : ''),
          onClick: () => { setStartMode('A'); setLaunchNotice(null) },
          'aria-label': '起手模式 A：一句话灵感立项（对话）',
        }, '模式 A：灵感立项'),
        h('button', {
          type: 'button',
          className: 'dn-btn is-pill' + (startMode === 'B' ? ' dn-btn-primary' : ''),
          onClick: () => setStartMode('B'),
          'aria-label': '起手模式 B：题材模板',
        }, '模式 B：题材模板'),
        h('button', {
          type: 'button',
          className: 'dn-btn is-pill' + (startMode === 'C' ? ' dn-btn-primary' : ''),
          onClick: () => setStartMode('C'),
          'aria-label': '起手模式 C：专家向导',
        }, '模式 C：专家向导'),
      ),
    ),

    // Mode A Panel: one input, one button. Genre, tags, scale and volume
    // planning are the Agent's analysis conclusions, never preconditions the
    // author must satisfy before she can start. The default `genreMain` /
    // `targetScale` state is deliberately NOT consulted here (invariant).
    startMode === 'A'
      ? h('div', { className: 'dn-inception-split' },
        h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
        h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'center' } },
          h('div', { style: { fontWeight: 600, fontSize: 14 } }, '💡 一句话立项'),
          h('span', { className: 'dn-badge' }, '零门槛自治'),
        ),
        h('div', { className: 'dn-meta', style: { marginTop: 4, marginBottom: 'var(--dn-gap-sm)' } },
          '写下任何脑洞、片段设定或故事核心。题材、字数、主角要求写不写都行——不写就交给 Agent 推演。',
        ),
        h('textarea', {
          className: 'dn-input',
          style: { width: '100%', minHeight: '5.5em', resize: 'vertical', fontFamily: 'inherit' },
          value: inspirationText,
          placeholder: '例如：一个在深夜末班车上醒来的前刑警，发现车厢内贴着7条自相矛盾的乘车守则。每过一站，车厢就少一个人……\n也可以带上要求：写一部 80 万字的女性复仇，主角是假千金，绝不原谅。',
          maxLength: 500,
          disabled: busy,
          onChange: (e) => setInspirationText(e.target.value),
          'aria-label': '立项灵感输入',
        }),
        // The counter measures what maxLength enforces (UTF-16 units), so the two
        // can never disagree at the boundary.
        h('div', { className: 'dn-meta', style: { marginTop: 4, textAlign: 'right' } },
          inspirationText.length + ' / 500',
        ),
        launchNotice
          ? h('div', { style: { marginTop: 'var(--dn-gap-xs)' } },
            h(Note, { tone: launchNotice.tone === 'danger' ? 'danger' : 'ok', icon: launchNotice.tone === 'danger' ? 'alert' : 'info' }, launchNotice.text),
          )
          : null,
        localOnly
          ? h('div', { style: { marginTop: 'var(--dn-gap-xs)' } },
            h(Note, { tone: 'warn', icon: 'alert' }, '仅支持在本机 Orca 中操作'),
          )
          : null,
        h('div', { className: 'dn-row', style: { marginTop: 'var(--dn-gap-sm)', gap: 'var(--dn-gap-sm)', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            className: 'dn-btn dn-btn-primary',
            onClick: launchModeA,
            disabled: busy || !inspirationText.trim() || localOnly,
            'aria-label': '在对话中开始立项',
          }, busy ? '正在把立项指令发送到对话…' : '🚀 在对话中开始立项'),
          // Do not claim "no network request": compiling is a local pure function,
          // but pressing this button does deliver the text to the session. The copy
          // states only what is true.
          h('span', { className: 'dn-meta', style: { alignSelf: 'center' } }, '指令在本地编译；点击后由右侧对话里的 Agent 接手。'),
        ),
        ),

        // Right column (frame 03, ~42%): the mode comparison and the contract
        // invariant. Both are information the left column cannot carry — which
        // starting mode is active, and what mode A deliberately withholds.
        h('div', { className: 'dn-inception-side' },
          h('div', { className: 'dn-card' },
            h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'center', paddingBottom: 'var(--dn-gap-sm)', borderBottom: '1px solid var(--dn-line-soft)' } },
              h('div', { style: { fontWeight: 600, fontSize: 14 } }, '模式对照'),
              h('span', { className: 'dn-meta-mono' }, '3 MODES'),
            ),
            h('div', { className: 'dn-mode-compare' },
              MODE_COMPARE.map((mode) => h('div', {
                key: mode.id,
                className: 'dn-mode-compare-card' + (startMode === mode.id ? ' is-active' : ''),
              },
              h('div', { className: 'dn-mode-compare-head' },
                h('div', { className: 'dn-mode-compare-title' },
                  h('span', { className: 'dn-mode-compare-dot', style: { background: mode.dot } }),
                  mode.title,
                ),
                startMode === mode.id ? h('span', { className: 'dn-badge' }, 'ACTIVE') : null,
              ),
              h('div', { className: 'dn-mode-compare-note' }, mode.note),
              )),
            ),
          ),
          h('div', { className: 'dn-card' },
            h('div', { className: 'dn-row', style: { gap: 6, alignItems: 'center', paddingBottom: 'var(--dn-gap-sm)', borderBottom: '1px solid var(--dn-line-soft)' } },
              h('span', { className: 'dn-badge' }, '不变式'),
              h('span', { style: { fontSize: 12, fontWeight: 500 } }, '立项契约规范'),
            ),
            h('div', { className: 'dn-meta' },
              '模式 A 故意不向 Agent 传递任何题材标签、体量预设与主角卡，所有世界观公理与角色网络均基于上述一句话前提完全自治推演展开。',
            ),
            h('div', { className: 'dn-meta', style: { paddingTop: 'var(--dn-gap-sm)', borderTop: '1px solid var(--dn-line-soft)' } },
              '模式 B 提供 36 套预设，其中 full 为全量模板、contract 仅含读者契约。',
            ),
          ),
        ),
      )
      : null,

    // Frame 03 closes the main panel with the workbench's own readiness and the
    // directory the work will land in — the same two facts the sidebar footer
    // states for the workspace as a whole, restated for this panel.
    startMode === 'A'
      ? h('div', { className: 'dn-inception-foot' },
        h('span', { className: 'dn-inception-foot-state' },
          h('span', { className: 'dn-inception-foot-dot', 'aria-hidden': 'true' }),
          h('span', null, '正典闭环就绪'),
        ),
        h('span', null, 'works/' + (slug || 'work_slug') + '/'),
      )
      : null,

    // Mode B Panel
    startMode === 'B'
      ? h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-md)', marginBottom: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
        h('div', { style: { fontWeight: 600, fontSize: 14 } }, '📚 题材经典模板预设'),
        h('div', { className: 'dn-meta', style: { marginTop: 4, marginBottom: 'var(--dn-gap-sm)' } },
          '选择一套网文成熟题材骨架，一键载入爽点节奏、主角定位与读者承诺。契约级模板只预填读者契约，分卷留给你自己规划：',
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--dn-gap-sm)' } },
          INCEPTION_TEMPLATES.map((tpl) => h('button', {
            key: tpl.id,
            type: 'button',
            className: 'dn-card is-interactive' + (selectedTemplateId === tpl.id ? ' is-selected' : ''),
            style: { textAlign: 'left', padding: 'var(--dn-gap-sm)', cursor: 'pointer' },
            onClick: () => applyTemplate(tpl),
            'aria-label': '应用模板 ' + tpl.title,
          },
          h('div', { style: { fontWeight: 700, fontSize: 14 } }, tpl.title),
          h('div', { className: 'dn-meta', style: { marginTop: 2 } }, tpl.tagline),
          h('div', { className: 'dn-row', style: { gap: 6, marginTop: 4, flexWrap: 'wrap' } },
            h('span', { className: 'dn-badge' }, tpl.genreMain),
            h('span', { className: 'dn-badge' }, tpl.depth === 'full' ? '全量模板' : '契约模板'),
            h('span', { className: 'dn-badge' }, scaleNoteFor(tpl.targetScale)),
          ),
          // differentiator is the one-line selection hint between siblings.
          h('div', { className: 'dn-meta', style: { marginTop: 4, fontSize: 11, color: 'var(--dn-ink-2)' } }, tpl.differentiator),
          )),
        ),
      )
      : null,

    // Stepper navigation tabs. Mode A does not render a stepper: it has no
    // steps, and a five-step bar above a single input box would promise a flow
    // that is not there.
    startMode === 'A'
      ? null
      : h('div', { className: 'dn-row', style: { borderBottom: '1px solid var(--dn-border)', marginBottom: 'var(--dn-gap-md)', gap: 'var(--dn-gap-xs)' } },
      [
        { num: 1, label: '1. 定位与体量' },
        { num: 2, label: '2. 前提与契约' },
        { num: 3, label: '3. 主角与配置 *' },
        { num: 4, label: '4. 分卷与首章' },
        { num: 5, label: '5. 预览与落盘' },
      ].map((st) => h('button', {
        key: st.num,
        type: 'button',
        className: 'dn-btn' + (step === st.num ? ' dn-btn-primary' : ''),
        style: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0, borderBottom: 'none' },
        onClick: () => setStep(st.num),
        'aria-current': step === st.num ? 'step' : undefined,
        'aria-label': st.label,
      }, st.label)),
    ),

    // Error banner
    error
      ? h('div', { style: { marginBottom: 'var(--dn-gap-md)' } },
        h(Note, { tone: 'danger', icon: 'alert' },
          h('div', null, error),
          issues && issues.length
            ? h('ul', { style: { margin: '4px 0 0 16px', padding: 0 } },
              issues.map((it, idx) => h('li', { key: idx }, typeof it === 'string' ? it : JSON.stringify(it))),
            )
            : null,
        ),
      )
      : null,

    // STEP 1: 作品定位与体量
    startMode !== 'A' && step === 1
      ? h('div', { className: 'dn-block' },
        h('div', { className: 'dn-section-label' }, 'Step 1 · 作品定位与体量规划'),
        h('div', { className: 'dn-meta', style: { marginBottom: 'var(--dn-gap-md)' } },
          '确立书名、落地目录标识与题材大类。体量档位将自动推导合理的分卷规划建议。',
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--dn-gap-md)' } },
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' },
              '书名 ',
              h('span', { style: { color: 'var(--dn-accent)' } }, '* 必填'),
            ),
            h('input', {
              type: 'text', className: 'dn-input', value: bookTitle, disabled: busy,
              placeholder: '例如：赛博修仙传',
              'aria-label': '书名',
              onChange: (e) => handleTitleChange(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter') setStep(2) },
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' },
              '目录名 ',
              // The hint restates the real rule: validateStep1 accepts
              // /^[a-zA-Z0-9_-]+$/, so a hyphen is legal and the old copy denied it.
              h('span', { style: { color: 'var(--dn-accent)' } }, '* 必填（仅支持字母、数字、下划线与连字符）'),
            ),
            h('input', {
              type: 'text', className: 'dn-input', value: slug, disabled: busy,
              placeholder: 'my_novel',
              'aria-label': '目录名',
              onChange: (e) => { setSlug(e.target.value); setSlugTouched(true) },
              onKeyDown: (e) => { if (e.key === 'Enter') setStep(2) },
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '副标题 · 可稍后补充'),
            h('input', {
              type: 'text', className: 'dn-input', value: bookSubtitle, disabled: busy,
              placeholder: '例如：灵气工业革命',
              'aria-label': '副标题',
              onChange: (e) => setBookSubtitle(e.target.value),
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '作品主分类 · 13 类'),
            h('select', {
              className: 'dn-input', value: genreMain, disabled: busy,
              'aria-label': '主类目',
              onChange: (e) => setGenreMain(e.target.value),
            },
            MAIN_GENRES.map((g) => h('option', { key: g.name, value: g.name }, g.name + ' · ' + g.desc)),
            ),
          ),
          h('label', { className: 'dn-field-block', style: { gridColumn: 'span 2' } },
            h('span', { className: 'dn-meta' }, '细分题材（逗号分隔；点击下方候选可快速追加）'),
            h('input', {
              type: 'text', className: 'dn-input', value: genreTags, disabled: busy,
              placeholder: '例如：赛博朋克, 种田, 升级',
              'aria-label': '子题材标签',
              onChange: (e) => setGenreTags(e.target.value),
            }),
          ),
        ),

        // 二级细分 Chip + 四维标签池（progressive disclosure）。切换主类目不
        // 清理标签，也不弹提示：标签底层只是逗号分隔文本，系统不承担归属判定。
        h('div', { style: { marginTop: 'var(--dn-gap-md)' } },
          h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap' } },
            h('div', { style: { fontWeight: 600, fontSize: 13 } }, '🧩 二级细分（' + genreMain + '）'),
            h('div', { className: 'dn-meta', style: { fontSize: 11 } }, '切换类目不会清除已填写的标签'),
          ),
          h('div', { className: 'dn-row', style: { flexWrap: 'wrap', gap: 6, marginTop: 6 } },
            (GENRE_SUBGENRES[genreMain] || []).map((tag) => renderTagChip(tag)),
          ),

          h('div', { style: { marginTop: 'var(--dn-gap-sm)' } },
            h('button', {
              type: 'button',
              className: 'dn-btn' + (tagPoolOpen ? ' dn-btn-primary' : ''),
              onClick: () => setTagPoolOpen(!tagPoolOpen),
              'aria-expanded': tagPoolOpen,
              'aria-label': '展开更多标签（四维候选）',
            }, tagPoolOpen ? '收起标签候选' : '展开更多标签（四维候选）'),
            // Frame 04 prints the four dimensions on the disclosure row itself, so
            // the folded state still says what opening it would offer.
            h('span', { className: 'dn-meta', style: { marginLeft: 8, fontSize: 11 } },
              TAG_DIMENSIONS.map((dim) => dim.label).join(' · '),
            ),
          ),
          h('div', { className: 'dn-meta', style: { marginTop: 2, fontSize: 11 } },
            '候选词是作者经验与技能包类型页用语的整理，不是平台榜单统计。',
          ),
          tagPoolOpen
            ? h('div', { style: { marginTop: 'var(--dn-gap-sm)', display: 'flex', flexDirection: 'column', gap: 'var(--dn-gap-xs)' } },
              TAG_DIMENSIONS.map((dim) => {
                const pool = tagsForMainGenre(genreMain)[dim.key] || []
                return h('div', { key: dim.key },
                  h('div', { className: 'dn-meta', style: { fontWeight: 600, fontSize: 12 } }, dim.label + ' · ' + dim.question),
                  h('div', { className: 'dn-row', style: { flexWrap: 'wrap', gap: 6, marginTop: 4 } },
                    pool.map((tag) => renderTagChip(tag)),
                  ),
                )
              }),
            )
            : null,
          normalizeTagList(genreTags).length > 12
            ? h('div', { style: { marginTop: 'var(--dn-gap-xs)' } },
              h(Note, { tone: 'danger', icon: 'alert' }, '标签过多会稀释读者预期（当前 ' + normalizeTagList(genreTags).length + ' 个）；不阻断提交，建议收敛到 3–8 个。'),
            )
            : null,
        ),

        // Target volume scale. The chip subtitle is computed from the
        // numeric tier, and saga always shows its risk note.
        h('div', { style: { marginTop: 'var(--dn-gap-md)' } },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 'var(--dn-gap-xs)' } }, '🎯 目标体量与分卷换算建议（前端辅助，不落盘）：'),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 'var(--dn-gap-sm)' } },
            SCALE_SUGGESTIONS.map((sc) => h('button', {
              key: sc.id,
              type: 'button',
              className: 'dn-card is-interactive' + (targetScale === sc.id ? ' is-selected' : ''),
              style: { textAlign: 'left', padding: 'var(--dn-gap-sm)', cursor: 'pointer' },
              onClick: () => {
                setTargetScale(sc.id)
                setVolumeMode(sc.volumeMode)
              },
              'aria-label': '选择体量 ' + sc.label,
            },
            h('div', { style: { fontWeight: 700 } }, sc.label),
            h('div', { className: 'dn-meta' }, sc.words),
            h('div', { className: 'dn-meta', style: { color: 'var(--dn-ink-2)' } }, sc.desc),
            sc.id !== 'short'
              ? h('div', { className: 'dn-meta', style: { fontSize: 11 } },
                sc.volumesRange[0] + '–' + sc.volumesRange[1] + ' 卷 · 每卷 ' + sc.perVolumeWords[0] + '–' + sc.perVolumeWords[1] + ' 万字')
              : null,
            )),
          ),
          h('div', { className: 'dn-meta', style: { marginTop: 4, fontSize: 11 } }, scaleNoteFor(targetScale) + '；' + (scaleById(targetScale) ? scaleById(targetScale).coverageNote : '')),
          volumeNotice
            ? h('div', { style: { marginTop: 'var(--dn-gap-xs)' } },
              h(Note, { tone: 'danger', icon: 'alert' },
                '本模板未规划分卷，已切换为单卷（Flat）模式；如需分卷请点『自定义』。'),
            )
            : null,
          targetScale === 'saga'
            ? h('div', { style: { marginTop: 'var(--dn-gap-xs)' } },
              h(Note, { tone: 'warn', icon: 'info' }, scaleById('saga').note),
            )
            : null,
        ),
      )
      : null,

    // STEP 2: 故事前提与读者契约
    startMode !== 'A' && step === 2
      ? h('div', { className: 'dn-block' },
        h('div', { className: 'dn-section-label' }, 'Step 2 · 故事前提与读者契约'),
        h('div', { className: 'dn-meta', style: { marginBottom: 'var(--dn-gap-md)' } },
          '明确作品核心发动机、卖点与禁区。各字段职责互斥清晰，避免概念重叠。',
        ),

        h('label', { className: 'dn-field-block', style: { marginBottom: 'var(--dn-gap-md)' } },
          h('div', { className: 'dn-row', style: { justifyContent: 'space-between' } },
            h('span', { className: 'dn-meta', style: { fontWeight: 600 } }, '一句话前提 (premise) · 可稍后补充'),
            h('span', { className: 'dn-meta', style: { fontSize: 11 } }, '结构化引导：[诱因] → [主角] → [当下欲望] → [特有策略] → [核心阻力] → [失败代价]'),
          ),
          h('textarea', {
            className: 'dn-input', style: { width: '100%', minHeight: '4.5em', resize: 'vertical' },
            value: premise, disabled: busy,
            placeholder: '[诱因] 宗门破产前夜 → [主角] 软工架构师 → [当下欲望] 稳住护山阵法灵石流 → [特有策略] 推行灵气工业化 → [核心阻力] 垄断灵脉的大修仙门阀 → [失败代价] 宗破人亡神魂被炼。',
            'aria-label': '一句话前提',
            onChange: (e) => setPremise(e.target.value),
          }),
        ),

        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 'var(--dn-gap-md)' } },
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '战略主轴 / 故事发动机 (strategic_spine) · 可稍后补充'),
            h('textarea', {
              className: 'dn-input', style: { width: '100%', minHeight: '3.5em' },
              value: strategicSpine, disabled: busy,
              placeholder: '全书靠什么持续推着往前跑？例如：凭借跨界符文算力逐步逆袭，开辟第二条飞升道途。',
              'aria-label': '战略主轴',
              onChange: (e) => setStrategicSpine(e.target.value),
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '目标受众 (audience) · 可稍后补充'),
            h('textarea', {
              className: 'dn-input', style: { width: '100%', minHeight: '3.5em' },
              value: audience, disabled: busy,
              placeholder: '写给谁看？例如：喜爱科技修真、严谨种田与反套路智斗的连载读者。',
              'aria-label': '目标受众',
              onChange: (e) => setAudience(e.target.value),
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '卖点 (selling_points · 逗号分隔) · 写与同类对照的差异句 · 可稍后补充'),
            h('input', {
              type: 'text', className: 'dn-input', value: sellingPoints, disabled: busy,
              placeholder: '同类重生文靠先知碾压，这本靠先知过期后的真本事',
              'aria-label': '卖点',
              onChange: (e) => setSellingPoints(e.target.value),
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '写作禁区 (taboo · 逗号分隔) · 可稍后补充'),
            h('input', {
              type: 'text', className: 'dn-input', value: taboo, disabled: busy,
              placeholder: '战力膨胀崩盘, 队友工具人化, 圣母妥协',
              'aria-label': '写作禁区',
              onChange: (e) => setTaboo(e.target.value),
            }),
          ),
        ),

        h('label', { className: 'dn-field-block', style: { marginTop: 'var(--dn-gap-md)' } },
          h('span', { className: 'dn-meta' }, '读者承诺 (reader_promises · 每行一条) · 可稍后补充'),
          h('textarea', {
            className: 'dn-input', style: { width: '100%', minHeight: '3.5em' },
            value: readerPromises, disabled: busy,
            placeholder: '宗门与势力建设逻辑严密\n战力阶梯兑现绝不打折\n生死决战绝无机械降神',
            'aria-label': '读者承诺',
            onChange: (e) => setReaderPromises(e.target.value),
          }),
        ),

        // Grand hook expansion
        h('div', { className: 'dn-card', style: { marginTop: 'var(--dn-gap-md)', padding: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
          h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'center' } },
            h('div', null,
              h('span', { style: { fontWeight: 600 } }, '🔮 终极悬念 (Grand Hook) · 伏笔资产'),
              h('div', { className: 'dn-meta', style: { marginTop: 2 } }, '全书战略级开环（落在 canon/foreshadowing/fs_{slug}.yaml，category: mystery，declared_not_planted: true）'),
            ),
            h('label', { className: 'dn-row', style: { gap: 6, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox', checked: grandHookEnabled, disabled: busy,
                onChange: (e) => setGrandHookEnabled(e.target.checked),
                'aria-label': '启用终极悬念',
              }),
              h('span', { className: 'dn-meta' }, '立即设定'),
            ),
          ),
          grandHookEnabled
            ? h('div', { style: { marginTop: 'var(--dn-gap-sm)', display: 'flex', flexDirection: 'column', gap: 'var(--dn-gap-xs)' } },
              h('input', {
                type: 'text', className: 'dn-input', value: grandHookTitle, disabled: busy,
                placeholder: '悬念标题，如：祖传古镜的真实来历',
                'aria-label': '悬念标题',
                onChange: (e) => setGrandHookTitle(e.target.value),
              }),
              h('textarea', {
                className: 'dn-input', style: { width: '100%', minHeight: '2.5em' },
                value: grandHookDescription, disabled: busy,
                placeholder: '悬念具体描述：古镜为何在穿越当日自鸣，其原主是谁。',
                'aria-label': '悬念描述',
                onChange: (e) => setGrandHookDescription(e.target.value),
              }),
            )
            : null,
        ),

        // Field Responsibility Anti-overlap Guide Accordion
        h('div', { style: { marginTop: 'var(--dn-gap-md)' } },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 'var(--dn-gap-xs)' } }, '💡 字段职责防重指引表（写在最合适的位置）：'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            RESPONSIBILITY_HINTS.map((rh, i) => h('div', { key: i, style: { fontSize: 12, padding: '4px 8px', background: 'var(--dn-bg-subtle)', borderRadius: 4 } },
              h('strong', null, rh.field + '：'),
              h('span', null, rh.answers + ' · '),
              h('span', { style: { color: 'var(--dn-ink-2)' } }, rh.scope + ' · '),
              h('span', { style: { color: 'var(--dn-accent)' } }, rh.counter),
            )),
          ),
        ),
      )
      : null,

    // STEP 3: 核心主角与初始配置
    startMode !== 'A' && step === 3
      ? h('div', { className: 'dn-block' },
        h('div', { className: 'dn-section-label' }, 'Step 3 · 核心主角与初始配置'),
        h('div', { className: 'dn-meta', style: { marginBottom: 'var(--dn-gap-md)' } },
          '主角是唯一的叙事发动机，姓名、定位与核心金手指为硬性必填项。初始法宝与功法进入画布后将自动与主角绑定。',
        ),
        // a contract template carries no cast at all, so say so plainly.
        volumeNotice || (selectedTemplateId && TEMPLATE_BY_ID[selectedTemplateId] && TEMPLATE_BY_ID[selectedTemplateId].depth === 'contract')
          ? h('div', { style: { marginBottom: 'var(--dn-gap-sm)' } },
            h(Note, { tone: 'danger', icon: 'alert' },
              '本模板只预填读者契约，主角三项请在此补全；主角 / 初始法宝 / 初始功法 / 分卷均为空白（未规划分卷）。'),
          )
          : null,

        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--dn-gap-md)' } },
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' },
              '主角姓名 (name) ',
              h('span', { style: { color: 'var(--dn-accent)' } }, '* 必填'),
            ),
            h('input', {
              type: 'text', className: 'dn-input', value: protagonistName, disabled: busy,
              placeholder: '例如：陆沉',
              'aria-label': '主角姓名',
              onChange: (e) => setProtagonistName(e.target.value),
              autoFocus: focusedField === 'protagonistName',
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' },
              '身份定位 (role) ',
              h('span', { style: { color: 'var(--dn-accent)' } }, '* 必填'),
            ),
            h('input', {
              type: 'text', className: 'dn-input', value: protagonistRole, disabled: busy,
              placeholder: '例如：现代架构师穿越者 / 破落宗门代掌门',
              'aria-label': '主角身份定位',
              onChange: (e) => setProtagonistRole(e.target.value),
              autoFocus: focusedField === 'protagonistRole',
            }),
          ),
          h('label', { className: 'dn-field-block', style: { gridColumn: 'span 2' } },
            h('span', { className: 'dn-meta' },
              '核心能力 / 金手指 (capabilities · 逗号分隔) ',
              h('span', { style: { color: 'var(--dn-accent)' } }, '* 必填'),
            ),
            h('input', {
              type: 'text', className: 'dn-input', value: protagonistCapabilities, disabled: busy,
              placeholder: '例如：符文逻辑逆向, 多线程神识算力',
              'aria-label': '主角核心能力',
              onChange: (e) => setProtagonistCapabilities(e.target.value),
              autoFocus: focusedField === 'protagonistCapabilities',
            }),
            renderCraftChips(
              PRESET_CHARACTER.fields.capabilities,
              protagonistCapabilities,
              setProtagonistCapabilities,
            ),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '别名 / 外号 (aliases · 逗号分隔) · 可稍后补充'),
            h('input', {
              type: 'text', className: 'dn-input', value: protagonistAliases, disabled: busy,
              placeholder: '陆掌门, 赛博修士',
              'aria-label': '主角别名',
              onChange: (e) => setProtagonistAliases(e.target.value),
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '性格特质 (personality · 逗号分隔) · 可稍后补充'),
            h('input', {
              type: 'text', className: 'dn-input', value: protagonistPersonality, disabled: busy,
              placeholder: '极度务实, 注重契约, 沉着算计',
              'aria-label': '主角性格特质',
              onChange: (e) => setProtagonistPersonality(e.target.value),
            }),
            renderCraftChips(
              PRESET_CHARACTER.fields.personality,
              protagonistPersonality,
              setProtagonistPersonality,
            ),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '外貌特征 (appearance) · 可稍后补充'),
            h('input', {
              type: 'text', className: 'dn-input', value: protagonistAppearance, disabled: busy,
              placeholder: '身穿改良式青灰工装道袍，神情内敛',
              'aria-label': '主角外貌特征',
              onChange: (e) => setProtagonistAppearance(e.target.value),
            }),
          ),
          h('label', { className: 'dn-field-block' },
            h('span', { className: 'dn-meta' }, '对白声线 (speech_style) · 可稍后补充'),
            h('input', {
              type: 'text', className: 'dn-input', value: protagonistSpeechStyle, disabled: busy,
              placeholder: '条理分明，善用工程比喻与契约术语',
              'aria-label': '主角对白声线',
              onChange: (e) => setProtagonistSpeechStyle(e.target.value),
            }),
          ),
        ),

        // Starter Item & Starter Art
        h('div', { style: { marginTop: 'var(--dn-gap-md)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 'var(--dn-gap-md)' } },
          // Item card
          h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
            h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 } },
              h('div', { style: { fontWeight: 600 } }, '🗡️ 初始本命法宝 / 道具'),
              h('label', { className: 'dn-row', style: { gap: 6, cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox', checked: starterItemEnabled, disabled: busy,
                  onChange: (e) => setStarterItemEnabled(e.target.checked),
                  'aria-label': '配置初始道具',
                }),
                h('span', { className: 'dn-meta' }, '配置'),
              ),
            ),
            starterItemEnabled
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--dn-gap-xs)' } },
                h('input', {
                  type: 'text', className: 'dn-input', value: starterItemName, disabled: busy,
                  placeholder: '法宝名称，如：掌天镜',
                  'aria-label': '法宝名称',
                  onChange: (e) => setStarterItemName(e.target.value),
                }),
                h('div', { className: 'dn-row', style: { gap: 'var(--dn-gap-xs)' } },
                  h('select', {
                    className: 'dn-input', value: starterItemTier, disabled: busy,
                    'aria-label': '法宝品阶',
                    onChange: (e) => setStarterItemTier(e.target.value),
                  },
                  ['mortal', 'spiritual', 'magic_treasure', 'artifact', 'divine'].map((t) => h('option', { key: t, value: t }, t)),
                  ),
                  h('select', {
                    className: 'dn-input', value: starterItemCategory, disabled: busy,
                    'aria-label': '法宝类别',
                    onChange: (e) => setStarterItemCategory(e.target.value),
                  },
                  ['weapon', 'armor', 'tool', 'consumable', 'legacy'].map((c) => h('option', { key: c, value: c }, c)),
                  ),
                ),
                h('input', {
                  type: 'text', className: 'dn-input', value: starterItemCaps, disabled: busy,
                  placeholder: '功用列表（逗号分隔）',
                  'aria-label': '法宝功用',
                  onChange: (e) => setStarterItemCaps(e.target.value),
                }),
                h('input', {
                  type: 'text', className: 'dn-input', value: starterItemConstraints, disabled: busy,
                  placeholder: '代价 / 限制（逗号分隔）',
                  'aria-label': '法宝限制',
                  onChange: (e) => setStarterItemConstraints(e.target.value),
                }),
                h('textarea', {
                  className: 'dn-input', style: { minHeight: '2.5em' },
                  value: starterItemDesc, disabled: busy,
                  placeholder: '法宝外观与来历简述',
                  'aria-label': '法宝描述',
                  onChange: (e) => setStarterItemDesc(e.target.value),
                }),
              )
              : null,
          ),

          // Art card
          h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
            h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 } },
              h('div', { style: { fontWeight: 600 } }, '📜 初始主修功法 / 秘技'),
              h('label', { className: 'dn-row', style: { gap: 6, cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox', checked: starterArtEnabled, disabled: busy,
                  onChange: (e) => setStarterArtEnabled(e.target.checked),
                  'aria-label': '配置初始功法',
                }),
                h('span', { className: 'dn-meta' }, '配置'),
              ),
            ),
            starterArtEnabled
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--dn-gap-xs)' } },
                h('input', {
                  type: 'text', className: 'dn-input', value: starterArtName, disabled: busy,
                  placeholder: '功法名称，如：大周天并联导引法',
                  'aria-label': '功法名称',
                  onChange: (e) => setStarterArtName(e.target.value),
                }),
                h('select', {
                  className: 'dn-input', value: starterArtTier, disabled: busy,
                  'aria-label': '功法品阶',
                  onChange: (e) => setStarterArtTier(e.target.value),
                },
                ['yellow', 'mystery', 'earth', 'heaven', 'immortal'].map((t) => h('option', { key: t, value: t }, t)),
                ),
                h('input', {
                  type: 'text', className: 'dn-input', value: starterArtCost, disabled: busy,
                  placeholder: '施展代价（逗号分隔）',
                  'aria-label': '功法代价',
                  onChange: (e) => setStarterArtCost(e.target.value),
                }),
                h('input', {
                  type: 'text', className: 'dn-input', value: starterArtCounter, disabled: busy,
                  placeholder: '克制机制（逗号分隔）',
                  'aria-label': '功法克制',
                  onChange: (e) => setStarterArtCounter(e.target.value),
                }),
                h('textarea', {
                  className: 'dn-input', style: { minHeight: '2.5em' },
                  value: starterArtDesc, disabled: busy,
                  placeholder: '功法修行机制与质变选项',
                  'aria-label': '功法描述',
                  onChange: (e) => setStarterArtDesc(e.target.value),
                }),
              )
              : null,
          ),
        ),
      )
      : null,

    // STEP 4: 分卷蓝图与首章
    startMode !== 'A' && step === 4
      ? h('div', { className: 'dn-block' },
        h('div', { className: 'dn-section-label' }, 'Step 4 · 分卷蓝图与首章设定'),
        h('div', { className: 'dn-meta', style: { marginBottom: 'var(--dn-gap-md)' } },
          '分卷是大纲承诺兑现的承重墙。第 1 卷自动置为 active 并持有首章，后续卷为 planned。',
        ),

        // Read-only echo of Strategic Spine
        strategicSpine
          ? h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-sm)', marginBottom: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
            h('div', { style: { fontWeight: 600, fontSize: 12, color: 'var(--dn-ink-2)' } }, '⚓ 故事发动机（Step 2 战略主轴只读回显，不设重复字段）：'),
            h('div', { style: { marginTop: 2, fontSize: 13 } }, strategicSpine),
          )
          : null,

        // Volume Mode Toggle
        volumeNotice
          ? h('div', { style: { marginBottom: 'var(--dn-gap-sm)' } },
            h(Note, { tone: 'danger', icon: 'alert' },
              '本模板未规划分卷，已切换为单卷（Flat）模式；如需分卷请点『自定义』（将按 ' + scaleNoteFor(targetScale) + ' 的建议卷数生成骨架）。'),
          )
          : null,
        h('div', { className: 'dn-row', style: { gap: 'var(--dn-gap-sm)', marginBottom: 'var(--dn-gap-md)', alignItems: 'center' } },
          h('span', { className: 'dn-meta', style: { fontWeight: 600 } }, '分卷结构：'),
          h('button', {
            type: 'button',
            className: 'dn-btn' + (volumeMode === 'flat' ? ' dn-btn-primary' : ''),
            onClick: () => setVolumeMode('flat'),
            'aria-label': '暂不分卷 Flat 模式',
          }, '暂不分卷（Flat 单卷）'),
          h('button', {
            type: 'button',
            className: 'dn-btn' + (volumeMode === 'custom' ? ' dn-btn-primary' : ''),
            onClick: () => {
              // from a contract template, "自定义" builds the skeleton for
              // THAT template's targetScale instead of an arbitrary default.
              if (volumeNotice && !volumes.length) buildVolumesFromScale(targetScale)
              else setVolumeMode('custom')
            },
            'aria-label': '分卷蓝图模式',
          }, '分卷大纲（' + volumes.length + ' 卷）'),
          volumeMode === 'custom'
            ? h('button', {
              type: 'button',
              className: 'dn-btn',
              onClick: () => {
                const nextIdx = volumes.length + 1
                setVolumes(volumes.concat([{
                  id: 'vol_' + String(nextIdx).padStart(2, '0'),
                  title: `第${nextIdx}卷`,
                  narrative_goal: '',
                  ending_hook: '',
                  climax_promise: '',
                  climax_stakes: '',
                  climax_range: '',
                }]))
              },
              'aria-label': '新增分卷',
            }, '+ 追加分卷')
            : null,
        ),

        // Volume list if custom mode
        volumeMode === 'custom'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--dn-gap-sm)', marginBottom: 'var(--dn-gap-md)' } },
            volumes.map((v, idx) => h('div', { key: idx, className: 'dn-card', style: { padding: 'var(--dn-gap-sm)' } },
              h('div', { className: 'dn-row', style: { justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 } },
                h('span', { style: { fontWeight: 700 } }, `${idx + 1}. ${v.title || '分卷'} (${idx === 0 ? 'active 激活' : 'planned 计划'})`),
                volumes.length > 1
                  ? h('button', {
                    type: 'button', className: 'dn-btn', style: { padding: '2px 8px', fontSize: 11 },
                    onClick: () => setVolumes(volumes.filter((_, i) => i !== idx)),
                    'aria-label': '删除此卷',
                  }, '删除此卷')
                  : null,
              ),
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 'var(--dn-gap-xs)' } },
                h('input', {
                  type: 'text', className: 'dn-input', value: v.title, disabled: busy,
                  placeholder: '卷标题',
                  'aria-label': `第${idx + 1}卷标题`,
                  onChange: (e) => {
                    const next = [...volumes]
                    next[idx].title = e.target.value
                    setVolumes(next)
                  },
                }),
                h('input', {
                  type: 'text', className: 'dn-input', value: v.narrative_goal, disabled: busy,
                  placeholder: '本卷叙事目标',
                  'aria-label': `第${idx + 1}卷叙事目标`,
                  onChange: (e) => {
                    const next = [...volumes]
                    next[idx].narrative_goal = e.target.value
                    setVolumes(next)
                  },
                }),
                h('input', {
                  type: 'text', className: 'dn-input', value: v.ending_hook, disabled: busy,
                  placeholder: '卷末钩子',
                  'aria-label': `第${idx + 1}卷卷末钩子`,
                  onChange: (e) => {
                    const next = [...volumes]
                    next[idx].ending_hook = e.target.value
                    setVolumes(next)
                  },
                }),
                h('input', {
                  type: 'text', className: 'dn-input', value: v.climax_promise, disabled: busy,
                  placeholder: '核心兑现承诺 (climax payoff)',
                  'aria-label': `第${idx + 1}卷核心兑现承诺`,
                  onChange: (e) => {
                    const next = [...volumes]
                    next[idx].climax_promise = e.target.value
                    setVolumes(next)
                  },
                }),
                h('input', {
                  type: 'text', className: 'dn-input', value: v.climax_stakes, disabled: busy,
                  placeholder: '赢输赌注 (stakes)',
                  'aria-label': `第${idx + 1}卷赢输赌注`,
                  onChange: (e) => {
                    const next = [...volumes]
                    next[idx].climax_stakes = e.target.value
                    setVolumes(next)
                  },
                }),
                h('input', {
                  type: 'text', className: 'dn-input', value: v.climax_range, disabled: busy,
                  placeholder: '目标章节区间 (如: 15-20)',
                  'aria-label': `第${idx + 1}卷目标章节区间`,
                  onChange: (e) => {
                    const next = [...volumes]
                    next[idx].climax_range = e.target.value
                    setVolumes(next)
                  },
                }),
              ),
            )),
          )
          : null,

        // First Chapter Section
        h('div', { className: 'dn-card', style: { padding: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
          h('div', { style: { fontWeight: 600, fontSize: 14, marginBottom: 'var(--dn-gap-xs)' } }, '📜 首章种子设定 (Seed Chapter)'),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--dn-gap-sm)' } },
            h('label', { className: 'dn-field-block' },
              h('span', { className: 'dn-meta' }, '首章标题'),
              h('input', {
                type: 'text', className: 'dn-input', value: firstChapterTitle, disabled: busy,
                placeholder: '序章',
                'aria-label': '首章标题',
                onChange: (e) => setFirstChapterTitle(e.target.value),
              }),
            ),
            h('label', { className: 'dn-field-block' },
              h('span', { className: 'dn-meta' }, '首章追读意图 (follow_goal)'),
              h('input', {
                type: 'text', className: 'dn-input', value: firstChapterGoal, disabled: busy,
                placeholder: '本章让读者产生什么追读冲动？',
                'aria-label': '首章追读意图',
                onChange: (e) => setFirstChapterGoal(e.target.value),
              }),
            ),
          ),
        ),
      )
      : null,

    // STEP 5: 预览与落盘
    startMode !== 'A' && step === 5
      ? h('div', { className: 'dn-block' },
        h('div', { className: 'dn-section-label' }, 'Step 5 · 综合预检与正典落盘'),
        h('div', { className: 'dn-meta', style: { marginBottom: 'var(--dn-gap-md)' } },
          '确认即将生成的各项正典资产。落盘后将自动通过 pending-open 路由接入画布工作区。',
        ),
        renderPreview(),
        // Phase 6: the same launchpad, carrying the fields the author already
        // filled. The Agent is told to keep them and推演 only the gaps.
        h('div', { className: 'dn-card', style: { marginTop: 'var(--dn-gap-md)', padding: 'var(--dn-gap-md)', background: 'var(--dn-bg-subtle)' } },
          h('div', { style: { fontWeight: 600, fontSize: 14 } }, '🤝 交给 Agent 深化'),
          h('div', { className: 'dn-meta', style: { marginTop: 4, marginBottom: 'var(--dn-gap-sm)' } },
            '把上面这些已填字段交给 Agent，由它补齐空缺、推演题材与体量，并直接把项目建好。已填内容不会被改动。',
          ),
          launchNotice
            ? h('div', { style: { marginBottom: 'var(--dn-gap-xs)' } },
              h(Note, { tone: launchNotice.tone === 'danger' ? 'danger' : 'ok', icon: launchNotice.tone === 'danger' ? 'alert' : 'info' }, launchNotice.text),
            )
            : null,
          localOnly
            ? h('div', { style: { marginBottom: 'var(--dn-gap-xs)' } },
              h(Note, { tone: 'warn', icon: 'alert' }, '仅支持在本机 Orca 中操作'),
            )
            : null,
          h('button', {
            type: 'button',
            className: 'dn-btn dn-btn-primary',
            onClick: launchDeepen,
            disabled: busy || localOnly,
            'aria-label': '在对话中交给 Agent 深化',
          }, busy ? '正在把立项指令发送到对话…' : '🚀 在对话中交给 Agent 深化'),
        ),
      )
      : null,
  )

  // Step navigation. Mode A owns its own single launch button inside the panel
  // above, so this row belongs to modes B/C only — where it is the dialog's
  // footer, which is why it lives outside `wizardBody` (frame 04 keeps
  // 上一步 / 取消 / 下一步 pinned below the scrolling form).
  const stepNav = h('div', { className: 'dn-action-row', style: { marginTop: 0, width: '100%', justifyContent: 'space-between' } },
    h('div', { className: 'dn-row', style: { gap: 'var(--dn-gap-xs)' } },
      step > 1
        ? h('button', {
          type: 'button', className: 'dn-btn', disabled: busy,
          onClick: () => setStep(step - 1),
          'aria-label': '返回上一步',
        }, '← 上一步')
        : null,
      h('button', {
        type: 'button', className: 'dn-btn', disabled: busy,
        onClick: onCancel,
        'aria-label': '取消并返回作品库',
      }, '取消'),
    ),
    h('div', { className: 'dn-row', style: { gap: 'var(--dn-gap-xs)' } },
      step < 5
        ? h('button', {
          type: 'button', className: 'dn-btn dn-btn-primary', disabled: busy,
          onClick: () => setStep(step + 1),
          'aria-label': '进入下一步',
        }, '下一步 →')
        : h('button', {
          type: 'button', className: 'dn-btn dn-btn-primary', disabled: busy,
          onClick: handleSubmit,
          'aria-label': '确认并创建作品',
        }, busy ? '正在生成正典与脚手架…' : '立即创建作品'),
    ),
  )

  // Frame 04 is a dialog over the dimmed gallery; frame 03's mode A is an inline
  // panel in the library, so only the expert modes take the modal chrome. The
  // stepper stays inside the body because `Modal` owns a single body slot.
  return startMode === 'A'
    ? wizardBody
    : h(Modal, {
      title: INCEPTION_WIZARD_TITLE,
      width: 620,
      onClose: onCancel,
      actions: stepNav,
    }, wizardBody)
}
