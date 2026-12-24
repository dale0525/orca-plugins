import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  activeIssueLink,
  buildIssueDispatch,
  classifyGhFailure,
  createGhClient,
  decorateIssueRow,
  discoverGithubRepos,
  enabledGithubRepos,
  issueKeyOf,
  parseGithubCanonicalKey,
  parseIssueKey,
  parseRepoListSetting,
  sanitizeIssueLinks,
  truncateIssueBody,
  trimIssueLinks,
  upsertIssueLink,
} from '../src/github-issues.ts'
import type { ExecFileFn } from '../src/orca-cli.ts'
import type { IssueLink, RawRepo } from '../src/protocol.ts'
import { NO_REPLY_HINT } from '../src/protocol.ts'

/* ------------------------------------------------------------------ canonicalKey & repo discovery */

test('parseGithubCanonicalKey reads owner/repo from github.com keys and ignores other hosts', () => {
  assert.equal(parseGithubCanonicalKey('github.com/acme/webapp'), 'acme/webapp')
  assert.equal(parseGithubCanonicalKey('github.com/acme/webapp.git'), 'acme/webapp')
  assert.equal(parseGithubCanonicalKey('https://github.com/acme/webapp'), 'acme/webapp')
  assert.equal(parseGithubCanonicalKey('git@github.com:acme/webapp.git'), 'acme/webapp')
  assert.equal(parseGithubCanonicalKey('www.github.com/acme/webapp'), 'acme/webapp')
  assert.equal(parseGithubCanonicalKey('gitlab.com/acme/webapp'), null)
  assert.equal(parseGithubCanonicalKey('bitbucket.org/acme/webapp'), null)
  assert.equal(parseGithubCanonicalKey('local/path/only'), null)
  assert.equal(parseGithubCanonicalKey(''), null)
  assert.equal(parseGithubCanonicalKey(null), null)
  assert.equal(parseGithubCanonicalKey('github.com/acme'), null)
})

test('discoverGithubRepos ignores hidden and non-GitHub repos and dedupes case-insensitively', () => {
  const repos: RawRepo[] = [
    { id: '1', displayName: 'Web', gitRemoteIdentity: { canonicalKey: 'github.com/acme/webapp' } },
    { id: '2', displayName: 'Web copy', gitRemoteIdentity: { canonicalKey: 'github.com/ACME/WebApp' } },
    { id: '3', displayName: 'Hidden', hiddenAt: 123, gitRemoteIdentity: { canonicalKey: 'github.com/acme/hidden' } },
    { id: '4', displayName: 'GL', gitRemoteIdentity: { canonicalKey: 'gitlab.com/acme/gl' } },
    { id: '5', displayName: 'Local' },
    { id: '6', displayName: 'Cli', gitRemoteIdentity: { canonicalKey: 'github.com/acme/cli-core' } },
  ]
  assert.deepEqual(discoverGithubRepos(repos), ['acme/cli-core', 'acme/webapp'])
})

test('parseRepoListSetting and enabledGithubRepos merge extra, exclude and discovered repos', () => {
  assert.deepEqual(parseRepoListSetting('acme/webapp, acme/cli-core\nbad token\nacme/webapp'), [
    'acme/webapp',
    'acme/cli-core',
  ])
  assert.deepEqual(parseRepoListSetting('https://github.com/acme/foo.git'), ['acme/foo'])
  const enabled = enabledGithubRepos({
    discovered: ['acme/webapp', 'acme/cli-core'],
    extra: ['acme/manual', 'ACME/WebApp'],
    excluded: ['ACME/CLI-CORE'],
  })
  assert.deepEqual(enabled, ['acme/webapp', 'acme/manual'])
})

/* ------------------------------------------------------------------ issueLinks state machine */

const link = (issueKey: string, chatId: string, createdAt: number): IssueLink => ({
  issueKey,
  url: `https://github.com/${issueKey.replace('#', '/issues/')}`,
  orchestratorChatId: chatId,
  bot: 'Orchestrator',
  createdAt,
})

