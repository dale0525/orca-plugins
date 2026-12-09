// Acceptance contract for inline prose anchors.
//
// The marker grammar is a single source: the editor renders chips from it, the
// word counter strips it, and the linter reconciles it against `story_events`.
// These tests pin the four behaviours the design decisions rest on:
//   1. parsing is total — a malformed bracket is literal text, not a rejection;
//   2. markers never inflate `word_count`;
//   3. a marker whose fact is missing is a warning, never a blocked save;
//   4. a marker addressing a nonexistent id is an error, like an unknown thread.
//
// Two kinds are reconciled against the document's own `story_events` rather than
// against `canon/`: `fs` names `foreshadowing[].thread_id` and `state` names
// `state_changes[].id`. The other five assert presence only, so their whole check
// is existence in the setting library.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  PROSE_ANCHOR_KINDS,
  anchorIdsFromIndex,
  formatProseAnchor,
  lintProseAnchors,
  parseProseAnchors,
  reconcileProseAnchors,
  stripProseAnchors,
} from '../../../plugins/novel-workbench/runtime/core/src/prose-anchors.mjs'
import { countTextWords } from '../../../plugins/novel-workbench/runtime/core/src/word-count.mjs'

test('a foreshadowing marker carries its lifecycle step', () => {
  const found = parseProseAnchors('他把白玉子按回棋盒。〖fs:fs_early_coin_stake·plant〗窗外起风了。')
  assert.equal(found.length, 1)
  assert.equal(found[0].kind, 'fs')
  assert.equal(found[0].id, 'fs_early_coin_stake')
  assert.equal(found[0].action, 'plant')
  assert.equal(found[0].raw, '〖fs:fs_early_coin_stake·plant〗')
})

test('a bare marker addresses an id without asserting a lifecycle step', () => {
  const found = parseProseAnchors('〖char:char_demo_lead〗把筹码推过去。')
  assert.equal(found.length, 1)
  assert.equal(found[0].action, null)
})

test('markers parse in document order with their offsets', () => {
  const body = '甲〖char:char_a〗乙〖loc:loc_b〗丙'
  const found = parseProseAnchors(body)
  assert.deepEqual(found.map((anchor) => anchor.id), ['char_a', 'loc_b'])
  assert.ok(found[0].offset < found[1].offset)
  assert.equal(body.slice(found[1].offset, found[1].offset + found[1].raw.length), found[1].raw)
})

test('a malformed bracket is literal prose, never an error', () => {
  // The author typed a lenticular bracket by accident, or the marker lost its
  // closing half. Prose is the author's; nothing here may reject the document.
  assert.deepEqual(parseProseAnchors('他说〖这不是标记〗然后走了。'), [])
  assert.deepEqual(parseProseAnchors('〖fs:unclosed'), [])
  assert.deepEqual(parseProseAnchors('〖FS:UPPER〗'), [])
})

test('formatting round-trips both marker shapes', () => {
  for (const anchor of [{ kind: 'fs', id: 'fs_a', action: 'resolve' }, { kind: 'char', id: 'char_b', action: null }]) {
    const text = formatProseAnchor(anchor)
    const back = parseProseAnchors(text)
    assert.equal(back.length, 1)
    assert.equal(back[0].kind, anchor.kind)
    assert.equal(back[0].id, anchor.id)
    assert.equal(back[0].action, anchor.action)
  }
})

test('markers do not count as words', () => {
  // Measured before the rule existed: `fs_early_coin_stake` reads as three words
  // and `plant` as one, so one marker turned an eight-word sentence into eleven.
  const plain = '沈砚把筹码推过去。'
  const tagged = '沈砚把筹码推过去。〖fs:fs_early_coin_stake·plant〗'
  assert.equal(countTextWords(tagged), countTextWords(plain))
  assert.equal(stripProseAnchors(tagged), plain)
})

test('every anchor kind is addressed by its own id prefix', () => {
  // `state` is the one kind whose prefix is not a `canon/` namespace: a state change
  // is declared by the document itself. It keeps its own prefix all the same, so the
  // marker reads the same way whichever layer the fact lives in.
  for (const [kind, meta] of Object.entries(PROSE_ANCHOR_KINDS)) {
    assert.equal(meta.prefix, kind, kind + ' must be addressed by its own id prefix')
    assert.ok(meta.label.length > 0, kind + ' must have a Chinese label')
  }
  assert.deepEqual(Object.keys(PROSE_ANCHOR_KINDS).sort(), ['char', 'faction', 'fs', 'item', 'loc', 'rel', 'state'])
})

