// Novel Workbench workbench V2 — Screenplay stage view and editor.
// Migrated from ScreenplayPane to shared V2 primitives and tokens.

/**
 * Script editor for screenplay files with load/dirty/save/conflict handling.
 * @param {{sessionId: string, project: object, filePath: string|null, insertRequest: object|null, onStatus?: Function}} props
 * @returns {object} React element.
 */
function ScreenplayEditor({ sessionId, project, filePath, insertRequest, onStatus }) {
  const [snapshot, setSnapshot] = React.useState(null)
  const [draft, setDraft] = React.useState('')
  const [recovery, setRecovery] = React.useState(null)
  const [status, setStatus] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [lastInsertToken, setLastInsertToken] = React.useState('')
  const [requestState] = React.useState({ current: 0 })
  const lastReportedStatusRef = React.useRef('')
  const dirty = Boolean(snapshot && draft !== snapshot.content)

  const loadSnapshot = React.useCallback(async (preserveDirty) => {
    if (!filePath) return
    const requestId = ++requestState.current
    setBusy(true)
    setStatus('正在读取剧本…')
    try {
      const { response, value } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } }, '文件读取')
      if (requestId !== requestState.current) return
      if (!response.ok) throw new Error(value.error || 'file request failed')
      if (preserveDirty && snapshot && draft !== snapshot.content && value.version !== snapshot.version) {
        setRecovery({ local: draft, remote: value.content, remoteVersion: value.version })
        setStatus('磁盘内容已更新，先处理冲突再覆盖。')
      } else {
        setSnapshot(value)
        setDraft(value.content)
        setRecovery(null)
        setStatus('已加载')
      }
    } catch (reason) {
      if (requestId === requestState.current) {
        setStatus('读取失败：' + String(reason && reason.message ? reason.message : reason))
      }
    } finally {
      if (requestId === requestState.current) setBusy(false)
    }
  }, [sessionId, filePath, requestState, snapshot, draft])

  React.useEffect(() => {
    requestState.current += 1
    lastReportedStatusRef.current = ''
    setSnapshot(null)
    setDraft('')
    setRecovery(null)
    setLastInsertToken('')
    if (filePath) {
      setStatus('正在读取剧本…')
      loadSnapshot(false)
    }
    return () => { requestState.current += 1 }
  }, [filePath])

  React.useEffect(() => {
    if (!insertRequest || !insertRequest.token || insertRequest.token === lastInsertToken || !snapshot) return
    setDraft((current) => (current.trim() ? current + '\n\n' + insertRequest.text : insertRequest.text))
    setLastInsertToken(insertRequest.token)
    setStatus('已插入改编素材；未保存')
  }, [insertRequest, lastInsertToken, snapshot])

  async function save() {
    if (!snapshot || busy || recovery) return
    setBusy(true)
    setStatus('保存中…')
    try {
      const { response, value } = await requestJson(sessionId, fileUrl(snapshot.path), {
        method: 'PUT',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ content: draft, baseVersion: snapshot.version }),
      }, '文件保存')
      if (response.status === 412) {
        setRecovery({ local: draft, remote: value.current.content, remoteVersion: value.current.version })
        setStatus('检测到并发修改，未覆盖磁盘文件。')
        return
      }
      if (!response.ok) throw new Error(value.error || 'save failed')
      setSnapshot({ path: value.path, content: value.content, version: value.version })
      setDraft(value.content)
      setStatus('已保存')
    } catch (reason) {
      setStatus('保存失败：' + String(reason && reason.message ? reason.message : reason))
    } finally {
      setBusy(false)
    }
  }

  function acceptRemote() {
    if (!recovery) return
    setSnapshot({ path: filePath, content: recovery.remote, version: recovery.remoteVersion })
    setDraft(recovery.remote)
    setRecovery(null)
    setStatus('已采用磁盘版本')
  }

  function keepLocal() {
    if (!recovery) return
    setSnapshot({ path: filePath, content: recovery.remote, version: recovery.remoteVersion })
    setDraft(recovery.local)
    setRecovery(null)
    setStatus('保留本地草稿；下一次保存将以最新磁盘版本为基线。')
  }

  const saveState = React.useMemo(() => {
    if (!filePath) return { tone: '', label: '' }
    if (recovery) return { tone: 'danger', label: '冲突' }
    if (status.startsWith('保存失败')) return { tone: 'danger', label: '保存失败' }
    if (status.startsWith('读取失败')) return { tone: 'danger', label: '读取失败' }
    if (busy && status.startsWith('保存中')) return { tone: 'warn', label: '保存中' }
    if (busy && !snapshot) return { tone: '', label: '正在读取' }
    if (dirty) return { tone: 'warn', label: '未保存' }
    if (status === '已保存') return { tone: 'ok', label: '已保存' }
    if (snapshot) return { tone: 'ok', label: '已加载' }
    return { tone: '', label: status || '' }
  }, [filePath, recovery, status, busy, snapshot, dirty])

  React.useEffect(() => {
    if (typeof onStatus !== 'function' || !saveState.label) return
    const key = saveState.tone + ':' + saveState.label
    if (lastReportedStatusRef.current !== key) {
      lastReportedStatusRef.current = key
      onStatus({ tone: saveState.tone, label: saveState.label })
    }
  }, [onStatus, saveState.tone, saveState.label])

  if (!filePath) {
    return h(Empty, {
      icon: 'screenplay',
      title: '尚未选择剧本文件',
      hint: '确认 02_screenplay/episodes 下已有剧集文件。',
    })
  }

  return h('div', { className: 'dn-editor' },
    h('div', { className: 'dn-editor-head' },
      h('span', { className: 'dn-editor-title' }, pathBasename(filePath)),
      h('div', { className: 'dn-spacer' }),
      saveState.label ? h(Badge, { tone: saveState.tone }, saveState.label) : null,
      h('button', {
        type: 'button',
        className: 'dn-btn dn-btn-primary',
        disabled: busy || !dirty || Boolean(recovery),
        onClick: save,
        'aria-label': '保存',
      }, '保存'),
      h('button', {
        type: 'button',
        className: 'dn-btn',
        disabled: busy,
        onClick: () => loadSnapshot(true),
        'aria-label': '刷新',
      }, '刷新'),
    ),
    recovery
      ? h(Note, { tone: 'danger', icon: 'conflict' },
          h('div', null, '磁盘版本与本地草稿不同。选择后才会继续保存：'),
          h('div', { className: 'dn-row', style: { marginTop: 8 } },
            h('button', { type: 'button', className: 'dn-btn', onClick: acceptRemote }, '采用磁盘版本'),
            h('button', { type: 'button', className: 'dn-btn', onClick: keepLocal }, '保留本地草稿'),
          ),
        )
      : null,
    h('div', { className: 'dn-editor-scroll' },
      h('div', { className: 'dn-prose' },
        h('textarea', {
          className: 'dn-textarea',
          value: draft,
          disabled: busy && !snapshot,
          onChange: (event) => setDraft(event.target.value),
          'aria-label': '剧本 Markdown 正文',
          placeholder: '在此输入或编辑剧本内容…',
          spellCheck: false,
        }),
      ),
    ),
  )
}

