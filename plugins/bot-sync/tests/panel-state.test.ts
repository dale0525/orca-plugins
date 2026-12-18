import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  createInitialState,
  createDiffState,
  createDuplicateState,
  reduce,
  selectCanTriggerRestart,
  selectCleanupGate,
  selectDiffTabCounts,
  selectDuplicateActionSummary,
  selectDuplicateBusy,
  selectDuplicateCopy,
  selectDuplicateRemoveDirs,
  selectDuplicateResolvedNotice,
  selectDuplicateSubmitGate,
  selectFilterCounts,
  selectManualPort,
  selectResidueCleanGate,
  selectResidueCleanedNotice,
  selectResidueConfirmGroups,
  selectScopeSkillsExcluded,
  selectSelectionSummary,
  selectSubmitGate,
  selectVisibleBots,
  selectVisibleResult,
  hasFormErrors,
  listAvatarKey,
  selectHeadersDirty,
  validateConfigForm,
  validateHeaderRows,
  UNSYNCED_PAGE_SIZE,
  type Bootstrap,
  type DiffOverview,
  type DuplicateComparePayload,
  type DuplicateOverviewPayload,
  type PanelState,
} from '../src/panel/state.ts'
import { renderPanel } from '../src/panel/render.ts'
import { describeError } from '../src/panel/errors.ts'
import type { AvatarDescriptor, BotListItem, CleanupPrompt, DuplicateCopySummary, FileDiffItem, LocalHttpMcpHeaderInfo, McpServerDiff, MetaFieldDiff, PendingOp, ResidueGroup, ScopeSummary, SoulHunk, SyncScope, UnsyncedGroup } from '../src/shared/types.ts'

function avatar(overrides: Partial<AvatarDescriptor> = {}): AvatarDescriptor {
  return {
    kind: 'mascot',
    value: 'mascot:R3',
    color: '#b5e3d8',
    outfit: 'detective',
    revision: 1,
    ...overrides,
  }
}

function bot(overrides: Partial<BotListItem> = {}): BotListItem {
  return {
    identityKey: 'k1',
    name: 'Review Bot',
    description: 'Reviews pull requests for correctness.',
    specialty: 'Reviews pull requests for correctness.',
    presence: 'both',
    enabledLocally: true,
    status: 'modified',
    localFolder: 'review-bot',
    remoteSlug: 'review-bot-01234567',
    avatar: avatar(),
    diffCounts: { soulHunks: 1, filesChanged: 2, metaFields: 1, avatarChanged: false, mcpServers: 1 },
    ...overrides,
  }
}

function pendingOp(overrides: Partial<PendingOp> = {}): PendingOp {
  return {
    id: 'op-1',
    kind: 'create-bot',
    identityKey: 'k2',
    botName: 'Remote Bot',
    targetFolder: 'remote-bot',
    summary: '在本机创建 Bot「Remote Bot」',
    createdAt: 1_700_000_000_000,
    ...overrides,
  }
}

function bootstrap(overrides: Partial<Bootstrap> = {}): Bootstrap {
  return {
    configured: true,
    config: { owner: 'octo-org', repo: 'bots-repo', branch: 'main', folder: '' },
    tokenConfigured: true,
    secretProtection: 'os-keyring',
    git: { available: true, version: 'git version 2.45.0' },
    magpie: { found: true, baseUrl: 'http://127.0.0.1:43123', source: 'gateway-live' },
    lastSyncAt: 1_700_000_000_000,
    repoHeadSha: 'abcdef0123456789',
    bots: [bot()],
    pendingOps: [],
    lastApplyResult: null,
    activeJob: null,
    conflict: { active: false },
    ...overrides,
  }
}

function hunk(overrides: Partial<SoulHunk> = {}): SoulHunk {
  return {
    id: 'h0:abc12345',
    oldStart: 1,
    oldCount: 2,
    newStart: 1,
    newCount: 2,
    header: '@@ -1,2 +1,2 @@',
    lines: [
      { kind: 'remove', oldLine: 1, text: 'Old description' },
      { kind: 'add', newLine: 1, text: 'New description' },
      { kind: 'context', oldLine: 2, newLine: 2, text: 'Body text' },
    ],
    ...overrides,
  }
}

function fileItem(overrides: Partial<FileDiffItem> = {}): FileDiffItem {
  return {
    relPath: 'skills/review/SKILL.md',
    category: 'skill',
    change: 'modified',
    localSize: 2048,
    remoteSize: 4096,
    localSha256: 'a'.repeat(64),
    remoteSha256: 'b'.repeat(64),
    isBinary: false,
    isLargeText: false,
    ...overrides,
  }
}

function metaItem(overrides: Partial<MetaFieldDiff> = {}): MetaFieldDiff {
  return {
    field: 'launch.model',
    label: '模型',
    localValue: 'provider/model-a',
    remoteValue: 'provider/model-b',
    requiresRestart: true,
    ...overrides,
  }
}

function mcpItem(overrides: Partial<McpServerDiff> = {}): McpServerDiff {
  return {
    serverName: 'magpie',
    change: 'modified',
    localLogical: { url: 'magpie://local/mcp/magpie/hub' },
    remoteLogical: { url: 'magpie://local/mcp/magpie/hub' },
    resolvedRemotePreview: null,
    warnings: [{ serverName: 'magpie', kind: 'magpie-unresolved', detail: '未探测到本机 magpie 端口' }],
    ...overrides,
  }
}

function overview(overrides: Partial<DiffOverview> = {}): DiffOverview {
  return {
    identityKey: 'k1',
    name: 'Review Bot',
    soul: {
      identical: false,
      eolOnlyDifference: false,
      hasBareCrWarning: false,
      totalHunks: 1,
      offset: 0,
      hunks: [hunk()],
    },
    files: { total: 1, offset: 0, limit: 50, items: [fileItem()] },
    meta: { items: [metaItem()] },
    avatar: {
      changed: true,
      local: avatar(),
      remote: avatar({ kind: 'upload', value: 'upload:0123456789abcdef', revision: 2, byteLength: 48_000, sha256: 'c'.repeat(64) }),
    },
    mcp: {
      items: [mcpItem()],
      magpie: { found: false, baseUrl: null, source: 'none', warning: '未探测到本机 magpie 端口' },
      localHttpServers: [],
    },
    ...overrides,
  }
}

function scopeSummary(overrides: Partial<ScopeSummary> = {}): ScopeSummary {
  return { defaultInclude: ['skills', 'corpus'], include: [], exclude: [], ...overrides }
}

function scopeOverview(
  overrides: {
    summary?: Partial<ScopeSummary>
    changed?: boolean
    conflict?: boolean
    defaultDirection?: 'remote-to-local' | 'local-to-remote' | 'skip'
    local?: SyncScope
    remote?: SyncScope
  } = {},
): NonNullable<DiffOverview['scope']> {
  const summary = scopeSummary(overrides.summary)
  const local: SyncScope = overrides.local ?? {
    schemaVersion: 1,
    include: [...summary.include],
    exclude: [...summary.exclude],
  }
  const remote: SyncScope = overrides.remote ?? { schemaVersion: 1, include: [], exclude: [] }
  const changed = overrides.changed ?? JSON.stringify(local) !== JSON.stringify(remote)
  const conflict = overrides.conflict ?? false
  const defaultDirection =
    overrides.defaultDirection ?? (conflict ? 'skip' : changed ? 'local-to-remote' : 'skip')
  return { summary, diff: { changed, local, remote, conflict, defaultDirection } }
}

function unsyncedGroup(overrides: Partial<UnsyncedGroup> = {}): UnsyncedGroup {
  return { path: 'references', kind: 'dir', fileCount: 12, totalBytes: 88 * 1024, ...overrides }
}

function residueGroup(overrides: Partial<ResidueGroup> = {}): ResidueGroup {
  return { path: 'references/old', kind: 'dir', fileCount: 14, totalBytes: 64 * 1024, ...overrides }
}

function cleanupPrompt(overrides: Partial<CleanupPrompt> = {}): CleanupPrompt {
  return {
    path: 'references',
    cleanupId: 'cl-1',
    cleanedAt: '2026-12-01T08:00:00.000Z',
    localFileCount: 6,
    newOrModifiedCount: 0,
    safe: true,
    coarse: false,
    ...overrides,
  }
}

function configured(): PanelState {
  return reduce(createInitialState(), { type: 'bootstrap/loaded', bootstrap: bootstrap() })
}

function inDiff(overrides: Partial<DiffOverview> = {}): PanelState {
  const opened = reduce(configured(), {
    type: 'diff/open',
    identityKey: 'k1',
    name: 'Review Bot',
    specialty: 'Reviews pull requests for correctness.',
  })
  return reduce(opened, { type: 'diff/overview', overview: overview(overrides) })
}

test('a fresh install opens on onboarding until a repository is saved', () => {
  const fresh = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      configured: false,
      config: { owner: '', repo: '', branch: 'main', folder: '' },
      tokenConfigured: false,
      bots: [],
      lastSyncAt: null,
      repoHeadSha: null,
    }),
  })
  assert.equal(fresh.phase, 'ready')
  assert.equal(fresh.view, 'onboarding')
  assert.equal(fresh.form.owner, '')
  const onboarding = renderPanel(fresh)
  assert.match(onboarding, /同步仓库/)
  assert.match(onboarding, /测试连接/)
  assert.match(onboarding, /保存并同步/)
  assert.match(onboarding, /私有仓库/)

  const typed = reduce(fresh, { type: 'form/field', field: 'owner', value: 'octo-org' })
  assert.equal(typed.form.owner, 'octo-org')
  assert.equal(typed.formDirty, true)

  const saved = reduce(typed, {
    type: 'form/saved',
    config: { owner: 'octo-org', repo: 'bots-repo', branch: 'main', folder: 'bots' },
    tokenConfigured: true,
  })
  assert.equal(saved.configured, true)
  assert.equal(saved.formDirty, false)
  assert.equal(saved.form.token, '', 'the typed PAT is never kept in the form after saving')

  const listed = reduce(saved, { type: 'bootstrap/loaded', bootstrap: bootstrap() })
  assert.equal(listed.view, 'list')
  assert.match(renderPanel(listed), /Review Bot/)
})

test('a bootstrap that reports a running job restores its progress bar', () => {
  const resumed = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      activeJob: { jobId: 'refresh-42', status: 'running', phase: 'fetching', percent: 42, message: '正在拉取远端' },
    }),
  })
  assert.deepEqual(resumed.job, {
    jobId: 'refresh-42',
    status: 'running',
    phase: 'fetching',
    percent: 42,
    message: '正在拉取远端',
  })
  assert.equal(resumed.jobAwaitingRequest, false)
  assert.match(renderPanel(resumed), /正在拉取远端 42%/, 'the progress bar comes back after a reload')

  const idle = reduce(createInitialState(), { type: 'bootstrap/loaded', bootstrap: bootstrap() })
  assert.equal(idle.job, null)
})

test('the master list filters by status and keyword', () => {
  const state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [
        bot(),
        bot({
          identityKey: 'k2',
          name: 'Remote Only',
          presence: 'remote-only',
          enabledLocally: false,
          status: 'remote-only',
          localFolder: undefined,
          diffCounts: { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 },
        }),
        bot({
          identityKey: 'k3',
          name: 'Local Only',
          presence: 'local-only',
          status: 'local-only',
          remoteSlug: undefined,
          diffCounts: { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 },
        }),
      ],
    }),
  })
  assert.deepEqual(selectFilterCounts(state), { all: 3, diff: 1, 'remote-only': 1, 'local-only': 1, pending: 0 })
  assert.equal(selectVisibleBots(state).length, 3)

  const searched = reduce(state, { type: 'query', query: 'local' })
  assert.deepEqual(
    selectVisibleBots(searched).map((entry) => entry.name),
    ['Local Only'],
  )

  const remoteOnly = reduce(state, { type: 'filter', filter: 'remote-only' })
  assert.deepEqual(
    selectVisibleBots(remoteOnly).map((entry) => entry.name),
    ['Remote Only'],
  )
  const rendered = renderPanel(remoteOnly)
  assert.match(rendered, /Remote Only/)
  assert.doesNotMatch(rendered, /Local Only/)

  const empty = renderPanel(reduce(remoteOnly, { type: 'query', query: 'nothing-matches' }))
  assert.match(empty, /没有匹配的 Bot/)
})