test('a marker whose fact is absent is a warning, never a blocked save', () => {
  // The pointer outlived the fact. The fact is what the ledger consumes, so the
  // loss is reported — but a finished chapter edited by its author must still
  // save, which is why this is not an error.
  const { findings } = reconcileProseAnchors({
    body: '〖fs:fs_a·advance〗他把账本合上。',
    storyEvents: { foreshadowing: [] },
  })
  const unrecorded = findings.filter((finding) => finding.code === 'prose_anchor_unrecorded')
  assert.equal(unrecorded.length, 1)
  assert.equal(unrecorded[0].severity, 'warning')
})

test('a record with no marker is a warning, so old chapters still save', () => {
  // Every chapter written before this round is in exactly this state.
  const { findings } = reconcileProseAnchors({
    body: '他把账本合上。',
    storyEvents: { foreshadowing: [{ thread_id: 'fs_a', action: 'advance' }] },
  })
  const unlocated = findings.filter((finding) => finding.code === 'prose_anchor_unlocated')
  assert.equal(unlocated.length, 1)
  assert.equal(unlocated[0].severity, 'warning')
})

test('a marker addressing a nonexistent id is an error, like an unknown thread', () => {
  const { findings } = reconcileProseAnchors({
    body: '〖fs:fs_ghost〗他把账本合上。',
    storyEvents: { foreshadowing: [{ thread_id: 'fs_ghost', action: 'advance' }] },
    knownIds: new Set(['fs_a']),
  })
  const unknown = findings.filter((finding) => finding.code === 'prose_anchor_unknown_id')
  assert.equal(unknown.length, 1)
  assert.equal(unknown[0].severity, 'error')
})

test('a marker of an unregistered kind is an error', () => {
  const { findings } = reconcileProseAnchors({ body: '〖npc:someone〗他走了。', storyEvents: {} })
  const unknown = findings.filter((finding) => finding.code === 'prose_anchor_unknown_kind')
  assert.equal(unknown.length, 1)
  assert.equal(unknown[0].severity, 'error')
})

test('a matched pair reports nothing at all', () => {
  const { anchors, findings } = reconcileProseAnchors({
    body: '程弈〖char:char_demo_lead〗把白玉子按回去。〖fs:fs_a·plant〗',
    storyEvents: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] },
    knownIds: new Set(['char_demo_lead', 'fs_a']),
  })
  assert.equal(anchors.length, 2)
  assert.deepEqual(findings, [])
})

test('a state marker carries no lifecycle step', () => {
  // A state change has no plant/advance/trigger ladder — it either happened or it
  // did not. The grammar allows `·action` on any kind, so the absence is a property
  // of this kind, not of the parser.
  const found = parseProseAnchors('她当面退了伙。〖state:state_broke_with_gu〗')
  assert.equal(found.length, 1)
  assert.equal(found[0].kind, 'state')
  assert.equal(found[0].id, 'state_broke_with_gu')
  assert.equal(found[0].action, null)
})

test('a state marker is reconciled against the document, not against canon', () => {
  // A state change is a per-document fact: nothing under `canon/` declares it, so
  // checking it against the setting library would flag every correctly used marker.
  // The record it must match is `state_changes[].id` in this same document.
  const body = '她当面退了伙。〖state:state_broke_with_gu〗'
  const storyEvents = { state_changes: [{ id: 'state_broke_with_gu', text: '示例主角当面退伙' }] }
  // `knownIds` deliberately does not contain the state id.
  const matched = reconcileProseAnchors({ body, storyEvents, knownIds: new Set(['char_a']) })
  assert.deepEqual(matched.findings, [])

  const unrecorded = reconcileProseAnchors({
    body: '她当面退了伙。〖state:state_ghost〗',
    storyEvents,
    knownIds: new Set(['char_a']),
  })
  const reported = unrecorded.findings.filter((finding) => finding.code === 'prose_anchor_unrecorded')
  assert.equal(reported.length, 1)
  assert.equal(reported[0].severity, 'warning')
})

