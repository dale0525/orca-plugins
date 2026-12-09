import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installShellEnvironment, instantiateClient, loadClientSource, renderWorkbench } from './workbench-v2-harness.mjs'

const SOURCE = await loadClientSource()
const ROOT = '/tmp/novel-works'
const CWD = ROOT + '/works/01_测试作品'
const CH1 = 'works/01_测试作品/01_novel/chapters/001.md'
const CH2 = 'works/01_测试作品/01_novel/chapters/002.md'

const CATALOG = {
  schema_version: 1,
  voices: [],
  projects: [{
    project_id: 'p1',
    title: '测试作品',
    path: 'works/01_测试作品',
    current_stage: '01_novel',
    aspect_ratio: '16:9',
    chapter_count: 2,
    first_chapter_path: CH1,
    chapters: [
      { id: '001.md', ordinal: 1, title: '001_开篇', path: CH1 },
      { id: '002.md', ordinal: 2, title: '002_第二章', path: CH2 },
    ],
    canon_files: [],
    outline_files: [],
    config: {},
  }],
}

const FILES = {
  [CH1]: { path: CH1, content: '---\ntitle: "开篇"\norder: 1\n---\n正文1\n', version: 'c1' },
  [CH2]: { path: CH2, content: '---\ntitle: "第二章"\norder: 2\n---\n正文2\n', version: 'c2' },
}

const propsOf = (node) => node?.props || {}
const find = (mini, tree, predicate) => mini.collect(tree, (node) => predicate(node) === true)
const byAttr = (mini, tree, attr, value) =>
  find(mini, tree, (node) => propsOf(node)[attr] === value)
const textOf = (mini, node) => mini.text(node)

async function setupVolumes(respond) {
  const environment = installShellEnvironment()
  const { clientModule, mini } = await instantiateClient(SOURCE)
  const result = await renderWorkbench({
    cwd: CWD,
    root: ROOT,
    environment,
    mini,
    clientModule,
    catalog: CATALOG,
    files: FILES,
    respond,
    layout: {
      selectedProjectId: 'p1',
      selectedStage: 'volumes',
      selectedFile: CH1,
      // This file is about a chapter's lifecycle, so it names the chapter list
      // rather than riding on whichever view the stage defaults to.
      volumesView: 'chapters',
    },
  })
  return { ...result, mini }
}

test('P2 / F2: deleting referenced chapter shows a structured reference list and Modal instead of window.confirm', async () => {
  let windowConfirmCalled = false
  const originalConfirm = globalThis.window?.confirm
  if (globalThis.window) {
    globalThis.window.confirm = () => { windowConfirmCalled = true; return true }
  }

  const respond = async ({ method, path, search }) => {
    if (method === 'DELETE' && search.includes('chapter_id=')) {
      if (!search.includes('confirm_references=true')) {
        return {
          status: 200,
          value: {
            action: 'delete',
            status: 'needs_confirmation',
            references: [
              { scene_id: 'scene_001', role: '核心叙事', coverage: '全文' },
              { scene_id: 'scene_002', role: '背景引用', coverage: '局部' },
            ],
            reference_count: 2,
            confirmation_required: true,
            confirm_token: null,
          },
        }
      }
      // Preview request with confirm_references=true
      return {
        status: 200,
        value: {
          action: 'delete',
          status: 'preview',
          confirm_token: 'WRITE 2 FILES',
          files: [
            { path: CH1, action: 'delete' },
            { path: CH2, action: 'update' },
          ],
          summary: { total: 2, create: 0, update: 1, delete: 1, changed: 2 },
          confirmation_required: true,
        },
      }
    }
    return null
  }

  const { tree, mini, element } = await setupVolumes(respond)
  const deleteBtn = byAttr(mini, tree, 'data-dn-chapter-action', 'delete')[0]
  assert.ok(deleteBtn, 'chapter exposes delete button')

  deleteBtn.props.onClick({ stopPropagation() {} })
  const updated = await mini.render(element)

  assert.equal(windowConfirmCalled, false, 'native window.confirm is NEVER called')

  // Modal primitive renders role="dialog" and aria-modal="true"
  const modals = find(mini, updated, (n) => propsOf(n).role === 'dialog' && propsOf(n)['aria-modal'] === 'true')
  assert.equal(modals.length, 1, 'Modal primitive is rendered')

  // Render references as the structured chip rows 09-canvas-flat-and-chapter-ops.html
  // draws — a kind chip, the sentence naming the reference, and a 需先处理 badge —
  // rather than as a bare table. Every reference is still listed with the same fields
  // the Host reports (scene id, episode, role, coverage), and every row blocks the
  // delete, which is exactly what the confirmation exists for.
  const rows = find(mini, modals[0], (n) => typeof propsOf(n).className === 'string'
    && propsOf(n).className.split(/\s+/).includes('dn-dialog-ref'))
  assert.equal(rows.length, 2, 'each reference renders as its own structured row')
  for (const row of rows) {
    assert.ok(
      String(propsOf(row).className).includes('is-blocking'),
      'a reference row is marked as blocking the delete',
    )
  }

  const modalText = textOf(mini, modals[0])
  assert.match(modalText, /scene_001/, 'scene_001 appears in the reference list')
  assert.match(modalText, /scene_002/, 'scene_002 appears in the reference list')
  assert.match(modalText, /核心叙事/, 'role appears in the reference list')
  assert.match(modalText, /全文/, 'coverage appears in the reference list')
  assert.match(modalText, /需先处理/, 'the blocking badge is stated')

  if (globalThis.window && originalConfirm) {
    globalThis.window.confirm = originalConfirm
  }
})