test('the diff view keeps four tabs with their own counts and directions', () => {
  const state = inDiff()
  assert.equal(state.view, 'diff')
  assert.ok(state.diff)
  assert.deepEqual(selectDiffTabCounts(state.diff), { soul: 1, files: 1, meta: 2, mcp: 1 })
  assert.deepEqual(selectSelectionSummary(state.diff), { hot: 0, push: 0, cold: 0, selected: 0 })
  assert.equal(selectSubmitGate(state).ok, false, 'nothing selected yet')
  assert.equal(selectSubmitGate(state).reason, '请至少选择一项变更方向')

  const soulPulled = reduce(state, { type: 'diff/direction', scope: 'soul', id: 'h0:abc12345', direction: 'remote-to-local' })
  assert.ok(soulPulled.diff)
  assert.equal(soulPulled.diff.soul.choices['h0:abc12345'], 'remote-to-local')
  assert.equal(selectSelectionSummary(soulPulled.diff).hot, 1)

  const allLocal = reduce(state, { type: 'diff/preset', preset: 'local-to-remote' })
  assert.ok(allLocal.diff)
  assert.deepEqual(selectSelectionSummary(allLocal.diff), { hot: 0, push: 5, cold: 0, selected: 5 })
  assert.equal(allLocal.diff.avatar.choice, 'local-to-remote')

  const skipped = reduce(allLocal, { type: 'diff/preset', preset: 'skip' })
  assert.ok(skipped.diff)
  assert.deepEqual(selectSelectionSummary(skipped.diff), { hot: 0, push: 0, cold: 0, selected: 0 })

  const files = reduce(state, { type: 'diff/tab', tab: 'files' })
  const filesHtml = renderPanel(files)
  assert.match(filesHtml, /skills\/review\/SKILL\.md/)
  assert.match(filesHtml, /展开 Diff/)
  assert.match(filesHtml, /data-action="direction"/)

  const meta = reduce(state, { type: 'diff/tab', tab: 'meta' })
  const metaHtml = renderPanel(meta)
  assert.match(metaHtml, /需重启/)
  assert.match(metaHtml, /data-action="meta-direction"/)
  assert.match(metaHtml, /data-action="avatar-direction"/)

  const mcp = reduce(state, { type: 'diff/tab', tab: 'mcp' })
  const mcpHtml = renderPanel(mcp)
  assert.match(mcpHtml, /未探测到本机 Magpie 端口/)
  assert.match(mcpHtml, /data-action="manual-port"/)

  const withPort = reduce(reduce(mcp, { type: 'diff/manual-port', value: '43123' }), {
    type: 'diff/direction',
    scope: 'mcp',
    id: 'magpie',
    direction: 'remote-to-local',
  })
  assert.equal(selectManualPort(withPort), 43123)
  assert.equal(selectManualPort(reduce(withPort, { type: 'diff/manual-port', value: '70000' })), null)
})

test('changing the first paragraph is submitted like any other hunk, with no identity gate', () => {
  const state = inDiff()
  const pulled = reduce(state, { type: 'diff/direction', scope: 'soul', id: 'h0:abc12345', direction: 'remote-to-local' })
  assert.ok(pulled.diff)
  assert.equal(selectSubmitGate(pulled).ok, true)
  assert.doesNotMatch(renderPanel(pulled), /我已确认接受该身份描述变更/)
  assert.doesNotMatch(renderPanel(pulled), /identity 描述/)
})

test('deleting a local bot and restarting Orca both need a second confirmation', () => {
  const state = configured()
  const asked = reduce(state, { type: 'delete/expand', identityKey: 'k1' })
  assert.equal(asked.deleteConfirm, 'k1')
  const confirmHtml = renderPanel(asked)
  assert.match(confirmHtml, /确认从本机删除「Review Bot」/)
  assert.match(confirmHtml, /不会<\/strong>删除远端仓库/)
  assert.match(confirmHtml, /data-action="delete-confirm"/)

  const cancelled = reduce(asked, { type: 'delete/expand', identityKey: null })
  assert.equal(cancelled.deleteConfirm, null)

  const remote = reduce(state, { type: 'remote-delete/expand', identityKey: 'k1' })
  assert.equal(remote.remoteDeleteConfirm, 'k1')
  assert.match(renderPanel(remote), /确认从远端仓库移除「Review Bot」/)

  assert.equal(reduce(state, { type: 'restart/open' }).restart.open, false, 'no queued change, no restart dialog')

  const queued = reduce(state, { type: 'pending/replaced', pendingOps: [pendingOp()] })
  assert.equal(selectCanTriggerRestart(queued), true)
  assert.match(renderPanel(queued), /1 项变更待安全重启生效/)

  const opened = reduce(queued, { type: 'restart/open' })
  assert.equal(opened.restart.open, true)
  const modal = renderPanel(opened)
  assert.match(modal, /role="dialog"/)
  assert.match(modal, /安全重启会优雅关闭 Orca/)
  assert.match(modal, /我已知晓，立即安全重启并应用/)
  assert.match(modal, /data-action="restart-confirm" disabled/)

  const armed = reduce(opened, { type: 'restart/confirmed', confirmed: true })
  assert.doesNotMatch(renderPanel(armed), /data-action="restart-confirm" disabled/)

  const drained = reduce(armed, { type: 'pending/replaced', pendingOps: [] })
  assert.equal(drained.restart.open, false, 'an emptied queue closes the dialog')
  assert.equal(selectCanTriggerRestart(drained), false)
})

test('job progress is deduplicated by job id and failures surface as errors', () => {
  const awaiting = reduce(configured(), {
    type: 'job/started',
    job: { jobId: 'refresh-pending', status: 'running', message: '正在刷新…' },
    awaiting: true,
  })
  const adopted = reduce(awaiting, { type: 'job/progress', jobId: 'job-real', phase: 'fetching', percent: 18 })
  assert.equal(adopted.job?.jobId, 'job-real', 'progress from the in-flight request is adopted')
  assert.equal(adopted.job?.percent, 18)

  const started = reduce(configured(), {
    type: 'job/started',
    job: { jobId: 'job-1', status: 'running', message: '正在刷新远端与本机差异…' },
  })
  assert.match(renderPanel(started), /role="progressbar"/)

  const other = reduce(started, { type: 'job/progress', jobId: 'job-2', phase: 'pushing', percent: 90 })
  assert.equal(other.job?.percent, undefined, 'progress from another job is ignored')

  const mine = reduce(started, { type: 'job/progress', jobId: 'job-1', phase: 'pushing', percent: 64 })
  assert.equal(mine.job?.percent, 64)
  assert.equal(mine.job?.phase, 'pushing')
  assert.match(renderPanel(mine), /正在推送远端 64%/)

  const ignoredFinish = reduce(mine, { type: 'job/finished', jobId: 'job-2', status: 'done' })
  assert.equal(ignoredFinish.job?.status, 'running')

  const done = reduce(mine, { type: 'job/finished', jobId: 'job-1', status: 'done' })
  assert.equal(done.job?.status, 'done')
  assert.doesNotMatch(renderPanel(done), /role="progressbar"/)

  const failed = reduce(
    reduce(done, { type: 'error', error: { code: 'auth_failed', message: 'PAT 无效' } }),
    { type: 'job/started', job: { jobId: 'job-3', status: 'running' } },
  )
  const withFailure = reduce(failed, { type: 'job/finished', jobId: 'job-3', status: 'failed' })
  assert.equal(withFailure.job?.status, 'failed')

  const errored = reduce(configured(), {
    type: 'error',
    error: { code: 'network_error', message: '网络不可达', retry: 'refresh' },
  })
  const html = renderPanel(errored)
  assert.match(html, /同步失败（network_error）/)
  assert.match(html, /网络不可达/)
  assert.match(html, /data-action="error-retry"/)
})

test('a conflict and the last apply result are shown once and can be dismissed', () => {
  const conflicted = reduce(configured(), {
    type: 'bots/replaced',
    bots: [bot()],
    conflict: { active: true, message: '远端分支与本地缓存分叉' },
  })
  const conflictHtml = renderPanel(conflicted)
  assert.match(conflictHtml, /检测到 Git 冲突/)
  assert.match(conflictHtml, /data-action="resolve-conflict"/)
  assert.doesNotMatch(renderPanel(reduce(conflicted, { type: 'conflict/dismiss' })), /检测到 Git 冲突/)

  const result = {
    jobId: 'apply-1',
    status: 'succeeded' as const,
    appliedCount: 2,
    appliedSummaries: ['在本机创建 Bot「Remote Bot」'],
    backupPath: '/tmp/profile-state.db.backup.1-bot-sync-apply-1.db',
    finishedAt: 1_700_000_100_000,
  }
  const applied = reduce(configured(), { type: 'result/replaced', result })
  assert.deepEqual(selectVisibleResult(applied), result)
  assert.match(renderPanel(applied), /上次安全重启应用成功 · 2 项/)

  const dismissed = reduce(applied, { type: 'result/dismissed' })
  assert.equal(selectVisibleResult(dismissed), null)
  assert.doesNotMatch(renderPanel(dismissed), /上次安全重启应用成功/)
})

test('a running job blocks a second submission', () => {
  const state = reduce(inDiff(), { type: 'diff/preset', preset: 'remote-to-local' })
  assert.equal(selectSubmitGate(state).ok, true)
  const busy = reduce(state, { type: 'job/started', job: { jobId: 'job-9', status: 'running' } })
  const gate = selectSubmitGate(busy)
  assert.equal(gate.ok, false)
  assert.match(gate.reason ?? '', /另一个同步任务/)
})

test('a duplicate-name Bot shows a conflict with every path and disables its actions', () => {
  const dup = bot({
    status: 'duplicate',
    duplicate: { localFolders: ['twin-a', 'twin-b'], remoteDirs: ['bots/twin-c'] },
  })
  const state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({ bots: [dup] }),
  })
  const html = renderPanel(state)
  assert.match(html, /重名冲突/)
  assert.match(html, /本机 twin-a/)
  assert.match(html, /本机 twin-b/)
  assert.match(html, /远端 bots\/twin-c/)
  assert.doesNotMatch(html, /data-action="view-diff"/)
  assert.match(html, /data-action="toggle-bot"[^>]*disabled/)
  const filtered = reduce(state, { type: 'filter', filter: 'diff' })
  assert.equal(selectVisibleBots(filtered).length, 1, 'the duplicate is visible under the diff filter')
})

test('every view renders and hostile text never becomes markup', () => {
  const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>'
  const state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [bot({ name: hostile, description: hostile, specialty: hostile })],
      pendingOps: [pendingOp({ botName: hostile, summary: hostile })],
    }),
  })
  const listHtml = renderPanel(state)
  assert.doesNotMatch(listHtml, /<img src=x/)
  assert.doesNotMatch(listHtml, /<script>alert/)
  assert.match(listHtml, /&lt;img src=x/)
  assert.match(listHtml, /&lt;script&gt;alert/)

  const opened = reduce(state, { type: 'restart/open' })
  const modalHtml = renderPanel(opened)
  assert.match(modalHtml, /&lt;script&gt;alert/)
  assert.doesNotMatch(modalHtml, /<script>alert/)

  const diffState = createDiffState({ identityKey: 'k1', name: hostile, specialty: hostile })
  const diffHtml = renderPanel({ ...state, view: 'diff', diff: diffState })
  assert.doesNotMatch(diffHtml, /<script>alert/)
  assert.match(diffHtml, /&lt;script&gt;alert/)

  const onboarding = renderPanel(
    reduce(createInitialState(), {
      type: 'bootstrap/loaded',
      bootstrap: bootstrap({ configured: false, config: { owner: '', repo: '', branch: 'main', folder: '' } }),
    }),
  )
  assert.match(onboarding, /已安全存入系统钥匙串/)
  assert.match(onboarding, /GitHub 访问令牌/)

  const failed = renderPanel({ ...createInitialState(), phase: 'failed', fatal: 'boom' })
  assert.match(failed, /无法读取同步状态/)

  const loading = renderPanel(createInitialState())
  assert.match(loading, /正在读取同步状态/)
})

test('the meta tab keeps the avatar section when only the avatar changed', () => {
  const state = inDiff({
    meta: { items: [] },
    avatar: {
      changed: true,
      local: avatar(),
      remote: avatar({ kind: 'upload', value: 'upload:0123456789abcdef', revision: 2 }),
    },
  })
  assert.ok(state.diff)
  assert.deepEqual(selectDiffTabCounts(state.diff), { soul: 1, files: 1, meta: 1, mcp: 1 })
  const meta = reduce(state, { type: 'diff/tab', tab: 'meta' })
  const html = renderPanel(meta)
  assert.match(html, /data-action="avatar-direction"/)
  assert.match(html, /元数据双端一致/)
  assert.match(html, /头像/)
})

test('a local-to-remote metadata choice counts towards the push summary', () => {
  const state = inDiff()
  const pushed = reduce(state, {
    type: 'diff/meta-direction',
    field: 'launch.model',
    direction: 'local-to-remote',
  })
  assert.ok(pushed.diff)
  const summary = selectSelectionSummary(pushed.diff)
  assert.equal(summary.push, 1)
  assert.equal(summary.selected, 1)
  assert.equal(selectSubmitGate(pushed).ok, true)
})

test('the master checkbox follows the pending queue instead of presence alone', () => {
  const create = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [
        bot({
          presence: 'remote-only',
          enabledLocally: false,
          status: 'pending-create',
          localFolder: undefined,
          pendingOpKind: 'create-bot',
          pendingOpId: 'op-create',
        }),
      ],
    }),
  })
  const createHtml = renderPanel(create)
  const createBox = createHtml.match(/<input type="checkbox" data-action="toggle-bot"[^>]*>/)?.[0]
  assert.ok(createBox)
  assert.match(createBox, /checked/, 'a queued create is shown as checked')

  const pendingDelete = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [
        bot({
          presence: 'both',
          enabledLocally: true,
          status: 'pending-delete',
          pendingOpKind: 'delete-bot',
          pendingOpId: 'op-delete',
        }),
      ],
    }),
  })
  const deleteHtml = renderPanel(pendingDelete)
  const deleteBox = deleteHtml.match(/<input type="checkbox" data-action="toggle-bot"[^>]*>/)?.[0]
  assert.ok(deleteBox)
  assert.doesNotMatch(deleteBox, /checked/, 'a queued delete is shown as unchecked')

  const localOnly = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [
        bot({
          presence: 'local-only',
          status: 'local-only',
          remoteSlug: undefined,
          diffCounts: { soulHunks: 0, filesChanged: 0, metaFields: 0, avatarChanged: false, mcpServers: 0 },
        }),
      ],
    }),
  })
  const localHtml = renderPanel(localOnly)
  assert.doesNotMatch(localHtml, /data-action="view-diff"/, 'local-only Bots offer publish, not a diff')
  assert.match(localHtml, /data-action="publish"/)
})

