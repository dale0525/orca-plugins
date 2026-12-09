// Novel Workbench workbench V2 — voice library and character binding view.

function VoiceCard({ sessionId, voice }) {
  const metaParts = [voice.gender || '未标注']
  if (voice.style) metaParts.push(voice.style)
  if (Array.isArray(voice.tags) && voice.tags.length > 0) {
    metaParts.push(voice.tags.join(' / '))
  }

  return h('article', { className: 'dn-card' },
    h('div', { className: 'dn-card-title' }, voice.name),
    h('div', { className: 'dn-meta' }, metaParts.join(' · ')),
    voice.sample_path && voice.sample_exists
      ? h('audio', {
        controls: true,
        preload: 'none',
        src: mediaUrl(sessionId, voice.sample_path),
        'aria-label': '试听 ' + voice.name,
        style: { width: '100%' },
      })
      : h('div', { className: 'dn-meta' }, '暂无可试听样本'),
  )
}

function VoiceBindingPane({ sessionId, project, voices }) {
  const [binding, setBinding] = React.useState(null)
  const [version, setVersion] = React.useState('')
  const [selections, setSelections] = React.useState({})
  const [status, setStatus] = React.useState('正在读取角色绑定…')
  const [busy, setBusy] = React.useState(false)
  const [requestState] = React.useState({ current: 0 })

  const load = React.useCallback(async () => {
    const requestId = ++requestState.current
    try {
      const value = await fetchVoiceBindings(sessionId, project.path)
      if (requestId !== requestState.current) return
      setBinding(value.binding)
      setVersion(value.version)
      setSelections(Object.fromEntries((value.binding.characters || []).map((character) => [character.name, character.resolved_voice?.voice_id || ''])))
      setStatus('已加载')
    } catch (reason) {
      if (requestId === requestState.current) setStatus('绑定读取失败：' + String(reason && reason.message ? reason.message : reason))
    }
  }, [sessionId, project.path, requestState])

  React.useEffect(() => {
    load()
    return () => { requestState.current += 1 }
  }, [load, requestState])

  async function save(characterName) {
    const voiceId = selections[characterName]
    if (!voiceId || !version) return
    setBusy(true)
    setStatus('保存绑定中…')
    try {
      const value = await saveVoiceBinding(sessionId, project.path, { baseVersion: version, character_name: characterName, voice_id: voiceId })
      setBinding(value.binding)
      setVersion(value.version)
      setStatus('已保存：' + characterName)
    } catch (reason) {
      setStatus('绑定保存失败：' + String(reason && reason.message ? reason.message : reason))
    } finally {
      setBusy(false)
    }
  }

  const rows = Array.isArray(binding?.characters) ? binding.characters : []
  const voiceList = Array.isArray(voices) ? voices : []
  const voiceOptions = [{ value: '', label: '未绑定' }].concat(
    voiceList.map((voice) => ({ value: voice.id, label: voice.name })),
  )

  // Frame 21 marks the panel SYNC_OK only once every row is actually bound; the
  // marker reports the binding document's own state (the Host derives
  // `voice_status` per character, index.js:489), not a separately stored flag.
  const allBound = rows.length > 0 && rows.every((character) => (character.resolved_voice || {}).selection_status === 'assigned')
  const pendingCount = rows.filter((character) => (character.resolved_voice || {}).selection_status !== 'assigned').length

  return h('section', { className: 'dn-block', 'aria-label': '角色音色绑定', style: { marginTop: 'var(--dn-gap-lg)' } },
    h('div', { className: 'dn-row' },
      h('div', null,
        h('div', { className: 'dn-card-title' }, '角色音色绑定'),
        h('div', { className: 'dn-meta' }, project.title + ' · ' + status),
      ),
      h('div', { className: 'dn-spacer' }),
      rows.length > 0
        ? h(Badge, { tone: allBound ? 'ok' : 'warn' }, allBound ? 'SYNC_OK' : '待同步 ' + pendingCount)
        : null,
    ),
    rows.length === 0
      ? h('div', { className: 'dn-meta' }, '暂无角色绑定清单。')
      : rows.map((character) => {
        const resolved = character.resolved_voice || {}
        const selectedVoice = voiceList.find((voice) => voice.id === selections[character.name])
        // Frame 21's row head is a name with a 定位 badge beside it, and its muted
        // status line carries the calibration state. The binding document carries
        // no entity id, sample rate or latency (index.js:490-497 resolves only
        // voice_id / voice_name / sample_path / sample_sha256), so those columns
        // are deliberately absent rather than invented.
        const bound = resolved.selection_status === 'assigned'
        return h('article', { key: character.name, className: 'dn-card', style: { marginTop: 'var(--dn-gap-sm)' } },
          h('div', { className: 'dn-row' },
            h('span', { className: 'dn-card-title', style: { margin: 0 } }, character.name),
            h(Badge, { tone: '' }, character.role || '角色'),
            h('div', { className: 'dn-spacer' }),
            h(Badge, { tone: bound ? 'ok' : 'warn' }, bound ? '已校准' : '未校准'),
          ),
          h(SelectField, {
            label: character.name + ' 音色',
            value: selections[character.name] || '',
            onChange: (value) => setSelections((current) => ({ ...current, [character.name]: value })),
            options: voiceOptions,
          }),
          resolved.sample_path
            ? h('div', { className: 'dn-meta' }, '已绑定：' + (resolved.voice_name || resolved.voice_id || pathBasename(resolved.sample_path)))
            : h('div', { className: 'dn-meta' }, '尚未绑定 Audio 1'),
          resolved.sample_path
            ? h('div', { className: 'dn-meta-mono' }, resolved.sample_path)
            : null,
          selectedVoice && selectedVoice.sample_path && selectedVoice.sample_exists
            ? h('audio', {
              controls: true,
              preload: 'none',
              src: mediaUrl(sessionId, selectedVoice.sample_path),
              'aria-label': '试听 ' + character.name + ' 的 ' + selectedVoice.name + ' 音色',
              style: { width: '100%' },
            })
            : null,
          h('div', { className: 'dn-action-row' },
            h('button', {
              type: 'button',
              className: 'dn-btn',
              disabled: busy || !selections[character.name],
              onClick: () => save(character.name),
            }, '保存绑定'),
          ),
        )
      }),
    // Frame 21 closes the panel with the contract that makes this pane safe to
    // edit: bindings live only in bindings.yaml and are never written back into
    // the entity records under canon/ — the route rejects such a project_path
    // (index.js:421).
    h(Note, { tone: '', icon: 'info' },
      '音色绑定关系仅存储于 03_production/voices/bindings.yaml，绝不反写回到实体档案设定文件，确保生产级资产解耦。',
    ),
  )
}