/**
 * Group scene records by episode for the Column 1 navigation tree (frame 20).
 *
 * Slices scenes into episode buckets, preserving canonical ordinal order within
 * each episode, and extracting episode numbers for the `X-Y` ordinal chips.
 *
 * @param {Array<object>} scenes - scene records from story-index.
 * @param {object} [project] - current project object.
 * @returns {Array<object>} grouped episodes with sorted scenes.
 */
function buildEpisodeGroups(scenes, project) {
  const map = new Map()

  if (project && Array.isArray(project.episodes)) {
    for (const ep of project.episodes) {
      if (ep && ep.id) {
        map.set(ep.id, {
          id: ep.id,
          title: ep.title || '',
          scenes: [],
        })
      }
    }
  }

  for (const scene of (scenes || [])) {
    const epId = scene.episode_id || 'ep01'
    if (!map.has(epId)) {
      map.set(epId, {
        id: epId,
        title: scene.episode_title || '',
        scenes: [],
      })
    }
    map.get(epId).scenes.push(scene)
  }

  const episodeCount = (project && project.episode_count) || 0
  if (map.size === 0 && episodeCount > 0) {
    for (let i = 1; i <= episodeCount; i++) {
      const epId = 'ep' + String(i).padStart(2, '0')
      map.set(epId, {
        id: epId,
        title: '',
        scenes: [],
      })
    }
  }

  const groups = Array.from(map.values())
  for (const group of groups) {
    group.scenes.sort((a, b) => {
      const ordA = Number.isInteger(a.ordinal) ? a.ordinal : Number.MAX_SAFE_INTEGER
      const ordB = Number.isInteger(b.ordinal) ? b.ordinal : Number.MAX_SAFE_INTEGER
      if (ordA !== ordB) return ordA - ordB
      return String(a.id || '').localeCompare(String(b.id || ''))
    })
  }

  groups.sort((a, b) => {
    const matchA = String(a.id).match(/\d+/)
    const matchB = String(b.id).match(/\d+/)
    if (matchA && matchB) {
      const numA = parseInt(matchA[0], 10)
      const numB = parseInt(matchB[0], 10)
      if (numA !== numB) return numA - numB
    }
    return String(a.id).localeCompare(String(b.id))
  })

  return groups
}