test('the config form refuses an empty or unsafe repository before any request', () => {
  const empty = validateConfigForm({ owner: '', repo: '', branch: 'main', folder: '', token: '' })
  assert.equal(hasFormErrors(empty), true)
  const onboarding = reduce(
    reduce(createInitialState(), {
      type: 'bootstrap/loaded',
      bootstrap: bootstrap({
        configured: false,
        config: { owner: '', repo: '', branch: 'main', folder: '' },
        bots: [],
        tokenConfigured: false,
      }),
    }),
    { type: 'form/errors', errors: empty },
  )
  const html = renderPanel(onboarding)
  assert.match(html, /aria-invalid="true"/)
  assert.match(html, /请填写合法的 GitHub 用户名或组织名/)
  assert.match(html, /请修正表单/)
  // The inputs stop at the same lengths the manifest declares.
  assert.match(html, /data-field="owner"[^>]*maxlength="100"|maxlength="100"[^>]*data-field="owner"/)
  assert.match(html, /data-field="repo"[^>]*maxlength="100"|maxlength="100"[^>]*data-field="repo"/)
  assert.match(html, /data-field="branch"[^>]*maxlength="128"|maxlength="128"[^>]*data-field="branch"/)
  assert.match(html, /data-field="folder"[^>]*maxlength="256"|maxlength="256"[^>]*data-field="folder"/)

  const unsafe = validateConfigForm({
    owner: 'example',
    repo: 'bots',
    branch: '--upload-pack=evil',
    folder: '../../outside',
    token: '',
  })
  assert.ok(unsafe.branch)
  assert.ok(unsafe.folder)

  const valid = validateConfigForm({ owner: 'example', repo: 'bots', branch: 'main', folder: 'bots', token: '' })
  assert.equal(hasFormErrors(valid), false)
})

// --- avatars and line-ending previews -----------------------------------------------------------

test('a list avatar is an <img> once its object URL is known and a badge until then', () => {
  const plain = renderPanel(configured())
  assert.doesNotMatch(plain, /bs-avatar-photo/, 'nothing is loaded on the first render')
  assert.match(plain, /bs-avatar bs-avatar-sm bs-avatar-mascot/)

  const loaded = reduce(configured(), {
    type: 'avatar/list-urls',
    urls: { 'mascot:R3:#b5e3d8': 'blob:demo-mascot' },
  })
  const html = renderPanel(loaded)
  assert.match(html, /<img class="bs-avatar bs-avatar-sm bs-avatar-photo" src="blob:demo-mascot" alt="">/)
  assert.doesNotMatch(html, /bs-avatar-mascot/, 'the text badge is replaced, not doubled')
})

test('the list avatar cache survives opening and closing a diff', () => {
  const key = 'mascot:R3:#b5e3d8'
  const loaded = reduce(configured(), { type: 'avatar/list-urls', urls: { [key]: 'blob:demo-mascot' } })
  const opened = reduce(loaded, {
    type: 'diff/open',
    identityKey: 'k1',
    name: 'Review Bot',
    specialty: 'Reviews pull requests for correctness.',
  })
  assert.deepEqual(opened.listAvatarUrls, { [key]: 'blob:demo-mascot' })

  const withDiffAvatar = reduce(opened, { type: 'diff/avatar-url', side: 'remote', url: 'blob:diff-remote' })
  assert.equal(withDiffAvatar.diff?.avatar.urls.remote, 'blob:diff-remote')
  assert.deepEqual(withDiffAvatar.listAvatarUrls, { [key]: 'blob:demo-mascot' }, 'the two caches are separate')

  const closed = reduce(withDiffAvatar, { type: 'diff/close' })
  assert.equal(closed.diff, null)
  assert.deepEqual(closed.listAvatarUrls, { [key]: 'blob:demo-mascot' }, 'closing a diff keeps list avatars')
})

test('an upload avatar is keyed by content and side', () => {
  const remoteOnly = bot({
    presence: 'remote-only',
    enabledLocally: false,
    avatar: { kind: 'upload', value: 'upload:0123456789abcdef', color: null, outfit: null, revision: 2, sha256: 'c'.repeat(64) },
  })
  assert.equal(listAvatarKey(remoteOnly.identityKey, remoteOnly.presence, remoteOnly.avatar), `upload:k1:remote:${'c'.repeat(64)}`)
  assert.equal(listAvatarKey('k2', 'both', remoteOnly.avatar), `upload:k2:local:${'c'.repeat(64)}`)
  assert.equal(listAvatarKey('k2', 'local-only', bot().avatar), 'mascot:R3:#b5e3d8')
  assert.equal(listAvatarKey('k2', 'both', { kind: 'emoji', value: '🚀', color: null, outfit: null, revision: 1 }), null)
})

test('a zero-hunk text preview explains the line endings instead of showing "0 个差异块"', () => {
  const opened = reduce(inDiff(), { type: 'diff/tab', tab: 'files' })
  const previewed = reduce(opened, {
    type: 'diff/preview',
    relPath: 'skills/review/SKILL.md',
    preview: {
      kind: 'text-diff',
      relPath: 'skills/review/SKILL.md',
      totalHunks: 0,
      offset: 0,
      hunks: [],
      truncatedByByteBudget: false,
      eolOnlyDifference: true,
      localEol: 'LF',
      remoteEol: 'LF',
      localTrailingNewline: true,
      remoteTrailingNewline: false,
      localHasBom: false,
      remoteHasBom: false,
    },
  })
  const html = renderPanel(previewed)
  assert.match(html, /没有文本内容差异/)
  assert.match(html, /文件末尾换行符不同/)
  assert.match(html, /本机有末尾换行 ↔ 远端无末尾换行/)
  assert.doesNotMatch(html, /共 0 个差异块/)
})

test('a zero-hunk preview names CRLF/LF and BOM differences too', () => {
  const opened = reduce(inDiff(), { type: 'diff/tab', tab: 'files' })
  const previewed = reduce(opened, {
    type: 'diff/preview',
    relPath: 'skills/review/SKILL.md',
    preview: {
      kind: 'text-diff',
      relPath: 'skills/review/SKILL.md',
      totalHunks: 0,
      offset: 0,
      hunks: [],
      truncatedByByteBudget: false,
      eolOnlyDifference: true,
      localEol: 'CRLF',
      remoteEol: 'LF',
      localTrailingNewline: true,
      remoteTrailingNewline: true,
      localHasBom: true,
      remoteHasBom: false,
    },
  })
  const html = renderPanel(previewed)
  assert.match(html, /行尾换行符不同（本机 CRLF ↔ 远端 LF）/)
  assert.match(html, /UTF-8 BOM 不同（本机有 BOM ↔ 远端无 BOM）/)
  assert.doesNotMatch(html, /共 0 个差异块/)
})

test('a SOUL.md that differs only in line endings never falls into a skeleton', () => {
  const opened = inDiff({
    soul: {
      identical: false,
      eolOnlyDifference: true,
      hasBareCrWarning: false,
      totalHunks: 0,
      offset: 0,
      hunks: [],
    },
  })
  const html = renderPanel(opened)
  assert.doesNotMatch(html, /bs-skeleton/, 'a finished, empty diff must not look like it is still loading')
  assert.match(html, /没有需要合并的文本差异/)
  assert.match(html, /文件末尾换行符不同/)
})

test('a token clear is titled 已清除, not 已保存', () => {
  const form = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      configured: false,
      config: { owner: '', repo: '', branch: 'main', folder: '' },
      tokenConfigured: true,
      bots: [],
      lastSyncAt: null,
      repoHeadSha: null,
    }),
  })
  const cleared = reduce(form, {
    type: 'form/notice',
    notice: { tone: 'success', title: '已清除', text: '已清除本机保存的令牌。' },
  })
  const html = renderPanel(cleared)
  assert.match(html, /已清除/)
  assert.doesNotMatch(html, /已保存/, 'clearing is not saving')

  const saved = reduce(form, {
    type: 'form/notice',
    notice: { tone: 'success', text: '同步仓库配置已保存。' },
  })
  assert.match(renderPanel(saved), /已保存/)
})

// ---------------------------------------------------------------- 0.1.3: local vs remote is explicit

const TEXT_PREVIEW = {
  kind: 'text-diff' as const,
  relPath: 'skills/review/SKILL.md',
  totalHunks: 1,
  offset: 0,
  hunks: [hunk()],
  truncatedByByteBudget: false,
  eolOnlyDifference: false,
  localEol: 'LF' as const,
  remoteEol: 'LF' as const,
  localTrailingNewline: true,
  remoteTrailingNewline: true,
  localHasBom: false,
  remoteHasBom: false,
}

test('a text diff names both sides in a legend and in a column header', () => {
  const html = renderPanel(inDiff())
  assert.match(html, /bs-diff-legend/)
  assert.match(html, /bs-legend-local[\s\S]*?−[\s\S]*?本机/)
  assert.match(html, /bs-legend-remote[\s\S]*?\+[\s\S]*?远端/)
  assert.match(html, /远端→本机 = 采纳绿\(\+\)行 · 本机→远端 = 采纳红\(−\)行/)
  assert.match(html, /bs-line-cols[\s\S]*?本机[\s\S]*?远端[\s\S]*?内容/)
  assert.match(html, /本机 L1–2 ↔ 远端 L1–2/)
  assert.match(html, /@@ -1,2 \+1,2 @@/, 'the raw Git range stays available')
})

test('an expanded file diff gets the same legend and column header', () => {
  const opened = reduce(inDiff(), { type: 'diff/tab', tab: 'files' })
  const previewed = reduce(opened, {
    type: 'diff/preview',
    relPath: 'skills/review/SKILL.md',
    preview: TEXT_PREVIEW,
  })
  const html = renderPanel(previewed)
  assert.match(html, /bs-file-preview[\s\S]*bs-diff-legend/)
  assert.match(html, /bs-line-cols[\s\S]*?本机[\s\S]*?远端/)
})

test('a chosen hunk says which side survives', () => {
  const pulled = reduce(inDiff(), {
    type: 'diff/direction',
    scope: 'soul',
    id: 'h0:abc12345',
    direction: 'remote-to-local',
  })
  const pulledHtml = renderPanel(pulled)
  assert.match(pulledHtml, /bs-hunk-pick-remote/)
  assert.match(pulledHtml, /将保留远端\(\+\)/)

  const pushed = reduce(inDiff(), {
    type: 'diff/direction',
    scope: 'soul',
    id: 'h0:abc12345',
    direction: 'local-to-remote',
  })
  const pushedHtml = renderPanel(pushed)
  assert.match(pushedHtml, /bs-hunk-pick-local/)
  assert.match(pushedHtml, /将保留本机\(−\)/)
  assert.doesNotMatch(pushedHtml, /bs-hunk-pick-remote/)
})