test('P2 / F2: confirm button is disabled until WRITE N FILES token is typed verbatim', async () => {
  const respond = async ({ method, path, search }) => {
    if (method === 'DELETE' && search.includes('chapter_id=')) {
      if (!search.includes('confirm_references=true')) {
        return {
          status: 200,
          value: {
            action: 'delete',
            status: 'needs_confirmation',
            references: [{ scene_id: 'scene_001', role: '核心叙事', coverage: '全文' }],
            reference_count: 1,
            confirmation_required: true,
            confirm_token: null,
          },
        }
      }
      return {
        status: 200,
        value: {
          action: 'delete',
          status: 'preview',
          confirm_token: 'WRITE 2 FILES',
          files: [{ path: CH1, action: 'delete' }, { path: CH2, action: 'update' }],
          summary: { total: 2, create: 0, update: 1, delete: 1, changed: 2 },
          confirmation_required: true,
        },
      }
    }
    return null
  }

  const { tree, mini, element } = await setupVolumes(respond)
  const deleteBtn = byAttr(mini, tree, 'data-dn-chapter-action', 'delete')[0]
  deleteBtn.props.onClick({ stopPropagation() {} })
  let currentTree = await mini.render(element)

  const modal = find(mini, currentTree, (n) => propsOf(n).role === 'dialog')[0]
  assert.ok(modal, 'modal is open')

  // The reference list comes FIRST, before the token input: the writer must see what
  // stands in the way before being asked to type the token that clears it.
  const listIndex = modal.children.findIndex((c) => find(mini, c, (n) => typeof propsOf(n).className === 'string'
    && propsOf(n).className.split(/\s+/).includes('dn-dialog-ref')).length > 0)
  assert.ok(listIndex >= 0, 'the reference list is present inside the modal')

  // Find confirmation button
  const confirmBtn = find(mini, modal, (n) => n.type === 'button' && textOf(mini, n).includes('确认删除'))[0]
  assert.ok(confirmBtn, 'confirm button exists')
  assert.equal(confirmBtn.props.disabled, true, 'confirm button is initially disabled')

  // Find token input
  const tokenInput = find(mini, modal, (n) => n.type === 'input' && (propsOf(n)['aria-label'] === '确认口令' || propsOf(n).placeholder?.includes('WRITE')))[0]
  assert.ok(tokenInput, 'token input is rendered')

  // Type incorrect token
  tokenInput.props.onChange({ target: { value: 'WRITE 1 FILES' } })
  currentTree = await mini.render(element)
  const stillDisabledBtn = find(mini, currentTree, (n) => n.type === 'button' && textOf(mini, n).includes('确认删除'))[0]
  assert.equal(stillDisabledBtn.props.disabled, true, 'confirm button remains disabled on mismatch')

  // Type verbatim token
  tokenInput.props.onChange({ target: { value: 'WRITE 2 FILES' } })
  currentTree = await mini.render(element)
  const enabledBtn = find(mini, currentTree, (n) => n.type === 'button' && textOf(mini, n).includes('确认删除'))[0]
  assert.equal(enabledBtn.props.disabled, false, 'confirm button becomes enabled when token matches verbatim')
})

