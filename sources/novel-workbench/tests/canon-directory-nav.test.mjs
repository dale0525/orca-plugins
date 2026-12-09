/**
 * Tests for directory-level navigation in CanonDirectoryView (U4, Frame 13).
 * Asserts category tabs, tab switching, and state retention.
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
    // `views/canon-entity.js` gates the topology branch on
    // `typeof CanonTopologyView !== 'undefined'`. Without this fragment the guard
    // always took its fallback branch, so this file never exercised the path the
    // real bundle takes.
    'story/canon-topology.js',
    'views/craft-presets.js', 'views/canon-entity.js',
  ]
  const src = files.map((file) => readFileSync(resolve(CLIENT_DIR, file), 'utf8')).join('\n')
  const factory = new Function(
    'React',
    'h',
    src + '\nreturn { CanonDirectoryView, CanonEntityView, CANON_FORMS, canonEntityOptions }\n'
  )
  return { ...factory(React, h), mini }
}

const TEST_PROJECT = {
  path: 'works/test_project',
  bible_summary: {
    counts: {
      characters: 2,
      factions: 1,
      locations: 1,
      items: 1,
      techniques: 1,
      worldRules: 3,
      foreshadowing: 2,
    },
    entities: [
      { id: 'char_demo_lead', name: '沈砚', type: 'character', role: 'protagonist' },
      { id: 'char_lin', name: '林小满', type: 'character', role: 'supporting' },
      { id: 'faction_tian', name: '天机阁', type: 'faction' },
      { id: 'loc_capital', name: '大周王都', type: 'location' },
      { id: 'item_sword', name: '青云断剑', type: 'item', tier: 'spiritual' },
      { id: 'art_breathing', name: '太虚引气决', type: 'technique', tier: 'yellow' },
    ],
    foreshadowing: [
      { id: 'fs_secret', text: '断剑身世', state: 'unplanted', priority: 'high' },
      { id: 'fs_relic', text: '上古遗迹', state: 'resolved', priority: 'medium' },
    ],
    worldRules: [
      { id: 'rule_1', name: '灵气守恒' },
      { id: 'rule_2', name: '天劫法则' },
      { id: 'rule_3', name: '因果誓约' },
    ],
  },
}

test('② CanonDirectoryView renders the frame 03 category tab row', async () => {
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadCanonScope(mini)

  const tree = await mini.render(
    mini.react.createElement(CanonDirectoryView, {
      project: TEST_PROJECT,
      category: 'characters',
    })
  )

  const tabLists = mini.collect(tree, (n) => Boolean(n.props && n.props.role === 'tablist'))
  assert.equal(tabLists.length, 1, 'must render one category tab list')

  const tabs = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-category-tab']))
  assert.equal(tabs.length, 5, 'must render 5 category tabs for the 5 canon categories')

  // Check categories represented
  const tabData = tabs.map((t) => t.props['data-dn-category-tab'])
  assert.deepEqual(tabData, ['characters', 'factions_locations', 'items_arts', 'world_rules', 'foreshadowing'])

  // Active tab must be characters
  const activeTab = tabs.find((t) => t.props['aria-selected'] === true)
  assert.ok(activeTab, 'must have one active tab')
  assert.equal(activeTab.props['data-dn-category-tab'], 'characters')
})

test('③ switching tabs updates rows, breadcrumbs and quick slots within the same view instance', async () => {
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadCanonScope(mini)

  const element = mini.react.createElement(CanonDirectoryView, {
    project: TEST_PROJECT,
    category: 'characters',
  })
  let currentTree = await mini.render(element)

  // Initially characters rows
  let rowsText = JSON.stringify(currentTree)
  assert.ok(rowsText.includes('沈砚'), 'initial view must show character rows')
  assert.ok(rowsText.includes('+ 核心对手'), 'initial view must show character quick slots')

  // Find the factions_locations tab and trigger click
  const tabs = mini.collect(currentTree, (n) => Boolean(n.props && n.props['data-dn-category-tab']))
  const factionTab = tabs.find((t) => t.props['data-dn-category-tab'] === 'factions_locations')
  assert.ok(factionTab, 'must find factions_locations tab')

  // Click the tab
  factionTab.props.onClick({ preventDefault: () => {} })
  currentTree = await mini.render(element)

  rowsText = JSON.stringify(currentTree)
  assert.ok(rowsText.includes('天机阁'), 'view must now show faction rows')
  assert.ok(rowsText.includes('大周王都'), 'view must now show location rows')
  assert.ok(rowsText.includes('+ 核心势力') || rowsText.includes('+ 起始地点'), 'view must show faction/location quick slots')
  assert.ok(rowsText.includes('势力与空间'), 'the listing breadcrumb must update to 势力与空间')

  // Switch to foreshadowing tab
  const updatedTabs = mini.collect(currentTree, (n) => Boolean(n.props && n.props['data-dn-category-tab']))
  const fsTab = updatedTabs.find((t) => t.props['data-dn-category-tab'] === 'foreshadowing')
  assert.ok(fsTab, 'must find foreshadowing tab')

  fsTab.props.onClick({ preventDefault: () => {} })
  currentTree = await mini.render(element)

  rowsText = JSON.stringify(currentTree)
  assert.ok(rowsText.includes('断剑身世'), 'view must now show foreshadowing rows')
  assert.ok(rowsText.includes('+ 新伏笔'), 'view must show foreshadowing quick slot')
  assert.ok(rowsText.includes('伏笔资产'), 'the listing breadcrumb must update to 伏笔资产')
})

test('④ the topology branch renders the real topology view, not the list fallback', async () => {
  // `views/canon-entity.js:1319` gates this branch on
  // `typeof CanonTopologyView !== 'undefined'`. This file's scope used to omit
  // `story/canon-topology.js`, so the guard always fell through to the list and the
  // production branch was never rendered here at all.
  const mini = createMiniReact()
  const { CanonDirectoryView } = loadCanonScope(mini)

  const tree = await mini.render(
    mini.react.createElement(CanonDirectoryView, {
      project: TEST_PROJECT,
      category: 'factions_locations',
    })
  )

  // `factionsLocationsViewMode` already defaults to 'topology' (canon-entity.js:919),
  // so no interaction is needed — and none would help, since re-rendering a fresh
  // element would reset the state anyway.
  const real = mini.collect(tree, (n) => Boolean(n.props && n.props['data-dn-topology-view']))
  assert.ok(real.length >= 1,
    'the real CanonTopologyView must render — the fragment is loaded, so the typeof guard is true')

  // And the list fallback must NOT be what rendered, or the guard silently regressed.
  // The fallback's own marker is its 「筛选条目」 filter field; the `characters`
  // category always takes the fallback, which proves this marker is really rendered
  // rather than a string that simply never appears.
  const listTree = await mini.render(
    mini.react.createElement(CanonDirectoryView, { project: TEST_PROJECT, category: 'characters' })
  )
  // `TextField` surfaces its label as `aria-label` on the input (ui.js:83-93).
  const filterField = (node) => mini.collect(node, (n) => Boolean(n.props && n.props['aria-label'] === '筛选条目'))
  assert.equal(filterField(listTree).length, 1, 'the fallback marker is observable in a list category')
  assert.equal(filterField(tree).length, 0, 'the list fallback must not render in topology mode')
})
