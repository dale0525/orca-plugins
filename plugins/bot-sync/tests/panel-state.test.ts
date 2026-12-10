import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createInitialState,
  createDiffState,
  reduce,
  selectCanTriggerRestart,
  selectDiffTabCounts,
  selectFilterCounts,
  selectManualPort,
  selectNeedsIdentityConfirmation,
  selectSelectionSummary,
  selectSubmitGate,
  selectVisibleBots,
  selectVisibleResult,
  hasFormErrors,
  listAvatarKey,
  validateConfigForm,
  type Bootstrap,
  type DiffOverview,
  type PanelState,
} from '../src/panel/state.ts'
import { renderPanel } from '../src/panel/render.ts'
import { describeError } from '../src/panel/errors.ts'
import type { AvatarDescriptor, BotListItem, FileDiffItem, McpServerDiff, MetaFieldDiff, PendingOp, SoulHunk } from '../src/shared/types.ts'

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
    touchesIdentityParagraph: true,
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
    },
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

test('a selection that rewrites the identity paragraph needs an explicit confirmation', () => {
  const state = inDiff()
  const pulled = reduce(state, { type: 'diff/direction', scope: 'soul', id: 'h0:abc12345', direction: 'remote-to-local' })
  assert.ok(pulled.diff)
  assert.equal(selectNeedsIdentityConfirmation(pulled.diff), true)
  const blocked = selectSubmitGate(pulled)
  assert.equal(blocked.ok, false)
  assert.match(blocked.reason ?? '', /一句话定位/)

  const confirmed = reduce(pulled, { type: 'diff/identity-confirm', confirmed: true })
  assert.equal(selectSubmitGate(confirmed).ok, true)
  assert.match(renderPanel(confirmed), /我已确认接受该身份描述变更/)

  const unrelated = inDiff({
    soul: {
      identical: false,
      eolOnlyDifference: false,
      hasBareCrWarning: false,
      totalHunks: 1,
      offset: 0,
      hunks: [hunk({ id: 'h1:def67890', touchesIdentityParagraph: false })],
    },
  })
  const pushed = reduce(unrelated, { type: 'diff/direction', scope: 'soul', id: 'h1:def67890', direction: 'local-to-remote' })
  assert.ok(pushed.diff)
  assert.equal(selectNeedsIdentityConfirmation(pushed.diff), false)
  assert.equal(selectSubmitGate(pushed).ok, true)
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
  assert.equal(selectSubmitGate(state).ok, false, 'the identity paragraph is part of this preset')
  const confirmed = reduce(state, { type: 'diff/identity-confirm', confirmed: true })
  assert.equal(selectSubmitGate(confirmed).ok, true)
  const busy = reduce(confirmed, { type: 'job/started', job: { jobId: 'job-9', status: 'running' } })
  const gate = selectSubmitGate(busy)
  assert.equal(gate.ok, false)
  assert.match(gate.reason ?? '', /另一个同步任务/)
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
      hunks: [{ ...hunk({ id: 'p0', touchesIdentityParagraph: false, lines: [{ kind: 'remove', oldLine: 1, text: '## Checklist' }] }) }],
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