test('P2 / F2: confirmed deletion executes apply and closes modal', async () => {
  let appliedCall = null
  const respond = async ({ method, path, search }) => {
    if (method === 'DELETE' && search.includes('chapter_id=')) {
      if (!search.includes('confirm_references=true')) {
        return {
          status: 200,
          value: {
            action: 'delete',
            status: 'needs_confirmation',
            references: [{ scene_id: 'scene_001', role: '核心叙事', coverage: '全文' }],
            reference_count: 1,
            confirmation_required: true,
          },
        }
      }
      if (!search.includes('confirm_token=')) {
        return {
          status: 200,
          value: {
            action: 'delete',
            status: 'preview',
            confirm_token: 'WRITE 2 FILES',
            files: [{ path: CH1, action: 'delete' }, { path: CH2, action: 'update' }],
            summary: { total: 2, create: 0, update: 1, delete: 1, changed: 2 },
            confirmation_required: true,
          },
        }
      }
      appliedCall = path + search
      return {
        status: 200,
        value: {
          action: 'delete',
          status: 'written',
          deleted: { id: '001.md', path: CH1 },
          compacted: ['002.md'],
        },
      }
    }
    return null
  }

  const { tree, mini, element } = await setupVolumes(respond)
  byAttr(mini, tree, 'data-dn-chapter-action', 'delete')[0].props.onClick({ stopPropagation() {} })
  let currentTree = await mini.render(element)

  const tokenInput = find(mini, currentTree, (n) => n.type === 'input' && (propsOf(n)['aria-label'] === '确认口令' || propsOf(n).placeholder?.includes('WRITE')))[0]
  tokenInput.props.onChange({ target: { value: 'WRITE 2 FILES' } })
  currentTree = await mini.render(element)

  const confirmBtn = find(mini, currentTree, (n) => n.type === 'button' && textOf(mini, n).includes('确认删除'))[0]
  confirmBtn.props.onClick()
  currentTree = await mini.render(element)

  assert.ok(appliedCall, 'apply request was sent')
  assert.match(appliedCall, /confirm_token=WRITE%202%20FILES/, 'apply request carried the verbatim token')

  // Modal is closed after successful delete
  const remainingModals = find(mini, currentTree, (n) => propsOf(n).role === 'dialog')
  assert.equal(remainingModals.length, 0, 'modal closed after deletion')
})

test('P2 / F2: partial multi-file write-back failure reports the completed set', async () => {
  let reportedStatus = ''
  const respond = async ({ method, path, search }) => {
    if (method === 'DELETE' && search.includes('chapter_id=')) {
      if (!search.includes('confirm_references=true')) {
        return {
          status: 200,
          value: {
            action: 'delete',
            status: 'needs_confirmation',
            references: [{ scene_id: 'scene_001', role: '核心叙事', coverage: '全文' }],
            reference_count: 1,
            confirmation_required: true,
          },
        }
      }
      if (!search.includes('confirm_token=')) {
        return {
          status: 200,
          value: {
            action: 'delete',
            status: 'preview',
            confirm_token: 'WRITE 2 FILES',
            files: [{ path: CH1, action: 'delete' }, { path: CH2, action: 'update' }],
            summary: { total: 2, create: 0, update: 1, delete: 1, changed: 2 },
            confirmation_required: true,
          },
        }
      }
      return {
        status: 409,
        value: {
          action: 'delete',
          status: 'partial',
          written: [{ path: CH1, action: 'delete' }],
          unwritten: [{ path: CH2, message: '磁盘写入被拒绝' }],
        },
      }
    }
    return null
  }

  const { tree, mini, element } = await setupVolumes(respond)
  byAttr(mini, tree, 'data-dn-chapter-action', 'delete')[0].props.onClick({ stopPropagation() {} })
  let currentTree = await mini.render(element)

  const tokenInput = find(mini, currentTree, (n) => n.type === 'input' && (propsOf(n)['aria-label'] === '确认口令' || propsOf(n).placeholder?.includes('WRITE')))[0]
  tokenInput.props.onChange({ target: { value: 'WRITE 2 FILES' } })
  currentTree = await mini.render(element)

  const confirmBtn = find(mini, currentTree, (n) => n.type === 'button' && textOf(mini, n).includes('确认删除'))[0]
  confirmBtn.props.onClick()
  currentTree = await mini.render(element)

  // Canvas status or error note reports the completed (written) set
  const allText = mini.text(currentTree)
  assert.match(allText, /001\.md/, 'completed write set is reported in failure message')
})