test('the file list labels every size and hash with the side it belongs to', () => {
  const state = reduce(
    inDiff({
      files: {
        total: 2,
        offset: 0,
        limit: 50,
        items: [
          fileItem(),
          fileItem({
            relPath: 'notes/scratch.md',
            change: 'added-local',
            localSize: 512,
            localSha256: 'd'.repeat(64),
            remoteSize: undefined,
            remoteSha256: undefined,
          }),
        ],
      },
    }),
    { type: 'diff/tab', tab: 'files' },
  )
  const html = renderPanel(state)
  assert.match(html, /本机 2\.0 KiB · 远端 4\.0 KiB/)
  assert.match(html, /本机 aaaaaaaa · 远端 bbbbbbbb/)
  assert.match(html, /本机 512 B/)
  assert.match(html, /本机 dddddddd/)
  assert.doesNotMatch(html, /↔/, 'no bare A ↔ B without a side label')
  assert.match(html, /bs-badge-warning">双端修改/)
  assert.match(html, /bs-badge-info">本机新增/)
  assert.match(html, /bs-file-sep/, 'the size group and the hash group are visibly separated')
})

test('a single-sided file preview explains which side the reader is looking at', () => {
  const state = reduce(
    inDiff({
      files: {
        total: 2,
        offset: 0,
        limit: 50,
        items: [
          fileItem({
            relPath: 'notes/scratch.md',
            change: 'added-local',
            localSize: 512,
            localSha256: 'd'.repeat(64),
            remoteSize: undefined,
            remoteSha256: undefined,
          }),
          fileItem({ relPath: 'corpus/extra.txt', change: 'added-remote', localSize: undefined, localSha256: undefined }),
        ],
      },
    }),
    { type: 'diff/tab', tab: 'files' },
  )
  const localOnly = reduce(state, {
    type: 'diff/preview',
    relPath: 'notes/scratch.md',
    preview: {
      ...TEXT_PREVIEW,
      relPath: 'notes/scratch.md',
      hunks: [{ ...hunk({ id: 'p0', lines: [{ kind: 'remove', oldLine: 1, text: '## Checklist' }] }) }],
    },
  })
  const localHtml = renderPanel(localOnly)
  assert.match(localHtml, /仅本机存在/)
  assert.match(localHtml, /以下为本机内容/)
  assert.match(localHtml, /本机 L1–2/, 'a local-only preview names only the local range')
  assert.doesNotMatch(localHtml, /本机 L1–2 ↔ 远端/, 'the missing side is not given a range')

  const remoteOnly = reduce(state, {
    type: 'diff/preview',
    relPath: 'corpus/extra.txt',
    preview: { ...TEXT_PREVIEW, relPath: 'corpus/extra.txt' },
  })
  const remoteHtml = renderPanel(remoteOnly)
  assert.match(remoteHtml, /仅远端存在/)
  assert.match(remoteHtml, /远端 L1–2/)
  assert.doesNotMatch(remoteHtml, /本机 L1–2 ↔ 远端/)
})

test('a metadata value that follows the Agent default is named, not blanked out', () => {
  const state = reduce(
    inDiff({
      meta: {
        items: [
          metaItem({ localSource: 'agent-default', localAgent: 'pi' }),
          metaItem({ field: 'itemsStale', label: 'itemsStale', localValue: null, remoteValue: 'never' }),
        ],
      },
    }),
    { type: 'diff/tab', tab: 'meta' },
  )
  const html = renderPanel(state)
  assert.match(html, /跟随 pi 默认/)
  assert.match(html, /provider\/model-a/)
  assert.match(html, /未设置（跟随默认）/)
  assert.match(html, /bs-meta-side bs-side-local/)
  assert.match(html, /bs-meta-side bs-side-remote/)

  // 远端→本机 keeps the REMOTE value: the remote side is adopted, the local one is replaced.
  const pulled = reduce(state, { type: 'diff/meta-direction', field: 'launch.model', direction: 'remote-to-local' })
  const pulledArticle = renderPanel(pulled).match(/<article class="bs-meta-row">[\s\S]*?<\/article>/)?.[0] ?? ''
  assert.match(pulledArticle, /bs-meta-side bs-side-local bs-side-overwritten/)
  assert.match(pulledArticle, /bs-meta-side bs-side-remote bs-side-adopted/)
  assert.match(pulledArticle, /将采纳/)
  assert.match(pulledArticle, /将被覆盖/)

  // 本机→远端 keeps the LOCAL value, which is the mirror image.
  const pushed = reduce(state, { type: 'diff/meta-direction', field: 'launch.model', direction: 'local-to-remote' })
  const pushedArticle = renderPanel(pushed).match(/<article class="bs-meta-row">[\s\S]*?<\/article>/)?.[0] ?? ''
  assert.match(pushedArticle, /bs-meta-side bs-side-local bs-side-adopted/)
  assert.match(pushedArticle, /bs-meta-side bs-side-remote bs-side-overwritten/)
})

test('an MCP card marks the adopted and the replaced side too', () => {
  const state = reduce(inDiff(), { type: 'diff/tab', tab: 'mcp' })
  const pushed = reduce(state, { type: 'diff/direction', scope: 'mcp', id: 'magpie', direction: 'local-to-remote' })
  // 本机→远端 keeps the LOCAL value: the local side is adopted, the remote one is replaced.
  const article = renderPanel(pushed).match(/<article class="bs-mcp">[\s\S]*?<\/article>/)?.[0] ?? ''
  assert.match(article, /bs-meta-side bs-side-local bs-side-adopted/)
  assert.match(article, /bs-meta-side bs-side-remote bs-side-overwritten/)
  assert.match(article, /将采纳/)
  assert.match(article, /将被覆盖/)
})

test('describeError turns a Push Protection rejection into an actionable Chinese hint', () => {
  const described = describeError({ code: 'push_protection', message: 'Push Protection blocked the push' })
  assert.equal(described.code, 'push_protection')
  assert.equal(described.message, 'Push Protection blocked the push')
  assert.match(described.hint ?? '', /Push Protection/)
  assert.match(described.hint ?? '', /放行链接/)
  assert.match(described.hint ?? '', /Code security/)

  assert.equal(describeError({ message: 'no code here' }).hint, undefined)
  assert.equal(describeError('a bare string').message, 'a bare string')
  assert.match(describeError({ code: 'auth_failed', message: 'x' }).hint ?? '', /PAT/)
})

// ---------------------------------------------------------------- sync header editor

/** Header maps are prototype-free; `deepEqual` compares prototypes, so compare the JSON content. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

function localServer(overrides: Partial<LocalHttpMcpHeaderInfo> = {}): LocalHttpMcpHeaderInfo {
  return {
    serverName: 'ux-audit',
    url: 'http://127.0.0.1:41740/mcp',
    hasLocalCredential: false,
    headers: {},
    ...overrides,
  }
}

function withServers(servers: LocalHttpMcpHeaderInfo[]): PanelState {
  return inDiff({
    mcp: {
      items: [mcpItem()],
      magpie: { found: true, baseUrl: 'http://127.0.0.1:43123', source: 'gateway-live' },
      localHttpServers: servers,
    },
  })
}

function openHeaders(
  state: PanelState,
  servers: LocalHttpMcpHeaderInfo[],
  activeServer?: string,
): PanelState {
  return reduce(state, {
    type: 'headers/open',
    identityKey: 'k1',
    botName: 'Review Bot',
    servers,
    ...(activeServer === undefined ? {} : { activeServer }),
  })
}

test('the MCP tab lists every local HTTP server and opens its header editor', () => {
  const state = withServers([
    localServer({ serverName: 'alpha', headers: { Authorization: 'Bearer example' } }),
    localServer({ serverName: 'beta' }),
    localServer({ serverName: 'gamma', hasLocalCredential: true }),
  ])
  const mcp = reduce(state, { type: 'diff/tab', tab: 'mcp' })
  const html = renderPanel(mcp)
  assert.match(html, /HTTP MCP 同步请求头/)
  assert.match(html, /已同步 1 项/)
  assert.match(html, /未配置/)
  assert.match(html, /本机已有凭据/)
  assert.match(html, /data-action="headers-open" data-id="alpha"/)
  assert.match(html, /title="http:\/\/127\.0\.0\.1:41740\/mcp"/)

  const opened = openHeaders(state, state.diff?.mcp.localHttpServers ?? [], 'alpha')
  assert.equal(opened.syncHeaders.open, true)
  assert.equal(opened.syncHeaders.activeServer, 'alpha')
  assert.deepEqual(opened.syncHeaders.rows, [
    { key: 'Authorization', value: 'Bearer example', reveal: false },
  ])
  const modal = renderPanel(opened)
  assert.match(modal, /同步请求头 · alpha/)
  assert.match(modal, /此请求头将明文同步至私有仓库/)
  assert.match(modal, /type="password"/)
  assert.match(modal, /data-action="header-reveal"/)
  assert.match(modal, /data-action="headers-save"/)
  assert.match(modal, /role="dialog"/)
})

test('the header editor validates every row and refuses to save until it is clean', () => {
  const state = openHeaders(withServers([localServer()]), [localServer()])
  const saved = (current: PanelState): string => {
    const html = renderPanel(current)
    return html
  }
  assert.match(saved(state), /headers-save"/, 'an empty set is a valid save (it clears the headers)')
  assert.doesNotMatch(saved(state), /data-action="headers-save" disabled/)

  const added = reduce(state, { type: 'headers/add' })
  assert.equal(added.syncHeaders.rows.length, 1)
  assert.doesNotMatch(
    renderPanel(added),
    /data-action="headers-save" disabled/,
    'an empty row is an unused row, not an error',
  )
  assert.equal(validateHeaderRows(added.syncHeaders.rows).valid, true)
  assert.deepEqual(plain(validateHeaderRows(added.syncHeaders.rows).headers), {})

  const typed = reduce(added, { type: 'headers/key', index: 0, value: 'X-API Key' })
  const invalidKey = renderPanel(typed)
  assert.match(invalidKey, /只能使用字母、数字和/)
  assert.match(invalidKey, /bs-input-invalid/)
  assert.match(invalidKey, /data-action="headers-save" disabled/)

  const fixed = reduce(typed, { type: 'headers/key', index: 0, value: ' X-API-Key ' })
  const fixedHtml = renderPanel(fixed)
  assert.doesNotMatch(fixedHtml, /只能使用字母、数字和/)
  assert.match(fixedHtml, /data-focus-key="header-key-0"/, 'typing keeps focus through a re-render')

  const duplicated = reduce(fixed, { type: 'headers/add' })
  const twice = reduce(duplicated, { type: 'headers/key', index: 1, value: 'x-api-key' })
  const duplicateHtml = renderPanel(twice)
  assert.match(duplicateHtml, /与第 1 行重复（名称不区分大小写）/)
  assert.match(duplicateHtml, /data-action="headers-save" disabled/)

  const valued = reduce(fixed, { type: 'headers/value', index: 0, value: 'a\nb' })
  assert.match(renderPanel(valued), /不能包含换行符或空字节/)
  const longValue = reduce(fixed, { type: 'headers/value', index: 0, value: 'a'.repeat(4097) })
  assert.match(renderPanel(longValue), /超过 4096 个字符/)

  const revealed = reduce(fixed, { type: 'headers/reveal', index: 0, reveal: true })
  assert.match(renderPanel(revealed), /type="text"/)
  assert.match(renderPanel(revealed), /aria-pressed="true"/)

  const removed = reduce(fixed, { type: 'headers/remove', index: 0 })
  assert.equal(removed.syncHeaders.rows.length, 0)

  const crowded = Array.from({ length: 64 }, () => ({ key: '', value: '', reveal: false }))
  const full: PanelState = { ...state, syncHeaders: { ...state.syncHeaders, rows: crowded } }
  const atLimit = reduce(full, { type: 'headers/add' })
  assert.equal(atLimit.syncHeaders.rows.length, 64)
  assert.match(atLimit.syncHeaders.message ?? '', /最多只能有 64 条请求头/)
  const overLimit: PanelState = {
    ...state,
    syncHeaders: {
      ...state.syncHeaders,
      rows: Array.from({ length: 65 }, (_, index) => ({
        key: `X-Row-${index}`,
        value: 'v',
        reveal: false,
      })),
    },
  }
  assert.match(renderPanel(overLimit), /最多只能有 64 条请求头/)
})

test('switching server drops unsaved edits and closing forgets the editor', () => {
  const servers = [
    localServer({ serverName: 'alpha', headers: { Authorization: 'Bearer one' } }),
    localServer({ serverName: 'beta', headers: { 'X-API-Key': 'two' } }),
  ]
  const state = openHeaders(withServers(servers), servers, 'alpha')
  assert.equal(selectHeadersDirty(state), false)

  const edited = reduce(state, { type: 'headers/value', index: 0, value: 'Bearer changed' })
  assert.equal(selectHeadersDirty(edited), true)
  assert.match(renderPanel(edited), /切换 MCP Server 会丢弃当前未保存的修改/)

  const switched = reduce(edited, { type: 'headers/select', serverName: 'beta' })
  assert.equal(switched.syncHeaders.activeServer, 'beta')
  assert.deepEqual(switched.syncHeaders.rows, [{ key: 'X-API-Key', value: 'two', reveal: false }])
  assert.equal(selectHeadersDirty(switched), false)
  assert.equal(reduce(switched, { type: 'headers/select', serverName: 'nope' }), switched)

  const closed = reduce(switched, { type: 'headers/close' })
  assert.equal(closed.syncHeaders.open, false)
  assert.deepEqual(closed.syncHeaders.rows, [])
  assert.doesNotMatch(renderPanel(closed), /bs-modal/)

  const saving = reduce(state, { type: 'headers/saving', saving: true })
  assert.match(renderPanel(saving), /正在保存…/)
  assert.match(renderPanel(saving), /data-action="headers-save" disabled/)
  assert.match(renderPanel(reduce(saving, { type: 'headers/error', message: '请求头名称重复' })), /请求头名称重复/)
  assert.equal(reduce(saving, { type: 'headers/error', message: 'x' }).syncHeaders.saving, false)

  const done = reduce(state, {
    type: 'headers/saved',
    headers: { Authorization: 'Bearer new' },
    bots: [bot({ name: 'Renamed Bot' })],
  })
  assert.equal(done.syncHeaders.open, false)
  assert.equal(done.bots[0].name, 'Renamed Bot')
  assert.deepEqual(done.syncHeaders.servers, [], 'a closed editor keeps no stale server list')
  assert.deepEqual(done.syncHeaders.rows, [])
  assert.equal(done.syncHeaders.activeServer, '')

  const loading = reduce(createInitialState(), { type: 'headers/loading', identityKey: 'k1' })
  assert.equal(loading.syncHeaders.open, true)
  assert.equal(loading.syncHeaders.loading, true)
  assert.match(renderPanel(loading), /bs-skeleton/)
})

test('a local-only Bot offers the header editor and hostile values never become markup', () => {
  const hostile = '<img src=x onerror="alert(1)">'
  const state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [
        bot({
          presence: 'local-only',
          status: 'local-only',
          remoteSlug: undefined,
          localHttpMcpCount: 2,
          name: hostile,
        }),
        bot({ identityKey: 'k2', presence: 'local-only', status: 'local-only', localHttpMcpCount: 0 }),
      ],
    }),
  })
  const list = renderPanel(state)
  assert.match(list, /data-action="headers-open-bot"/)
  assert.equal(
    (list.match(/data-action="headers-open-bot"/g) ?? []).length,
    1,
    'only a Bot that has HTTP MCP servers offers it',
  )
  assert.doesNotMatch(list, /<img src=x/)

  const servers = [localServer({ serverName: hostile, headers: { [hostile]: hostile } })]
  const opened = openHeaders(state, servers)
  const html = renderPanel(opened)
  assert.doesNotMatch(html, /<img src=x/)
  assert.match(html, /&lt;img src=x/)
  assert.match(html, /title="&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;"/)
})

// ------------------------------------------------ route B rework: wiring and dialog details

function renderedActions(html: string): string[] {
  return [...html.matchAll(/data-action="([^"]+)"/g)].map((match) => match[1])
}

/** Every action string `panel.ts` answers, from `case '...'` and `action === '...'`. */
function handledActions(source: string): Set<string> {
  const handled = new Set<string>()
  for (const match of source.matchAll(/case '([^']+)':/g)) handled.add(match[1])
  for (const match of source.matchAll(/action === '([^']+)'/g)) handled.add(match[1])
  return handled
}

test('every action the views render is handled by the panel glue', () => {
  // A read of the module source: `panel.ts` needs a DOM, so it cannot be imported here.
  const source = readFileSync(new URL('../src/panel/panel.ts', import.meta.url), 'utf8')
  const handled = handledActions(source)
  assert.ok(handled.has('header-remove'), 'the delete-row case is spelled like the rendered action')
  assert.equal(handled.has('headers-remove'), false, 'the misspelled case is gone')

  const states: PanelState[] = []
  states.push(reduce(createInitialState(), { type: 'bootstrap/loaded', bootstrap: bootstrap() }))
  states.push(
    reduce(createInitialState(), {
      type: 'bootstrap/loaded',
      bootstrap: bootstrap({ configured: false, config: { owner: '', repo: '', branch: 'main', folder: '' } }),
    }),
  )
  states.push(
    reduce(createInitialState(), {
      type: 'bootstrap/loaded',
      bootstrap: bootstrap({
        bots: [
          bot(),
          bot({ identityKey: 'k2', presence: 'local-only', status: 'local-only', localHttpMcpCount: 1 }),
          bot({ identityKey: 'k3', presence: 'remote-only', status: 'remote-only', localHttpMcpCount: undefined }),
        ],
        pendingOps: [pendingOp()],
        lastApplyResult: {
          jobId: 'job-1',
          status: 'succeeded',
          appliedCount: 1,
          appliedSummaries: ['x'],
          finishedAt: 1,
        },
        conflict: { active: true, message: 'conflict' },
      }),
    }),
  )
  states.push(reduce(configured(), { type: 'restart/open' }))
  states.push(reduce(configured(), { type: 'delete/expand', identityKey: 'k1' }))
  states.push(reduce(configured(), { type: 'remote-delete/expand', identityKey: 'k1' }))
  states.push(inDiff())
  for (const tab of ['soul', 'files', 'meta', 'mcp'] as const) {
    states.push(reduce(inDiff(), { type: 'diff/tab', tab }))
  }
  const scoped = reduce(
    inDiff({
      scope: scopeOverview({ summary: { include: ['references'], exclude: ['templates'] } }),
      unsynced: { total: 12, groups: [unsyncedGroup()] },
      residue: { total: 14, groups: [residueGroup()] },
      cleanupPrompts: [cleanupPrompt()],
    }),
    { type: 'diff/tab', tab: 'files' },
  )
  states.push(scoped)
  states.push(reduce(scoped, { type: 'scope/toggle' }))
  states.push(reduce(scoped, { type: 'unsynced/toggle' }))
  states.push(
    reduce(reduce(scoped, { type: 'unsynced/toggle' }), {
      type: 'unsynced/detail-loading',
      path: 'references',
      offset: 0,
    }),
  )
  const residueConfirm = reduce(scoped, { type: 'residue/confirm-open', paths: ['references/old'] })
  states.push(residueConfirm)
  states.push(reduce(residueConfirm, { type: 'residue/confirmed', confirmed: true }))
  states.push(reduce(scoped, { type: 'cleanup/confirm-open', path: 'references' }))
  states.push(reduce(scoped, { type: 'cleanup/confirmed', path: 'references', confirmed: true }))
  states.push(
    reduce(
      withServers([localServer({ headers: { Authorization: 'Bearer x' } })]),
      { type: 'headers/open', identityKey: 'k1', botName: 'Review Bot', servers: [localServer()] },
    ),
  )
  states.push({ ...createInitialState(), phase: 'failed', fatal: 'boom' })
  states.push(reduce(configured(), { type: 'job/started', job: { jobId: 'j', status: 'running' } }))
  states.push(reduce(configured(), { type: 'error', error: { code: 'x', message: 'boom', retry: 'refresh' } }))
  const duplicateCopies = standardDuplicateCopies()
  duplicateCopies[0] = {
    ...duplicateCopies[0],
    description: 'A long description that must stay expandable in the candidate card.',
    specialty: 'A long description that must stay expandable in the candidate card.',
  }
  const duplicateState = duplicatePanel(duplicateCopies)
  states.push(duplicateState)
  states.push(reduce(duplicateState, { type: 'duplicate/compare', compare: duplicateCompare() }))
  states.push(reduce(duplicateState, { type: 'duplicate/loading', loading: true }))
  states.push(reduce(duplicateState, { type: 'duplicate/failed', message: 'boom' }))
  states.push(reduce(duplicateState, { type: 'duplicate/submitting', submitting: true }))
  states.push(reduce(duplicateState, { type: 'duplicate/error', message: 'boom', rolledBack: true }))

  for (const state of states) {
    for (const action of renderedActions(renderPanel(state))) {
      assert.ok(
        handled.has(action),
        `data-action="${action}" is rendered but panel.ts has no case for it`,
      )
    }
  }
})

test('deleting a header row removes exactly that row', () => {
  const state = openHeaders(
    withServers([localServer({ headers: { Authorization: 'Bearer x', 'X-Key': 'y' } })]),
    [localServer({ headers: { Authorization: 'Bearer x', 'X-Key': 'y' } })],
  )
  assert.equal(state.syncHeaders.rows.length, 2)
  const html = renderPanel(state)
  assert.match(html, /data-action="header-remove" data-index="0"/, 'the row exposes the handled action')

  const removed = reduce(state, { type: 'headers/remove', index: 0 })
  assert.deepEqual(
    removed.syncHeaders.rows.map((row) => row.key),
    ['X-Key'],
  )
  const afterHtml = renderPanel(removed)
  assert.doesNotMatch(afterHtml, /value="Authorization"/)
  assert.match(afterHtml, /value="X-Key"/)
})

test('the header dialog describes itself, keeps its triggers focusable and locks while saving', () => {
  const localOnly = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [
        bot({
          identityKey: 'k2',
          presence: 'local-only',
          status: 'local-only',
          remoteSlug: undefined,
          localHttpMcpCount: 1,
        }),
      ],
    }),
  })
  assert.match(renderPanel(localOnly), /data-focus-key="headers-open:list:k2"/)

  const diffState = reduce(withServers([localServer()]), { type: 'diff/tab', tab: 'mcp' })
  assert.match(renderPanel(diffState), /data-focus-key="headers-open:diff:ux-audit"/)

  const opened = openHeaders(withServers([localServer()]), [localServer()])
  const html = renderPanel(opened)
  assert.match(html, /aria-describedby="bs-headers-safety"/)
  assert.match(html, /id="bs-headers-safety"/)

  const saving = reduce(opened, { type: 'headers/saving', saving: true })
  const savingHtml = renderPanel(saving)
  assert.match(savingHtml, /data-action="headers-close" data-autofocus="true" aria-label="关闭" disabled/)
  assert.match(savingHtml, /data-action="headers-close" disabled>取消/)
  assert.match(savingHtml, /data-action="headers-save" disabled/)
  assert.match(savingHtml, /data-action="headers-add" disabled/)
})