test('issueKey parse/format is stable', () => {
  assert.equal(issueKeyOf('acme/webapp', 12), 'acme/webapp#12')
  assert.deepEqual(parseIssueKey('acme/webapp#12'), { repo: 'acme/webapp', number: 12 })
  assert.equal(parseIssueKey('acme/webapp#0'), null)
  assert.equal(parseIssueKey('not-a-key'), null)
})

test('sanitizeIssueLinks drops malformed rows and keeps the newest per issueKey', () => {
  const rows = sanitizeIssueLinks([
    { ...link('acme/webapp#1', 'chat-old', 100) },
    { ...link('acme/webapp#1', 'chat-new', 200) },
    { issueKey: 'bad', url: 'u', orchestratorChatId: 'c', bot: 'b', createdAt: 1 },
    { issueKey: 'acme/webapp#2', url: '', orchestratorChatId: 'c', bot: 'b', createdAt: 1 },
    { issueKey: 'acme/webapp#3', url: 'u', orchestratorChatId: '', bot: 'b', createdAt: 1 },
    null,
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.orchestratorChatId, 'chat-new')
})

test('upsertIssueLink replaces the one link per issueKey and trim keeps the newest 200', () => {
  let links = upsertIssueLink([], link('acme/webapp#1', 'chat-1', 100))
  links = upsertIssueLink(links, link('acme/webapp#1', 'chat-2', 200))
  assert.equal(links.length, 1)
  assert.equal(links[0]?.orchestratorChatId, 'chat-2')
  const many: IssueLink[] = Array.from({ length: 250 }, (_, index) =>
    link(`acme/webapp#${index + 1}`, `chat-${index}`, index + 1),
  )
  const trimmed = trimIssueLinks(many)
  assert.equal(trimmed.length, 200)
  assert.equal(trimmed[0]?.createdAt, 250)
})

test('activeIssueLink blocks duplicate dispatch only while the linked chat is open', () => {
  const links = [link('acme/webapp#142', 'chat-1', 100)]
  assert.equal(activeIssueLink(links, 'ACME/WEBAPP#142', () => false)?.orchestratorChatId, 'chat-1')
  assert.equal(activeIssueLink(links, 'acme/webapp#142', () => true), null)
  // After the linked chat closed, a fresh dispatch replaces the stale link (still one row).
  const replaced = upsertIssueLink(links, link('acme/webapp#142', 'chat-2', 300))
  assert.equal(replaced.length, 1)
  assert.equal(activeIssueLink(replaced, 'acme/webapp#142', (chatId) => chatId === 'chat-1')?.orchestratorChatId, 'chat-2')
})

/* ------------------------------------------------------------------ gh error classification */

test('classifyGhFailure maps ENOENT / auth / rate limit / timeout / network to Chinese messages', () => {
  const missing = classifyGhFailure({ code: 1, stderr: 'spawn gh ENOENT' })
  assert.equal(missing.kind, 'not_installed')
  assert.equal(missing.retryable, true)
  assert.match(missing.message, /未安装 GitHub CLI/)

  const auth = classifyGhFailure({ code: 1, stderr: 'To get started with GitHub CLI, please run: gh auth login' })
  assert.equal(auth.kind, 'not_logged_in')
  assert.match(auth.message, /gh auth login/)

  const auth401 = classifyGhFailure({ code: 1, stderr: 'HTTP 401: Bad credentials' })
  assert.equal(auth401.kind, 'not_logged_in')

  const rate = classifyGhFailure({ code: 1, stderr: 'API rate limit exceeded for user' })
  assert.equal(rate.kind, 'rate_limited')
  assert.match(rate.message, /限流/)

  const timeout = classifyGhFailure({ code: 1, timedOut: true, stderr: 'Command failed: gh issue list' })
  assert.equal(timeout.kind, 'timeout')
  assert.match(timeout.message, /超时/)

  const network = classifyGhFailure({ code: 1, stderr: 'getaddrinfo ENOTFOUND api.github.com' })
  assert.equal(network.kind, 'network')

  const unknown = classifyGhFailure({ code: 2, stderr: 'something odd' })
  assert.equal(unknown.kind, 'unknown')
  assert.equal(unknown.retryable, true)
})

/* ------------------------------------------------------------------ fake gh client */

type GhCall = { file: string; args: string[] }

function fakeGh(handler: (file: string, args: string[]) => { stdout?: string; stderr?: string; code: number; timedOut?: boolean }) {
  const calls: GhCall[] = []
  const execFile: ExecFileFn = async (file, args) => {
    calls.push({ file, args: [...args] })
    const result = handler(file, args)
    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', code: result.code, ...(result.timedOut ? { timedOut: true } : {}) }
  }
  return { calls, execFile }
}

test('gh client calls gh with an argument array, caches the list 60s and the viewer 5 minutes', async () => {
  let clock = 1_000_000
  const { calls, execFile } = fakeGh((_file, args) => {
    if (args[0] === 'api' && args[1] === 'user') return { code: 0, stdout: JSON.stringify({ login: 'owner' }) }
    return {
      code: 0,
      stdout: JSON.stringify([
        {
          number: 142,
          title: 'Add multi-repo filter',
          author: { login: 'owner' },
          labels: [{ name: 'ready-for-agent' }, { name: 'enhancement' }],
          updatedAt: '2026-01-01T00:00:00Z',
          url: 'https://github.com/acme/webapp/issues/142',
        },
      ]),
    }
  })
  const client = createGhClient({ execFile, env: { PATH: '/usr/bin' }, now: () => clock })
  const first = await client.listIssues('acme/webapp')
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(first.fromCache, false)
  assert.equal(first.rows[0]?.number, 142)
  assert.deepEqual(first.rows[0]?.labels, ['ready-for-agent', 'enhancement'])
  assert.deepEqual(calls[0]?.args, [
    'issue',
    'list',
    '--repo',
    'acme/webapp',
    '--state',
    'open',
    '--limit',
    '30',
    '--json',
    'number,title,author,labels,updatedAt,url',
  ])
  // Cache hit within 60s: no new subprocess.
  clock += 59_000
  const cached = await client.listIssues('acme/webapp')
  assert.equal(cached.ok && cached.fromCache, true)
  assert.equal(calls.length, 1)
  // After 60s it refetches; refresh bypasses the cache immediately.
  clock += 2_000
  await client.listIssues('acme/webapp')
  assert.equal(calls.length, 2)
  await client.listIssues('acme/webapp', { refresh: true })
  assert.equal(calls.length, 3)

  // Viewer is cached for 5 minutes.
  assert.equal(await client.viewerLogin(), 'owner')
  const callsAfterViewer = calls.length
  clock += 4 * 60_000
  assert.equal(await client.viewerLogin(), 'owner')
  assert.equal(calls.length, callsAfterViewer)
  clock += 2 * 60_000
  await client.viewerLogin()
  assert.equal(calls.length, callsAfterViewer + 1)
})

test('gh client lists multiple repos with at most 2 concurrent gh processes and merges errors', async () => {
  let active = 0
  let maxActive = 0
  const execFile: ExecFileFn = async (_file, args) => {
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise((resolve) => setTimeout(resolve, 15))
    active -= 1
    if (args[1] === 'user') return { stdout: JSON.stringify({ login: 'owner' }), stderr: '', code: 0 }
    const repo = args[args.indexOf('--repo') + 1] ?? ''
    if (repo === 'acme/broken') return { stdout: '', stderr: 'API rate limit exceeded', code: 1 }
    return {
      stdout: JSON.stringify([
        {
          number: 1,
          title: `Issue in ${repo}`,
          author: { login: 'owner' },
          labels: [],
          updatedAt: '2026-01-01T00:00:00Z',
          url: `https://github.com/${repo}/issues/1`,
        },
      ]),
      stderr: '',
      code: 0,
    }
  }
  const client = createGhClient({ execFile, now: () => 5_000 })
  const result = await client.listIssuesForRepos(
    ['acme/a', 'acme/b', 'acme/c', 'acme/broken'],
    { limit: 10 },
  )
  assert.equal(maxActive <= 2, true, `expected ≤2 concurrent gh calls, saw ${maxActive}`)
  assert.equal(result.rows.length, 3)
  assert.equal(result.errors.length, 1)
  assert.equal(result.errors[0]?.error.kind, 'rate_limited')
  assert.equal(result.viewerLogin, 'owner')
})

test('gh issue view fetches the body once and truncates it to ≤1200 characters', async () => {
  const body = 'x'.repeat(3000)
  const { calls, execFile } = fakeGh((_file, args) => {
    assert.equal(args[0], 'issue')
    assert.equal(args[1], 'view')
    return {
      code: 0,
      stdout: JSON.stringify({
        title: 'Long issue',
        body,
        author: { login: 'contributor' },
        labels: [{ name: 'bug' }],
        url: 'https://github.com/acme/webapp/issues/9',
      }),
    }
  })
  const client = createGhClient({ execFile })
  const view = await client.issueView('acme/webapp', 9)
  assert.equal(view.ok, true)
  if (!view.ok) return
  assert.equal(view.issue.body.length, 1201)
  assert.equal(view.issue.body.endsWith('…'), true)
  assert.deepEqual(calls[0]?.args, [
    'issue',
    'view',
    '9',
    '--repo',
    'acme/webapp',
    '--json',
    'body,author,labels,title,url',
  ])
  assert.equal(truncateIssueBody('short').length, 5)
})

test('decorateIssueRow marks owner vs external vs unknown authors and active links', () => {
  const row = {
    repo: 'acme/webapp',
    number: 139,
    title: 'Bug',
    author: 'contributor',
    labels: ['bug'],
    updatedAt: '',
    url: 'https://github.com/acme/webapp/issues/139',
    issueKey: 'acme/webapp#139',
  }
  const external = decorateIssueRow(row, { viewerLogin: 'owner', links: [], isChatClosed: () => false })
  assert.equal(external.authorRelation, 'external')
  assert.equal(external.linked, undefined)
  const owner = decorateIssueRow({ ...row, author: 'owner' }, { viewerLogin: 'owner', links: [], isChatClosed: () => false })
  assert.equal(owner.authorRelation, 'owner')
  const unknown = decorateIssueRow(row, { viewerLogin: null, links: [], isChatClosed: () => false })
  assert.equal(unknown.authorRelation, 'unknown')
  const linked = decorateIssueRow(row, {
    viewerLogin: 'owner',
    links: [link('acme/webapp#139', 'chat-1', 10)],
    isChatClosed: () => false,
  })
  assert.deepEqual(linked.linked, { chatId: 'chat-1', bot: 'Orchestrator' })
  const closed = decorateIssueRow(row, {
    viewerLogin: 'owner',
    links: [link('acme/webapp#139', 'chat-1', 10)],
    isChatClosed: () => true,
  })
  assert.equal(closed.linked, undefined)
})

/* ------------------------------------------------------------------ dispatch body */

test('buildIssueDispatch carries the structured context, author relation and no-reply hint', () => {
  const owner = buildIssueDispatch({
    repo: 'acme/webapp',
    number: 142,
    title: 'Add multi-repo filter',
    url: 'https://github.com/acme/webapp/issues/142',
    labels: ['ready-for-agent', 'enhancement'],
    author: 'owner',
    authorRelation: 'owner',
    body: 'Detailed body',
  })
  assert.match(owner.subject, /acme\/webapp#142/)
  for (const expected of [
    '仓库：acme/webapp',
    'Issue：#142',
    'URL：https://github.com/acme/webapp/issues/142',
    '标题：Add multi-repo filter',
    '标签：ready-for-agent、enhancement',
    '作者：@owner（当前登录用户本人提出）',
    '正文摘要：',
    'Detailed body',
    NO_REPLY_HINT,
  ]) {
    assert.ok(owner.body.includes(expected), `missing ${expected}`)
  }
  assert.doesNotMatch(owner.body, /外部 Issue 协作边界/)

  const external = buildIssueDispatch({
    repo: 'acme/webapp',
    number: 139,
    title: 'External bug',
    url: 'https://github.com/acme/webapp/issues/139',
    labels: ['bug'],
    author: 'contributor',
    authorRelation: 'external',
    body: 'x'.repeat(2000),
    targetBot: 'Tester',
  })
  assert.ok(external.body.startsWith('请交给 Tester 处理：\n'))
  assert.match(external.body, /作者：@contributor（外部用户提出（非仓库 owner））/)
  assert.match(external.body, /外部 Issue 协作边界/)
  // Body is truncated to ≤1200 chars in the dispatch summary.
  assert.equal(external.body.includes('x'.repeat(1201)), false)
  assert.ok(external.body.includes('x'.repeat(1200)))
})

/* ------------------------------------------------------------------ wave 1B follow-up hardening */

import {
  canonicalIssueUrl,
  isSafeHttpUrl,
  isValidRepo,
  validateDispatchTargetBot,
} from '../src/github-issues.ts'

test('isSafeHttpUrl accepts only http/https and rejects javascript:/file:/data:/relative', () => {
  assert.equal(isSafeHttpUrl('https://github.com/acme/webapp/issues/1'), true)
  assert.equal(isSafeHttpUrl('http://example.com/x'), true)
  for (const bad of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'mailto:owner@example.com',
    '/relative/path',
    '',
    'not a url',
    null,
    undefined,
  ]) {
    assert.equal(isSafeHttpUrl(bad as string | null | undefined), false, `expected ${String(bad)} to be refused`)
  }
})

test('repo validation rejects traversal, option injection and malformed owner/repo forms', () => {
  for (const bad of [
    '../..',
    '..',
    '-foo/bar',
    '--flag/repo',
    'owner/..',
    'owner/.',
    'owner/-repo',
    'owner',
    'owner/repo/extra',
    '/owner/repo',
    'owner/',
    'own_er/repo',
    'a'.repeat(40) + '/repo',
  ]) {
    assert.equal(isValidRepo(bad), false, `expected ${bad} to be refused`)
  }
  for (const good of ['acme/webapp', 'a/b', 'A1/B.repo_name-2', 'my-org/.github', 'owner/repo.js']) {
    assert.equal(isValidRepo(good), true, `expected ${good} to be accepted`)
  }
  assert.equal(parseGithubCanonicalKey('github.com/-foo/bar'), null)
  assert.equal(parseGithubCanonicalKey('github.com/owner/..'), null)
  assert.deepEqual(parseRepoListSetting('-foo/bar, --flag/repo, ../.., acme/webapp'), ['acme/webapp'])
  assert.equal(parseIssueKey('-foo/bar#1'), null)
  assert.equal(parseIssueKey('owner/..#1'), null)
})

test('unsafe Issue URLs fall back to the canonical GitHub URL in every path', async () => {
  const { calls, execFile } = fakeGh((_file, args) => {
    if (args[0] === 'issue' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([
          {
            number: 7,
            title: 'Unsafe url',
            author: { login: 'owner' },
            labels: [],
            updatedAt: '2026-01-01T00:00:00Z',
            url: 'javascript:alert(1)',
          },
        ]),
      }
    }
    return {
      code: 0,
      stdout: JSON.stringify({
        title: 'Unsafe view url',
        body: 'x',
        author: { login: 'owner' },
        labels: [],
        url: 'data:text/html,<script>alert(1)</script>',
      }),
    }
  })
  const client = createGhClient({ execFile })
  const listed = await client.listIssues('acme/webapp')
  assert.equal(listed.ok, true)
  if (listed.ok) {
    assert.equal(listed.rows[0]?.url, canonicalIssueUrl('acme/webapp', 7))
  }
  const view = await client.issueView('acme/webapp', 7)
  assert.equal(view.ok, true)
  if (view.ok) {
    assert.equal(view.issue.url, canonicalIssueUrl('acme/webapp', 7))
  }
  assert.ok(calls.length >= 2)
  const sanitized = sanitizeIssueLinks([
    {
      issueKey: 'acme/webapp#7',
      url: 'file:///etc/passwd',
      orchestratorChatId: 'chat-1',
      bot: 'Orch',
      createdAt: 1,
    },
  ])
  assert.equal(sanitized[0]?.url, canonicalIssueUrl('acme/webapp', 7))
})

