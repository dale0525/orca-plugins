import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  activeParticipants,
  botOptionsHtml,
  flowStatusMeta,
  laneChipClass,
  laneDotClass,
  participantFaceSplit,
  projectOptionsHtml,
  resolveTodoProject,
} from '../src/ui/format.ts'

// Aligned to Orca's native three-colour dots: working yellow, blocked/waiting deep orange-red,
// needs-confirm green, done green.
test('the lane dots follow the native three-colour semantics', () => {
  assert.equal(laneDotClass('in_progress'), 'tf-dot--working', '进行中 → 黄')
  assert.equal(laneDotClass('done'), 'tf-dot--success', '完成 → 绿')
  assert.equal(laneDotClass('blocked'), 'tf-dot--danger', '异常阻塞 → 红')
  assert.equal(laneDotClass('needs_confirm'), 'tf-dot--confirm', '待确认 → 绿')
  assert.equal(laneDotClass('unassigned'), 'tf-dot--idle')
})

test('the lane chips follow the same tones', () => {
  assert.equal(laneChipClass('in_progress'), 'tf-chip--working')
  assert.equal(laneChipClass('done'), 'tf-chip--success')
  assert.equal(laneChipClass('blocked'), 'tf-chip--blocked')
  assert.equal(laneChipClass('needs_confirm'), 'tf-chip--confirm')
  assert.equal(laneChipClass('unassigned'), '')
})

test('flow status tones map working to yellow, waiting to a static idle badge, blocked/failed to red and planned/idle to 待命', () => {
  assert.equal(flowStatusMeta('working').tone, 'working')
  assert.equal(flowStatusMeta('working').breathe, true)
  assert.equal(flowStatusMeta('working').label, '推进中')
  assert.equal(flowStatusMeta('waiting').tone, 'idle', 'waiting is a soft static badge, not a fault')
  assert.equal(flowStatusMeta('waiting').label, '等待中')
  assert.equal(flowStatusMeta('waiting').breathe, false, 'waiting never breathes')
  assert.equal(flowStatusMeta('blocked').tone, 'danger', 'only real faults are异常阻塞 (red)')
  assert.equal(flowStatusMeta('blocked').label, '异常阻塞')
  assert.equal(flowStatusMeta('failed').tone, 'danger')
  assert.equal(flowStatusMeta('needs_you').tone, 'confirm')
  assert.equal(flowStatusMeta('needs_you').label, '等你拍板')
  assert.equal(flowStatusMeta('done').tone, 'success')
  assert.equal(flowStatusMeta('done').label, '已完成')
  assert.equal(flowStatusMeta('closed').label, '已完成')
  assert.equal(flowStatusMeta('planned').tone, 'planned')
  assert.equal(flowStatusMeta('planned').label, '待命')
  assert.equal(flowStatusMeta('idle').label, '待命')
  // No English status word ever leaks through.
  for (const status of ['working', 'waiting', 'needs_you', 'blocked', 'failed', 'planned', 'idle', 'done', 'closed'] as const) {
    assert.doesNotMatch(flowStatusMeta(status).label, /[A-Za-z]/)
  }
})

// A five-bot card must keep its secondary row inside the card: the delivered branch is filtered out
// before the face split, three active faces stay flat and the rest fold into a「+N」chip.
test('the main card filters delivered faces before capping at three active branches', () => {
  const all = [
    { botName: '调研专家', status: 'done', isDelivered: true },
    { botName: '项目经理', status: 'working' },
    { botName: '运维专家', status: 'blocked' },
    { botName: '测试工程师', status: 'needs_you' },
    { botName: '接口工程师', status: 'working', isActiveFocus: true },
  ] as const
  const participants = activeParticipants(all)
  assert.deepEqual(participants.map((entry) => entry.botName), ['项目经理', '运维专家', '测试工程师', '接口工程师'])
  const { shown, hidden } = participantFaceSplit(participants)
  assert.deepEqual(shown.map((entry) => entry.botName), ['接口工程师', '运维专家', '测试工程师'])
  assert.deepEqual(hidden.map((entry) => entry.botName), ['项目经理'])
  assert.equal(shown.length + hidden.length, participants.length, 'no active participant is ever dropped')
  assert.doesNotMatch(participants.map((entry) => entry.botName).join(','), /调研专家/)
})

test('three or fewer participants never need the overflow chip', () => {
  const two = [{ botName: 'A', status: 'working' }, { botName: 'B', status: 'done', isDelivered: true }] as const
  assert.equal(participantFaceSplit(two).hidden.length, 0)
  const three = [
    { botName: 'A', status: 'working' },
    { botName: 'B', status: 'blocked' },
    { botName: 'C', status: 'needs_you' },
  ] as const
  assert.equal(participantFaceSplit(three).shown.length, 3)
  assert.equal(participantFaceSplit(three).hidden.length, 0)
})

