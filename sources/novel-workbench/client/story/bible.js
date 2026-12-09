// Novel Workbench story continuity — presentation vocabulary for the story bible.
//
// The structured bible summary is assembled by the Host (`buildBibleSummary` in
// `story-index-v2.mjs`) from the typed YAML assets under `canon/`, and injected
// with the catalogue record. The Client renders it and never
// inspects a document to decide what that document is.
//
// What lives here is the label vocabulary the overview panel renders.

/**
 * Lifecycle-state labels for one foreshadowing row.
 *
 * The six states are the projection of an event `action` onto a lifecycle
 * state. An `unplanted` thread is a legal state, not a defect: it is a Canon
 * definition that either has no event yet and carries
 * `declared_not_planted: true`, or is still waiting for its first plant.
 */
const BIBLE_STATUS_LABELS = {
  unplanted: '未植入',
  planted: '已植入',
  advancing: '推进中',
  escalating: '升级中',
  triggered: '已触发',
  resolved: '已回收',
}
