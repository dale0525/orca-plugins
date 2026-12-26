// The thin worker entry: bind the panel contract, the three commands and the status bar to the
// planner. Everything that touches Git, SQLite or the file system lives in `src/core/`.
import type { OrcaWorkerApi } from 'orca/worker'
import { resolveRuntimePaths, type RuntimePaths } from './core/paths.ts'
import { validateSyncConfig } from './core/identity.ts'
import { loadQueue, readLastApplyResult } from './core/pending-queue.ts'
import { createSyncPlanner, type SyncPlanner } from './core/sync-planner.ts'
import type { ApplyHelperResult, SyncConfig, SyncJobEnvelope } from './shared/types.ts'
import { WorkerRoutesSync } from './core/worker-routes-sync.ts'
import type { VerifyPrivate } from './core/worker-routes-sync.ts'
import './shared/route-protocol.ts'

const STATUS_BAR_ID = 'bot-sync-status'
const SECRET_KEY = 'github_pat'
const PROGRESS_THROTTLE_MS = 250
const EVENT_RESULT_BUDGET = 8 * 1024

const CONFIG_ERROR_MESSAGES: Record<string, string> = {
  owner: 'GitHub 用户名或组织名不合法',
  repo: 'GitHub 仓库名不合法',
  branch: 'Git 分支名不合法',
  folder: '子目录路径不合法',
}

function configError(field: string): Error {
  return Object.assign(new Error(CONFIG_ERROR_MESSAGES[field] ?? '同步仓库配置不合法'), {
    code: 'invalid_params',
  })
}

