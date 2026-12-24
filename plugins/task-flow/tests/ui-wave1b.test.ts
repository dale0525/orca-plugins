import assert from 'node:assert/strict'
import { test } from 'node:test'
import { overlayOpenFor } from '../src/editor/board-sync.ts'
import {
  collectIssueLabels,
  filterIssueRows,
  formatIssueTime,
  issueLabelTone,
} from '../src/ui/issues-drawer.ts'
import { agentCliStatus, canRunAgentCli, runningFromActiveRun } from '../src/ui/agent-cli-panel.ts'
import type { AgentCliItemView, GhIssueRow } from '../src/protocol.ts'

const row = (overrides: Partial<GhIssueRow> = {}): GhIssueRow => ({
  repo: 'acme/webapp',
  number: 142,
  title: 'Support multi-repo filter',
  author: 'owner',
  labels: ['ready-for-agent'],
  updatedAt: '2026-01-01T00:00:00Z',
  url: 'https://github.com/acme/webapp/issues/142',
  issueKey: 'acme/webapp#142',
  authorRelation: 'owner',
  ...overrides,
})

test('filterIssueRows filters by repo, tag label and keyword', () => {
  const rows = [
    row(),
    row({
      repo: 'acme/cli-core',
      number: 139,
      title: 'Windows build path bug',
      author: 'contributor',
      labels: ['bug'],
      issueKey: 'acme/cli-core#139',
      authorRelation: 'external',
    }),
  ]
  assert.equal(filterIssueRows(rows, { repo: 'all', query: '', label: '' }).length, 2)
  assert.equal(filterIssueRows(rows, { repo: 'all', query: '#139', label: '' }).length, 1)
  assert.equal(filterIssueRows(rows, { repo: 'all', query: 'windows', label: '' })[0]?.number, 139)
  assert.equal(filterIssueRows(rows, { repo: 'all', query: '', label: 'bug' })[0]?.number, 139)
  assert.equal(filterIssueRows(rows, { repo: 'acme/webapp', query: '', label: '' }).length, 1)
  assert.equal(filterIssueRows(rows, { repo: 'all', query: 'no-match', label: '' }).length, 0)
})

test('collectIssueLabels returns unique labels in first-seen order (max 8)', () => {
  const rows = [
    row({ labels: ['spec', 'ready-for-agent'] }),
    row({ labels: ['bug', 'spec'] }),
    ...Array.from({ length: 10 }, (_, index) => row({ labels: [`tag-${index}`] })),
  ]
  const labels = collectIssueLabels(rows)
  assert.deepEqual(labels.slice(0, 3), ['spec', 'ready-for-agent', 'bug'])
  assert.equal(labels.length, 8)
})

test('formatIssueTime and issueLabelTone produce the drawer wording', () => {
  const now = Date.parse('2026-01-01T12:00:00Z')
  assert.equal(formatIssueTime('2026-01-01T11:59:40Z', now), '刚刚')
  assert.equal(formatIssueTime('2026-01-01T11:42:00Z', now), '18 分钟前')
  assert.equal(formatIssueTime('2026-01-01T10:00:00Z', now), '2 小时前')
  assert.equal(formatIssueTime('2025-12-31T11:00:00Z', now), '昨天')
  assert.equal(formatIssueTime('2025-12-29T11:00:00Z', now), '3 天前')
  assert.equal(formatIssueTime('not-a-date', now), '—')
  assert.equal(issueLabelTone('bug'), 'danger')
  assert.equal(issueLabelTone('ready-for-agent'), 'accent')
  assert.equal(issueLabelTone('spec'), 'neutral')
})

test('the board lock treats the GitHub Issues drawer as an overlay', () => {
  assert.equal(
    overlayOpenFor({ modalOpen: false, drawerOpen: false, watchdogDrawerOpen: false, issuesDrawerOpen: true }),
    true,
  )
  assert.equal(
    overlayOpenFor({ modalOpen: false, drawerOpen: false, watchdogDrawerOpen: false }),
    false,
  )
})

test('agent CLI row status and action availability are pure presentation rules', () => {
  const base: AgentCliItemView = {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    source: 'external',
    installed: true,
    version: '1.8.0',
    orcaRecognized: true,
    action: 'update',
    manager: 'npm',
    commandPlan: {
      manager: 'npm',
      file: 'npm',
      args: ['install', '-g', '@earendil-works/pi-coding-agent@latest'],
      display: 'npm install -g @earendil-works/pi-coding-agent@latest',
    },
    manualCommand: 'npm install -g @earendil-works/pi-coding-agent@latest',
  }
  assert.deepEqual(agentCliStatus(base), { label: 'v1.8.0', tone: 'success' })
  assert.equal(canRunAgentCli(base), true)
  assert.deepEqual(agentCliStatus({ ...base, installed: false, version: null }), {
    label: '未安装',
    tone: 'idle',
  })
  assert.equal(canRunAgentCli({ ...base, commandPlan: null }), false)
})

test('runningFromActiveRun restores a remounted panel into the live running state', () => {
  assert.equal(runningFromActiveRun(null), null)
  assert.equal(runningFromActiveRun(undefined), null)
  assert.deepEqual(
    runningFromActiveRun({
      cliId: 'opencode',
      runId: 'mock-opencode-1',
      commandDisplay: 'npm install -g opencode-ai@latest',
      tail: ['added 1 package'],
    }),
    {
      cliId: 'opencode',
      runId: 'mock-opencode-1',
      commandDisplay: 'npm install -g opencode-ai@latest',
      tail: ['added 1 package'],
      local: false,
    },
  )
})