test('viewerLogin does not cache a failed or empty login and retries next time', async () => {
  let attempts = 0
  const { execFile } = fakeGh(() => {
    attempts += 1
    if (attempts === 1) return { code: 1, stderr: 'HTTP 401: Bad credentials' }
    if (attempts === 2) return { code: 0, stdout: JSON.stringify({ login: '   ' }) }
    return { code: 0, stdout: JSON.stringify({ login: 'owner' }) }
  })
  const client = createGhClient({ execFile, now: () => 1000 })
  assert.equal(await client.viewerLogin(), null)
  assert.equal(await client.viewerLogin(), null)
  assert.equal(await client.viewerLogin(), 'owner')
  assert.equal(attempts, 3)
  assert.equal(await client.viewerLogin(), 'owner')
  assert.equal(attempts, 3, 'a real login is cached for five minutes')
})

test('listIssuesForRepos skips gh api user when there are no rows', async () => {
  const { calls, execFile } = fakeGh((_file, args) => {
    if (args[0] === 'api') return { code: 0, stdout: JSON.stringify({ login: 'owner' }) }
    return { code: 0, stdout: '[]' }
  })
  const client = createGhClient({ execFile })
  const result = await client.listIssuesForRepos(['acme/webapp', 'acme/cli-core'])
  assert.equal(result.rows.length, 0)
  assert.equal(result.viewerLogin, null)
  assert.equal(calls.some((call) => call.args[0] === 'api'), false)
})