test('reloading the overview drops a direction for a server that no longer differs', () => {
  const state = inDiff()
  const chosen = reduce(state, {
    type: 'diff/direction',
    scope: 'mcp',
    id: 'magpie',
    direction: 'remote-to-local',
  })
  assert.equal(chosen.diff?.mcp.choices.magpie, 'remote-to-local')

  const reloaded = reduce(chosen, {
    type: 'diff/overview',
    overview: overview({
      mcp: {
        items: [],
        magpie: { found: false, baseUrl: null, source: 'none' },
        localHttpServers: [localServer()],
      },
    }),
  })
  assert.equal(Object.hasOwn(reloaded.diff?.mcp.choices ?? {}, 'magpie'), false)
  assert.equal(selectSelectionSummary(reloaded.diff!).selected, 0)
})

test('a duplicate card escapes hostile paths, is searchable by every conflicting path, and shows no confirm box', () => {
  const hostile = '<img src=x onerror="alert(1)">'
  const dup = bot({
    status: 'duplicate',
    duplicate: { localFolders: ['twin-a', 'twin-b'], remoteDirs: ['bots/twin-c', hostile] },
  })
  const state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({ bots: [dup] }),
  })
  const html = renderPanel(state)
  assert.doesNotMatch(html, /<img src=x/)
  assert.match(html, /&lt;img src=x/)
  assert.match(html, /重名冲突/)
  assert.doesNotMatch(html, /双端一致/, 'a duplicate never claims the two sides agree')

  const byFirst = reduce(state, { type: 'query', query: 'twin-a' })
  assert.equal(selectVisibleBots(byFirst).length, 1)
  const bySecond = reduce(state, { type: 'query', query: 'twin-b' })
  assert.equal(selectVisibleBots(bySecond).length, 1, 'the second local conflict folder is searchable')
  const byRemote = reduce(state, { type: 'query', query: 'bots/twin-c' })
  assert.equal(selectVisibleBots(byRemote).length, 1, 'the remote conflict directory is searchable')

  const confirming = reduce(state, { type: 'delete/expand', identityKey: dup.identityKey })
  const confirmHtml = renderPanel(confirming)
  assert.doesNotMatch(confirmHtml, /确认从本机删除/, 'a duplicate never renders the delete confirmation box')
})

// --- duplicate resolution view -----------------------------------------------------------------

function duplicateCopy(overrides: Partial<DuplicateCopySummary> = {}): DuplicateCopySummary {
  return {
    copyId: 'local:twin-a',
    side: 'local',
    path: 'twin-a',
    description: 'Answers support tickets.',
    specialty: 'Answers support tickets.',
    fileCount: 12,
    totalBytes: 48 * 1024,
    mcpSummary: 'MCP: magpie (1)',
    mcpServerCount: 1,
    updatedAt: '2026-12-14T03:20:00.000Z',
    metadataMissing: false,
    ...overrides,
  }
}

function standardDuplicateCopies(): DuplicateCopySummary[] {
  return [
    duplicateCopy(),
    duplicateCopy({
      copyId: 'remote:bots/twin-1',
      side: 'remote',
      path: 'bots/twin-1',
      description: 'A cloud copy of the same Bot.',
      specialty: 'A cloud copy of the same Bot.',
      fileCount: 10,
      totalBytes: 39 * 1024,
      mcpSummary: 'MCP: 无',
      mcpServerCount: 0,
      updatedAt: '2026-12-10T01:15:00.000Z',
      commitSubject: 'seed twin',
      metadataMissing: undefined,
    }),
    duplicateCopy({
      copyId: 'remote:bots/twin-2',
      side: 'remote',
      path: 'bots/twin-2',
      description: 'An older cloud copy.',
      specialty: 'An older cloud copy.',
      fileCount: 4,
      totalBytes: 11 * 1024,
      mcpSummary: 'MCP: ux-audit (1)',
      mcpServerCount: 1,
      updatedAt: '2026-11-28T10:40:00.000Z',
      commitSubject: 'archive twin',
      metadataMissing: undefined,
    }),
  ]
}

function duplicateOverviewPayload(copies: DuplicateCopySummary[]): DuplicateOverviewPayload {
  return {
    identityKey: 'k-dup',
    name: 'Twin Bot',
    localCount: copies.filter((copy) => copy.side === 'local').length,
    remoteCount: copies.filter((copy) => copy.side === 'remote').length,
    copies,
  }
}

function duplicatePanel(copies: DuplicateCopySummary[], options: { confirmed?: boolean } = {}): PanelState {
  const twin = bot({
    identityKey: 'k-dup',
    name: 'Twin Bot',
    status: 'duplicate',
    duplicate: {
      localFolders: copies.filter((copy) => copy.side === 'local').map((copy) => copy.path),
      remoteDirs: copies.filter((copy) => copy.side === 'remote').map((copy) => copy.path),
    },
  })
  let state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({ bots: [twin] }),
  })
  state = reduce(state, { type: 'duplicate/open', identityKey: 'k-dup', name: 'Twin Bot' })
  state = reduce(state, { type: 'duplicate/overview', overview: duplicateOverviewPayload(copies) })
  if (options.confirmed) state = reduce(state, { type: 'duplicate/confirmed', confirmed: true })
  return state
}

function duplicateCompare(overrides: Partial<DuplicateComparePayload> = {}): DuplicateComparePayload {
  return {
    leftCopyId: 'local:twin-a',
    rightCopyId: 'remote:bots/twin-1',
    sameCopy: false,
    soulHunks: [hunk()],
    soulTotalHunks: 1,
    fileDiffs: [
      { relPath: 'skills/x/SKILL.md', status: 'modified', leftSize: 100, rightSize: 120, isBinary: false },
      { relPath: 'notes/left.md', status: 'only-left', leftSize: 20, isBinary: false },
      { relPath: 'notes/right.md', status: 'only-right', rightSize: 30, isBinary: true },
    ],
    avatarDiff: { changed: true, left: avatar(), right: avatar({ value: 'mascot:S9' }) },
    ...overrides,
  }
}

test('a duplicate card offers one cleanup action and never suggests renaming', () => {
  const dup = bot({
    status: 'duplicate',
    duplicate: { localFolders: ['twin-a', 'twin-b'], remoteDirs: ['bots/twin-c'] },
  })
  const state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({ bots: [dup] }),
  })
  const html = renderPanel(state)
  assert.match(html, /data-action="resolve-duplicate"/)
  assert.match(html, /处理重名/)
  assert.match(html, /检测到 3 个同名副本/)
  assert.match(html, /请先清理多余副本后再同步/)
  assert.doesNotMatch(html, /重命名/)
  assert.doesNotMatch(renderPanel(state), /data-action="view-diff"/)

  const hint = describeError({ code: 'duplicate_conflict', message: '冲突' }).hint ?? ''
  assert.doesNotMatch(hint, /重命名/)
  assert.match(hint, /处理重名/)
})

