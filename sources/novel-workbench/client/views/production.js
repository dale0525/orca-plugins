// Novel Workbench workbench V2 — Production stage view: shot cards, prepare form, Mode A/B, inspector.

function ContactPreview({ job, src, aspectRatio }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [src])
  const shotLabel = (job && job.shot_id) || "镜头"
  if (failed || !src) {
    return h("div", {
      className: "dn-contact-error",
      style: { aspectRatio },
      role: "status",
    }, failed ? "视频预览失败：检查 output_path、文件编码或 HTTP Range 响应。" : "暂无成片文件")
  }
  return h("video", {
    className: "dn-contact-video",
    style: { aspectRatio },
    controls: true,
    preload: "metadata",
    src,
    onError: () => setFailed(true),
    "aria-label": "预览 " + shotLabel,
  })
}

/**
 * Frame 21 paints the four ledger states with distinct tones: 已完成 is a success
 * badge, 生成中 a live warning, 失败 a failure, and 已登记 a plain neutral pill —
 * registration is a normal state, not something to warn about.
 *
 * @param {string} status - ledger status.
 * @returns {'ok'|'warn'|'danger'|''} the badge tone.
 */
function shotStatusTone(status) {
  if (status === "completed") return "ok"
  if (status === "failed") return "danger"
  if (status === "running") return "warn"
  return ""
}

/**
 * Frame 21's four card footers, one per ledger state: 失败 offers 重试任务, 生成中
 * shows a disabled 正在渲染… (nothing to press while the remote job runs), and the
 * two registered states offer 准备生成.
 *
 * Retry is not a separate route: the Host rejects a second upsert of a finished
 * job (production-ledger.mjs:313), so the only way forward is the same prepare
 * call, which mints the next revision (production.js:277). The label differs
 * because the user's situation does — the frame is explicit about that.
 *
 * @param {string} status - ledger status.
 * @param {boolean} busy - a prepare is already in flight.
 * @param {boolean} [localOnly] - a LAN view cannot register a shot at all.
 * @returns {{label: string, disabled: boolean, primary: boolean}} the footer control.
 */
function shotActionFor(status, busy, localOnly = false) {
  if (busy) return { label: "登记中…", disabled: true, primary: false }
  const base = status === "failed"
    ? { label: "重试任务", disabled: false, primary: true }
    : (status === "running"
      ? { label: "正在渲染…", disabled: true, primary: false }
      : { label: "准备生成", disabled: false, primary: false })
  // Registering a shot runs the ref2va POST, which the server refuses on a LAN
  // origin; the footer goes dead just like the draft form instead of 403ing.
  return localOnly ? { ...base, disabled: true } : base
}

