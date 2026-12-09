import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { validateRecord } from '../../../plugins/novel-workbench/runtime/core/src/story-validate.mjs'
import { buildLedger, projectStateSlots, buildPreEventSnapshot } from '../../../plugins/novel-workbench/runtime/core/src/story-ledger.mjs'
import { loadWork, createWorkIndexer } from '../../../plugins/novel-workbench/runtime/core/src/story-index-v2.mjs'
import { buildStoryIndex } from '../../../plugins/novel-workbench/runtime/core/src/story-index.mjs'
import { lintStory, LINT_CODES } from '../../../plugins/novel-workbench/runtime/core/src/story-lint.mjs'
import { auditProseText, renderNakedFactTable } from '../../../plugins/novel-workbench/runtime/cli/lib/prose-audit.mjs'

describe('State change slot extension & ledger snapshot', () => {
  it('validates optional slot, delta (number), and after (scalar) on state_changes while rejecting bad types', () => {
    const valid = validateRecord('event', {
      schema: 'novel.outline-event.v2',
      unit_id: 'unit_v01_u01',
      ordinal: 1,
      outline_text: '沈砚清点现金并收到悬赏',
      short_title: '卡座醒来',
      word_count: 1600,
      story_events: {
        state_changes: [
          { id: 'state_cash_init', subject: 'char_demo_lead', slot: 'cash_cny', after: 2330, text: '兜里 2330 元现金' },
          { id: 'state_bounty', subject: 'char_demo_lead', slot: 'bank_icbc_4108_cny', delta: 4800, after: 4800, text: '工行卡入账 4800 元' },
          { id: 'state_pc_broken', subject: 'item_pc', slot: 'working', after: false, text: '网卡烧糊' },
          { id: 'state_move', subject: 'char_demo_lead', slot: 'location', after: 'loc_feiyang', text: '在网吧' },
        ],
      },
    })
    assert.deepEqual(valid, [])

    const bad = validateRecord('event', {
      schema: 'novel.outline-event.v2',
      unit_id: 'unit_v01_u01',
      ordinal: 1,
      outline_text: 'bad types',
      short_title: 'bad',
      word_count: 100,
      story_events: {
        state_changes: [
          { id: 'state_bad_delta', subject: 'char_a', slot: 'cash', delta: '4800', after: { nested: 1 }, text: 'bad' },
        ],
      },
    })
    const codes = bad.map((i) => `${i.code}:${i.path}`)
    assert.ok(codes.some((c) => c.includes('delta')), `expected delta type error, got ${JSON.stringify(bad)}`)
    assert.ok(codes.some((c) => c.includes('after')), `expected after scalar error, got ${JSON.stringify(bad)}`)
  })

  it('replays (subject, slot) state transitions, detects prev + delta !== after arithmetic drift, and slices pre-event snapshot', () => {
    const units = [
      {
        id: 'unit_v01_u01/001',
        unit_id: 'unit_v01_u01',
        ordinal: 1,
        path: '01_novel/events/unit_v01_u01/001.md',
        story_events: {
          state_changes: [
            { id: 'state_cash_init', subject: 'char_demo_lead', slot: 'cash_cny', after: 2330, text: '2330 现金' },
            { id: 'state_card_init', subject: 'char_demo_lead', slot: 'bank_icbc_4108_cny', after: 0, text: '工行卡清零' },
          ],
        },
      },
      {
        id: 'unit_v01_u01/002',
        unit_id: 'unit_v01_u01',
        ordinal: 2,
        path: '01_novel/events/unit_v01_u01/002.md',
        story_events: {
          state_changes: [
            { id: 'state_bounty', subject: 'char_demo_lead', slot: 'bank_icbc_4108_cny', delta: 4800, after: 4800, text: '收到 4800 悬赏' },
          ],
        },
      },
      {
        id: 'unit_v01_u01/003',
        unit_id: 'unit_v01_u01',
        ordinal: 3,
        path: '01_novel/events/unit_v01_u01/003.md',
        story_events: {
          state_changes: [
            // Deliberate bug: 4800 + (-1000) should be 3800, not 7130
            { id: 'state_btc_bad', subject: 'char_demo_lead', slot: 'bank_icbc_4108_cny', delta: -1000, after: 7130, text: '算错余额' },
          ],
        },
      },
    ]

    const { slots, issues } = projectStateSlots(units)
    assert.equal(slots.get('char_demo_lead').cash_cny.value, 2330)
    assert.equal(slots.get('char_demo_lead').bank_icbc_4108_cny.value, 7130)
    assert.equal(issues.length, 1)
    assert.equal(issues[0].code, 'state_slot_arithmetic_mismatch')
    assert.equal(issues[0].expected, 3800)
    assert.equal(issues[0].actual, 7130)

    const ledger = buildLedger({
      projectPath: 'works/demo',
      book: { title: 'demo', genre: '都市' },
      entities: [{ id: 'char_demo_lead', type: 'character', name: '沈砚' }],
      relations: { relations: [] },
      foreshadowing: [],
      blueprint: { volumes: [{ id: 'vol_01', order: 1, units: ['unit_v01_u01'] }] },
      outline: { volumes: [{ id: 'vol_01', order: 1, units: [{ id: 'unit_v01_u01', events: [] }] }] },
      chapters: [],
      events: units,
      scenes: [],
    })

    // Pure-event work statistics must report event_count and total_word_count instead of 0
    assert.equal(ledger.statistics.event_count, 3)
    assert.equal(ledger.state_slots.char_demo_lead.cash_cny.value, 2330)
    assert.equal(ledger.diagnostics.state_slot_issues.length, 1)

    // Pre-event snapshot before event 003 must show cash=2330 and bank=4800 (NOT 7130)
    const snapBefore3 = buildPreEventSnapshot(ledger, '01_novel/events/unit_v01_u01/003.md')
    assert.equal(snapBefore3.state_slots.char_demo_lead.cash_cny.value, 2330)
    assert.equal(snapBefore3.state_slots.char_demo_lead.bank_icbc_4108_cny.value, 4800)
  })
})