function invalidParams(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

function clampText(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/** A `sync.jobCompleted` payload must stay well under the 32 KiB post budget. */
function summarizeJob(job: SyncJobEnvelope): SyncJobEnvelope {
  const summary: SyncJobEnvelope = {
    jobId: job.jobId,
    status: job.status,
    ...(job.phase ? { phase: job.phase } : {}),
    ...(job.percent !== undefined ? { percent: job.percent } : {}),
    ...(job.message ? { message: clampText(job.message, 500) } : {}),
    ...(job.error ? { error: job.error } : {}),
  }
  if (job.result !== undefined) {
    const encoded = JSON.stringify(job.result)
    if (Buffer.byteLength(encoded, 'utf8') <= EVENT_RESULT_BUDGET) summary.result = job.result
  }
  return summary
}

type WorkerDependencies = { userData?: string; remoteUrl: string; verifyPrivate: VerifyPrivate }

// Tests mount independent modules. The host entry below never reads overrides from settings or env.
export function createWorker(dependencies?: WorkerDependencies) {
  let stop: (() => Promise<void>) | undefined
  return {
    default(orca: OrcaWorkerApi) { stop = activate(orca, dependencies) },
    async deactivate() { await stop?.(); stop = undefined },
  }
}
const production = createWorker()
export default production.default
export const deactivate = production.deactivate

function targetKey({ owner, repo, branch, folder }: SyncConfig): string {
  return JSON.stringify([owner, repo, branch, folder])
}

function activate(orca: OrcaWorkerApi, dependencies?: WorkerDependencies): () => Promise<void> {
  const paths: RuntimePaths = resolveRuntimePaths(
    { userData: dependencies?.userData ?? (process.env.ORCA_USER_DATA_PATH?.trim() || process.env.BOT_SYNC_USER_DATA) },
  )
  const queuePath = `${paths.pluginDataDir}/pending-ops.json`
  const resultPath = `${paths.pluginDataDir}/last-apply-result.json`

  let settings: SyncConfig = { owner: '', repo: '', branch: 'main', folder: '' }
  let lastSyncAt: number | null = null
  let stopped = false
  let routeSettingsValid = false
  let authorizedTarget: string | undefined
  let targetEpoch = 0
  let routesSync: WorkerRoutesSync
  let routesWatch: ReturnType<typeof setInterval> | null = null
  let routesRevision = ''
  let lastProgressAt = 0

  const planner: SyncPlanner = createSyncPlanner({
    botsRoot: paths.botsRoot,
    dbPath: paths.dbPath,
    profileDir: paths.profileDir,
    pluginDataDir: paths.pluginDataDir,
    cacheRoot: paths.repoCacheDir,
    userData: paths.userData,
    readConfig: () => settings,
    getPat: () => orca.secrets.get(SECRET_KEY),
    onProgress(progress) {
      const nowMs = Date.now()
      if (nowMs - lastProgressAt < PROGRESS_THROTTLE_MS) return
      lastProgressAt = nowMs
      orca.panels.post('sync.progress', {
        jobId: progress.jobId,
        phase: progress.phase as 'cloning' | 'fetching' | 'scanning' | 'committing' | 'pushing',
        message: clampText(progress.message, 200),
        ...(progress.percent !== undefined ? { percent: progress.percent } : {}),
      })
    },
    onJobCompleted(job) {
      orca.panels.post('sync.jobCompleted', summarizeJob(job))
    },
    onStateChanged() {
      void postStateChanged()
    },
  })

  async function postStateChanged(): Promise<void> {
    try {
      orca.panels.post('sync.stateChanged', {
        pendingCount: loadQueue(queuePath).ops.length,
        syncStatus: 'idle',
        lastSyncAt,
      })
    } catch {
      // a state hint that cannot be computed is not worth failing a request over
    }
  }

  async function refreshSettings(): Promise<void> {
    try {
      const all = await orca.settings.get()
      const candidate: SyncConfig = {
        owner: typeof all.owner === 'string' ? all.owner : '',
        repo: typeof all.repo === 'string' ? all.repo : '',
        branch: typeof all.branch === 'string' && all.branch ? all.branch : 'main',
        folder: typeof all.folder === 'string' ? all.folder : '',
      }
      // Never let a fallback branch or folder inherit consent for malformed external settings.
      routeSettingsValid = validateSyncConfig(candidate).ok &&
        Object.values(candidate).every(value => value.trim() === value) &&
        (all.branch === undefined || all.branch === candidate.branch) &&
        (all.folder === undefined || typeof all.folder === 'string') &&
        !candidate.folder.startsWith('/') && !candidate.folder.endsWith('/')
      // Settings can be edited outside this panel. Never let an invalid value reach Git: fall back
      // field by field instead of throwing during activation.
      const fieldOk = (field: keyof SyncConfig, value: string): boolean => {
        const probe: SyncConfig = { owner: 'owner', repo: 'repo', branch: 'main', folder: '' }
        probe[field] = value
        return validateSyncConfig(probe).ok
      }
      if (!fieldOk('owner', candidate.owner)) candidate.owner = ''
      if (!fieldOk('repo', candidate.repo)) candidate.repo = ''
      if (!fieldOk('branch', candidate.branch)) candidate.branch = 'main'
      if (!fieldOk('folder', candidate.folder)) candidate.folder = ''
      if (authorizedTarget && (!routeSettingsValid || authorizedTarget !== targetKey(candidate))) await revokeRoutes()
      settings = candidate
    } catch {
      routeSettingsValid = false
      if (authorizedTarget) await revokeRoutes()
    }
    try {
      const stored = await orca.storage.get('lastSyncAt')
      if (typeof stored === 'number') lastSyncAt = stored
    } catch {
      lastSyncAt = lastSyncAt ?? null
    }
  }

  async function updateStatusBar(): Promise<void> {
    try {
      const pendingCount = loadQueue(queuePath).ops.length
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        text: pendingCount > 0 ? `Bot 同步 · ${pendingCount} 待重启` : 'Bot 同步',
        tone: pendingCount > 0 ? 'warning' : 'neutral',
        tooltip:
          pendingCount > 0
            ? `${pendingCount} 项变更已排队，需安全重启 Orca 后生效`
            : 'Bot 同步管理状态（点击查看详情）',
      })
    } catch {
      // the status bar is a convenience; never fail a request because of it
    }
  }

  function ensureRoutesSync(): WorkerRoutesSync {
    if (!routesSync) {
      routesSync = new WorkerRoutesSync(paths.userData, paths.repoCacheDir,
        state => { if (!stopped) orca.panels.post('routes.stateChanged', state) },
        Date.now, dependencies?.remoteUrl, undefined, dependencies?.verifyPrivate)
    }
    return routesSync
  }

  function abortRoutesImmediately(): void {
    authorizedTarget = undefined
    routesSync?.disable()
    if (routesWatch) clearInterval(routesWatch)
    routesWatch = null
  }

  async function revokeRoutes(): Promise<void> {
    abortRoutesImmediately()
    await orca.storage.set('workerRoutesSyncEnabled', false)
  }

  async function startRoutes(target: SyncConfig, epoch: number, restore: boolean): Promise<void> {
    const key = targetKey(target)
    const pat = await orca.secrets.get(SECRET_KEY)
    const current = () => !stopped && epoch === targetEpoch && routeSettingsValid && key === targetKey(settings)
    // Neither secret retrieval nor persisting consent is atomic with external settings changes.
    await refreshSettings()
    if (!restore && current()) {
      await orca.storage.set('workerRoutesSyncEnabled', key)
      await refreshSettings()
    }
    if (!current()) {
      await revokeRoutes()
      throw invalidParams('请重新确认同步目标')
    }
    const sync = ensureRoutesSync()
    authorizedTarget = key
    sync.enable({ ...target, pat: typeof pat === 'string' ? pat : null }, true)
    try { routesRevision = sync.localRevision() } catch { routesRevision = '' }
    if (!routesWatch) {
      routesWatch = setInterval(() => {
        try {
          const revision = sync.localRevision()
          if (routesRevision && revision !== routesRevision) sync.localChanged()
          routesRevision = revision
        } catch { /* the next comparison reports unavailable files */ }
      }, 500)
      routesWatch.unref?.()
    }
  }

  // Serialize configuration writes and consent, without waiting on network operations.
  const restoreEpoch = targetEpoch
  let settingsQueue = refreshSettings().then(async () => {
    const saved = await orca.storage.get('workerRoutesSyncEnabled')
    if (routeSettingsValid && saved === targetKey(settings) && !stopped) await startRoutes(settings, restoreEpoch, true)
    else if (saved) await revokeRoutes()
  }).catch(() => { routesSync?.disable() })

  function serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = settingsQueue.then(action)
    settingsQueue = result.then(() => {}, () => {})
    return result
  }

  async function secretProtection(): Promise<'os-keyring' | 'unavailable'> {
    try {
      const result = await orca.host.call('secrets.protection', {})
      return result.status === 'os-keyring' ? 'os-keyring' : 'unavailable'
    } catch {
      return 'unavailable'
    }
  }

  orca.panels.handle('routes.getState', async () => {
    await settingsQueue
    return ensureRoutesSync().getState()
  })
  orca.panels.handle('routes.enable', input => serialize(async () => {
    const epoch = targetEpoch
    await refreshSettings()
    if (!routeSettingsValid || input.confirmed !== true || !input.target || targetKey(input.target) !== targetKey(settings) || !validateSyncConfig(settings).ok) {
      throw invalidParams('请重新确认路由同步目标')
    }
    await startRoutes(settings, epoch, false)
    return ensureRoutesSync().getState()
  }))
  orca.panels.handle('routes.disable', () => serialize(async () => {
    await revokeRoutes()
    return ensureRoutesSync().getState()
  }))
  orca.panels.handle('routes.refresh', async () => {
    await settingsQueue
    return ensureRoutesSync().refresh()
  })
  orca.panels.handle('routes.resolve', async input => {
    const sync = ensureRoutesSync()
    await sync.resolve(input.choices)
    return sync.getState()
  })

  orca.panels.handle('sync.getBootstrap', async () => {
    await refreshSettings()
    const [protection, git, extras, magpie] = await Promise.all([
      secretProtection(),
      planner.checkGit(),
      planner.getBootstrapExtras(),
      planner.probeMagpie(),
    ])
    const token = await orca.secrets.get(SECRET_KEY)
    await updateStatusBar()
    return {
      configured: settings.owner.length > 0 && settings.repo.length > 0,
      config: settings,
      tokenConfigured: typeof token === 'string' && token.length > 0,
      secretProtection: protection,
      git,
      magpie,
      lastSyncAt,
      repoHeadSha: extras.repoHeadSha,
      bots: extras.bots,
      pendingOps: extras.pendingOps,
      lastApplyResult: extras.lastApplyResult,
      activeJob: extras.activeJob,
      conflict: extras.conflict,
    }
  })

  orca.panels.handle('config.save', input => serialize(async () => {
    // `clearToken` is a security action: it only drops the stored secret, so a half-filled owner or
    // repo must not block it and no settings are written from an unvalidated form.
    if (input.clearToken) {
      await revokeRoutes()
      await orca.secrets.delete(SECRET_KEY)
      await refreshSettings()
      const token = await orca.secrets.get(SECRET_KEY)
      return {
        ok: true as const,
        config: settings,
        tokenConfigured: typeof token === 'string' && token.length > 0,
      }
    }
    const candidate: SyncConfig = {
      owner: input.owner.trim(),
      repo: input.repo.trim(),
      branch: input.branch.trim() || 'main',
      folder: input.folder.trim().replace(/^\/+|\/+$/g, ''),
    }
    const validation = validateSyncConfig(candidate)
    if (!validation.ok) throw configError(validation.field)
    if (typeof input.token === 'string' && input.token.trim()) {
      if ((await secretProtection()) !== 'os-keyring') {
        throw Object.assign(
          new Error('系统钥匙串不可用，无法安全保存令牌；请先在 Orca 设置中确认钥匙串权限。'),
          { code: 'unavailable' },
        )
      }
    }
    if (targetKey(candidate) !== targetKey(settings) || input.token?.trim()) await revokeRoutes()
    await orca.settings.set('owner', candidate.owner)
    await orca.settings.set('repo', candidate.repo)
    await orca.settings.set('branch', candidate.branch)
    await orca.settings.set('folder', candidate.folder)
    if (typeof input.token === 'string' && input.token.trim()) {
      await orca.secrets.set(SECRET_KEY, input.token.trim())
    }
    await refreshSettings()
    const token = await orca.secrets.get(SECRET_KEY)
    return {
      ok: true as const,
      config: settings,
      tokenConfigured: typeof token === 'string' && token.length > 0,
    }
  }))

  orca.panels.handle('config.testConnection', async (input) => {
    await refreshSettings()
    return planner.testConnection(input ?? {})
  })

  orca.panels.handle('sync.refresh', async (input) => {
    await refreshSettings()
    const job = await planner.refresh(input?.forceFetch ?? false)
    if (job.status === 'done') {
      lastSyncAt = Date.now()
      await orca.storage.set('lastSyncAt', lastSyncAt)
    }
    await updateStatusBar()
    return job
  })

  orca.panels.handle('sync.getJobStatus', async (input) => planner.getJobStatus(input.jobId))

  orca.panels.handle('diff.getOverview', async (input) => planner.getDiffOverview(input))

  orca.panels.handle('diff.getFilePage', async (input) => planner.getFilePage(input))

  orca.panels.handle('diff.getFilePreview', async (input) => planner.getFilePreview(input))

  orca.panels.handle('diff.getAvatarChunk', async (input) => planner.getAvatarChunk(input))

  orca.panels.handle('avatar.getMascotSvg', async (input) => planner.getMascotSvg(input))

  orca.panels.handle('mcp.getSyncHeaders', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法读取同步请求头')
    return planner.getLocalHttpMcpHeaders({ identityKey })
  })

  orca.panels.handle('mcp.saveSyncHeaders', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    const serverName = typeof input?.serverName === 'string' ? input.serverName.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法保存同步请求头')
    if (!serverName) throw invalidParams('缺少 MCP Server 名称，无法保存同步请求头')
    const headers = input?.headers as unknown
    if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) {
      throw invalidParams('请求头必须是键值对象')
    }
    return planner.saveLocalHttpMcpHeaders({
      identityKey,
      serverName,
      headers: headers as Record<string, string>,
    })
  })

  orca.panels.handle('duplicate.getOverview', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法读取重名冲突')
    return planner.getDuplicateOverview({ identityKey })
  })

  orca.panels.handle('duplicate.compare', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    const leftCopyId = typeof input?.leftCopyId === 'string' ? input.leftCopyId : ''
    const rightCopyId = typeof input?.rightCopyId === 'string' ? input.rightCopyId : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法对比副本')
    if (!leftCopyId || !rightCopyId) throw invalidParams('缺少要对比的两份副本')
    return planner.compareDuplicateCopies({ identityKey, leftCopyId, rightCopyId })
  })

  orca.panels.handle('duplicate.resolveRemote', async (input) => {
    await refreshSettings()
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    const keepCopyId = typeof input?.keepCopyId === 'string' ? input.keepCopyId : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法清理重名冲突')
    if (!keepCopyId) throw invalidParams('缺少要保留的副本')
    const dirs = input?.removeRemoteDirs as unknown
    if (!Array.isArray(dirs) || dirs.some((dir) => typeof dir !== 'string')) {
      throw invalidParams('待清理的云端目录必须是字符串数组')
    }
    const job = await planner.resolveRemoteDuplicates({
      identityKey,
      keepCopyId,
      removeRemoteDirs: dirs as string[],
    })
    await updateStatusBar()
    return job
  })

  orca.panels.handle('sync.applyDiffSelection', async (input) => {
    await refreshSettings()
    const job = await planner.applySelection(input)
    await updateStatusBar()
    return job
  })

  orca.panels.handle('sync.setBotEnabled', async (input) => {
    await refreshSettings()
    const result = await planner.setBotEnabled(input)
    await updateStatusBar()
    return result
  })

  orca.panels.handle('sync.publishLocalBot', async (input) => {
    await refreshSettings()
    return planner.publishLocalBot(input)
  })

  orca.panels.handle('sync.deleteRemoteBot', async (input) => {
    await refreshSettings()
    return planner.deleteRemoteBot(input)
  })

  orca.panels.handle('sync.resolveConflict', async (input) => {
    await refreshSettings()
    return planner.resolveConflict(input)
  })

  orca.panels.handle('scope.set', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法保存同步范围')
    const include = input?.include as unknown
    const exclude = input?.exclude as unknown
    if (include !== undefined && (!Array.isArray(include) || include.some((entry) => typeof entry !== 'string'))) {
      throw invalidParams('额外纳入同步的路径必须是字符串数组')
    }
    if (exclude !== undefined && (!Array.isArray(exclude) || exclude.some((entry) => typeof entry !== 'string'))) {
      throw invalidParams('排除同步的路径必须是字符串数组')
    }
    return planner.setScope({
      identityKey,
      ...(include !== undefined ? { include: include as string[] } : {}),
      ...(exclude !== undefined ? { exclude: exclude as string[] } : {}),
    })
  })

  orca.panels.handle('scope.getUnsyncedPage', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法读取未同步文件')
    const path = input?.path as unknown
    if (path !== undefined && typeof path !== 'string') {
      throw invalidParams('未同步目录路径必须是字符串')
    }
    return planner.getUnsyncedPage({
      identityKey,
      ...(typeof path === 'string' ? { path } : {}),
      offset: typeof input?.offset === 'number' ? input.offset : 0,
      limit: typeof input?.limit === 'number' ? input.limit : 100,
    })
  })

  orca.panels.handle('residue.clean', async (input) => {
    await refreshSettings()
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法清理云端旧副本')
    if (input?.confirm !== true) throw invalidParams('清理云端旧副本需要显式确认')
    const paths = input?.paths as unknown
    if (!Array.isArray(paths) || paths.some((entry) => typeof entry !== 'string')) {
      throw invalidParams('待清理的云端旧副本路径必须是字符串数组')
    }
    const job = await planner.cleanResidue({
      identityKey,
      paths: paths as string[],
      confirm: true,
    })
    await updateStatusBar()
    return job
  })

  orca.panels.handle('residue.include', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法纳入同步')
    const paths = input?.paths as unknown
    if (!Array.isArray(paths) || paths.some((entry) => typeof entry !== 'string')) {
      throw invalidParams('要纳入同步的路径必须是字符串数组')
    }
    return planner.includeResidue({ identityKey, paths: paths as string[] })
  })

  orca.panels.handle('cleanup.cleanLocal', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法清理本机旧副本')
    if (input?.confirm !== true) throw invalidParams('清理本机旧副本需要显式确认')
    const path = typeof input?.path === 'string' ? input.path : ''
    if (!path) throw invalidParams('缺少要清理的本机旧副本路径')
    const result = await planner.cleanLocalOldCopy({ identityKey, path, confirm: true })
    await updateStatusBar()
    return result
  })

  orca.panels.handle('cleanup.keepLocal', async (input) => {
    const identityKey = typeof input?.identityKey === 'string' ? input.identityKey.trim() : ''
    if (!identityKey) throw invalidParams('缺少 Bot 标识，无法保留本机旧副本')
    const path = typeof input?.path === 'string' ? input.path : ''
    if (!path) throw invalidParams('缺少要保留的本机旧副本路径')
    const cleanupId = typeof input?.cleanupId === 'string' ? input.cleanupId : ''
    if (!cleanupId) throw invalidParams('缺少清理事件标识，无法保留本机旧副本')
    return planner.keepLocalOldCopy({ identityKey, path, cleanupId })
  })

  orca.panels.handle('pending.cancel', async (input) => {
    const result = await planner.cancelPending(input.opId)
    await updateStatusBar()
    return result
  })

  orca.panels.handle('pending.dismissLastResult', async () => planner.dismissLastResult())

  orca.panels.handle('pending.triggerSafeRestart', async (input) => {
    if (input?.confirm !== true) {
      throw Object.assign(new Error('安全重启需要显式确认'), { code: 'invalid_params' })
    }
    const result = await planner.triggerSafeRestart()
    return result
  })

  orca.commands.register('botSync.refresh', async () => {
    await refreshSettings()
    const job = await planner.refresh(false)
    await updateStatusBar()
    if (job.status === 'failed') return `刷新失败：${job.error?.message ?? '未知错误'}`
    const bots = job.result?.bots ?? []
    const pending = job.result?.pendingOps.length ?? 0
    return `Bot 同步：${bots.length} 个 Bot，${pending} 项待重启生效`
  })

  orca.commands.register('botSync.showStatus', async () => {
    await refreshSettings()
    const pendingOps = loadQueue(queuePath).ops
    const lastResult: ApplyHelperResult | null = readLastApplyResult(resultPath)
    const lines = [
      `仓库：${settings.owner && settings.repo ? `${settings.owner}/${settings.repo}@${settings.branch}` : '未配置'}`,
      `待应用：${pendingOps.length} 项`,
    ]
    for (const op of pendingOps) lines.push(`  · ${op.summary}`)
    if (lastResult) {
      lines.push(`上次应用：${lastResult.status}（${lastResult.appliedCount} 项）`)
      if (lastResult.backupPath) lines.push(`  备份：${lastResult.backupPath}`)
    }
    return lines.join('\n')
  })

  orca.commands.register('botSync.checkHealth', async () => {
    const git = await planner.checkGit()
    const magpie = await planner.probeMagpie()
    const protection = await secretProtection()
    return [
      `Git：${git.available ? (git.version ?? '可用') : '未安装'}`,
      `Magpie：${magpie.found ? magpie.baseUrl : '未探测到'}（来源 ${magpie.source}）`,
      `钥匙串：${protection === 'os-keyring' ? '受系统钥匙串保护' : '不可用'}`,
    ].join('\n')
  })

  const settingsListener = orca.settings.onDidChange(({ key }) => {
    if (!['owner', 'repo', 'branch', 'folder'].includes(key)) return
    targetEpoch++
    // Abort before queued refreshSettings runs. A settings change can happen while credentials,
    // remote verification, or a route push is awaiting I/O, so waiting for the serialized callback
    // would leave the old target active during that window.
    const hadAuthorization = Boolean(authorizedTarget || routesSync?.getState().enabled)
    abortRoutesImmediately()
    if (hadAuthorization) {
      void serialize(async () => {
        await orca.storage.set('workerRoutesSyncEnabled', false)
        await refreshSettings()
      })
    } else {
      void serialize(refreshSettings)
    }
  })
  void settingsQueue.then(updateStatusBar)
  return async () => {
    stopped = true
    settingsListener.dispose()
    if (routesWatch) clearInterval(routesWatch)
    await routesSync?.dispose()
  }
}