function ShotCard({ job, selected, onSelect, onPrepare, busy, localOnly = false }) {
  const status = job ? (job.status || job.production_status || "prepared") : "prepared"
  const badgeTone = shotStatusTone(status)
  const statusLabel = SHOT_STATUS_LABELS[status] || shotStatusLabel(job) || status

  const promptText = (job && (job.prompt || (job.ref2va && job.ref2va.prompt))) || "（待补充 Prompt）"
  const characterName = (job && (job.audio_character || (job.ref2va && job.ref2va.subject_ids && job.ref2va.subject_ids[0]))) || "未指定角色"

  const picturePath = (job && (job.picture_path || (job.ref2va && job.ref2va.picture && job.ref2va.picture.path))) || "待绑定/角色设定图.png"
  const pictureAttached = Boolean(picturePath && !picturePath.startsWith("待绑定/"))
  const pictureState = pictureAttached ? ("已绑定 · " + picturePath) : ("待绑定 · " + picturePath)

  const audioPath = (job && (job.audio_path || (job.ref2va && job.ref2va.audio && job.ref2va.audio.path))) || "待绑定/全局音色.wav"
  const audioAttached = Boolean(audioPath && !audioPath.startsWith("待绑定/"))
  const audioState = audioAttached ? ("已绑定 · " + audioPath) : ("待绑定 · " + audioPath)

  // `Video 1` is a real reference slot on the H3 route, not a mockup invention:
  // the production contract accepts up to 3 ordered reference videos alongside 9
  // images and 3 audios (`.agents/skills/modal-minimax-h3-video/SKILL.md`). The
  // board rendered only two slots, so a shot carrying a video reference had
  // nowhere to show it.
  const videoPath = (job && (job.video_path || (job.ref2va && job.ref2va.video && job.ref2va.video.path))) || ""
  const videoAttached = Boolean(videoPath && !videoPath.startsWith("待绑定/"))
  const videoState = videoAttached ? ("已绑定 · " + videoPath) : "未绑定 · 上传视频"

  const action = shotActionFor(status, busy, localOnly)

  return h("article", {
    className: "dn-shot" + (selected ? " is-selected" : ""),
    onClick: () => {
      if (typeof onSelect === "function") onSelect(job)
    },
    style: { cursor: onSelect ? "pointer" : "default" },
  },
    h("div", { className: "dn-shot-head" },
      h("span", { className: "dn-shot-id" }, (job && job.shot_id) || "未命名镜头"),
      h(Badge, { tone: badgeTone }, statusLabel),
      h("div", { className: "dn-spacer" }),
    ),
    h("div", { className: "dn-meta dn-row", style: { alignItems: "flex-start" } },
      h("span", { style: { flex: "none", marginTop: 2 } }, h(Icon, { name: "slate", size: 14 })),
      h("div", { style: { minWidth: 0 } },
        h("strong", null, "Prompt："),
        promptText,
      ),
    ),
    h("div", { className: "dn-meta dn-row" },
      h("span", { style: { flex: "none" } }, h(Icon, { name: "reference", size: 14 })),
      h("div", { style: { minWidth: 0 } },
        h("strong", null, "角色绑定："),
        characterName,
      ),
    ),
    h("div", { className: "dn-meta dn-row" },
      h("span", { style: { flex: "none" } }, h(Icon, { name: "reference", size: 14 })),
      h("div", { style: { minWidth: 0 } },
        h("strong", null, "Picture 1："),
        pictureState,
      ),
    ),
    h("div", { className: "dn-meta dn-row" },
      h("span", { style: { flex: "none" } }, h(Icon, { name: "reference", size: 14 })),
      h("div", { style: { minWidth: 0 } },
        h("strong", null, "Video 1："),
        videoState,
      ),
    ),
    h("div", { className: "dn-meta dn-row" },
      h("span", { style: { flex: "none" } }, h(Icon, { name: "reference", size: 14 })),
      h("div", { style: { minWidth: 0 } },
        h("strong", null, "Audio 1："),
        audioState,
      ),
    ),
    status === "failed"
      ? h(Note, { tone: "danger", icon: "alert" },
          h("div", null,
            h("div", { style: { fontWeight: 600 } }, "任务失败：" + ((job && job.error) || "生成失败")),
            h("div", { style: { marginTop: 2 } }, "请检查参考资产与 Prompt 设置后，点击下方【重试任务】登记新版本重试。"),
          ),
        )
      : null,
    status === "prepared"
      ? h(Note, { tone: "", icon: "info" },
          "任务已登记（prepared），在此状态下重新准备将自动复用现有任务记录，不会重复创建。绑定参考素材后可由 Chat 触发生成。",
        )
      : null,
    h("div", { className: "dn-action-row" },
      h("button", {
        type: "button",
        className: "dn-btn" + (action.primary ? " dn-btn-primary" : ""),
        disabled: action.disabled,
        onClick: (event) => {
          event.stopPropagation()
          if (typeof onPrepare === "function") onPrepare(job)
        },
      }, action.label),
    ),
  )
}