// A saved bot name that the current list cannot resolve (CLI down, or typed by hand in Orca's
// Settings) must survive every repaint of the picker — silently rewriting it to「未配置」loses it.
test('bot options keep a saved value that is not in the current list', () => {
  const bots = [
    { id: 'bot-1', name: '小秘书' },
    { id: 'bot-2', name: '项目经理' },
  ]
  const html = botOptionsHtml(bots, '收尾专家', '（未配置）')
  assert.match(html, /<option value="">（未配置）<\/option>/, 'the empty choice is always first')
  assert.match(html, /小秘书/, 'known bots are listed')
  assert.match(
    html,
    /<option value="收尾专家" selected>收尾专家（已保存，暂未识别）<\/option>/,
    'the saved-but-unknown value stays selected instead of resetting',
  )
})

test('bot options select a known value without adding a stale copy', () => {
  const html = botOptionsHtml([{ id: 'bot-2', name: '项目经理' }], '项目经理', '（请选择编排 Bot）')
  assert.match(html, /<option value="项目经理" selected>项目经理<\/option>/)
  assert.doesNotMatch(html, /已保存，暂未识别/)
  assert.match(html, /（请选择编排 Bot）/, 'the empty placeholder is the caller-chosen wording')
})

test('bot options add no fake option when nothing is saved', () => {
  const html = botOptionsHtml([], '', '（请选择编排 Bot）')
  assert.equal(html, '<option value="">（请选择编排 Bot）</option>')
})

test('bot options escape a hand-typed value so it cannot inject markup', () => {
  const html = botOptionsHtml([], '<img src=x onerror=alert(1)>', '（未配置）')
  assert.doesNotMatch(html, /<img/)
  assert.match(html, /&lt;img/)
})

// The project picker is the todo modal's「绑定项目」select. Its value is the stable project id, its
// first option always means「不绑定项目」, and a saved binding the current list cannot resolve must
// survive every repaint (never silently cleared).
test('project options always start with the unbound choice', () => {
  const html = projectOptionsHtml([], null)
  assert.equal(html, '<option value="">不绑定项目</option>')
})

test('project options use the stable id as value and select by id', () => {
  const projects = [
    { id: 'repo-a', name: 'acme-web', path: '/work/acme-web' },
    { id: 'repo-b', name: 'acme-api', path: '/work/acme-api' },
  ]
  const html = projectOptionsHtml(projects, { id: 'repo-b', name: 'acme-api' })
  assert.match(html, /<option value="">不绑定项目<\/option>/)
  assert.match(html, /<option value="repo-a">acme-web<\/option>/)
  assert.match(html, /<option value="repo-b" selected>acme-api<\/option>/)
  assert.doesNotMatch(html, /已保存，暂未识别/)
})

test('duplicate project names are disambiguated with the short path tail, falling back to the id', () => {
  const projects = [
    { id: 'repo-1', name: 'app', path: '/Users/me/work-a/app' },
    { id: 'repo-2', name: 'app', path: '/Users/me/work-b/app' },
    { id: 'repo-3', name: 'orphan' },
    { id: 'repo-4', name: 'orphan' },
  ]
  const html = projectOptionsHtml(projects, null)
  assert.match(html, />app \(work-a\/app\)</)
  assert.match(html, />app \(work-b\/app\)</)
  assert.match(html, />orphan \(repo-3\)</)
  assert.match(html, />orphan \(repo-4\)</)
})

test('duplicate project names with the same path tail also get the id prefix', () => {
  const projects = [
    { id: '1111aaaa-01', name: 'app', path: '/Users/me/one/shared/app' },
    { id: '2222bbbb-02', name: 'app', path: '/Users/me/two/shared/app' },
  ]
  const html = projectOptionsHtml(projects, null)
  assert.match(html, />app \(1111aaaa\)</)
  assert.match(html, />app \(2222bbbb\)</)
  assert.doesNotMatch(html, />app \(shared\/app\)</, 'a colliding tail alone cannot tell them apart')
})

test('a saved binding missing from the current list stays selected instead of being cleared', () => {
  const html = projectOptionsHtml(
    [{ id: 'repo-a', name: 'acme-web' }],
    { id: 'repo-gone', name: 'acme-api', path: '/work/acme-api' },
  )
  assert.match(
    html,
    /<option value="repo-gone" selected>acme-api（已保存，暂未识别）<\/option>/,
    'the saved project is kept and marked unknown',
  )
  assert.match(html, /<option value="repo-a">acme-web<\/option>/)
})

test('project options escape names and ids so they cannot inject markup', () => {
  const html = projectOptionsHtml(
    [{ id: 'repo-<x>', name: '<img src=x onerror=alert(1)>' }],
    { id: 'saved-<y>', name: '<script>' },
  )
  assert.doesNotMatch(html, /<img|<script/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /value="saved-&lt;y&gt;" selected>&lt;script&gt;（已保存，暂未识别）/)
})