test('a state record with no marker is a warning, like a thread', () => {
  const { findings } = reconcileProseAnchors({
    body: '她把账本合上。',
    storyEvents: { state_changes: [{ id: 'state_broke_with_gu', text: '示例主角当面退伙' }] },
  })
  const unlocated = findings.filter((finding) => finding.code === 'prose_anchor_unlocated')
  assert.equal(unlocated.length, 1)
  assert.equal(unlocated[0].severity, 'warning')
  // The message has to name which kind of record is unlocated — the chapter can hold
  // both an unmarked thread and an unmarked state change, and "伏笔记录" would
  // mislabel half of them.
  assert.match(unlocated[0].message, /状态/)
})

test('a presence marker asserts nothing about story_events', () => {
  // A character or place marker is a locator, not a fact: `entities_active` is a
  // bare id list with no per-chapter record for the marker to back. Reporting
  // these would flag every properly used presence marker.
  const { findings } = reconcileProseAnchors({
    body: '〖char:char_demo_lead〗走进〖loc:loc_chen_home〗。',
    storyEvents: { entities_active: ['char_demo_lead'], locations_active: ['loc_chen_home'] },
    knownIds: new Set(['char_demo_lead', 'loc_chen_home']),
  })
  assert.deepEqual(findings, [])
})

test('the known ids are every entity, relation and thread the canon declares', () => {
  const ids = anchorIdsFromIndex({
    entities: { char_demo_lead: { name: '沈砚' }, loc_tea_house: { name: '茶楼' } },
    relations: [{ id: 'rel_split', label: '拆伙' }],
    bible_summary: { foreshadowing: [{ id: 'fs_a', text: '旧印' }] },
  })
  assert.deepEqual([...ids].sort(), ['char_demo_lead', 'fs_a', 'loc_tea_house', 'rel_split'])
})

test('the continuity lint reports the same disagreements the save route enforces', () => {
  // One reconciliation, two readers: the save refuses a broken address, the lint
  // reports it. Splitting the rules would let the two disagree about what is broken.
  const findings = lintProseAnchors({
    entities: { char_demo_lead: { name: '沈砚' } },
    relations: [],
    bible_summary: { foreshadowing: [{ id: 'fs_a', text: '旧印' }] },
    chapters: [{
      ordinal: 2,
      body: '\n沈砚〖char:char_demo_lead〗走进茶楼。〖fs:fs_a·plant〗\n',
      story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'plant' }] },
    }, {
      ordinal: 3,
      body: '\n他走了。\n',
      story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'advance' }] },
    }],
  })
  // The marker in chapter 2 matches its record; chapter 3 records the thread without
  // marking where it is, which is a warning rather than a broken address.
  assert.equal(findings.length, 1)
  assert.equal(findings[0].code, 'prose_anchor_unlocated')
  assert.equal(findings[0].severity, 'medium')
  assert.deepEqual(findings[0].chapters, [3])
  assert.match(findings[0].message, /第 3 章/)
})

test('a broken address is an error in the lint, as it is in the save', () => {
  const findings = lintProseAnchors({
    entities: {},
    relations: [],
    bible_summary: { foreshadowing: [] },
    chapters: [{ ordinal: 1, body: '\n〖char:char_ghost〗他来了。\n', story_events: {} }],
  })
  const unknown = findings.filter((finding) => finding.code === 'prose_anchor_unknown_id')
  assert.equal(unknown.length, 1)
  assert.equal(unknown[0].severity, 'error')
  assert.deepEqual(unknown[0].entityIds, ['char_ghost'])
})

test('the continuity lint reconciles event prose, not only chapters', () => {
  // Prose is stored one file per outline event, so a work written that way has
  // zero chapters and all of its markers in `events`. Walking only `chapters` left
  // every one of them unchecked while still reporting a clean result.
  const findings = lintProseAnchors({
    entities: { char_demo_lead: { name: '沈砚' } },
    relations: [],
    bible_summary: { foreshadowing: [] },
    chapters: [],
    events: [{
      path: '01_novel/events/unit_v01_u01/003.md',
      unit_id: 'unit_v01_u01',
      ordinal: 3,
      body: '\n他签了字。〖state:state_ghost〗\n',
      story_events: { state_changes: [] },
    }],
  })
  const unrecorded = findings.filter((finding) => finding.code === 'prose_anchor_unrecorded')
  assert.equal(unrecorded.length, 1, 'the marker in the event is reconciled')
  // `medium` is this lint's word for a disagreement; the reconciler's own `warning`
  // is translated into the vocabulary the panel's badges already use.
  assert.equal(unrecorded[0].severity, 'medium')
  assert.deepEqual(unrecorded[0].entityIds, ['state_ghost'])
})

