// The two relation-shaped canvases (plan D5/D6/D10) and the change marker.
//
// The relation graph's own arithmetic is covered by relations-graph.test.mjs. This
// file covers what plan D5/D6 moved: the track band leaving the main canvas for the
// foreshadowing canvas, the per-chapter change marker staying behind, and the two
// rail entries that reach them.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const CLIENT_DIR = resolve(REPO_ROOT, 'client')
const read = (rel) => readFileSync(resolve(CLIENT_DIR, rel), 'utf8')
test('plan D6: the foreshadowing canvas draws the band and its chapter axis', () => {
  const view = read('views/foreshadowing-canvas.js')
  assert.match(view, /function ForeshadowingCanvasView/)
  assert.match(view, /h\(CanvasTrackLayer, \{/, 'it draws the band the main canvas gave up')
  assert.match(view, /data-dn-foreshadow-tick/, 'it draws the chapter axis the markers align to')
  assert.match(view, /data-dn-foreshadow-canvas/, 'it has its own root for the stage to mount')
  assert.match(view, /buildTrackBands/, 'it uses the same arithmetic as before, not a copy')
})
test('plan D10: the two canvases each get a rail entry', () => {
  const constants = read('constants.js')
  for (const id of ['relations', 'foreshadowing']) {
    assert.match(constants, new RegExp("\\{ id: '" + id + "', label: '"), 'the rail offers ' + id)
  }
  // Both are per-work: a picture of a book cannot exist without the book.
  assert.match(constants, /\{ id: 'relations', label: '关系画布', icon: 'relations', perWork: true \}/)
  assert.match(constants, /\{ id: 'foreshadowing', label: '伏笔画布', icon: 'foreshadowing', perWork: true \}/)
})
test('plan D4/D8: the change view can pick a relation, not only an object', () => {
  const view = read('views/relations-canvas.js')
  assert.match(view, /data-dn-evolution-pair/, 'a relation is selectable on its own')
  assert.match(view, /data-dn-evolution-entity/, 'an object stays selectable too')
  assert.match(view, /pairsWithChanges/, 'the pairs come from the chapters, not a second ledger')
  // The history must read the index. It reads the index's `relation_states` rather
  // than its chapters: the chapter list only holds prose that was cut into chapters,
  // so a work that writes per event had its whole history read as empty here while
  // the ledger had it all along.
  assert.match(view, /fetchStoryIndex\(sessionId, projectPath\)/, 'the change history reads the story index')
  assert.match(view, /collectRelationChanges\(indexRelationStates \|\| \{\}\)/, 'and collects from its relation history')
  assert.doesNotMatch(view, /collectRelationChanges\(indexChapters/, 'the chapter list is not the source')
})

test('plan P1: the standalone relations stage opens on the fitted view', () => {
  // The stage is the whole pane, so its first frame must show the whole graph.
  // The drawer keeps the 150% crop, which is why this is a prop rather than a
  // change to the graph's default.
  const view = read('views/relations-canvas.js')
  assert.match(view, /initialFitToBounds: true/, 'the stage hands the graph its fitted opening state')
})