function VoicesView({ sessionId, voices, selectedProject, onStatus }) {
  const [query, setQuery] = React.useState('')
  const [gender, setGender] = React.useState('')

  const allVoices = Array.isArray(voices) ? voices : []
  const genders = allVoices
    .map((voice) => voice.gender || '未标注')
    .filter((value, index, values) => values.indexOf(value) === index)
    .sort()

  const normalizedQuery = query.trim().toLowerCase()
  const filteredVoices = allVoices.filter((voice) => {
    const haystack = [voice.name, voice.gender, voice.style, ...(Array.isArray(voice.tags) ? voice.tags : [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return (!normalizedQuery || haystack.includes(normalizedQuery)) && (!gender || (voice.gender || '未标注') === gender)
  })

  React.useEffect(() => {
    if (typeof onStatus !== 'function') return
    if (allVoices.length === 0) {
      onStatus({ tone: 'warn', label: '音色库为空' })
    } else if (filteredVoices.length === 0) {
      onStatus({ tone: 'warn', label: '无匹配音色' })
    } else if (filteredVoices.length < allVoices.length) {
      onStatus({ tone: '', label: '显示 ' + filteredVoices.length + ' / ' + allVoices.length })
    } else {
      onStatus({ tone: 'ok', label: allVoices.length + ' 个音色' })
    }
  }, [allVoices.length, filteredVoices.length, query, gender, onStatus])

  const genderOptions = [{ value: '', label: '全部性别' }].concat(
    genders.map((value) => ({ value, label: value })),
  )

  return h(Pane, {
    title: '全局音色库',
    subtitle: '试听、筛选全局资产，并从当前项目上下文完成角色绑定。',
    ariaLabel: '全局音色库工作区',
    // Frame 21 puts the preset count in the library header ("14 组预设") and keeps
    // the filtered ratio down in the filter row; both are shown for that reason.
    actions: h('span', { className: 'dn-meta' }, allVoices.length + ' 组预设'),
  },
    h('div', { className: 'dn-filter', 'data-novel-voice-filter': 'true' },
      h(TextField, {
        grow: true,
        label: '筛选音色',
        placeholder: '按名称、风格或标签筛选',
        value: query,
        onChange: setQuery,
      }),
      h(SelectField, {
        label: '按性别筛选音色',
        value: gender,
        onChange: setGender,
        options: genderOptions,
      }),
      h('span', { className: 'dn-meta', 'aria-live': 'polite' }, '显示 ' + filteredVoices.length + ' / ' + allVoices.length),
    ),
    filteredVoices.length === 0
      ? h('div', { 'data-novel-voice-empty': 'true' },
        h(Empty, {
          'data-novel-voice-empty': 'true',
          icon: 'voices',
          title: allVoices.length === 0 ? '暂无可试听音色。' : '没有符合筛选条件的音色。',
          hint: allVoices.length === 0 ? '当前音色库中暂无已注册的音色样本。' : '请尝试调整搜索关键词或重置性别筛选。',
        }),
      )
      : h('div', { className: 'dn-grid-cards', 'data-novel-voice-results': 'true' },
        filteredVoices.map((voice) => h(VoiceCard, { key: voice.id, sessionId, voice })),
      ),
    selectedProject
      ? h(VoiceBindingPane, {
        key: selectedProject.project_id + ':voice-binding',
        sessionId,
        project: selectedProject,
        voices: allVoices,
      })
      : null,
  )
}