/**
 * Screenplay stage pane with three-column workbench layout (frame 20).
 *
 * COLUMN 1 (~24%): 分集与场景 navigation tree with collapsible episode groups
 * COLUMN 2 (~46%): Scene body editor (via ScreenplaySceneView) or ScreenplayEditor
 * COLUMN 3 (~30%): 来源章节 adapted_from maintenance panel (via ScreenplaySceneView)
 *
 * @param {{sessionId: string, project: object, filePath?: string|null, onStatus?: Function}} props
 * @returns {object} React element.
 */
function ScreenplayView({ sessionId, project, filePath, onStatus }) {
  const [referenceOpen, setReferenceOpen] = React.useState(false)
  const [reference, setReference] = React.useState('')
  const [referenceStatus, setReferenceStatus] = React.useState('')
  const [referenceQuery, setReferenceQuery] = React.useState('')
  const [insertRequest, setInsertRequest] = React.useState(null)

  // Story Index fetch for real scene data (GET /api/novel/story-index)
  const [storyIndex, setStoryIndex] = React.useState(null)
  React.useEffect(() => {
    if (!project || !project.path) return
    let cancelled = false
    fetchStoryIndex(sessionId, project.path)
      .then((index) => {
        if (!cancelled) setStoryIndex(index)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [sessionId, project && project.path])

  const scenes = (project && Array.isArray(project.scenes))
    ? project.scenes
    : (storyIndex && Array.isArray(storyIndex.scenes))
      ? storyIndex.scenes
      : []

  const episodeGroups = React.useMemo(() => {
    return buildEpisodeGroups(scenes, project)
  }, [scenes, project])

  const [collapsedEpisodes, setCollapsedEpisodes] = React.useState({})
  const toggleEpisode = (epId) => {
    setCollapsedEpisodes((prev) => ({ ...prev, [epId]: !prev[epId] }))
  }

  // Selected scene path for Column 2 routing
  const [selectedScenePath, setSelectedScenePath] = React.useState(() => {
    if (filePath && /\/scenes\/[^/]+\.md$/.test(filePath)) return filePath
    return null
  })

  React.useEffect(() => {
    if (filePath && /\/scenes\/[^/]+\.md$/.test(filePath)) {
      setSelectedScenePath(filePath)
    }
  }, [filePath])

  React.useEffect(() => {
    if (selectedScenePath) return
    if (scenes.length > 0) {
      const first = scenes[0]
      const full = first.path && project && project.path && first.path.startsWith(project.path)
        ? first.path
        : (project && project.path ? project.path + '/' + first.path : first.path)
      setSelectedScenePath(full)
    }
  }, [scenes, project && project.path, selectedScenePath])

  const handleAddEpisode = () => {
    if (typeof onStatus === 'function') {
      onStatus({ tone: 'ok', label: '分集管理已就绪' })
    }
  }

  const chapters = project ? projectChapters(project) : []
  const [selectedChapterPath, setSelectedChapterPath] = React.useState(
    project && project.first_chapter_path ? project.first_chapter_path : (chapters[0] ? chapters[0].path : '')
  )

  React.useEffect(() => {
    const initialChapter = project && project.first_chapter_path
      ? project.first_chapter_path
      : (chapters[0] ? chapters[0].path : '')
    setSelectedChapterPath(initialChapter)
  }, [project])

  React.useEffect(() => {
    if (!selectedChapterPath) return
    let cancelled = false
    setReferenceStatus('正在读取原著参考…')
    requestJson(sessionId, fileUrl(selectedChapterPath), { headers: { accept: 'application/json' } }, '原著参考读取')
      .then(({ response, value }) => {
        if (!response.ok) throw new Error(value.error || 'reference request failed')
        if (!cancelled) {
          setReference(String(value.content || '').slice(0, 2600))
          setReferenceStatus('已加载首章片段')
        }
      })
      .catch((reason) => {
        if (!cancelled) setReferenceStatus('参考读取失败：' + String(reason && reason.message ? reason.message : reason))
      })
    return () => { cancelled = true }
  }, [sessionId, selectedChapterPath])

  function requestInsert(text) {
    setInsertRequest({ token: String(Date.now()) + ':' + text.length, text })
  }

  const activeFilePath = filePath || (project && project.path ? (project.screenplay_path || project.path + '/02_screenplay/改编总规划.md') : null)

  const episodeCount = (project && project.episode_count) || episodeGroups.length || 0
  const subtitle = project
    ? (project.title ? project.title + ' · ' : '') + '已有分集：' + episodeCount + ' · 非 1:1 章节重构'
    : '非 1:1 章节重构'
  const column1Subtitle = subtitle

  if (!project || (!activeFilePath && scenes.length === 0)) {
    return h(Pane, {
      title: '剧本改编',
      subtitle,
      flush: true,
      ariaLabel: '剧本改编工作区',
    },
      h(Empty, {
        icon: 'screenplay',
        title: '尚未选择剧本文件',
        hint: '确认 02_screenplay/episodes 下已有剧集文件。',
      })
    )
  }

  const normalizedReferenceQuery = referenceQuery.trim().toLowerCase()
  const referenceLines = reference.split(/\r?\n/)
  const matchedReferenceLines = normalizedReferenceQuery
    ? referenceLines.filter((line) => line.toLowerCase().includes(normalizedReferenceQuery))
    : referenceLines
  const visibleReference = normalizedReferenceQuery ? matchedReferenceLines.join('\n') : reference
  const quoteText = visibleReference.replace(/^---[\s\S]*?---/, '').trim().slice(0, 900)

  const chapterOptions = chapters.length > 0
    ? chapters.map((chapter) => ({
        value: chapter.path,
        label: '第 ' + chapter.ordinal + ' 章 · ' + chapter.title,
      }))
    : [{ value: '', label: '暂无章节' }]

  const headerActions = !referenceOpen
    ? h('button', {
        type: 'button',
        className: 'dn-btn',
        onClick: () => setReferenceOpen(true),
        'aria-label': '打开原著参考',
        title: '打开原著参考',
      },
      h(Icon, { name: 'reference' }),
      '打开原著参考',
    )
    : null

  const referenceDrawer = h('aside', {
    id: 'novel-screenplay-reference',
    className: 'dn-ref',
    'aria-label': '原著小说参考抽屉',
  },
    h('div', {
      className: 'dn-row',
      style: { padding: '8px 12px', borderBottom: '1px solid var(--dn-line-soft)', flex: 'none' },
    },
      h('span', { style: { fontWeight: 600, flex: 'none' } }, '原著参考'),
      h(SelectField, {
        label: '选择参考章节',
        value: selectedChapterPath,
        onChange: setSelectedChapterPath,
        options: chapterOptions,
        grow: true,
      }),
      h('button', {
        type: 'button',
        className: 'dn-icon-btn',
        onClick: () => setReferenceOpen(false),
        'aria-label': '收起原著参考抽屉',
        title: '收起原著参考抽屉',
      }, h(Icon, { name: 'collapse' })),
    ),
    h('div', {
      className: 'dn-ref-body',
      style: { display: 'flex', flexDirection: 'column', gap: 8 },
    },
      h(TextField, {
        label: '检索原著参考',
        value: referenceQuery,
        onChange: setReferenceQuery,
        placeholder: '检索当前参考片段',
        grow: true,
      }),
      h('div', { className: 'dn-meta', 'aria-live': 'polite' },
        normalizedReferenceQuery
          ? '匹配 ' + matchedReferenceLines.length + ' 行'
          : '当前参考片段共 ' + referenceLines.length + ' 行'
      ),
      normalizedReferenceQuery && matchedReferenceLines.length > 0
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            matchedReferenceLines.filter((l) => l.trim()).slice(0, 15).map((line, index) => h('button', {
              key: index,
              type: 'button',
              className: 'dn-ref-hit',
              onClick: () => requestInsert('> ' + line.trim()),
              'aria-label': '引用此行：' + line.trim().slice(0, 30),
              title: '点击插入此行',
            }, line.trim()))
          )
        : null,
      h('button', {
        type: 'button',
        className: 'dn-btn',
        disabled: !quoteText,
        onClick: () => requestInsert('\u0023\u0023 原著引用片段\n\n> ' + quoteText.replaceAll('\n', '\n> ')),
        'aria-label': '一键引用首章片段',
        title: '一键引用首章片段',
      }, '一键引用首章片段'),
      h('pre', { className: 'dn-pre is-scroll' }, visibleReference || (referenceQuery ? '没有匹配的原著段落。' : '暂无原著正文。')),
    ),
  )

  return h(Pane, {
    title: '剧本改编',
    subtitle,
    actions: headerActions,
    flush: true,
    ariaLabel: '剧本改编工作区',
  },
    h('div', {
      className: 'dn-screenplay-workbench',
      'data-dn-screenplay-workbench': 'true',
      style: {
        display: 'flex',
        flexDirection: 'row',
        flex: '1 1 auto',
        minWidth: 0,
        minHeight: 0,
        height: '100%',
        overflow: 'hidden',
      },
    },
      // COLUMN 1: 分集与场景 (~24%)
      h('section', {
        className: 'dn-screenplay-nav',
        'data-dn-screenplay-column': '1',
        'aria-label': '分集与场景',
        style: {
          width: '24%',
          minWidth: 220,
          maxWidth: 360,
          flexShrink: 0,
          borderRight: '1px solid var(--dn-line-soft)',
          background: 'var(--dn-surface-1)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          overflow: 'hidden',
        },
      },
        h('div', {
          style: {
            flex: '1 1 auto',
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          },
        },
          // Header
          h('div', {
            className: 'dn-screenplay-nav-head',
            'data-dn-screenplay-nav-head': 'true',
            style: {
              padding: '12px',
              borderBottom: '1px solid var(--dn-line-soft)',
              flexShrink: 0,
            },
          },
            h('div', {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              },
            },
              h('h2', {
                style: {
                  margin: 0,
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--dn-ink)',
                },
              }, '分集与场景'),
              h('button', {
                type: 'button',
                className: 'dn-icon-btn',
                title: '添加分集',
                'aria-label': '添加分集',
                onClick: handleAddEpisode,
                style: {
                  width: 20,
                  height: 20,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 'var(--dn-radius-sm, 4px)',
                  color: 'var(--dn-ink-2)',
                },
              }, h(Icon, { name: 'plus', size: 14 })),
            ),
            h('p', {
              className: 'dn-meta',
              style: {
                margin: '4px 0 0 0',
                fontSize: 10,
                color: 'var(--dn-ink-3)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
            }, column1Subtitle),
          ),
          // Scrollable Collapsible Groups
          h('div', {
            className: 'dn-screenplay-nav-body',
            'data-dn-screenplay-nav-body': 'true',
            style: {
              flex: '1 1 auto',
              overflowY: 'auto',
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            },
          },
            episodeGroups.length === 0
              ? h('div', {
                  className: 'dn-empty',
                  style: { padding: '24px 8px' },
                },
                  h('div', { className: 'dn-meta' }, '暂无分集与场景'),
                )
              : episodeGroups.map((group, groupIndex) => {
                  const isCollapsed = Boolean(collapsedEpisodes[group.id])
                  const numMatch = String(group.id).match(/\d+/)
                  const epOrdinal = numMatch ? parseInt(numMatch[0], 10) : (groupIndex + 1)
                  const groupTitleText = '第 ' + epOrdinal + ' 集' + (group.title ? ' ' + group.title : '')

                  const hasActiveScene = group.scenes.some((sc) => {
                    const scFullPath = sc.path && project && project.path && sc.path.startsWith(project.path)
                      ? sc.path
                      : (project && project.path ? project.path + '/' + sc.path : sc.path)
                    return Boolean(selectedScenePath && (
                      selectedScenePath === scFullPath ||
                      selectedScenePath.endsWith('/' + sc.path) ||
                      (sc.id && selectedScenePath.includes(sc.id))
                    ))
                  })

                  return h('div', {
                    key: group.id,
                    className: 'dn-screenplay-group' + (hasActiveScene ? ' is-active-group' : ''),
                    'data-dn-episode-group': group.id,
                    style: {
                      borderRadius: 'var(--dn-radius-md, 8px)',
                      border: hasActiveScene ? '1px solid var(--dn-accent)' : '1px solid var(--dn-line-soft)',
                      background: 'var(--dn-surface-2)',
                      overflow: 'hidden',
                    },
                  },
                    // Group Header
                    h('div', {
                      className: 'dn-screenplay-group-head',
                      role: 'button',
                      tabIndex: 0,
                      'aria-expanded': !isCollapsed,
                      'aria-label': (isCollapsed ? '展开 ' : '折叠 ') + groupTitleText,
                      onClick: () => toggleEpisode(group.id),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          toggleEpisode(group.id)
                        }
                      },
                      style: {
                        padding: '6px 10px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: 12,
                        fontWeight: 500,
                        color: hasActiveScene ? 'var(--dn-accent)' : 'var(--dn-ink)',
                        cursor: 'pointer',
                        userSelect: 'none',
                      },
                    },
                      h('div', {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          minWidth: 0,
                        },
                      },
                        h(Icon, { name: isCollapsed ? 'chevronRight' : 'chevronDown', size: 14 }),
                        h('span', {
                          style: {
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          },
                        }, groupTitleText),
                      ),
                      h('span', {
                        style: {
                          fontFamily: 'var(--dn-mono)',
                          fontSize: 10,
                          color: hasActiveScene ? 'var(--dn-accent)' : 'var(--dn-ink-3)',
                          flex: 'none',
                          marginLeft: 6,
                        },
                      }, group.scenes.length + ' 场'),
                    ),
                    // Group Scenes List
                    !isCollapsed
                      ? h('div', {
                          className: 'dn-screenplay-scenes',
                          style: {
                            padding: 4,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            borderTop: '1px solid var(--dn-line-soft)',
                          },
                        },
                          group.scenes.length === 0
                            ? h('div', {
                                style: {
                                  padding: '4px 8px',
                                  fontSize: 11,
                                  color: 'var(--dn-ink-3)',
                                },
                              }, '暂无场次')
                            : group.scenes.map((scene, sceneIndex) => {
                                const scFullPath = scene.path && project && project.path && scene.path.startsWith(project.path)
                                  ? scene.path
                                  : (project && project.path ? project.path + '/' + scene.path : scene.path)
                                const isSelected = Boolean(selectedScenePath && (
                                  selectedScenePath === scFullPath ||
                                  selectedScenePath.endsWith('/' + scene.path) ||
                                  (scene.id && selectedScenePath.includes(scene.id))
                                ))
                                const scOrdinal = Number.isInteger(scene.ordinal) ? scene.ordinal : (sceneIndex + 1)
                                const sceneChip = epOrdinal + '-' + scOrdinal

                                return h('div', {
                                  key: scene.id || sceneIndex,
                                  className: 'dn-screenplay-scene-row' + (isSelected ? ' is-active' : ''),
                                  'data-dn-scene-row': scene.id || sceneChip,
                                  'data-dn-scene-chip': sceneChip,
                                  role: 'button',
                                  tabIndex: 0,
                                  'aria-label': sceneChip + ' ' + (scene.title || scene.id),
                                  onClick: () => setSelectedScenePath(scFullPath),
                                  onKeyDown: (e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault()
                                      setSelectedScenePath(scFullPath)
                                    }
                                  },
                                  style: {
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    padding: isSelected ? '6px 8px' : '4px 8px',
                                    borderRadius: 'var(--dn-radius-sm, 4px)',
                                    cursor: 'pointer',
                                    fontSize: 12,
                                    background: isSelected ? 'var(--dn-surface-1)' : 'transparent',
                                    borderLeft: isSelected ? '2px solid var(--dn-accent)' : '2px solid transparent',
                                    borderTop: isSelected ? '1px solid var(--dn-line-soft)' : '1px solid transparent',
                                    borderRight: isSelected ? '1px solid var(--dn-line-soft)' : '1px solid transparent',
                                    borderBottom: isSelected ? '1px solid var(--dn-line-soft)' : '1px solid transparent',
                                    color: isSelected ? 'var(--dn-ink)' : 'var(--dn-ink-2)',
                                    fontWeight: isSelected ? 500 : 400,
                                  },
                                },
                                  h('div', {
                                    style: {
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 8,
                                      minWidth: 0,
                                    },
                                  },
                                    h('span', {
                                      className: 'dn-screenplay-chip' + (isSelected ? ' is-active' : ''),
                                      style: {
                                        fontFamily: 'var(--dn-mono)',
                                        fontSize: 10,
                                        fontWeight: isSelected ? 600 : 400,
                                        padding: '1px 4px',
                                        borderRadius: 'var(--dn-radius-sm, 3px)',
                                        background: isSelected ? 'var(--dn-accent)' : 'var(--dn-surface-2)',
                                        color: isSelected ? 'var(--dn-accent-ink)' : 'var(--dn-ink-2)',
                                        border: isSelected ? 'none' : '1px solid var(--dn-line-soft)',
                                        flex: 'none',
                                      },
                                    }, sceneChip),
                                    h('span', {
                                      style: {
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                        color: isSelected ? 'var(--dn-accent)' : 'inherit',
                                      },
                                    }, scene.title || scene.id),
                                  ),
                                  isSelected
                                    ? h('span', {
                                        className: 'dn-screenplay-status',
                                        style: {
                                          fontFamily: 'var(--dn-mono)',
                                          fontSize: 10,
                                          color: 'var(--dn-accent)',
                                          flex: 'none',
                                          marginLeft: 6,
                                        },
                                      }, '进行中')
                                    : (scene.time_place
                                        ? h('span', {
                                            style: {
                                              fontSize: 10,
                                              color: 'var(--dn-ink-3)',
                                              flex: 'none',
                                              marginLeft: 6,
                                            },
                                          }, scene.time_place)
                                        : null),
                                )
                              }),
                        )
                      : null,
                  )
                }),
          ),
        ),
        // Footer
        h('div', {
          className: 'dn-screenplay-nav-foot',
          style: {
            height: 24,
            minHeight: 24,
            padding: '0 12px',
            borderTop: '1px solid var(--dn-line-soft)',
            display: 'flex',
            alignItems: 'center',
            flexShrink: 0,
            background: 'var(--dn-surface-1)',
          },
        },
          h('span', {
            style: {
              fontSize: 10,
              color: 'var(--dn-ink-3)',
            },
          }, '分集管理已就绪'),
        ),
      ),

      // COLUMN 2 & COLUMN 3: 场次正文 与 来源章节
      h('div', {
        className: 'dn-split-main',
        'data-dn-screenplay-column': '2',
        style: {
          flex: '1 1 auto',
          minWidth: 0,
          height: '100%',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        },
      },
        h('div', {
          className: 'dn-split',
          style: {
            gridTemplateColumns: referenceOpen ? 'minmax(0, 1fr) minmax(260px, 34%)' : 'minmax(0, 1fr)',
            height: '100%',
          },
        },
          h('div', { className: 'dn-split-main' },
            selectedScenePath && typeof ScreenplaySceneView !== 'undefined'
              ? h(ScreenplaySceneView, {
                  key: ((project && project.project_id) || 'proj') + ':scene:' + selectedScenePath,
                  sessionId,
                  project,
                  filePath: selectedScenePath,
                  onStatus,
                })
              : activeFilePath
                ? h(ScreenplayEditor, {
                    sessionId,
                    project,
                    filePath: activeFilePath,
                    insertRequest,
                    onStatus,
                  })
                : h(Empty, {
                    icon: 'screenplay',
                    title: '尚未选择剧本文件',
                    hint: '确认 02_screenplay/episodes 下已有剧集文件。',
                  })
          ),
          referenceOpen ? referenceDrawer : null,
        )
      ),
    )
  )
}
