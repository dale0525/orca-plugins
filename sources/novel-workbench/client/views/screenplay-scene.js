// Novel Workbench workbench V3 — Screenplay Scene View.
//
// Renders screenplay scenes from `02_screenplay/**/*.md`, providing script editing
// alongside an explicit 「来源章节 adapted_from」maintenance panel.

function ScreenplaySceneView({ sessionId, project, filePath, onClose, onStatus, label }) {
  const [snapshot, setSnapshot] = React.useState(null)
  const [draft, setDraft] = React.useState('')
  const [frontmatterData, setFrontmatterData] = React.useState({
    schema: 'novel.screenplay-scene.v2',
    id: '',
    episode_id: '',
    ordinal: 1,
    title: '',
    adapted_from: [],
  })
  const [initialData, setInitialData] = React.useState(null)
  const [initialBody, setInitialBody] = React.useState('')
  const [mode, setMode] = React.useState('edit')
  const [busy, setBusy] = React.useState(false)
  const [status, setStatus] = React.useState('')
  const [recovery, setRecovery] = React.useState(null)

  const chapters = (project && project.chapters) || []

  const loadData = React.useCallback(async () => {
    if (!filePath) return
    setBusy(true)
    setStatus('读取场次中…')
    try {
      const { response, value } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } }, '场次文件读取')
      if (!response.ok) throw new Error(value.error || '场次读取失败')
      if (value.data === null && value.yaml_error) {
        setSnapshot(null)
        setDraft('')
        setStatus('本场次 Frontmatter 无法解析，已保留原文件。')
        return
      }
      if (typeof value.data !== 'object' || value.data === null || typeof value.body !== 'string') {
        setSnapshot(null)
        setDraft('')
        setStatus('当前 Host 未提供结构化场次数据，无法安全编辑。')
        return
      }
      setSnapshot(value)
      const parsed = value.data
      const sceneData = {
        schema: 'novel.screenplay-scene.v2',
        id: parsed.id || pathBasename(filePath).replace(/\.md$/, ''),
        episode_id: parsed.episode_id || '',
        ordinal: Number.isInteger(parsed.ordinal) ? parsed.ordinal : 1,
        title: parsed.title || pathBasename(filePath),
        adapted_from: Array.isArray(parsed.adapted_from) ? parsed.adapted_from : [],
      }
      setFrontmatterData(sceneData)
      setInitialData(sceneData)
      setDraft(value.body)
      setInitialBody(value.body)
      setRecovery(null)
      setStatus('已加载')
    } catch (err) {
      setStatus('读取失败：' + String(err && err.message ? err.message : err))
    } finally {
      setBusy(false)
    }
  }, [sessionId, filePath])

  React.useEffect(() => {
    loadData()
  }, [sessionId, filePath])

  const isDirty = React.useMemo(() => {
    if (!snapshot || !initialData) return false
    return draft !== initialBody || JSON.stringify(frontmatterData) !== JSON.stringify(initialData)
  }, [snapshot, initialData, frontmatterData, draft, initialBody])

  const addAdaptedFrom = () => {
    const defaultChapter = chapters[0] ? chapters[0].id : ''
    const newItem = {
      chapter_id: defaultChapter,
      role: 'primary',
      coverage: 'full',
      note: '',
    }
    setFrontmatterData((prev) => ({
      ...prev,
      adapted_from: [...(prev.adapted_from || []), newItem],
    }))
  }

  const updateAdaptedFrom = (index, key, val) => {
    setFrontmatterData((prev) => {
      const list = [...(prev.adapted_from || [])]
      if (list[index]) {
        list[index] = { ...list[index], [key]: val }
      }
      return { ...prev, adapted_from: list }
    })
  }

  const removeAdaptedFrom = (index) => {
    setFrontmatterData((prev) => {
      const list = [...(prev.adapted_from || [])]
      list.splice(index, 1)
      return { ...prev, adapted_from: list }
    })
  }

  async function save() {
    if (!snapshot || busy || recovery) return
    setBusy(true)
    setStatus('保存中…')
    const projectPath = (project && project.path) || (filePath ? filePath.split('/').slice(0, 2).join('/') : '')

    const cleanFrontmatter = {
      schema: 'novel.screenplay-scene.v2',
      id: frontmatterData.id,
      episode_id: frontmatterData.episode_id,
      ordinal: Number.isInteger(frontmatterData.ordinal) ? frontmatterData.ordinal : (parseInt(frontmatterData.ordinal, 10) || 1),
      title: frontmatterData.title || '',
      adapted_from: (frontmatterData.adapted_from || []).map((item) => {
        const entry = { chapter_id: item.chapter_id || '' }
        if (item.role) entry.role = item.role
        if (item.coverage) entry.coverage = item.coverage
        if (item.note) entry.note = item.note
        return entry
      }),
    }

    const filePayload = {
      path: filePath,
      kind: 'scene',
      frontmatterData: cleanFrontmatter,
      body: draft,
      baseVersion: snapshot.version,
    }

    try {
      // Two-phase save: preview first
      const preview = await postStorySave(sessionId, {
        project_path: projectPath,
        files: [filePayload],
      })

      if (preview.blocking && preview.blocking.length > 0) {
        let remoteContent = ''
        let remoteVersion = ''
        let remoteData = null
        let remoteBody = ''
        try {
          const { value: fileVal } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } })
          remoteContent = fileVal.content || ''
          remoteVersion = fileVal.version || ''
          remoteData = fileVal.data || null
          remoteBody = typeof fileVal.body === 'string' ? fileVal.body : ''
        } catch {}
        setRecovery({
          local: draft,
          localFrontmatter: frontmatterData,
          remoteContent,
          remoteVersion,
          remoteData,
          remoteBody,
          diff: preview.files?.[0]?.diff || [],
          message: preview.blocking[0].message || '文件已在磁盘上被修改',
        })
        setStatus('检测到并发修改，未覆盖磁盘文件。')
        return
      }

      // Apply with confirm token
      const applied = await postStorySave(sessionId, {
        project_path: projectPath,
        files: [filePayload],
        confirm_token: preview.confirm_token,
      })

      const written = applied.written && applied.written[0]
      const newVersion = written ? written.version : snapshot.version
      const newContent = written ? written.content : snapshot.content
      setSnapshot({ path: filePath, content: newContent, version: newVersion, data: cleanFrontmatter })
      setInitialData(cleanFrontmatter)
      setInitialBody(draft)
      setStatus('已保存')
    } catch (err) {
      if (err && (err.status === 412 || err.code === 'version_mismatch')) {
        let remoteContent = ''
        let remoteVersion = ''
        let remoteData = null
        let remoteBody = ''
        if (err.details && err.details.current && err.details.current.data !== undefined) {
          remoteData = err.details.current.data
          remoteVersion = err.details.current.version || ''
          remoteContent = err.details.current.content || ''
          remoteBody = typeof err.details.current.body === 'string' ? err.details.current.body : ''
        } else {
          try {
            const { value: fileVal } = await requestJson(sessionId, fileUrl(filePath), { headers: { accept: 'application/json' } })
            remoteContent = fileVal.content || ''
            remoteVersion = fileVal.version || ''
            remoteData = fileVal.data || null
            remoteBody = typeof fileVal.body === 'string' ? fileVal.body : ''
          } catch {}
        }
        setRecovery({
          local: draft,
          localFrontmatter: frontmatterData,
          remoteContent,
          remoteVersion,
          remoteData,
          remoteBody,
          message: err.message || '文件已在磁盘上被修改',
        })
        setStatus('检测到并发修改，未覆盖磁盘文件。')
        return
      }
      const errDetail = (err.rejected && err.rejected[0]) || err.details
      const firstErr = errDetail && errDetail.errors && errDetail.errors[0]
      const line = firstErr && firstErr.line
      const lineMsg = line ? ('（第 ' + line + ' 行）') : ''
      setStatus('保存失败' + lineMsg + '：' + (err.message || '未知错误'))
    } finally {
      setBusy(false)
    }
  }

  function acceptRemote() {
    if (!recovery) return
    setSnapshot({ path: filePath, content: recovery.remoteContent, version: recovery.remoteVersion, data: recovery.remoteData })
    // The 412 payload carries the parsed remote body, so the client never
    // re-splits the document it was handed.
    const remoteBody = typeof recovery.remoteBody === 'string' ? recovery.remoteBody : ''
    setDraft(remoteBody)
    setInitialBody(remoteBody)
    const remoteParsed = recovery.remoteData || {}
    const sceneData = {
      schema: 'novel.screenplay-scene.v2',
      id: remoteParsed.id || pathBasename(filePath).replace(/\.md$/, ''),
      episode_id: remoteParsed.episode_id || '',
      ordinal: Number.isInteger(remoteParsed.ordinal) ? remoteParsed.ordinal : 1,
      title: remoteParsed.title || pathBasename(filePath),
      adapted_from: Array.isArray(remoteParsed.adapted_from) ? remoteParsed.adapted_from : [],
    }
    setFrontmatterData(sceneData)
    setInitialData(sceneData)
    setRecovery(null)
    setStatus('已采用磁盘版本')
  }

  function keepLocal() {
    if (!recovery) return
    setSnapshot((prev) => ({ ...prev, version: recovery.remoteVersion, content: recovery.remoteContent, data: recovery.remoteData }))
    setRecovery(null)
    setStatus('保留本地草稿；下一次保存将以最新磁盘版本为基线。')
  }

  const resolvedLabel = label || frontmatterData.title || pathBasename(filePath)
  const renderedBody = React.useMemo(() => renderMarkdown(draft, { breakOnLine: true }), [draft])

  const conflictNote = recovery ? h(Note, { tone: 'danger', icon: 'conflict' },
    h('div', null, '磁盘版本与本地草稿冲突。选择后才会继续保存：'),
    h('div', { className: 'dn-action-row' },
      h('button', { type: 'button', className: 'dn-btn dn-btn-primary', disabled: busy, onClick: acceptRemote }, '采用远端版本'),
      h('button', { type: 'button', className: 'dn-btn', disabled: busy, onClick: keepLocal }, '保留本地草稿'),
    ),
  ) : null

  return h(Pane, { flush: true, ariaLabel: '剧本场次编辑器' },
    h('header', { className: 'dn-editor-head' },
      h('span', { className: 'dn-editor-title' }, resolvedLabel),
      h(Badge, { tone: 'ok' }, '剧本场次 V2'),
      isDirty ? h(Badge, { tone: 'warn' }, '未保存') : null,
      h('div', { className: 'dn-spacer' }),
      h('div', { className: 'dn-seg', role: 'group', 'aria-label': '编辑或预览' },
        h('button', {
          type: 'button',
          className: 'dn-seg-btn' + (mode === 'edit' ? ' is-active' : ''),
          onClick: () => setMode('edit'),
        }, '编辑'),
        h('button', {
          type: 'button',
          className: 'dn-seg-btn' + (mode === 'preview' ? ' is-active' : ''),
          onClick: () => setMode('preview'),
        }, '预览'),
      ),
      h('button', {
        type: 'button',
        className: 'dn-btn' + (isDirty && !busy ? ' dn-btn-primary' : ''),
        disabled: busy || !isDirty || Boolean(recovery),
        onClick: save,
      }, '保存场次'),
      h('button', {
        type: 'button',
        className: 'dn-btn',
        disabled: busy,
        onClick: loadData,
      }, '刷新'),
    ),
    conflictNote,
    status && !recovery
      ? (status.includes('失败')
        ? h(Note, { tone: 'danger', icon: 'alert' }, status)
        : status.includes('已保存')
          ? h(Note, { tone: 'ok', icon: 'check' }, status)
          : null)
      : null,

    // 来源章节 adapted_from 维护面板
    (() => {
      const adaptedList = frontmatterData.adapted_from || []
      const danglingIndices = new Set()
      adaptedList.forEach((item, index) => {
        const chId = item.chapter_id
        if (chId && !chapters.some((c) => c && (c.id === chId || c.path === chId))) {
          danglingIndices.add(index)
        }
      })
      const danglingCount = danglingIndices.size

      return h('details', { className: 'dn-chapter-meta', 'data-dn-scene-adaptation': 'true', open: true },
        h('summary', null,
          h(Icon, { name: 'reference' }),
          '来源章节 adapted_from（' + adaptedList.length + ' 项' + (danglingCount > 0 ? ' · ' + danglingCount + ' 处悬空' : '') + '）',
          danglingCount > 0
            ? h(Badge, { tone: 'warn', style: { marginLeft: 'var(--dn-gap-xs)' } }, '悬空源')
            : null,
        ),
        h('div', { className: 'dn-chapter-meta-body' },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px 0' } },
            adaptedList.map((item, index) => {
              const isDangling = danglingIndices.has(index)
              return h('div', {
                key: index,
                className: 'dn-adapted-from-row' + (isDangling ? ' is-dangling' : ''),
                'data-dn-dangling-source': isDangling ? item.chapter_id : undefined,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 8px',
                  border: isDangling ? '1px solid var(--dn-warn)' : '1px solid var(--dn-line-soft)',
                  borderRadius: '4px',
                  background: isDangling ? 'var(--dn-surface-2)' : 'var(--dn-surface-1)',
                },
              },
              isDangling
                ? h('span', { 'data-dn-dangling-badge': 'true' },
                  h(Badge, {
                    tone: 'warn',
                    title: '引用的来源章节已不存在（悬空）',
                  }, '悬空源'),
                )
                : null,
              h(SelectField, {
                label: '来源章节',
                value: item.chapter_id || '',
                onChange: (v) => updateAdaptedFrom(index, 'chapter_id', v),
                options: chapters.length > 0
                  ? [
                      ...(isDangling && item.chapter_id ? [{ value: item.chapter_id, label: item.chapter_id + '（已缺失/悬空）' }] : []),
                      ...chapters.map((c) => ({ value: c.id, label: (c.ordinal ? c.ordinal + '. ' : '') + c.title })),
                    ]
                  : [{ value: item.chapter_id, label: item.chapter_id || '未关联章节' }],
              }),
              h(SelectField, {
                label: '角色作用',
                value: item.role || 'primary',
                onChange: (v) => updateAdaptedFrom(index, 'role', v),
                options: [
                  { value: 'primary', label: '主要源 (primary)' },
                  { value: 'supporting', label: '次要源 (supporting)' },
                ],
              }),
              h(SelectField, {
                label: '覆盖范围',
                value: item.coverage || 'full',
                onChange: (v) => updateAdaptedFrom(index, 'coverage', v),
                options: [
                  { value: 'full', label: '全章改编 (full)' },
                  { value: 'partial', label: '片段摘录 (partial)' },
                  { value: 'inspired', label: '灵感启发 (inspired)' },
                ],
              }),
              h(TextField, {
                label: '改编说明',
                value: item.note || '',
                placeholder: '备注说明…',
                onChange: (v) => updateAdaptedFrom(index, 'note', v),
                grow: true,
              }),
              h('button', {
                type: 'button',
                className: 'dn-btn is-small',
                onClick: () => removeAdaptedFrom(index),
                title: '删除引用',
              }, '删除'),
              )
            }),
            h('div', null,
              h('button', {
                type: 'button',
                className: 'dn-btn is-small',
                onClick: addAdaptedFrom,
              }, '+ 添加来源章节'),
            ),
          ),
        ),
      )
    })(),

    mode === 'preview'
      ? h('div', { className: 'dn-reader-md', 'aria-label': '场次正文预览' }, renderedBody)
      : h('div', { className: 'dn-editor-scroll' },
        h('div', { className: 'dn-prose' },
          h('textarea', {
            className: 'dn-textarea',
            value: draft,
            disabled: busy && !snapshot,
            onChange: (event) => setDraft(event.target.value),
            'aria-label': '场次正文',
            spellCheck: false,
          }),
        ),
      ),
  )
}