test('an event finding names the file, because an event has no chapter ordinal', () => {
  // An event's ordinal counts inside its unit, so "第 3 章" would point the writer at
  // a chapter that has nothing to do with it — and the panel's chapter buttons look
  // the ordinal up in `chapters`, where an event is not present.
  const findings = lintProseAnchors({
    entities: {},
    relations: [],
    bible_summary: { foreshadowing: [{ id: 'fs_a', text: '旧印' }] },
    chapters: [],
    events: [{
      path: '01_novel/events/unit_v01_u01/004.md',
      unit_id: 'unit_v01_u01',
      ordinal: 4,
      body: '\n他走了。\n',
      story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'advance' }] },
    }],
  })
  const unlocated = findings.filter((finding) => finding.code === 'prose_anchor_unlocated')
  assert.equal(unlocated.length, 1)
  assert.match(unlocated[0].message, /^01_novel\/events\/unit_v01_u01\/004\.md · /)
  assert.ok(!/第 \d+ 章/.test(unlocated[0].message), 'an event is never reported as a chapter')
  assert.deepEqual(unlocated[0].chapters, [], 'no chapter button is offered for an event')
  assert.deepEqual(unlocated[0].evidence, [{
    chapter: null,
    field: 'story_events.foreshadowing',
    value: '',
  }])
})

test('a chapter finding keeps its ordinal and its chapter wording', () => {
  const findings = lintProseAnchors({
    entities: {},
    relations: [],
    bible_summary: { foreshadowing: [{ id: 'fs_a', text: '旧印' }] },
    chapters: [{
      ordinal: 7,
      body: '\n他走了。\n',
      story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'advance' }] },
    }],
    events: [],
  })
  assert.equal(findings.length, 1)
  assert.match(findings[0].message, /第 7 章/)
  assert.deepEqual(findings[0].chapters, [7])
})

test('the continuity panel draws an event finding as a path, with no chapter button', async () => {
  // The projection and the panel have to agree about what an event finding is. The
  // panel turns `chapters` into 第 N 章 buttons that resolve against the chapter
  // list; an event has none, so it must render its path as text instead of a button
  // that would open an unrelated chapter.
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const { createMiniReact } = await import('./workbench-v2-harness.mjs')
  const mini = createMiniReact()
  const React = mini.react
  const h = React.createElement
  const dir = resolve(import.meta.dirname, '../client')
  const files = ['constants.js', 'runtime.js', 'styles.js', 'ui.js', 'story/radar.js', 'story/tracks.js', 'story/ripple.js', 'story/bible.js', 'story/panel.js']
  const src = files.map((file) => readFileSync(resolve(dir, file), 'utf8')).join('\n')
  const scope = new Function('React', 'h', 'Icon', src + '\nreturn { StoryLintPanel }')(React, h, () => null)

  const findings = lintProseAnchors({
    entities: {},
    relations: [],
    bible_summary: { foreshadowing: [{ id: 'fs_a', text: '旧印' }] },
    chapters: [],
    events: [{
      path: '01_novel/events/unit_v01_u01/004.md',
      ordinal: 4,
      body: '\n他走了。\n',
      story_events: { foreshadowing: [{ thread_id: 'fs_a', action: 'advance' }] },
    }],
  })
  const opened = []
  const tree = await mini.render(h(scope.StoryLintPanel, {
    report: { findings, unavailable: [] },
    projectPath: 'works/x',
    onOpenChapter: (ordinal) => opened.push(ordinal),
  }))
  const text = mini.text(tree)
  assert.match(text, /01_novel\/events\/unit_v01_u01\/004\.md/, 'the file is named')
  assert.ok(!/第 4 章/.test(text), 'an event is never drawn as a chapter')
  const buttons = mini.collect(tree, (node) => node && node.type === 'button')
  assert.equal(buttons.length, 0, 'no chapter button is offered for an event finding')
})