describe('P0 pure-event toolchain closure', () => {
  it('lints pure-event works for unknown foreshadowing, unregistered refs, resurrected entities, and slot arithmetic drift', async () => {
    const root = mkdtempSync(join(tmpdir(), 'novel-p0-'))
    try {
      mkdirSync(join(root, 'canon', 'entities'), { recursive: true })
      mkdirSync(join(root, 'canon', 'foreshadowing'), { recursive: true })
      mkdirSync(join(root, '01_novel', 'outlines'), { recursive: true })
      mkdirSync(join(root, '01_novel', 'events', 'unit_v01_u01'), { recursive: true })

      writeFileSync(join(root, 'project.yaml'), 'schema: novel.project.v2\nid: demo\n')
      writeFileSync(join(root, 'canon', 'book.yaml'), 'schema: novel.book.v2\ntitle: 测试纯事件\ngenre: 都市\n')
      writeFileSync(
        join(root, 'canon', 'entities', 'char_a.yaml'),
        'schema: novel.entity.character.v2\nid: char_a\ntype: character\nname: 甲\n',
      )
      writeFileSync(
        join(root, '01_novel', 'outlines', 'blueprint.yaml'),
        'schema: novel.blueprint.v2\nvolumes:\n  - id: vol_01\n    title: 第一卷\n    order: 1\n',
      )
      writeFileSync(
        join(root, '01_novel', 'outlines', 'outline.yaml'),
        'schema: novel.outline.v2\nunits:\n  - id: unit_v01_u01\n    volume_id: vol_01\n    title: 单元一\n    events:\n      - 第一事件\n      - 第二事件\n',
      )
      writeFileSync(
        join(root, '01_novel', 'events', 'unit_v01_u01', '001.md'),
        `---
schema: novel.outline-event.v2
unit_id: unit_v01_u01
ordinal: 1
outline_text: 第一事件
short_title: 事件一
word_count: 1500
story_events:
  entities_active:
    - char_a
    - char_ghost_unregistered
  foreshadowing:
    - thread_id: fs_missing
      action: plant
      description: 埋下未定义伏笔
  state_changes:
    - id: state_a_dead
      subject: char_a
      text: 甲已经身亡
    - id: state_cash
      subject: char_a
      slot: cash_cny
      after: 100
      text: 初始 100 元
---

甲已经身亡。
`,
      )
      writeFileSync(
        join(root, '01_novel', 'events', 'unit_v01_u01', '002.md'),
        `---
schema: novel.outline-event.v2
unit_id: unit_v01_u01
ordinal: 2
outline_text: 第二事件
short_title: 事件二
word_count: 1600
story_events:
  entities_active:
    - char_a
  state_changes:
    - id: state_cash_bad
      subject: char_a
      slot: cash_cny
      delta: 50
      after: 999
      text: 算术错成 999
---

甲又复活出场了。
`,
      )

      const loaded = await loadWork({ absoluteProject: root, projectPath: 'works/demo' })
      assert.ok(
        loaded.issues.some((i) => i.code === 'foreshadowing_thread_unknown' && i.path.includes('001.md')),
        `expected foreshadowing_thread_unknown on event 001, got ${JSON.stringify(loaded.issues)}`,
      )

      const store = createWorkIndexer({ persistLedger: false })
      const { index, issues } = await store.get({ absoluteProject: root, projectPath: 'works/demo' })

      // Pure-event statistics must count event word count (1500 + 1600 = 3100)
      assert.equal(index.ledger.statistics.total_word_count, 3100)
      assert.equal(index.ledger.statistics.event_count, 2)

      // Unregistered entities_active in event must be reported with event path, not hardcoded 01_novel/chapters
      const unreg = issues.find((i) => i.code === 'reference_unregistered' && i.message.includes('char_ghost_unregistered'))
      assert.ok(unreg, `expected reference_unregistered for char_ghost_unregistered, got ${JSON.stringify(issues)}`)
      assert.ok(!unreg.path.includes('01_novel/chapters'), `expected event path, got ${unreg.path}`)

      // lintStory must catch unknown thread, resurrected entity, and slot arithmetic mismatch on pure-event work
      const { findings } = lintStory(index)
      const codes = new Set(findings.map((f) => f.code))
      assert.ok(codes.has(LINT_CODES.foreshadowing_thread_unknown), `missing foreshadowing_thread_unknown in ${[...codes]}`)
      assert.ok(codes.has(LINT_CODES.resurrected_entity), `missing resurrected_entity in ${[...codes]}`)
      assert.ok(codes.has(LINT_CODES.state_slot_arithmetic_mismatch), `missing state_slot_arithmetic_mismatch in ${[...codes]}`)

      // A work whose prose is stored per event has no chapters, so the frontier
      // volume used by the overdue-foreshadowing radar has to come from the units
      // that own the written events. It used to be derived from chapters alone and
      // came back null for every pure-event work.
      const storyIndex = await buildStoryIndex({ workspaceRoot: root, projectPath: '.' })
      assert.equal(storyIndex.current_volume_ordinal, 1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('scripts/prose-audit.mjs deterministic detectors', () => {
  it('flags parenthetical tech-doc notes, short-sentence clusters, and extracts naked facts with snapshot', () => {
    const sample = [
      '沈砚点开主楼附件，几兆大小的压缩包，在网吧十几KB/s的水管下，晃晃悠悠下了不到一分钟。',
      '“利用CPU底层的CAS（Compare-And-Swap）原子指令，配合无锁环形队列（Lock-Free Ring Buffer），十万并发都顺溜。”',
      '压测脚本起。两万并发。曲线爬上去。然后平了。丢包没动。',
      '四千八百块到账，尾号4108的工行卡余额变成了7130元。',
    ].join('\n\n')

    const report = auditProseText(sample)
    assert.equal(report.summary.parenCount, 2)
    assert.ok(report.summary.engDenseParaCount >= 1)
    assert.ok(report.summary.rhythmAlertCount >= 1)
    assert.ok(report.nakedFacts.some((f) => f.text.includes('十几KB/s') && f.tags.includes('quant/physics')))
    assert.ok(report.nakedFacts.some((f) => f.text.includes('4108') && f.tags.includes('money/account')))

    const table = renderNakedFactTable(report, {
      state_slots: { char_demo_lead: { cash_cny: { value: 2330 }, bank_icbc_4108_cny: { value: 0 } } },
    })
    assert.ok(table.includes('char_demo_lead.cash_cny = 2330'))
    assert.ok(table.includes('十几KB/s'))
  })

  it('measures function-word rates from the real regexes rather than an undefined descriptor key', () => {
    // The rates were silently constant (`1 per 1000 Han`) because the loop read
    // `d.pattern` while `DIMENSIONS` exports `re`. A prose passage dense in 的 and
    // 了 therefore scored the same as one with none of them.
    const dense = '他的手指着的确是我的书，他的笔也是我的，他的椅子他的桌子全是我的。'
    const sparse = '九月风起，天黑得早，众人散去，无人回头。'
    const denseReport = auditProseText(dense)
    const sparseReport = auditProseText(sparse)
    assert.notEqual(denseReport.summary.rates.possessive, sparseReport.summary.rates.possessive)
    assert.ok(denseReport.summary.rates.possessive > 0)
  })

  it('does not report a rhythm jump for a trailing remainder window or read 哪怕是 as a deduction', () => {
    const body = Array.from({ length: 40 }, (_, i) =>
      `第${i}段写下来是一句长度平稳的话，用来把滑窗撑到足够大的样本量，让中位数有意义。`,
    ).join('\n\n')
    const report = auditProseText(`${body}\n\n哪怕是雨天，他也照常出门。`)
    assert.equal(report.redFlags.rhythmAlerts.filter((a) => a.type === 'window_rhythm_jump').length, 0)
    assert.equal(report.summary.deductionCount, 0)
  })
})