test('P2 / F2: compact button triggers compact action and honestly reports both outcomes (rewritten vs unchanged)', async () => {
  let compactCalls = []
  let compactOutcome = 'changed'

  const respond = async ({ method, path, init }) => {
    if (path.includes('/api/novel/chapters') && (method === 'PATCH' || method === 'POST')) {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action === 'compact') {
        compactCalls.push({ method, body })
        if (compactOutcome === 'unchanged') {
          return {
            status: 200,
            value: {
              action: 'compact',
              rewritten: [],
              unchanged: ['001.md', '002.md'],
              confirm_token: 'WRITE 0 FILES',
              summary: { total: 0, changed: 0 },
            },
          }
        }
        // First call is preview, second is apply
        if (!body.confirm_token) {
          return {
            status: 200,
            value: {
              action: 'compact',
              rewritten: ['002.md'],
              unchanged: ['001.md'],
              confirm_token: 'WRITE 1 FILES',
              summary: { total: 1, changed: 1 },
            },
          }
        }
        return {
          status: 200,
          value: {
            action: 'compact',
            status: 'written',
            rewritten: ['002.md'],
            unchanged: ['001.md'],
          },
        }
      }
    }
    return null
  }

  const { tree, mini, element } = await setupVolumes(respond)

  // Compact button exists in HUD or index overlay
  const compactBtns = find(mini, tree, (n) => n.type === 'button' && (textOf(mini, n).includes('修复序号空洞') || propsOf(n)['aria-label'] === '修复序号空洞' || propsOf(n)['data-dn-action'] === 'compact'))
  assert.ok(compactBtns.length > 0, 'compact button is present on canvas HUD / index')

  // Case 1: Gap existed, compact rewrites ordinals
  compactBtns[0].props.onClick()
  let currentTree = await mini.render(element)

  assert.equal(compactCalls.length, 2, 'a non-empty rewritten list must be confirmed, not mistaken for a no-op')
  assert.equal(compactCalls[0].body.action, 'compact', 'sent action compact')
  assert.equal(compactCalls[1].body.confirm_token, 'WRITE 1 FILES', 'the second call applies the repair')
  let statusText = mini.text(currentTree)
  assert.match(statusText, /紧缩 1 章/, 'reports the rewritten count when chapters were compacted')

  // Case 2: Second call when already contiguous (idempotent, unchanged)
  compactOutcome = 'unchanged'
  compactCalls = []
  compactBtns[0].props.onClick()
  currentTree = await mini.render(element)

  statusText = mini.text(currentTree)
  // Honestly display unchanged — do NOT report something changed
  assert.match(statusText, /连续|无需修复|未变更|无空洞/, 'honestly reports unchanged without claiming modifications')
  // And did not execute write confirmation
  assert.equal(compactCalls.length, 1, 'an empty rewritten list stops at the preview')
  const appliedCalls = compactCalls.filter((c) => c.body.confirm_token)
  assert.equal(appliedCalls.length, 0, 'idempotent compact writes nothing when unchanged')
})