test('the duplicate state machine picks defaults and resets confirmation on a switch', () => {
  const initial = createDuplicateState({ identityKey: 'k-dup', name: 'Twin Bot' })
  assert.equal(initial.loading, true)
  assert.equal(initial.localCount, 0)
  assert.equal(initial.copies.length, 0)

  const state = duplicatePanel(standardDuplicateCopies())
  assert.equal(state.view, 'duplicate')
  assert.ok(state.duplicate)
  assert.equal(state.duplicate.loading, false)
  assert.equal(state.duplicate.selectedKeepId, 'local:twin-a')
  assert.equal(state.duplicate.leftCopyId, 'local:twin-a')
  assert.equal(state.duplicate.rightCopyId, 'remote:bots/twin-1')
  assert.deepEqual(selectDuplicateRemoveDirs(state), ['bots/twin-1', 'bots/twin-2'])
  assert.equal(selectDuplicateCopy(state, 'local:twin-a')?.side, 'local')
  assert.equal(selectDuplicateCopy(state, 'local:nope'), null)

  const confirmed = reduce(state, { type: 'duplicate/confirmed', confirmed: true })
  const switched = reduce(confirmed, { type: 'duplicate/keep', copyId: 'remote:bots/twin-1' })
  assert.equal(switched.duplicate?.confirmed, false, 'a changed selection drops a stale confirmation')
  assert.equal(switched.duplicate?.selectedKeepId, 'remote:bots/twin-1')
  assert.equal(switched.duplicate?.leftCopyId, 'remote:bots/twin-1')
  assert.equal(switched.duplicate?.rightCopyId, 'remote:bots/twin-2')
  assert.deepEqual(selectDuplicateRemoveDirs(switched), ['bots/twin-2'])

  const expanded = reduce(switched, { type: 'duplicate/expand', copyId: 'local:twin-a', expanded: true })
  assert.equal(expanded.duplicate?.expandedCopyIds['local:twin-a'], true)
  const collapsed = reduce(expanded, { type: 'duplicate/expand', copyId: 'local:twin-a', expanded: false })
  assert.notEqual(collapsed.duplicate?.expandedCopyIds['local:twin-a'], true)

  const same = reduce(state, { type: 'duplicate/compare-select', side: 'right', copyId: 'local:twin-a' })
  assert.equal(same.duplicate?.leftCopyId, 'local:twin-a')
  assert.equal(same.duplicate?.rightCopyId, 'local:twin-a')

  assert.equal(reduce(state, { type: 'duplicate/keep', copyId: 'local:nope' }).duplicate?.selectedKeepId, 'local:twin-a')
  assert.equal(
    reduce(state, { type: 'duplicate/compare-select', side: 'left', copyId: 'nope' }).duplicate?.leftCopyId,
    'local:twin-a',
  )
  assert.equal(reduce(state, { type: 'duplicate/tab', tab: 'files' }).duplicate?.activeTab, 'files')

  const closed = reduce(state, { type: 'duplicate/close' })
  assert.equal(closed.view, 'list')
  assert.equal(closed.duplicate, null)

  // Opening the sync diff from anywhere starts from a clean view: no stale duplicate state survives.
  const opened = reduce(state, { type: 'diff/open', identityKey: 'k-dup', name: 'Twin Bot', specialty: null })
  assert.equal(opened.view, 'diff')
  assert.equal(opened.duplicate, null)
})

test('the confirm button waits for the checkbox, a removable copy and an idle panel', () => {
  const confirmed = duplicatePanel(standardDuplicateCopies(), { confirmed: true })
  assert.equal(selectDuplicateSubmitGate(confirmed).ok, true)
  const html = renderPanel(confirmed)
  assert.doesNotMatch(html, /data-action="duplicate-confirm" disabled/)
  assert.match(html, /确认清理 2 个云端副本/)

  const unchecked = duplicatePanel(standardDuplicateCopies())
  assert.equal(selectDuplicateSubmitGate(unchecked).ok, false)
  assert.match(selectDuplicateSubmitGate(unchecked).reason ?? '', /勾选确认/)
  assert.match(renderPanel(unchecked), /data-action="duplicate-confirm" disabled/)

  const noRemotes = duplicatePanel(
    [
      duplicateCopy(),
      duplicateCopy({ copyId: 'local:twin-b', side: 'local', path: 'twin-b', metadataMissing: true }),
    ],
    { confirmed: true },
  )
  assert.equal(selectDuplicateSubmitGate(noRemotes).ok, false)
  assert.match(selectDuplicateSubmitGate(noRemotes).reason ?? '', /没有多余云端副本/)
  const noRemotesHtml = renderPanel(noRemotes)
  assert.match(noRemotesHtml, /当前没有多余云端副本可清理/)
  assert.match(noRemotesHtml, /data-action="duplicate-confirm" disabled/)

  const submitting = reduce(confirmed, { type: 'duplicate/submitting', submitting: true })
  assert.equal(selectDuplicateBusy(submitting), true)
  assert.equal(selectDuplicateSubmitGate(submitting).ok, false)
  // The label flips on the click itself, before any job envelope comes back.
  assert.match(renderPanel(submitting), /正在清理多余云端副本并推送…/)
  assert.match(renderPanel(submitting), /data-action="duplicate-confirm" disabled/)

  const running = reduce(submitting, {
    type: 'job/started',
    job: {
      jobId: 'job-dup',
      status: 'running',
      phase: 'pushing',
      percent: 40,
      message: '正在推送清理结果',
    },
  })
  const runningHtml = renderPanel(running)
  assert.equal(selectDuplicateBusy(running), true)
  assert.match(runningHtml, /正在清理多余云端副本并推送…/)
  assert.match(runningHtml, /data-action="duplicate-back" disabled/)
  assert.match(runningHtml, /data-action="duplicate-confirm" disabled/)
  assert.match(runningHtml, /bs-progress/)
  assert.match(runningHtml, /正在推送远端 40% · 正在推送清理结果/)
  assert.doesNotMatch(runningHtml, /拉取/, 'a cleanup never says it is fetching')

  const stuttered = reduce(submitting, {
    type: 'job/started',
    job: { jobId: 'job-dup', status: 'running', phase: 'pushing', percent: 40, message: 'pushing' },
  })
  const stutteredHtml = renderPanel(stuttered)
  assert.doesNotMatch(stutteredHtml, /· pushing/)
  assert.doesNotMatch(stutteredHtml, /正在推送远端 40% · 正在推送远端/)
  assert.equal(
    selectDuplicateSubmitGate(reduce(confirmed, { type: 'job/started', job: { jobId: 'j2', status: 'running' } })).ok,
    false,
  )
})

test('the bottom summary tracks the exact retained and removable combination', () => {
  const keepLocal = duplicatePanel(standardDuplicateCopies(), { confirmed: true })
  assert.equal(selectDuplicateActionSummary(keepLocal).kind, 'keep-local')
  assert.match(
    renderPanel(keepLocal),
    /保留本机 .*twin-a.*，清理云端 2 个多余副本（.*bots\/twin-1.*、.*bots\/twin-2.*），随后返回列表页可重新发布同步/,
  )

  const pureCloud = duplicatePanel(
    standardDuplicateCopies().filter((copy) => copy.side === 'remote'),
    { confirmed: true },
  )
  assert.equal(selectDuplicateActionSummary(pureCloud).kind, 'keep-remote-cloud-only')
  const pureCloudHtml = renderPanel(pureCloud)
  assert.match(
    pureCloudHtml,
    /保留云端 .*bots\/twin-1.*，清理其余 1 个云端副本（.*bots\/twin-2.*），随后返回列表页/,
  )
  assert.doesNotMatch(pureCloudHtml, /覆盖本机/)

  const keepRemote = reduce(keepLocal, { type: 'duplicate/keep', copyId: 'remote:bots/twin-1' })
  assert.equal(selectDuplicateActionSummary(keepRemote).kind, 'keep-remote')
  const keepRemoteConfirmed = reduce(keepRemote, { type: 'duplicate/confirmed', confirmed: true })
  assert.match(
    renderPanel(keepRemoteConfirmed),
    /保留云端 .*bots\/twin-1.*，清理其余 1 个云端副本（.*bots\/twin-2.*），随后自动进入同步对比页决定是否覆盖本机/,
  )

  const multiLocal = duplicatePanel([
    duplicateCopy(),
    duplicateCopy({ copyId: 'local:twin-b', side: 'local', path: 'twin-b' }),
    duplicateCopy({ copyId: 'remote:bots/twin-1', side: 'remote', path: 'bots/twin-1' }),
    duplicateCopy({ copyId: 'remote:bots/twin-2', side: 'remote', path: 'bots/twin-2' }),
  ])
  const multiLocalKeepRemote = reduce(multiLocal, {
    type: 'duplicate/keep',
    copyId: 'remote:bots/twin-1',
  })
  assert.equal(selectDuplicateActionSummary(multiLocalKeepRemote).kind, 'keep-remote-multi-local')
  assert.match(
    renderPanel(reduce(multiLocalKeepRemote, { type: 'duplicate/confirmed', confirmed: true })),
    /清理其余 1 个云端副本（.*bots\/twin-2.*），随后返回列表页；本机尚存 2 个同名副本，仍需手动清理/,
  )
  assert.match(
    renderPanel(multiLocal),
    /保留本机 .*twin-a.*，清理云端 2 个多余副本.*本机尚存 2 个同名副本，仍需手动清理/,
  )

  const noRemotes = duplicatePanel(
    [
      duplicateCopy(),
      duplicateCopy({ copyId: 'local:twin-b', side: 'local', path: 'twin-b' }),
    ],
    { confirmed: true },
  )
  assert.equal(selectDuplicateActionSummary(noRemotes).kind, 'no-remotes')
  assert.match(renderPanel(noRemotes), /当前没有多余云端副本可清理/)
})

test('the duplicate view warns about local copies, metadata gaps and long candidate lists', () => {
  const copies = [
    duplicateCopy(),
    duplicateCopy({ copyId: 'local:twin-b', side: 'local', path: 'twin-b', metadataMissing: true }),
    duplicateCopy({ copyId: 'remote:bots/twin-1', side: 'remote', path: 'bots/twin-1', metadataMissing: undefined }),
    duplicateCopy({ copyId: 'remote:bots/twin-2', side: 'remote', path: 'bots/twin-2', metadataMissing: undefined }),
    duplicateCopy({ copyId: 'remote:bots/twin-3', side: 'remote', path: 'bots/twin-3', metadataMissing: undefined }),
  ]
  const html = renderPanel(duplicatePanel(copies))
  assert.match(html, /检测到本机存在 2 个同名副本/)
  assert.match(html, /若需清理本机多余副本，删除后需安全重启 Orca 生效/)
  assert.match(html, /元数据缺失，无法自动删除，需手动处理/)
  assert.match(html, /bs-duplicate-list bs-duplicate-list-scroll/)
  assert.match(html, /检测到 5 个同名副本：本机 2 个 · 云端 3 个/)
  assert.match(html, /参考更新/)
  assert.match(html, /MCP: magpie \(1\)/)
  assert.match(html, /时间仅供参考，建议结合下方差异对比确认/)
  assert.doesNotMatch(html, /重命名/)
  assert.doesNotMatch(html, /覆写本机/)
})