test('project options escape quotes and ampersands in ids, names and path tails', () => {
  const projects = [
    { id: `repo-"a"&'b'`, name: `A&B "C" 'D'`, path: `/work/A&B "C" 'D'` },
    { id: `repo-"c"&'d'`, name: `A&B "C" 'D'`, path: `/other/A&B "C" 'D'` },
  ]
  const html = projectOptionsHtml(projects, { id: `saved-"x"&'y'`, name: `Old & "New"'s` })
  assert.doesNotMatch(html, /value="repo-"/, 'raw double quotes never reach an attribute')
  assert.match(html, /value="repo-&quot;a&quot;&amp;&#39;b&#39;"/)
  assert.match(html, /A&amp;B &quot;C&quot; &#39;D&#39;/)
  assert.match(html, /value="saved-&quot;x&quot;&amp;&#39;y&#39;" selected>Old &amp; &quot;New&quot;&#39;s（已保存，暂未识别）/)
})

test('resolveTodoProject keeps a saved unknown project through switching away and a polled empty list', () => {
  const snapshotProjects = [{ id: 'repo-web', name: 'acme-web' }]
  const initial = { id: 'repo-gone', name: 'acme-api', path: '/work/acme-api' }
  assert.equal(resolveTodoProject('', { snapshotProjects, modalInitialProject: initial }), null)
  assert.deepEqual(
    resolveTodoProject('repo-web', { snapshotProjects, modalInitialProject: initial }),
    { id: 'repo-web', name: 'acme-web' },
  )
  // The saved project is missing from the live snapshot, but the modal's frozen options keep it.
  assert.deepEqual(
    resolveTodoProject('repo-gone', {
      snapshotProjects: [],
      modalProjectOptions: [initial],
      modalCurrentProject: null,
      modalInitialProject: initial,
    }),
    initial,
  )
  // Even when both the snapshot and frozen options are empty, the opened binding still resolves.
  assert.deepEqual(
    resolveTodoProject('repo-gone', {
      snapshotProjects: [],
      modalProjectOptions: [],
      modalCurrentProject: null,
      modalInitialProject: initial,
    }),
    initial,
  )
  // Switching to another project then back to the saved one works via the modal's current/initial state.
  assert.deepEqual(
    resolveTodoProject('repo-gone', {
      snapshotProjects: [],
      modalCurrentProject: null,
      modalInitialProject: initial,
    }),
    initial,
  )
  // modalCurrentProject resolves before the opened binding does.
  const current = { id: 'repo-cur', name: 'acme-infra' }
  assert.deepEqual(
    resolveTodoProject('repo-cur', {
      snapshotProjects: [],
      modalCurrentProject: current,
      modalInitialProject: initial,
    }),
    current,
  )
  assert.equal(
    resolveTodoProject('repo-unknown', { snapshotProjects, modalInitialProject: initial }),
    null,
  )
})


test('#41 桌面端等待中为静态柔和徽标且使用高对比度 token；Bot 行只渲染直属 Worker', () => {
  const css = readFileSync(new URL('../src/ui/base.css', import.meta.url), 'utf8')
  const editor = readFileSync(new URL('../src/editor/editor.ts', import.meta.url), 'utf8')
  assert.match(css, /\.tf-flow-status--idle\s*\{[^}]*color:\s*var\(--tf-[^)]+\)/, 'idle/waiting badge uses an explicit text token')
  assert.match(css, /\.tf-flow-status--idle\s*\{[^}]*background:\s*var\(--tf-surface-raised\)/)
  assert.match(editor, /dedupeActiveWorkers\(participant\.directActiveWorkers\)/, 'branch rows read strict-direct workers')
  assert.match(editor, /worker\.ownerBotName && worker\.ownerBotName !== participantBotName/, 'own workers never repeat the owner tag')
})

test('#85 UX R1 抽屉收尾阻断不重复 Toast，卡片角完成收尾仍保留提示', () => {
  const editor = readFileSync(new URL('../src/editor/editor.ts', import.meta.url), 'utf8')
  assert.match(
    editor,
    /onFinishCard: \(cardId\) => moveToDone\(cardId, \{ suppressBlockedToast: true \}\)/,
    'the drawer adapter suppresses the global blocked toast',
  )
  assert.match(editor, /type MoveToDoneOptions = \{[^}]*suppressBlockedToast\?: boolean/)
  assert.match(editor, /async function moveToDone\(cardId: string, options: MoveToDoneOptions = \{\}\)/)
  assert.equal(
    (editor.match(/if \(!options\.suppressBlockedToast\)/g) ?? []).length,
    2,
    'both refusal branches honour the suppression option',
  )
  assert.match(
    editor,
    /if \(action === 'finish-card'\) \{\s*const cardId = actionElement\?\.dataset\.cardId\s*if \(cardId\) void moveToDone\(cardId\)/,
    'the card-corner finish action keeps the default toast',
  )
  assert.match(editor, /showToast\('已开始收尾'\)/, 'success still shows its normal toast')
})
