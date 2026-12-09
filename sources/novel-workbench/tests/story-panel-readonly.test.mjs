/**
 * Tests for read-only information bar in CanonEntityView (U3, Frame 22 & Frame 12).
 * Exercises foreshadowing 5-stage lifecycle projection and declared_not_planted explanation,
 * as well as the optional volume anchor chip.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { createMiniReact } from './workbench-v2-harness.mjs'

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')

function loadCanonScope(mini = createMiniReact()) {
  const React = mini.react
  const h = React.createElement
  const files = [
    'constants.js',
    'runtime.js',
    'styles.js',
    'ui.js',
    'views/craft-presets.js', 'views/canon-entity.js',
  ]
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { clientYamlSpecForPath, specDisplayName, CanonEntityView, CANON_FORMS, getByPath, setByPath, SelectField, TextArea, canonEntityOptions }\n'
  )
  return { ...factory(React, h), mini }
}

test('① CanonEntityView renders two-column layout for foreshadowing with right-hand lifecycle panel', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.foreshadowing.v2',
        id: 'fs_sword_origin',
        title: '断剑的来历',
        description: '在剑冢所得残剑',
        priority: 'high',
        category: 'mystery',
        related_entity_ids: ['char_demo_lead'],
        target: { expected_before_chapter: 10 },
        declared_not_planted: false,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          ledger: {
            threads: {
              fs_sword_origin: {
                id: 'fs_sword_origin',
                title: '断剑的来历',
                state: 'advancing',
                events: [
                  { chapter_id: 'chapter_1', chapter_ordinal: 1, action: 'plant', description: '沈砚在古战场拾得断剑' },
                  { chapter_id: 'chapter_3', chapter_ordinal: 3, action: 'advance', description: '剑身残纹首次显露异光' },
                ],
              },
            },
          },
        },
        filePath: 'canon/foreshadowing/fs_sword_origin.yaml',
      })
    )

    // Two-column layout container
    const twoCols = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-two-column'] !== undefined))
    assert.equal(twoCols.length, 1, 'foreshadowing must render inside a two-column layout')

    // Right column
    const rightCols = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-col-relations'] !== undefined))
    assert.equal(rightCols.length, 1, 'foreshadowing must render a right-hand relations/lifecycle column')

    // All 5 lifecycle stages must be rendered in order
    const stageNodes = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-lifecycle-stage']))
    assert.equal(stageNodes.length, 5, 'all 5 lifecycle stages must be rendered')
    const stageNames = stageNodes.map((n) => n.props['data-dn-lifecycle-stage'])
    assert.deepEqual(stageNames, ['plant', 'advance', 'escalate', 'trigger', 'resolve'])

    // Events are rendered within stages
    const textContent = JSON.stringify(rightCols[0])
    assert.ok(textContent.includes('古战场拾得断剑'), 'plant event description must appear in plant stage')
    assert.ok(textContent.includes('剑身残纹首次显露异光'), 'advance event description must appear in advance stage')

    // Right column must be strictly read-only: no input, select or textarea
    const inputsInRight = mini.collect(rightCols[0], (n) => n.type === 'input' || n.type === 'select' || n.type === 'textarea')
    assert.equal(inputsInRight.length, 0, 'the lifecycle panel must be strictly read-only with no input elements')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('①b frame 10 draws the record as two titled panels, not a stack of fields', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.foreshadowing.v2',
        id: 'fs_panel',
        title: '面板形态',
        description: '',
        priority: 'high',
        category: 'promise',
        related_entity_ids: [],
        declared_not_planted: true,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/foreshadowing/fs_panel.yaml',
      })
    )

    // The frame heads the left panel 伏笔档案 (hourglass glyph) and the right one
    // 生命周期（只读）, each a bordered card with its own head. Before this the record
    // was one flat stack of fields on the page background, so neither half was
    // framed and the lifecycle column carried no head of its own.
    const text = mini.text(tree)
    assert.ok(text.includes('伏笔档案'), 'the left panel is headed 伏笔档案')
    assert.ok(text.includes('生命周期（只读）'), 'the right panel is headed 生命周期（只读）')
    assert.ok(
      mini.collect(tree, (n) => n.props && n.props['data-dn-spec-glyph'] === 'foreshadowing').length === 1,
      'the left head carries the record kind glyph',
    )
    // The file the panel edits sits on its own strip under that head — the frame's
    // path line, and the only place the record names its file.
    assert.ok(text.includes('canon/foreshadowing/fs_panel.yaml'), 'the panel prints its own file path')

    // The panel heads carry the two badges the frame draws: the completion counter on
    // the left and the derived state word on the right. Neither head carries an action.
    const heads = mini.collect(tree, (n) => n.props && n.props['data-dn-completion'] !== undefined)
    assert.equal(heads.length, 1, 'the completion counter is the left head’s own badge')
    // The right head's badge is the derived state spelled out as a word. The stage
    // list marks the current stage with colour alone, which a screen reader cannot
    // read, so the state is named here as well. This thread is declared-unplanted, so
    // the state is 待铺设.
    const rightHead = mini.collect(tree, (n) => n.props && n.props['data-dn-col-relations'] !== undefined)[0]
    assert.ok(mini.text(rightHead).includes('待铺设'), 'the right head names the derived state as a word')

    // Frame 10's first field is 标题: the thread's own id is not drawn as a row,
    // because the path line above already states which record this is.
    const labels = mini.collect(tree, (n) => n.type === 'dt')
      .map((n) => mini.text(n).trim())
      .filter(Boolean)
    assert.equal(labels.includes('伏笔 ID'), false, 'the record does not print its own id as a field')
    assert.equal(labels[0], '标题', '标题 is the first field the panel draws')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('①c the lifecycle rows state their contract in monospace, and the current one is marked', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.foreshadowing.v2',
        id: 'fs_stage',
        title: '阶段形态',
        description: '',
        priority: 'high',
        category: 'promise',
        related_entity_ids: [],
        declared_not_planted: false,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          ledger: {
            threads: {
              fs_stage: {
                id: 'fs_stage',
                state: 'escalating',
                events: [{ chapter_id: 'chapter_2', chapter_ordinal: 2, action: 'escalate', description: '矛盾激化' }],
              },
            },
          },
        },
        filePath: 'canon/foreshadowing/fs_stage.yaml',
      })
    )

    const stages = mini.collect(tree, (n) => n.props && n.props['data-dn-lifecycle-stage'])
    assert.equal(stages.length, 5, 'the frame draws all five stages')
    // Each row prints its own contract state in monospace — the state IS the contract
    // key, so the word and the id come from one entry rather than two lists.
    const states = mini.collect(tree, (n) => n.props && n.props['data-dn-lifecycle-state'] !== undefined)
      .map((n) => n.props['data-dn-lifecycle-state'])
    assert.deepEqual(states, ['planted', 'advancing', 'escalating', 'triggered', 'resolved'])

    // The current stage is the third one, and the frame marks it with a teal left
    // edge. Every row is otherwise built the same way, so the mark is what says where
    // the thread stands — without it the five rows are indistinguishable.
    const current = stages[2]
    assert.ok(
      String(current.props.className).includes('border-l-accent'),
      'the current stage carries the teal left edge the frame draws',
    )
    assert.equal(
      stages.filter((n) => String(n.props.className).includes('border-l-accent')).length,
      1,
      'exactly one stage is the current one',
    )
    // The chapters it actually happened in are shown under the stage they belong to.
    assert.ok(mini.text(current).includes('矛盾激化'), 'the stage carries its own chapter event')

    // The frame's bottom note, and nothing else: the blocking rule is explained once
    // by the toggle's own rule line in the form beside this panel, so the column does
    // not repeat it as a second, drifting copy.
    assert.ok(mini.text(tree).includes('生命周期由章节事件自动推进，不在此处编辑。'), 'the bottom note is drawn')
    assert.equal(/AUTO_DERIVED/.test(mini.text(tree)), false, 'the self-invented AUTO_DERIVED marker is gone')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('② declared_not_planted is clearly explained on screen for blocking compliance (V3)', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    // Case A: declared_not_planted is false AND no events exist -> show blocking warning
    const payloadUnplantedWarning = {
      version: '1',
      data: {
        schema: 'novel.foreshadowing.v2',
        id: 'fs_orphan_thread',
        title: '孤立伏笔',
        description: '',
        priority: 'low',
        category: 'promise',
        related_entity_ids: [],
        declared_not_planted: false,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payloadUnplantedWarning),
      json: async () => payloadUnplantedWarning,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const treeA = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          ledger: { threads: {} },
        },
        filePath: 'canon/foreshadowing/fs_orphan_thread.yaml',
      })
    )

    const textA = JSON.stringify(treeA)
    assert.ok(
      textA.includes('declared_not_planted') || textA.includes('仅声明未铺设'),
      'must explain declared_not_planted'
    )
    assert.ok(
      textA.includes('阻断') || textA.includes('告警') || textA.includes('未铺设'),
      'must display warning when neither event nor declared_not_planted: true is present'
    )

    // Case B: declared_not_planted is true -> compliant note
    const payloadCompliant = {
      version: '1',
      data: {
        ...payloadUnplantedWarning.data,
        declared_not_planted: true,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payloadCompliant),
      json: async () => payloadCompliant,
    })

    const treeB = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          ledger: { threads: {} },
        },
        filePath: 'canon/foreshadowing/fs_orphan_thread.yaml',
      })
    )
    const textB = JSON.stringify(treeB)
    assert.ok(
      textB.includes('declared_not_planted') && (textB.includes('已声明') || textB.includes('仅声明未铺设')),
      'must confirm compliant declared_not_planted state on screen'
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('③ focused volume card renders the anchor chip alongside 2px accent border', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.blueprint.v2',
        title: '测试大纲',
        volumes: [
          { id: 'vol_1', order: 1, title: '第一卷：初入江湖', status: 'active' },
          { id: 'vol_2', order: 2, title: '第二卷：风云变幻', status: 'planned' },
        ],
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: '01_novel/outlines/blueprint.yaml',
        focusVolumeId: 'vol_2',
      })
    )

    const focusedVolume = mini.collect(tree, (n) => n.props && n.props['data-dn-volume-item'] === 'vol_2')[0]
    assert.ok(focusedVolume, 'focused volume vol_2 must be present')
    const focusedText = JSON.stringify(focusedVolume)
    assert.ok(focusedText.includes('已锚定'), 'focused volume card must render the anchor text chip')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('④ an item record shows its current state and every change behind it', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.item.v2',
        id: 'item_sword',
        type: 'item',
        name: '断剑',
        aliases: [],
        tier: 'mortal',
        category: 'weapon',
        initial_owner: 'char_a',
        capabilities: [],
        constraints: [],
        description: '',
        status: 'damaged',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          bible_summary: {
            entityStates: [{
              subject: 'item_sword',
              latest: { id: 'state_sword_broken', text: '剑身折断', where: '第 2 章' },
              changes: [
                { id: 'state_sword_found', text: '剑冢拾得', where: '第 1 章', path: '' },
                { id: 'state_sword_broken', text: '剑身折断', where: '第 2 章', path: '' },
              ],
            }],
          },
        },
        filePath: 'canon/entities/item_sword.yaml',
      })
    )

    // The record is two halves: the editable form, and the history the prose wrote.
    // The form's `status` field holds one current value; the right column holds the
    // changes that produced it, which no field can hold.
    const twoCols = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-two-column'] !== undefined))
    assert.equal(twoCols.length, 1, 'the item record renders as two columns')
    const rightCol = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-col-relations'] !== undefined))[0]
    assert.ok(rightCol, 'the history column is the right-hand one')
    assert.ok(mini.text(rightCol).includes('状态沿革（只读）'), 'the column is headed 状态沿革（只读）')

    // Every change is a row, in reading order, each naming where it happened.
    const rows = mini.collect(rightCol, (n) => Boolean(n.props && n.props['data-dn-state-change']))
    assert.deepEqual(rows.map((n) => n.props['data-dn-state-change']), ['state_sword_found', 'state_sword_broken'])
    assert.ok(mini.text(rows[0]).includes('剑冢拾得'))
    assert.ok(mini.text(rows[1]).includes('第 2 章'), 'a change says where it happened')

    // Exactly one row is the current state, marked the way the lifecycle panel marks
    // its current stage: a teal left edge.
    const marked = rows.filter((n) => String(n.props.className).includes('border-l-accent'))
    assert.equal(marked.length, 1, 'exactly one change is the current one')
    assert.equal(marked[0].props['data-dn-state-change'], 'state_sword_broken')

    // The head states the current status as a word, so the colour alone is not the
    // only thing carrying it. The value is the record's own `status` field.
    assert.ok(mini.text(rightCol).includes('受损'), 'the head spells the current status out')

    // The column is strictly read-only: the state moves by editing the prose, not here.
    const inputs = mini.collect(rightCol, (n) => n.type === 'input' || n.type === 'select' || n.type === 'textarea')
    assert.equal(inputs.length, 0, 'the history column has no controls')
    assert.ok(mini.text(rightCol).includes('状态变更由章节事件自动推进，不在此处编辑。'), 'the bottom note is drawn')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('④b an item with no recorded change says so instead of drawing an empty column', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.item.v2',
        id: 'item_quiet',
        type: 'item',
        name: '未动之物',
        aliases: [],
        tier: 'mortal',
        category: 'tool',
        initial_owner: null,
        capabilities: [],
        constraints: [],
        description: '',
        status: 'active',
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/item_quiet.yaml',
      })
    )

    const rightCol = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-col-relations'] !== undefined))[0]
    assert.ok(rightCol, 'the column is drawn even when it has nothing to list')
    assert.equal(mini.collect(rightCol, (n) => Boolean(n.props && n.props['data-dn-state-change'])).length, 0)
    assert.ok(mini.text(rightCol).includes('正文里还没有记录这件东西的状态变更。'), 'the empty column says why it is empty')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑤ a character record shows its history too, from both channels', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.character.v2',
        id: 'char_xia',
        type: 'character',
        name: '示例主角',
        aliases: [],
        role: 'protagonist',
        profile: { appearance: '', personality: [], capabilities: [], speech_style: '' },
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: {
          path: 'works/test',
          bible_summary: {
            entityStates: [{
              subject: 'char_xia',
              latest: { id: 'chapter_002:character_state_changes:char_xia', text: '与旧友决裂', where: '第 2 章' },
              changes: [
                { id: 'state_resolved', text: '决意清算', where: '第 1 章', path: '', source: 'state_changes' },
                { id: 'chapter_002:character_state_changes:char_xia', text: '与旧友决裂', where: '第 2 章', path: '', source: 'character_state_changes' },
              ],
            }],
          },
        },
        filePath: 'canon/entities/char_xia.yaml',
      })
    )

    // A character has no `status` field at all, so this column is the only place its
    // history is readable anywhere — not a second view of a field the form already has.
    const rightCol = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-col-relations'] !== undefined))[0]
    assert.ok(rightCol, 'a character record carries the history column')
    assert.ok(mini.text(rightCol).includes('状态沿革（只读）'))

    const rows = mini.collect(rightCol, (n) => Boolean(n.props && n.props['data-dn-state-change']))
    assert.deepEqual(rows.map((n) => n.props['data-dn-state-source']), ['state_changes', 'character_state_changes'],
      'each row says which channel wrote it')
    assert.equal(rows.filter((n) => String(n.props.className).includes('border-l-accent')).length, 1,
      'exactly one row is current')
    // No status field means no badge. A derived "N 次变更" counter was tried and
    // removed: the right column is ~171px wide and the counter pushed the head's
    // content past its edge, clipping it.
    assert.equal(mini.text(rightCol).includes('次变更'), false, 'the head invents no badge')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('⑤b a non-item record with no history uses a sentence that fits it', async () => {
  const mini = createMiniReact()
  const originalFetch = globalThis.fetch
  try {
    const payload = {
      version: '1',
      data: {
        schema: 'novel.entity.faction.v2',
        id: 'faction_chen',
        type: 'faction',
        name: '陈家',
        aliases: [],
        tier: 'minor',
        leader_id: null,
        headquarters_id: null,
      },
    }
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(payload),
      json: async () => payload,
    })

    const { CanonEntityView } = loadCanonScope(mini)
    const tree = await mini.render(
      mini.react.createElement(CanonEntityView, {
        project: { path: 'works/test' },
        filePath: 'canon/entities/faction_chen.yaml',
      })
    )

    const rightCol = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-col-relations'] !== undefined))[0]
    assert.ok(rightCol, 'a faction record carries the column even with nothing to list')
    // 这件东西 is a thing, not a faction.
    assert.equal(mini.text(rightCol).includes('这件东西'), false, 'the empty state does not call a faction a thing')
    assert.ok(mini.text(rightCol).includes('正文里还没有记录它的状态变更。'))
  } finally {
    globalThis.fetch = originalFetch
  }
})