test('a candidate card never nests its expand button inside a label', () => {
  const copies = [
    duplicateCopy({
      description: 'A very long description that forces the expand control to appear on this card.',
      specialty: 'A very long description that forces the expand control to appear on this card.',
    }),
    duplicateCopy({
      copyId: 'remote:bots/twin-1',
      side: 'remote',
      path: 'bots/twin-1',
      description: 'A cloud copy of the same Bot.',
      specialty: 'A cloud copy of the same Bot.',
      metadataMissing: undefined,
    }),
  ]
  const html = renderPanel(duplicatePanel(copies))
  assert.match(html, /data-action="duplicate-expand"/)
  assert.match(html, /input[^>]*type="radio"[^>]*data-action="duplicate-keep"/)
  assert.doesNotMatch(html, /<label class="bs-duplicate-card/)

  let labelDepth = 0
  for (const match of html.matchAll(/<(\/?)(label|button)\b[^>]*>/gi)) {
    const closing = match[1] === '/'
    const tag = match[2].toLowerCase()
    if (tag === 'label') {
      labelDepth += closing ? -1 : 1
    } else if (!closing && labelDepth > 0) {
      assert.fail('a <button> is nested inside a <label>')
    }
  }
  assert.equal(labelDepth, 0)
})

test('a cleanup that leaves local duplicates warns instead of claiming the lock is lifted', () => {
  const success = selectDuplicateResolvedNotice(2, 0)
  assert.equal(success.tone, 'success')
  assert.match(success.text, /已解除重名锁定/)

  const stillLocked = selectDuplicateResolvedNotice(1, 2)
  assert.equal(stillLocked.tone, 'warning')
  assert.match(stillLocked.text, /本机仍存在 2 个同名副本，仍处于重名冲突，请先清理本机重复项/)
  assert.doesNotMatch(stillLocked.text, /已解除重名锁定/)
})

test('the comparison area renders both tabs, empty states, a push failure bar and escaped values', () => {
  const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>'
  const base = duplicatePanel([
    duplicateCopy({ path: hostile, description: hostile, specialty: hostile, commitSubject: hostile }),
    duplicateCopy({ copyId: 'remote:bots/x', side: 'remote', path: 'bots/x', metadataMissing: undefined }),
  ])

  const sameCopy = reduce(
    reduce(base, { type: 'duplicate/compare-select', side: 'right', copyId: 'local:twin-a' }),
    {
      type: 'duplicate/compare',
      compare: duplicateCompare({
        rightCopyId: 'local:twin-a',
        sameCopy: true,
        soulHunks: [],
        soulTotalHunks: 0,
        fileDiffs: [],
      }),
    },
  )
  const sameHtml = renderPanel(sameCopy)
  assert.match(sameHtml, /请选择两份不同副本进行对比/)
  assert.doesNotMatch(sameHtml, /<img src=x/)
  assert.match(sameHtml, /&lt;img src=x/)
  assert.match(sameHtml, /&lt;script&gt;alert/)
  assert.doesNotMatch(sameHtml, /<script>alert/)

  const soul = reduce(base, { type: 'duplicate/compare', compare: duplicateCompare() })
  const soulHtml = renderPanel(soul)
  assert.match(soulHtml, /SOUL\.md 逐行差异/)
  assert.match(soulHtml, /左侧副本/)
  assert.match(soulHtml, /右侧副本/)
  assert.match(soulHtml, /bs-hunk/)
  assert.match(soulHtml, /共 1 个差异块/)

  const files = reduce(reduce(soul, { type: 'duplicate/tab', tab: 'files' }), {
    type: 'duplicate/compare',
    compare: duplicateCompare(),
  })
  const filesHtml = renderPanel(files)
  assert.match(filesHtml, /文件清单对比/)
  assert.match(filesHtml, /仅左侧存在/)
  assert.match(filesHtml, /仅右侧存在/)
  assert.match(filesHtml, /双侧差异/)
  assert.match(filesHtml, /共 3 项差异/)
  assert.match(filesHtml, /头像：有差异/)

  const identicalFiles = reduce(files, {
    type: 'duplicate/compare',
    compare: duplicateCompare({ fileDiffs: [], avatarDiff: { changed: false, left: avatar(), right: avatar() } }),
  })
  const identicalHtml = renderPanel(identicalFiles)
  assert.match(identicalHtml, /文件清单一致/)
  assert.match(identicalHtml, /头像：一致/)

  const failed = reduce(reduce(base, { type: 'duplicate/confirmed', confirmed: true }), {
    type: 'duplicate/error',
    message: '推送被拒绝：网络不可达',
    rolledBack: true,
  })
  assert.equal(failed.duplicate?.errorRolledBack, true)
  const failedHtml = renderPanel(failed)
  assert.match(failedHtml, /推送被拒绝：网络不可达/)
  assert.match(failedHtml, /已自动撤回本次本地提交，远端仓库未受影响，可稍后重试/)
  assert.doesNotMatch(failedHtml, /data-action="duplicate-confirm" disabled/)

  const unknownRollback = reduce(failed, {
    type: 'duplicate/error',
    message: '轮询中断',
    rolledBack: false,
  })
  assert.equal(unknownRollback.duplicate?.errorRolledBack, false)
  const unknownHtml = renderPanel(unknownRollback)
  assert.match(unknownHtml, /未能确认本地提交已撤回，请先刷新确认远端与本地缓存状态，再决定是否重试/)
  assert.doesNotMatch(unknownHtml, /已自动撤回本次本地提交/)

  const comparedError = reduce(base, { type: 'duplicate/compare-failed', message: '对比失败' })
  assert.match(renderPanel(comparedError), /副本对比失败/)
})

// ---------------------------------------------------------------- sync scope, unsynced, residue, 2A cleanup

test('the scope summary preselects the backend default and edits rules inline', () => {
  const withScope = (scope: NonNullable<DiffOverview['scope']>) =>
    reduce(inDiff({ scope }), { type: 'diff/tab', tab: 'files' })

  // Revision clause 1: a single-side local change preselects local-to-remote.
  const localOnly = withScope(
    scopeOverview({
      summary: { include: ['references'], exclude: ['templates'] },
      changed: true,
      defaultDirection: 'local-to-remote',
    }),
  )
  assert.ok(localOnly.diff)
  assert.equal(localOnly.diff.scope.direction, 'local-to-remote')
  assert.equal(localOnly.diff.scope.expanded, false)
  const collapsed = renderPanel(localOnly)
  assert.match(collapsed, /同步范围/)
  assert.match(collapsed, /默认同步 <code class="bs-mono">skills\/、corpus\/<\/code>/)
  assert.match(collapsed, /额外纳入 1 项/)
  assert.match(collapsed, /已排除 1 项/)
  assert.match(collapsed, /管理同步范围/)
  assert.match(
    collapsed,
    /data-action="scope-direction" data-direction="local-to-remote" aria-pressed="true"/,
  )
  assert.doesNotMatch(collapsed, /data-action="scope-draft"/, 'the manager is collapsed by default')
  assert.equal(selectSelectionSummary(localOnly.diff).push, 1, 'the scope direction counts as a push')

  // Revision clause 1: a both-side conflict preselects skip.
  const conflict = withScope(
    scopeOverview({ changed: true, conflict: true, defaultDirection: 'skip' }),
  )
  assert.equal(conflict.diff?.scope.direction, 'skip')
  assert.match(renderPanel(conflict), /同步范围双端冲突/)
  assert.equal(selectSelectionSummary(conflict.diff!).selected, 0)

  // Expanding the manager lists default and custom rules plus the add row.
  const expanded = reduce(localOnly, { type: 'scope/toggle' })
  const expandedHtml = renderPanel(expanded)
  assert.match(expandedHtml, /data-action="scope-draft"/)
  assert.match(expandedHtml, /data-action="scope-exclude" data-path="skills"/)
  assert.match(expandedHtml, /data-action="scope-reset" data-path="references"/)
  assert.match(expandedHtml, /data-action="scope-reset" data-path="templates"/)
  assert.match(expandedHtml, /撤销规则/)
  assert.match(expandedHtml, /移出同步/)

  // Include a new path (the draft is trimmed), then save.
  const typed = reduce(expanded, { type: 'scope/draft', value: 'reports/' })
  const included = reduce(typed, { type: 'scope/include', path: 'reports/' })
  assert.ok(included.diff)
  assert.deepEqual(included.diff.scope.include, ['references', 'reports'])
  assert.equal(included.diff.scope.draft, '')
  assert.equal(included.diff.scope.saving, true)
  const saved = reduce(included, {
    type: 'scope/saved',
    scope: { schemaVersion: 1, include: ['references', 'reports'], exclude: ['templates'] },
    summary: scopeSummary({ include: ['references', 'reports'], exclude: ['templates'] }),
  })
  assert.equal(saved.diff?.scope.saving, false)
  assert.deepEqual(saved.diff?.scope.include, ['references', 'reports'])
  assert.match(renderPanel(saved), /额外纳入 2 项/)

  // Revision clause 3: excluding skills is allowed and shows a clear inline hint.
  const excluded = reduce(saved, { type: 'scope/exclude', path: 'skills' })
  assert.equal(excluded.diff?.scope.exclude.includes('skills'), true)
  assert.equal(selectScopeSkillsExcluded(excluded.diff!.scope), true)
  const excludedHtml = renderPanel(excluded)
  assert.match(
    excludedHtml,
    /移出 <code class="bs-mono">skills\/<\/code> 后，该 Bot 的技能包将不再跨设备同步/,
  )
  assert.match(excludedHtml, /data-action="scope-reset" data-path="skills"/)

  // Reset restores the default and removes the hint.
  const restored = reduce(excluded, { type: 'scope/reset', path: 'skills' })
  assert.equal(restored.diff?.scope.exclude.includes('skills'), false)
  assert.doesNotMatch(renderPanel(restored), /该 Bot 的技能包将不再跨设备同步/)

  // Illegal paths (red line, absolute, ..) are refused inline without touching the rules.
  for (const bad of ['../outside', '/etc/passwd', 'C:\\temp', 'SOUL.md', '']) {
    const result = reduce(restored, { type: 'scope/include', path: bad })
    assert.ok(result.diff?.scope.draftError, `expected an inline error for ${JSON.stringify(bad)}`)
    assert.deepEqual(result.diff?.scope.include, restored.diff?.scope.include)
  }
  const invalidHtml = renderPanel(
    reduce(reduce(restored, { type: 'scope/draft', value: '../outside' }), {
      type: 'scope/include',
      path: '../outside',
    }),
  )
  assert.match(invalidHtml, /路径不能包含 \. 或 \.\. 片段/)
  assert.match(invalidHtml, /bs-input-invalid/)

  // A non-empty invalid path gets a specific reason; only a truly empty input gets the generic hint.
  const outside = reduce(restored, { type: 'scope/include', path: '../outside' })
  assert.match(outside.diff?.scope.draftError ?? '', /越界引用/)
  assert.doesNotMatch(
    outside.diff?.scope.draftError ?? '',
    /请填写要纳入同步的目录或文件/,
  )
  const absolute = reduce(restored, { type: 'scope/include', path: '/etc/passwd' })
  assert.match(absolute.diff?.scope.draftError ?? '', /绝对路径/)
  assert.doesNotMatch(absolute.diff?.scope.draftError ?? '', /请填写要纳入同步的目录或文件/)
  const emptyDraft = reduce(restored, { type: 'scope/include', path: '   ' })
  assert.equal(emptyDraft.diff?.scope.draftError, '请填写要纳入同步的目录或文件')

  // A worker invalid_params failure rolls the optimistic edit back and shows the error inline.
  const pending = reduce(restored, { type: 'scope/include', path: 'templates' })
  assert.equal(pending.diff?.scope.include.includes('templates'), true)
  const failed = reduce(pending, { type: 'scope/failed', message: '「templates」不被接受' })
  assert.equal(failed.diff?.scope.include.includes('templates'), false)
  assert.equal(failed.diff?.scope.exclude.includes('templates'), true)
  assert.equal(failed.diff?.scope.saving, false)
  assert.equal(failed.diff?.scope.error, '「templates」不被接受')
  assert.match(renderPanel(failed), /「templates」不被接受/)
})

test('unsynced candidates stay collapsed, page their details and include into the scope', () => {
  const groups = [
    unsyncedGroup({ path: 'references', fileCount: 12, totalBytes: 88 * 1024 }),
    unsyncedGroup({ path: 'reports', fileCount: 45, totalBytes: 210 * 1024 }),
    unsyncedGroup({ path: 'notes.md', kind: 'file', fileCount: 1, totalBytes: 2048 }),
  ]
  const state = reduce(
    inDiff({ scope: scopeOverview({ summary: {} }), unsynced: { total: 58, groups } }),
    { type: 'diff/tab', tab: 'files' },
  )
  const collapsed = renderPanel(state)
  assert.match(collapsed, /本机未同步的目录与文件（58 项）/)
  assert.match(collapsed, /data-action="unsynced-toggle"/)
  assert.doesNotMatch(collapsed, /data-action="unsynced-include"/, 'collapsed by default')

  const expanded = reduce(state, { type: 'unsynced/toggle' })
  const expandedHtml = renderPanel(expanded)
  assert.match(expandedHtml, /data-action="unsynced-include" data-path="reports"/)
  assert.match(expandedHtml, /45 个文件 · 210 KiB/)

  const loading = reduce(expanded, { type: 'unsynced/detail-loading', path: 'reports', offset: 0 })
  assert.match(renderPanel(loading), /bs-skeleton/)
  const items = Array.from({ length: UNSYNCED_PAGE_SIZE }, (_, index) => ({
    relPath: `reports/entry-${index}.md`,
    size: 1024,
  }))
  const page = reduce(loading, {
    type: 'unsynced/detail-page',
    path: 'reports',
    page: { total: 45, offset: 0, limit: UNSYNCED_PAGE_SIZE, items },
  })
  const pageHtml = renderPanel(page)
  assert.match(pageHtml, /reports\/entry-0\.md/)
  assert.match(pageHtml, /共 45 项，当前显示 1–20 项/)
  assert.match(pageHtml, /data-action="unsynced-detail-page" data-path="reports" data-offset="20"/)

  // Including the group updates the scope and removes the group from the unsynced list.
  const included = reduce(page, { type: 'scope/include', path: 'reports' })
  assert.equal(included.diff?.scope.include.includes('reports'), true)
  assert.equal(included.diff?.scope.saving, true)
  const saved = reduce(included, {
    type: 'scope/saved',
    scope: { schemaVersion: 1, include: ['reports'], exclude: [] },
    summary: scopeSummary({ include: ['reports'] }),
  })
  assert.equal(saved.diff?.unsynced.groups.some((group) => group.path === 'reports'), false)
  assert.equal(saved.diff?.unsynced.total, 13)
  assert.match(renderPanel(saved), /本机未同步的目录与文件（13 项）/)

  // Empty unsynced renders no placeholder section at all.
  const empty = reduce(inDiff({ unsynced: { total: 0, groups: [] } }), {
    type: 'diff/tab',
    tab: 'files',
  })
  assert.doesNotMatch(renderPanel(empty), /bs-unsynced/)
})

test('cloud residue cleaning needs a checked confirmation and rolls back on failure', () => {
  const groups = [
    residueGroup({ path: 'references/old', fileCount: 14, totalBytes: 64 * 1024 }),
    residueGroup({ path: 'templates/legacy', fileCount: 8, totalBytes: 22 * 1024 }),
  ]
  const state = reduce(inDiff({ residue: { total: 22, groups } }), {
    type: 'diff/tab',
    tab: 'files',
  })
  const html = renderPanel(state)
  assert.match(html, /云端残留旧副本/)
  assert.match(html, /云端含 22 项未同步历史文件/)
  assert.match(html, /data-action="residue-include" data-path="references\/old"/)
  assert.match(html, /data-action="residue-clean" data-path="references\/old"/)
  assert.match(html, /data-action="residue-clean-all"/)
  assert.doesNotMatch(html, /data-action="residue-confirm"/)

  // Single-dir confirmation: checkbox-gated second confirmation.
  const opened = reduce(state, { type: 'residue/confirm-open', paths: ['references/old'] })
  assert.deepEqual(opened.diff?.residue.confirmPaths, ['references/old'])
  assert.equal(selectResidueCleanGate(opened).ok, false)
  assert.match(selectResidueCleanGate(opened).reason ?? '', /勾选确认/)
  const openedHtml = renderPanel(opened)
  assert.match(openedHtml, /仅删除云端私有仓库中的旧副本，绝不修改或删除本机文件/)
  assert.match(openedHtml, /将删除 <strong>1<\/strong> 个目录或文件、共 <strong>14<\/strong> 个文件/)
  assert.match(openedHtml, /data-action="residue-confirm" disabled/)
  assert.match(
    openedHtml,
    /class="bs-confirm bs-confirm-danger bs-residue-confirm" role="region" aria-label="确认清理云端旧副本"/,
  )
  assert.doesNotMatch(openedHtml, /bs-residue-confirm" role="dialog"/)

  const confirmed = reduce(opened, { type: 'residue/confirmed', confirmed: true })
  assert.equal(selectResidueCleanGate(confirmed).ok, true)
  assert.doesNotMatch(renderPanel(confirmed), /data-action="residue-confirm" disabled/)

  // Batch clean covers every remaining group and lists the totals.
  const batch = reduce(confirmed, {
    type: 'residue/confirm-open',
    paths: groups.map((group) => group.path),
  })
  assert.deepEqual(
    selectResidueConfirmGroups(batch).map((group) => group.path),
    ['references/old', 'templates/legacy'],
  )
  assert.equal(batch.diff?.residue.confirmed, false, 'opening a new confirmation drops a stale checkbox')
  const batchHtml = renderPanel(reduce(batch, { type: 'residue/confirmed', confirmed: true }))
  assert.match(batchHtml, /确认清理 2 个云端旧副本（共 22 个文件）？/)
  assert.match(batchHtml, /共 <strong>22<\/strong> 个文件（86\.0 KiB）/) 

  // Clean success removes the groups and clears the confirmation.
  const cleaned = reduce(confirmed, {
    type: 'residue/cleaned',
    removed: ['references/old'],
    bots: [bot({ residueCount: 8 })],
  })
  assert.deepEqual(cleaned.diff?.residue.groups.map((group) => group.path), ['templates/legacy'])
  assert.equal(cleaned.diff?.residue.total, 8)
  assert.equal(cleaned.diff?.residue.confirmPaths, null)
  assert.equal(cleaned.bots[0].residueCount, 8)

  // A failed clean keeps the paths for retry and promises the rollback.
  const submitting = reduce(confirmed, {
    type: 'residue/submitting',
    submitting: true,
    paths: ['references/old'],
  })
  assert.match(renderPanel(submitting), /正在清理…/)
  const failed = reduce(submitting, {
    type: 'residue/clean-failed',
    message: '推送被拒绝',
    rolledBack: true,
  })
  assert.equal(failed.diff?.residue.submitting, false)
  assert.deepEqual(failed.diff?.residue.error?.retryPaths, ['references/old'])
  const failedHtml = renderPanel(failed)
  assert.match(failedHtml, /推送被拒绝/)
  assert.match(failedHtml, /已自动撤回本次本地提交，远端仓库未受影响，可重试/)
  assert.match(failedHtml, /data-action="residue-retry"/)
  const retried = reduce(failed, {
    type: 'residue/submitting',
    submitting: true,
    paths: ['references/old'],
  })
  assert.equal(retried.diff?.residue.error, null)
  assert.equal(retried.diff?.residue.submitting, true)

  const unknownRollback = reduce(submitting, {
    type: 'residue/clean-failed',
    message: '轮询中断',
    rolledBack: false,
  })
  assert.match(renderPanel(unknownRollback), /未能确认本地提交已撤回/)

  // Keep-and-include adds the path to the scope and removes the residue group.
  const including = reduce(state, {
    type: 'residue/including',
    path: 'templates/legacy',
    including: true,
  })
  const included = reduce(including, {
    type: 'residue/included',
    path: 'templates/legacy',
    scope: { schemaVersion: 1, include: ['templates/legacy'], exclude: [] },
    summary: scopeSummary({ include: ['templates/legacy'] }),
  })
  assert.deepEqual(included.diff?.residue.groups.map((group) => group.path), ['references/old'])
  assert.equal(included.diff?.scope.include.includes('templates/legacy'), true)
  assert.equal(included.diff?.residue.including['templates/legacy'], undefined)

  const includeFailed = reduce(including, {
    type: 'residue/include-failed',
    path: 'templates/legacy',
    message: '范围更新失败',
  })
  assert.match(renderPanel(includeFailed), /范围更新失败/)
  assert.equal(includeFailed.diff?.residue.including['templates/legacy'], undefined)

  // A successful cleanup says both that the cloud copies were removed and that local files stay.
  const cleanedNotice = selectResidueCleanedNotice(2)
  assert.equal(cleanedNotice.tone, 'success')
  assert.match(cleanedNotice.text, /云端旧副本已清理，本机文件已保留/)
  assert.match(cleanedNotice.text, /2 项/)
})

test('2A local old-copy cleanup cards separate safe and unsafe prompts and gate deletion', () => {
  const prompts = [
    cleanupPrompt({ path: 'references', cleanupId: 'cl-1', localFileCount: 6, newOrModifiedCount: 0, safe: true }),
    cleanupPrompt({ path: 'templates', cleanupId: 'cl-2', localFileCount: 9, newOrModifiedCount: 3, safe: false }),
  ]
  const state = reduce(inDiff({ cleanupPrompts: prompts }), { type: 'diff/tab', tab: 'files' })
  const html = renderPanel(state)
  assert.match(html, /云端已清理的本机旧副本/)
  assert.match(html, /bs-cleanup-card-safe/)
  assert.match(html, /bs-cleanup-card-warn/)
  assert.match(html, /包含 3 个本机新增或修改过的文件（共 9 个文件）/)
  assert.match(html, /data-action="cleanup-clean-open" data-path="templates"/)
  assert.match(html, /data-action="cleanup-keep" data-path="references"/)
  assert.match(html, /保留本机文件（不再提示）/)
  assert.doesNotMatch(html, /含 3 个本机新增\/修改文件，删除后无法通过 bot-sync 恢复/)

  // Opening the confirmation for the unsafe prompt adds the second warning and gates the button.
  const opened = reduce(state, { type: 'cleanup/confirm-open', path: 'templates' })
  assert.equal(selectCleanupGate(opened, 'templates').ok, false)
  assert.match(selectCleanupGate(opened, 'templates').reason ?? '', /勾选确认/)
  const openedHtml = renderPanel(opened)
  assert.match(openedHtml, /含 3 个本机新增\/修改文件，删除后无法通过 bot-sync 恢复/)
  assert.match(openedHtml, /data-action="cleanup-confirm" data-path="templates" disabled/)
  assert.match(
    openedHtml,
    /class="bs-confirm bs-confirm-danger bs-cleanup-confirm" role="region" aria-label="确认清理本机旧副本"/,
  )
  assert.doesNotMatch(openedHtml, /bs-cleanup-confirm" role="dialog"/)

  const confirmed = reduce(opened, { type: 'cleanup/confirmed', path: 'templates', confirmed: true })
  assert.equal(selectCleanupGate(confirmed, 'templates').ok, true)
  assert.doesNotMatch(
    renderPanel(confirmed),
    /data-action="cleanup-confirm" data-path="templates" disabled/,
  )

  // The safe prompt needs no second warning.
  const safeOpened = reduce(
    reduce(state, { type: 'cleanup/confirm-open', path: 'references' }),
    { type: 'cleanup/confirmed', path: 'references', confirmed: true },
  )
  const safeHtml = renderPanel(safeOpened)
  assert.doesNotMatch(safeHtml, /含 0 个本机新增\/修改文件/)
  assert.match(safeHtml, /确认清理本机旧副本/)

  // Clean and keep each remove exactly their prompt.
  const cleaned = reduce(confirmed, {
    type: 'cleanup/cleaned',
    path: 'templates',
    removed: true,
    bots: [bot({ localOldCopyCount: 1 })],
  })
  assert.deepEqual(cleaned.diff?.cleanup.items.map((item) => item.prompt.path), ['references'])
  const kept = reduce(cleaned, {
    type: 'cleanup/kept',
    path: 'references',
    bots: [bot({ localOldCopyCount: 0 })],
  })
  assert.equal(kept.diff?.cleanup.items.length, 0)
  assert.doesNotMatch(renderPanel(kept), /bs-cleanup-card/)

  // A cleanup failure stays inline on that card and clears the submitting state.
  const failed = reduce(confirmed, {
    type: 'cleanup/failed',
    path: 'templates',
    message: '文件被占用，无法删除',
  })
  assert.equal(selectCleanupGate(failed, 'templates').ok, false)
  assert.match(renderPanel(failed), /文件被占用，无法删除/)
  assert.equal(
    failed.diff?.cleanup.items.find((item) => item.prompt.path === 'templates')?.submitting,
    false,
  )

  // An empty prompt list renders no placeholder section.
  const empty = reduce(inDiff({ cleanupPrompts: [] }), { type: 'diff/tab', tab: 'files' })
  assert.doesNotMatch(renderPanel(empty), /bs-cleanup/)

  // Coarse cleanup records: X=Y, so the card must not claim "X new/modified" and the confirmation
  // warns even when newOrModifiedCount is 0.
  const coarsePrompts = [
    cleanupPrompt({ path: 'reports', cleanupId: 'cl-3', localFileCount: 4, newOrModifiedCount: 4, safe: false, coarse: true }),
    cleanupPrompt({ path: 'archive', cleanupId: 'cl-4', localFileCount: 0, newOrModifiedCount: 0, safe: false, coarse: true }),
  ]
  const coarseState = reduce(inDiff({ cleanupPrompts: coarsePrompts }), { type: 'diff/tab', tab: 'files' })
  const coarseHtml = renderPanel(coarseState)
  assert.match(coarseHtml, /本机共 4 个文件（该清理记录为粗略记录，无法逐文件比对，请谨慎处理）/)
  assert.match(coarseHtml, /本机共 0 个文件（该清理记录为粗略记录，无法逐文件比对，请谨慎处理）/)
  assert.doesNotMatch(coarseHtml, /包含 4 个本机新增或修改过的文件/)
  assert.match(coarseHtml, /bs-cleanup-card-warn/)
  assert.match(coarseHtml, /data-action="cleanup-clean-open" data-path="reports"/)
  assert.match(coarseHtml, /data-action="cleanup-keep" data-path="reports"/)

  const coarseOpened = reduce(coarseState, { type: 'cleanup/confirm-open', path: 'reports' })
  const coarseConfirmHtml = renderPanel(coarseOpened)
  assert.match(
    coarseConfirmHtml,
    /含 4 个本机文件（该清理记录为粗略记录，无法逐文件比对），删除后无法通过 bot-sync 恢复/,
  )
  assert.doesNotMatch(coarseConfirmHtml, /含 4 个本机新增\/修改文件/)

  // A coarse record with localFileCount 0 and newOrModifiedCount 0 is still unsafe (safe=false):
  // the second warning must still be shown.
  const zeroOpened = reduce(coarseState, { type: 'cleanup/confirm-open', path: 'archive' })
  const zeroConfirmHtml = renderPanel(zeroOpened)
  assert.match(
    zeroConfirmHtml,
    /含 0 个本机文件（该清理记录为粗略记录，无法逐文件比对），删除后无法通过 bot-sync 恢复/,
  )
})

test('list cards show mild scope badges and omit them when the counts are zero', () => {
  const state = reduce(createInitialState(), {
    type: 'bootstrap/loaded',
    bootstrap: bootstrap({
      bots: [
        bot({ identityKey: 'k1', name: 'Residue Bot', residueCount: 12, unsyncedCount: 5, localOldCopyCount: 2 }),
        bot({ identityKey: 'k2', name: 'Clean Bot', residueCount: 0, unsyncedCount: 0, localOldCopyCount: 0 }),
        bot({ identityKey: 'k3', name: 'Legacy Bot' }),
      ],
    }),
  })
  const html = renderPanel(state)
  assert.match(html, /云端含 12 项未同步历史文件/)
  assert.match(html, /本机含 5 项未同步文件/)
  assert.match(html, /本机含 2 项云端已清理旧副本/)
  assert.equal(
    (html.match(/bs-bot-scope-badges/g) ?? []).length,
    1,
    'only the Bot with counts renders the badge row',
  )
  assert.match(html, /Clean Bot/)
  assert.match(html, /Legacy Bot/)
})

test('the files tab adds no placeholder sections when scope data is absent or empty', () => {
  const plain = reduce(inDiff(), { type: 'diff/tab', tab: 'files' })
  const plainHtml = renderPanel(plain)
  assert.doesNotMatch(plainHtml, /bs-scope/)
  assert.doesNotMatch(plainHtml, /bs-unsynced/)
  assert.doesNotMatch(plainHtml, /bs-residue/)
  assert.doesNotMatch(plainHtml, /bs-cleanup/)

  const empty = reduce(
    inDiff({
      scope: scopeOverview({ summary: {} }),
      unsynced: { total: 0, groups: [] },
      residue: { total: 0, groups: [] },
      cleanupPrompts: [],
    }),
    { type: 'diff/tab', tab: 'files' },
  )
  const emptyHtml = renderPanel(empty)
  assert.match(emptyHtml, /同步范围/, 'the summary bar stays when the scope block exists')
  assert.match(emptyHtml, /额外纳入 0 项/)
  assert.match(emptyHtml, /已排除 0 项/)
  assert.doesNotMatch(emptyHtml, /bs-unsynced/)
  assert.doesNotMatch(emptyHtml, /bs-residue/)
  assert.doesNotMatch(emptyHtml, /bs-cleanup/)
})