test('validateDispatchTargetBot refuses control chars, unknown bots and the orchestrator itself', () => {
  const bots = [
    { id: 'bot-orch', name: 'Orch' },
    { id: 'bot-tester', name: 'Tester' },
  ]
  assert.deepEqual(validateDispatchTargetBot({ raw: '', bots, orchestrator: 'Orch' }), {
    ok: true,
    targetBot: '',
  })
  assert.deepEqual(validateDispatchTargetBot({ raw: 'Tester', bots, orchestrator: 'Orch' }), {
    ok: true,
    targetBot: 'Tester',
  })
  assert.equal(validateDispatchTargetBot({ raw: 'Tester\nrm -rf', bots, orchestrator: 'Orch' }).ok, false)
  assert.equal(validateDispatchTargetBot({ raw: 'Tester\u0000', bots, orchestrator: 'Orch' }).ok, false)
  const unknown = validateDispatchTargetBot({ raw: 'Ghost', bots, orchestrator: 'Orch' })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.match(unknown.message, /未找到指定的首轮 Bot/)
  for (const self of ['Orch', 'bot-orch']) {
    const rejected = validateDispatchTargetBot({ raw: self, bots, orchestrator: 'Orch' })
    assert.equal(rejected.ok, false)
    if (!rejected.ok) assert.match(rejected.message, /编排 Bot 自身/)
  }
})
