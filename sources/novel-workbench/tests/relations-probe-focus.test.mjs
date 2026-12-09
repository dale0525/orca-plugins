// 关系探针 hand-off: the probed entity must still be the graph's selected node after
// `canon/relations.yaml` finishes loading.
//
// The loading branch replaces the whole body, so the graph is unmounted and its own
// `useState(initialSelectedNodeId)` seed is discarded. The parent — the workbench, which
// holds the pending focus — had already been told the hand-off was consumed by then, so
// the remounted graph was handed `null` and nothing re-selected it.
//
// The harness cannot see the unmount itself: mini-React keys instances by position and
// keeps hook state alive across an early return. What it CAN see is the value the graph
// is seeded with, so the graph is swapped for a recorder and the parent is reproduced
// faithfully — including the `setPendingRelationsFocus(null)` that makes this a bug
// rather than a harmless extra render.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

const FRAGMENTS = [
  'constants.js', 'runtime.js', 'styles.js', 'ui.js',
  'story/relations-graph.js', 'views/relations-canvas.js',
]

// The graph is swapped for a recorder so the hand-off is observable: the assembled
// scope declares `RelationsGraphView` as a function declaration, which this trailing
// assignment can rebind before the view ever runs.
function loadRelationsScope(mini, onSeed) {
  const source = FRAGMENTS.map((rel) => readFileSync(resolve(CLIENT_DIR, rel), 'utf8')).join('\n')
  const stub = "\nRelationsGraphView = function StubRelationsGraph(props) { onSeed(props.initialSelectedNodeId); return h('div', { 'data-dn-stub-graph': 'true' }) }\n"
  const factory = new Function('React', 'h', 'onSeed', source + stub + '\nreturn { RelationsCanvasView }\n')
  return factory(mini.react, mini.react.createElement, onSeed)
}

const RELATIONS = {
  version: '1',
  data: {
    relations: [{
      id: 'r1', from: 'char_demo_lead', to: 'char_lin', type: 'ally',
      direction: 'mutual', sentiment: 'positive', strength: 3, label: '生死同盟',
    }],
  },
}

const PROJECT = {
  path: 'works/test',
  bible_summary: {
    entities: [
      { id: 'char_demo_lead', name: '沈砚', type: 'character' },
      { id: 'char_lin', name: '林小满', type: 'character' },
    ],
  },
}

// The relations read is held open so the loading branch is entered for real; the story
// index resolves at once, because only the relations read gates the body.
function installGatedFetch() {
  const originalFetch = globalThis.fetch
  let release = null
  const gate = new Promise((done) => { release = done })
  let open = false
  globalThis.fetch = async (url) => {
    const target = String(url)
    const body = target.includes('story-index') ? { index: { chapters: [] } } : RELATIONS
    if (!open && !target.includes('story-index')) await gate
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(body),
      json: async () => body,
    }
  }
  return {
    open() { open = true; release() },
    restore() { globalThis.fetch = originalFetch },
  }
}

const settle = async () => { await new Promise((done) => setTimeout(done, 0)) }

test('关系探针：被探测实体在关系数据读取完成后仍是图谱的选中节点', async () => {
  const mini = createMiniReact()
  const seeds = []
  const { RelationsCanvasView } = loadRelationsScope(mini, (id) => seeds.push(id))
  const gate = installGatedFetch()
  let consumed = 0

  // The workbench, reduced to the one state this hand-off travels through. The probe
  // sets the pending focus, the stage reads it as `initialEntityId`, and being told the
  // hand-off is consumed clears it — which is exactly the sequence under test.
  function Workbench() {
    const [pending, setPending] = mini.react.useState('char_demo_lead')
    return mini.react.createElement(RelationsCanvasView, {
      project: PROJECT,
      initialEntityId: pending,
      onInitialEntityIdConsumed: () => { consumed += 1; setPending(null) },
    })
  }

  try {
    const element = mini.react.createElement(Workbench, {})
    await mini.render(element, { passes: 3, settle })
    assert.deepEqual(seeds, ['char_demo_lead'], '图谱在读取期间先拿到被探测实体')

    gate.open()
    await settle()
    await mini.render(element, { passes: 5, settle })

    assert.equal(
      seeds[seeds.length - 1],
      'char_demo_lead',
      '读取完成后图谱拿到的仍是同一实体，否则重挂载的图谱无种子可选',
    )
    assert.equal(seeds.includes(null), false, '种子不得在读取过程中被丢弃')
    assert.equal(consumed, 1, '一次性焦点只被消费一次')
  } finally {
    gate.restore()
  }
})