function ProductionView({ sessionId, project, onStatus, onLaunch, externalEventRev = 0 }) {
  const [currentEpisode, setCurrentEpisode] = React.useState("ep01")
  // Bridge dispatch and the mode-B `/chat-command` route are local-only; a LAN view
  // disables those controls and says why rather than failing on a 403.
  const localOnly = lanScopeActive()
  const projectPath = (project && project.path) || ""
  const projectId = (project && project.project_id) || "unknown"
  const activeJobsPath = React.useCallback((episodeId = currentEpisode) => {
    return projectPath ? projectPath + "/03_production/" + episodeId + "/jobs.jsonl" : ""
  }, [projectPath, currentEpisode])
  const jobsPath = activeJobsPath()

  const [jobs, setJobs] = React.useState([])
  const [shotId, setShotId] = React.useState("ep01-shot01")
  const [prompt, setPrompt] = React.useState("中近景，当前场景，人物动作待补充，现实主义短剧质感。")
  const [busy, setBusy] = React.useState(false)
  const [status, setStatus] = React.useState("")
  const [copyStatus, setCopyStatus] = React.useState("")
  const [chatInstruction, setChatInstruction] = React.useState("")
  const [modeBText, setModeBText] = React.useState("将当前集的前两个镜头用 H3 生成视频")
  const [modeBCommand, setModeBCommand] = React.useState(null)
  const [modeBStatus, setModeBStatus] = React.useState("")
  const [voiceBinding, setVoiceBinding] = React.useState(null)
  const [voiceBindingStatus, setVoiceBindingStatus] = React.useState("正在读取角色音色…")
  const [audioCharacter, setAudioCharacter] = React.useState("")
  const refreshState = React.useRef(0)

  React.useEffect(() => {
    let cancelled = false
    if (!projectPath) return
    fetchVoiceBindings(sessionId, projectPath)
      .then((value) => {
        if (cancelled) return
        setVoiceBinding(value.binding)
        const firstAssigned = (value.binding.characters || []).find((character) => character.resolved_voice?.sample_path)
        if (firstAssigned) setAudioCharacter(firstAssigned.name)
        setVoiceBindingStatus("角色音色已加载")
      })
      .catch((reason) => {
        if (!cancelled) setVoiceBindingStatus("角色音色读取失败：" + String(reason && reason.message ? reason.message : reason))
      })
    return () => { cancelled = true }
  }, [projectPath])

  const bindingCharacters = Array.isArray(voiceBinding?.characters) ? voiceBinding.characters : []
  const selectedCharacter = bindingCharacters.find((character) => character.name === audioCharacter) || bindingCharacters[0] || null
  const selectedResolvedVoice = selectedCharacter?.resolved_voice || {}
  const audioBindingKey = [
    selectedCharacter?.name || "",
    selectedResolvedVoice.voice_id || "",
    selectedResolvedVoice.sample_path || "待绑定/全局音色.wav",
    selectedResolvedVoice.sample_sha256 || "",
  ].join("|")

  const audioReferenceFor = (selectedShotId) => selectedResolvedVoice.sample_path && selectedResolvedVoice.sample_sha256
    ? {
      asset_id: selectedShotId + "-audio-1-" + (selectedResolvedVoice.voice_id || "bound"),
      path: selectedResolvedVoice.sample_path,
      sha256: selectedResolvedVoice.sample_sha256,
    }
    : { asset_id: selectedShotId + "-audio-1", path: "待绑定/全局音色.wav" }

  React.useEffect(() => {
    if (!shotId || /^ep\d+-shot\d+$/.test(shotId)) setShotId(currentEpisode + "-shot01")
  }, [currentEpisode])

  const fetchJobs = async (path) => {
    if (!path) return []
    const { response, value } = await requestJson(sessionId, jobsUrl(path), { headers: { accept: "application/json" } }, "任务账本读取")
    if (!response.ok) throw new Error(readableErrorFromValue(value, "jobs request failed"))
    return Array.isArray(value.jobs) ? value.jobs : []
  }

  const refresh = React.useCallback(async (path = jobsPath) => {
    if (!path) return
    const requestId = ++refreshState.current
    const nextJobs = await fetchJobs(path)
    if (requestId !== refreshState.current) return
    setJobs(nextJobs)
    const latest = nextJobs
      .filter((job) => job && ["prepared", "running", "completed", "failed"].includes(job.status))
      .sort((left, right) => String(right.updated_at || "").localeCompare(String(left.updated_at || "")))[0]
    if (latest) setChatInstruction(chatInstructionForJob(latest))
    else setChatInstruction("")
    if (typeof onStatus === "function") {
      if (nextJobs.length === 0) {
        onStatus({ tone: "warn", label: currentEpisode + " 暂无镜头" })
      } else {
        onStatus({ tone: "ok", label: currentEpisode + " · " + nextJobs.length + " 个镜头" })
      }
    }
  }, [jobsPath, currentEpisode, onStatus])

  React.useEffect(() => {
    let cancelled = false
    refresh().catch((reason) => {
      if (!cancelled) {
        const msg = "账本读取失败：" + String(reason && reason.message ? reason.message : reason)
        setStatus(msg)
        if (typeof onStatus === "function") onStatus({ tone: "danger", label: "账本读取失败" })
      }
    })
    return () => {
      cancelled = true
      refreshState.current += 1
    }
  }, [refresh, onStatus, externalEventRev])

  const prepareShot = async (targetJob) => {
    // Belt-and-suspenders with the disabled button: a bypassed control on a LAN
    // view must not send the ref2va POST that the server 403s as `local_only`.
    if (localOnly) return
    setBusy(true)
    setStatus("正在登记 prepared 镜头任务…")
    const activeShotId = (targetJob && targetJob.shot_id) || shotId
    const activePrompt = (targetJob && targetJob.shot_id !== shotId && targetJob.prompt) ? targetJob.prompt : prompt
    if (targetJob && targetJob.shot_id) {
      setShotId(targetJob.shot_id)
      if (targetJob.prompt) setPrompt(targetJob.prompt)
      if (targetJob.audio_character) setAudioCharacter(targetJob.audio_character)
    }
    const normalizedShotId = activeShotId.trim().replace(/[^a-zA-Z0-9_-]/g, "-") || currentEpisode + "-shot01"
    const baseJobId = projectId + "-" + normalizedShotId
    const shotEpisode = normalizedShotId.match(/^(ep[0-9]+)-/)
    const targetEpisode = shotEpisode ? shotEpisode[1] : currentEpisode
    const targetJobsPath = activeJobsPath(targetEpisode)
    const targetJobs = targetEpisode === currentEpisode ? jobs : await fetchJobs(targetJobsPath)
    const candidates = targetJobs
      .filter((item) => item && item.shot_id === normalizedShotId)
      .sort((left, right) => String(right.updated_at || "").localeCompare(String(left.updated_at || "")))
    const existing = candidates[0]
    const samePrompt = Boolean(existing && existing.prompt === activePrompt)
    const sameAudioBinding = Boolean(existing && existing.audio_binding_key === audioBindingKey)
    const revisionPrefix = baseJobId + "-v"
    const revisionNumbers = targetJobs
      .map((item) => {
        const jobIdentifier = String(item && item.job_id || "")
        if (!jobIdentifier.startsWith(revisionPrefix)) return 0
        const revision = Number(jobIdentifier.slice(revisionPrefix.length))
        return Number.isInteger(revision) && revision > 0 ? revision : 0
      })
    const nextRevision = Math.max(0, ...revisionNumbers) + 1
    const needsRevision = Boolean(existing && (existing.status === "failed" || ((!samePrompt || !sameAudioBinding) && ["prepared", "running", "completed"].includes(existing.status))))
    const jobId = needsRevision ? baseJobId + "-v" + nextRevision : baseJobId
    const audioReference = audioReferenceFor(normalizedShotId)
    const job = {
      job_id: jobId,
      shot_id: normalizedShotId,
      ref2va: {
        shot_id: normalizedShotId,
        scene_id: targetEpisode + "-scene01",
        prompt: activePrompt,
        picture: { asset_id: normalizedShotId + "-picture-1", path: "待绑定/角色设定图.png" },
        audio: audioReference,
        audio_binding_key: audioBindingKey,
        subject_ids: selectedCharacter ? [selectedCharacter.name] : undefined,
        primary_action: activePrompt,
        location_id: "LOC-UNSPECIFIED",
        time: "未定时间",
        camera_movement: "locked",
      },
      picture_path: "待绑定/角色设定图.png",
      audio_path: audioReference.path,
      audio_character: selectedCharacter ? selectedCharacter.name : null,
      audio_binding_key: audioBindingKey,
      prompt: activePrompt,
    }
    try {
      if (existing && (existing.status === "running" || existing.status === "completed") && !needsRevision) {
        setChatInstruction(chatInstructionForJob(existing))
        setCurrentEpisode(targetEpisode)
        setStatus("已复用现有任务：" + existing.status + "，不会重复登记。")
        if (typeof onStatus === "function") onStatus({ tone: "ok", label: "已复用任务 · " + existing.status })
      } else {
        const { response, value } = await requestJson(sessionId, jobsUrl(targetJobsPath), {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(job),
        }, "任务登记")
        if (!response.ok) throw new Error(readableErrorFromValue(value, "job prepare failed"))
        setChatInstruction(chatInstructionForJob(value.job))
        setCurrentEpisode(targetEpisode)
        setStatus("已登记 prepared：等待绑定 Picture 1 / Audio 1 后交给 Chat 触发。")
        if (typeof onStatus === "function") onStatus({ tone: "ok", label: "已登记 " + normalizedShotId })
      }
      await refresh(targetJobsPath)
    } catch (reason) {
      const errMsg = "任务登记失败：" + String(reason && reason.message ? reason.message : reason)
      setStatus(errMsg)
      if (typeof onStatus === "function") onStatus({ tone: "danger", label: "任务登记失败" })
    } finally {
      setBusy(false)
    }
  }

  const prepareModeB = async () => {
    setBusy(true)
    setModeBStatus("正在解析 Chat 指令…")
    try {
      const value = await postJson(sessionId, CHAT_COMMAND_URL, { text: modeBText })
      setModeBCommand(value)
      setModeBStatus("已解析；请确认后登记对应镜头。")
      if (typeof onStatus === "function") onStatus({ tone: "ok", label: "Chat 指令已解析" })
    } catch (reason) {
      setModeBCommand(null)
      const errMsg = "解析失败：" + String(reason && reason.message ? reason.message : reason)
      setModeBStatus(errMsg)
      if (typeof onStatus === "function") onStatus({ tone: "danger", label: "Chat 指令解析失败" })
    } finally {
      setBusy(false)
    }
  }

  const confirmModeB = async () => {
    if (!modeBCommand || !modeBCommand.command) return
    setBusy(true)
    setModeBStatus("确认中：正在登记镜头任务…")
    try {
      const targetEpisode = modeBCommand.command.episode_id
      const targetJobs = targetEpisode === currentEpisode ? jobs : await fetchJobs(activeJobsPath(targetEpisode))
      const jobsForTarget = targetJobs
      const shotSpecs = modeBCommand.command.shot_ids.map((selectedShotId) => {
        const existingForShot = jobsForTarget.filter((item) => item && item.shot_id === selectedShotId).sort((left, right) => String(right.updated_at || "").localeCompare(String(left.updated_at || "")))[0]
        const baseJobId = projectId + "-" + targetEpisode + "-" + selectedShotId
        const revisionPrefix = baseJobId + "-v"
        const revisions = jobsForTarget.map((item) => String(item && item.job_id || "")).filter((id) => id.startsWith(revisionPrefix)).map((id) => Number(id.slice(revisionPrefix.length))).filter((value) => Number.isInteger(value) && value > 0)
        const audioReference = audioReferenceFor(selectedShotId)
        const sameAudioBinding = Boolean(existingForShot && existingForShot.audio_binding_key === audioBindingKey)
        const jobId = existingForShot && (existingForShot.status === "failed" || (existingForShot.prompt && existingForShot.prompt !== prompt) || !sameAudioBinding) ? baseJobId + "-v" + (Math.max(0, ...revisions) + 1) : baseJobId
        return {
          job_id: jobId,
          shot_id: selectedShotId,
          ref2va: {
            shot_id: selectedShotId,
            scene_id: modeBCommand.command.episode_id + "-scene01",
            prompt,
            picture: { asset_id: selectedShotId + "-picture-1", path: "待绑定/角色设定图.png" },
            audio: audioReference,
            audio_binding_key: audioBindingKey,
            subject_ids: selectedCharacter ? [selectedCharacter.name] : undefined,
            primary_action: prompt,
            location_id: "LOC-UNSPECIFIED",
            time: "未定时间",
            camera_movement: "locked",
          },
          audio_path: audioReference.path,
          audio_character: selectedCharacter ? selectedCharacter.name : null,
          audio_binding_key: audioBindingKey,
          prompt,
        }
      })
      const value = await postJson(sessionId, CHAT_COMMAND_URL, {
        text: modeBText,
        confirm: true,
        project_id: projectId,
        jobs_path: projectPath + "/03_production/" + targetEpisode + "/jobs.jsonl",
        shot_specs: shotSpecs,
      })
      setModeBStatus("已确认并登记 " + value.jobs.length + " 个 prepared 任务。")
      setCurrentEpisode(targetEpisode)
      await refresh(activeJobsPath(targetEpisode))
      if (typeof onStatus === "function") onStatus({ tone: "ok", label: "已登记 " + value.jobs.length + " 个任务" })
    } catch (reason) {
      const errMsg = "登记失败：" + String(reason && reason.message ? reason.message : reason)
      setModeBStatus(errMsg)
      if (typeof onStatus === "function") onStatus({ tone: "danger", label: "登记失败" })
    } finally {
      setBusy(false)
    }
  }

  const copyChatInstruction = async () => {
    if (!chatInstruction) {
      setCopyStatus("请先登记一个 prepared 镜头任务。")
      return
    }
    // Share the one clipboard helper with the top-bar chip and the continuity
    // panel: `navigator.clipboard` rejects on a plain-HTTP LAN origin, and the
    // `execCommand` fallback in `copyStandaloneText` is what keeps the copy working
    // there instead of dropping into a silent failure.
    const copied = await copyStandaloneText(chatInstruction)
    setCopyStatus(copied
      ? "已复制；请粘贴到 Orca Chat 并确认后再进入 running。"
      : "无法自动复制，请在上方文本框中全选后复制。")
  }

  const playableJobs = jobs.filter((job) => typeof job.output_path === "string" && job.output_path.trim())
  const outputUrl = (job) => mediaUrl(sessionId, videoMediaPath(projectPath, job.output_path, currentEpisode))
  const contactAspectRatio = String((project && project.aspect_ratio) || "16:9").replace(":", " / ")

  const selectedJob = jobs.find((job) => job && job.shot_id === shotId) || jobs[0] || null
  // Frame 21 puts a 校验 row in the draft form. A draft has no preflight of its
  // own — the Host only computes one when a job is registered (index.js:1155) — so
  // the row reports the preflight of the ledger record the draft is editing, and
  // says so when there is none instead of guessing.
  const draftPreflight = (selectedJob && selectedJob.h3_preflight) || null

  const handleSelectShot = (job) => {
    if (!job) return
    setShotId(job.shot_id)
    if (job.prompt) setPrompt(job.prompt)
    if (job.audio_character) setAudioCharacter(job.audio_character)
  }

  const episodeCount = (project && project.episode_count) || 1
  const availableEpisodes = Array.from(new Set(
    ["ep01"]
      .concat(Array.from({ length: Math.max(1, episodeCount) }, (_, index) => "ep" + String(index + 1).padStart(2, "0")))
      .concat(currentEpisode ? [currentEpisode] : [])
      .concat(jobs.map((job) => {
        const match = String(job.shot_id || "").match(/^(ep[0-9]+)-/)
        return match ? match[1] : null
      }).filter(Boolean))
  )).sort()

  const subtitle = (project && project.title ? project.title + " · " : "") + currentEpisode + " · H3 Ref2VA 镜头生成与质检"

  return h(Pane, {
    title: "镜头板与生产",
    subtitle,
    flush: true,
    ariaLabel: "镜头板与生产工作区",
  },
    localOnly ? h(Note, { tone: "warn", icon: "alert" }, "仅支持在本机 Orca 中操作") : null,
    h("div", { className: "dn-shots", style: { padding: "var(--dn-gap-md)" } },
      h("div", { className: "dn-shots-main dn-scroll" },
        h("div", { className: "dn-filter" },
          h("span", { className: "dn-section-label" }, "集数"),
          h(SelectField, {
            label: "选择集数",
            value: currentEpisode,
            onChange: (ep) => setCurrentEpisode(ep),
            options: availableEpisodes.map((ep) => ({ value: ep, label: ep })),
          }),
          h("button", {
            type: "button",
            className: "dn-btn",
            onClick: () => refresh(jobsPath),
            title: "刷新当前集任务账本",
          }, h(Icon, { name: "refresh" }), "刷新账本"),
          h("div", { className: "dn-spacer" }),
          h("span", { className: "dn-meta" }, "共 " + jobs.length + " 个镜头任务 · 成片 " + playableJobs.length + " 个"),
        ),
        jobs.length === 0
          ? h(Empty, { icon: "production", title: "本集暂无镜头", hint: "确认 03_production 下已有本集镜头数据。" })
          : h("div", { className: "dn-stack", style: { gap: "var(--dn-gap-md)" } },
              jobs.map((job) => h(ShotCard, {
                key: job.job_id,
                job,
                selected: job.shot_id === shotId,
                onSelect: () => handleSelectShot(job),
                onPrepare: (targetJob) => prepareShot(targetJob),
                busy,
                localOnly,
              })),
            ),
        h("section", { className: "dn-card", "aria-label": "H3 Ref2VA 镜头卡片草稿" },
          h("div", { className: "dn-card-title" }, "镜头配置 · 当前草稿"),
          // Frame 21 draws Shot ID as a locked monospace identifier. It cannot be
          // locked outright here: the field is also how a shot that is not on the
          // board yet gets registered, and the ledger only refuses a *changed* id
          // on an existing record (production-ledger.mjs:307). So the value stays
          // editable, is drawn as the identifier it is, and the label says which
          // of the two things typing in it does.
          h("div", { className: "dn-meta" }, "Shot ID（沿用账本已有镜头则只读；填入新 ID 即登记新镜头）："),
          h("input", {
            className: "dn-field",
            style: { fontFamily: "var(--dn-mono)" },
            value: shotId,
            onChange: (event) => setShotId(event.target.value),
            "aria-label": "Shot ID",
          }),
          h("div", { className: "dn-meta", style: { marginTop: "var(--dn-gap-xs)" } }, "Picture 1（待绑定）："),
          h("input", {
            className: "dn-field",
            readOnly: true,
            value: "待绑定/角色设定图.png",
            "aria-label": "Picture 1 路径",
          }),
          h("div", { className: "dn-meta", style: { marginTop: "var(--dn-gap-xs)" } }, "Video 1（可选参考视频；H3 接受最多 3 段）："),
          h("input", {
            className: "dn-field",
            readOnly: true,
            value: "未绑定 · 上传视频",
            "aria-label": "Video 1 路径",
          }),
          h("div", { className: "dn-meta", style: { marginTop: "var(--dn-gap-xs)" } },
            "Audio 1 · " + (selectedCharacter ? selectedCharacter.name : "未绑定角色") + " · " + voiceBindingStatus,
          ),
          h("select", {
            className: "dn-field",
            value: selectedCharacter ? selectedCharacter.name : "",
            onChange: (event) => setAudioCharacter(event.target.value),
            "aria-label": "Audio 1 角色",
          },
            h("option", { value: "" }, "未绑定角色"),
            bindingCharacters.map((character) => h("option", {
              key: character.name,
              value: character.name,
            }, character.name + (character.resolved_voice?.voice_name ? " · " + character.resolved_voice.voice_name : " · 未绑定"))),
          ),
          h("input", {
            className: "dn-field",
            readOnly: true,
            value: selectedResolvedVoice.sample_path || "待绑定/全局音色.wav",
            "aria-label": "Audio 1 路径",
          }),
          selectedResolvedVoice.sample_path
            ? h("div", { className: "dn-meta" }, "样本 SHA-256：" + (selectedResolvedVoice.sample_sha256 || "未校验"))
            : h("div", { className: "dn-meta" }, "未绑定有效 Audio 1；登记结果将保持 diagnostic_preview。"),
          // Frame 21's 校验 row. The verdict is the Host's own dry-run
          // (`h3_preflight.production_ready` plus `missing_references`), so the row
          // only reports it; recomputing the constraints in the browser would let
          // the two disagree.
          h("div", { className: "dn-row", style: { marginTop: "var(--dn-gap-xs)" } },
            h("span", { className: "dn-section-label" }, "校验"),
            draftPreflight
              ? h(Badge, { tone: draftPreflight.production_ready ? "ok" : "warn" },
                  draftPreflight.production_ready
                    ? "资产与时空约束检查通过"
                    : "资产与时空约束待补齐" + (draftPreflight.missing_references && draftPreflight.missing_references.length
                        ? "：" + draftPreflight.missing_references.join("、")
                        : ""),
                )
              : h("span", { className: "dn-meta" }, "尚未登记，登记后由 H3 预检给出结论。"),
          ),
          h("div", { className: "dn-meta", style: { marginTop: "var(--dn-gap-xs)" } }, "Prompt："),
          h("textarea", {
            className: "dn-field",
            style: { minHeight: "78px", resize: "vertical" },
            value: prompt,
            onChange: (event) => setPrompt(event.target.value),
            "aria-label": "H3 Prompt",
          }),
          h("div", { className: "dn-action-row" },
            h("button", {
              type: "button",
              className: "dn-btn dn-btn-primary",
              disabled: busy || localOnly,
              onClick: () => prepareShot(),
            }, busy ? "登记中…" : "准备生成（登记草稿）"),
          ),
          status ? h("div", { className: "dn-meta" }, status) : null,
        ),
        chatInstruction
          ? h("section", { className: "dn-card", "aria-label": "Orca Chat 标准指令" },
              h("div", { className: "dn-card-title" }, "💬 模式 A · Orca Chat 标准指令"),
              h("div", { className: "dn-meta" }, "准备生成的指令已就绪；复制到 Orca Chat 发送，经确认后触发远程生成。"),
              h("textarea", {
                className: "dn-field",
                style: { minHeight: "120px", resize: "vertical" },
                readOnly: true,
                value: chatInstruction,
                "aria-label": "Orca Chat 标准 H3 指令",
              }),
              h("div", { className: "dn-action-row" },
                h("button", {
                  type: "button",
                  className: "dn-btn dn-btn-primary",
                  disabled: busy || (localOnly && typeof onLaunch === "function"),
                  onClick: () => {
                    if (typeof onLaunch === "function") {
                      Promise.resolve(onLaunch(chatInstruction))
                        .then((result) => setCopyStatus(result && result.ok
                          ? (result.bot ? "已发送到 " + result.bot + "（专题 Chat）" : "已发送到作品仓 Agent")
                          : result && result.reason === "local_only"
                            ? (result.message || LOCAL_ONLY_MESSAGE)
                            : (result && result.copied
                              ? "桥接不可用，已复制到剪贴板"
                              : "桥接不可用，且自动复制失败，请手动复制指令")))
                        .catch((error) => setCopyStatus("发送失败：" + String(error && error.message ? error.message : error)))
                      return
                    }
                    copyChatInstruction()
                  },
                }, typeof onLaunch === "function" ? "发送到 Agent" : "复制到 Orca Chat"),
                copyStatus ? h("div", { className: "dn-meta", "aria-live": "polite" }, copyStatus) : null,
              ),
            )
          : null,
        h("section", { className: "dn-card", "aria-label": "Chat 模式 B 生产触发" },
          h("div", { className: "dn-card-title" }, "💬 模式 B · Chat 自然语言下达"),
          h("div", { className: "dn-meta" }, "先解析并展示镜头范围；确认后才登记 prepared，不会直接调用远程生成。"),
          h("textarea", {
            className: "dn-field",
            style: { minHeight: "54px", resize: "vertical" },
            value: modeBText,
            onChange: (event) => setModeBText(event.target.value),
            "aria-label": "Mode B Chat 生产指令",
          }),
          h("div", { className: "dn-action-row" },
            h("button", {
              type: "button",
              className: "dn-btn",
              disabled: busy || localOnly,
              onClick: prepareModeB,
            }, busy ? "解析中…" : "解析 Chat 指令"),
            modeBCommand
              ? h("button", {
                  type: "button",
                  className: "dn-btn dn-btn-primary",
                  disabled: busy || localOnly,
                  onClick: confirmModeB,
                }, "确认并登记 " + modeBCommand.command.shot_ids.length + " 个镜头")
              : null,
          ),
          modeBCommand
            ? h("div", { className: "dn-meta", role: "status" },
                "目标：" + modeBCommand.command.episode_id + " · " + modeBCommand.command.shot_ids.join(", "),
              )
            : null,
          modeBStatus ? h("div", { className: "dn-meta", "aria-live": "polite" }, modeBStatus) : null,
        ),
      ),
      h("div", { className: "dn-shots-side dn-scroll" },
        h("section", { className: "dn-card", "aria-label": "镜头详情与账本" },
          h("div", { className: "dn-card-title" }, selectedJob ? (selectedJob.shot_id + " · 镜头详情") : "镜头详情"),
          selectedJob
            ? h("div", { className: "dn-stack", style: { gap: "var(--dn-gap-sm)" } },
                selectedJob.output_path
                  ? h(ContactPreview, {
                      job: selectedJob,
                      src: outputUrl(selectedJob),
                      aspectRatio: contactAspectRatio,
                    })
                  : null,
                h("div", { className: "dn-row" },
                  h("span", { className: "dn-shot-id" }, selectedJob.shot_id),
                  h(Badge, {
                    tone: selectedJob.status === "completed" ? "ok" : (selectedJob.status === "failed" ? "danger" : "warn"),
                  }, SHOT_STATUS_LABELS[selectedJob.status] || shotStatusLabel(selectedJob) || selectedJob.status),
                  h("div", { className: "dn-spacer" }),
                  selectedJob.updated_at
                    ? h("span", { className: "dn-meta" }, selectedJob.updated_at.slice(0, 19).replace("T", " "))
                    : null,
                ),
                h("div", { className: "dn-meta" },
                  h("strong", null, "Prompt："),
                  selectedJob.prompt || "（无 Prompt）",
                ),
                selectedJob.audio_character
                  ? h("div", { className: "dn-meta" },
                      h("strong", null, "角色："),
                      selectedJob.audio_character,
                    )
                  : null,
                selectedJob.shot_spec
                  ? h("div", { className: "dn-meta" },
                      "Ref2VA：" + selectedJob.shot_spec.production_status + (selectedJob.shot_spec.missing_requirements && selectedJob.shot_spec.missing_requirements.length ? " · 缺少 " + selectedJob.shot_spec.missing_requirements.join(", ") : ""),
                    )
                  : null,
                selectedJob.h3_preflight
                  ? h("div", { className: "dn-meta" },
                      "H3 preflight：" + (selectedJob.h3_preflight.production_ready ? "production_ready" : "diagnostic_preview") + " · " + (selectedJob.h3_preflight.output_frames || selectedJob.h3_preflight.generation_frames || 0) + " 帧",
                    )
                  : null,
                selectedJob.remote_task_id
                  ? h("div", { className: "dn-meta" }, "remote_task_id: " + selectedJob.remote_task_id)
                  : null,
                selectedJob.output_path
                  ? h("div", { className: "dn-meta" }, "output: " + selectedJob.output_path)
                  : null,
                selectedJob.error
                  ? h(Note, { tone: "danger", icon: "alert" }, "error: " + selectedJob.error)
                  : null,
                h("details", { className: "dn-details" },
                  h("summary", null, "详情"),
                  h("div", { className: "dn-details-body dn-stack" },
                    h("div", { className: "dn-meta-mono" }, "job_id: " + (selectedJob.job_id || "无")),
                    h("div", { className: "dn-meta-mono" }, "input_hash: " + (selectedJob.input_hash || "无")),
                    selectedJob.h3_preflight
                      ? h("div", null,
                          h("div", { className: "dn-section-label" }, "Preflight Internals"),
                          h("pre", { className: "dn-pre is-scroll" }, JSON.stringify(selectedJob.h3_preflight, null, 2)),
                        )
                      : null,
                    h("div", null,
                      h("div", { className: "dn-section-label" }, "Raw Ledger Record"),
                      h("pre", { className: "dn-pre is-scroll" }, JSON.stringify(selectedJob, null, 2)),
                    ),
                  ),
                ),
              )
            : h("div", { className: "dn-meta" }, "本集暂无镜头任务。准备生成会创建可恢复的 prepared 记录。"),
        ),
        h("section", { className: "dn-card", "aria-label": "质检接触表" },
          h("div", { className: "dn-card-title" }, "🎞️ 质检接触表 · HTTP Range 预览"),
          playableJobs.length === 0
            ? h("div", { className: "dn-meta" }, "暂无已落盘成片；任务完成后会在此按镜头排列预览。")
            : h("div", { className: "dn-contact" },
                playableJobs.map((job) => h("article", {
                  key: job.job_id,
                  className: "dn-contact-tile",
                  onClick: () => handleSelectShot(job),
                  style: { cursor: "pointer" },
                },
                  h(ContactPreview, {
                    job,
                    src: outputUrl(job),
                    aspectRatio: contactAspectRatio,
                  }),
                  h("div", { className: "dn-meta dn-row", style: { marginTop: "var(--dn-gap-xs)" } },
                    h("span", { className: "dn-shot-id" }, job.shot_id),
                    h("div", { className: "dn-spacer" }),
                    h(Badge, {
                      tone: job.status === "completed" ? "ok" : (job.status === "failed" ? "danger" : "warn"),
                    }, SHOT_STATUS_LABELS[job.status] || shotStatusLabel(job) || job.status),
                  ),
                )),
              ),
        ),
      ),
    ),
  )
}
