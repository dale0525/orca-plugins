// ── Inception catalogue · scales ─────────────────────────────────
// Five word-count tiers. Every field is a plain number or a bounded union of
// plain values: nothing here parses a display string, so the wizard and the
// tests can compute volume skeletons and coverage notes without guessing.
//
// `openEnded` is true only for saga, `productCheckExempt` only for short, and
// `perVolumeWords` is null only for short (single flat volume).

const SCALE_SUGGESTIONS = [
  {
    id: 'short',
    label: '短篇精炼',
    minWords: 0,
    maxWords: 10,
    openEnded: false,
    volumesRange: [1, 1],
    volumes: 1,
    perVolumeWords: null,
    volumeMode: 'flat',
    productCheckExempt: true,
    coverageNote: '单卷 Flat，不做卷数×每卷字数的覆盖检查。',
    words: '< 10 万字',
    desc: '单卷平铺，一次讲完一个完整故事',
    note: '短篇不做分卷，追读压力集中在单条主线。',
  },
  {
    id: 'medium',
    label: '中篇紧凑',
    minWords: 30,
    maxWords: 50,
    openEnded: false,
    volumesRange: [2, 3],
    volumes: 3,
    perVolumeWords: [15, 17],
    volumeMode: 'custom',
    productCheckExempt: false,
    coverageNote: '2 卷 × 15 万 = 30 万；3 卷 × 17 万 = 51 万，覆盖 30–50 万。',
    words: '30–50 万字',
    desc: '两到三卷收束，节奏紧凑不注水',
    note: '',
  },
  {
    id: 'standard',
    label: '标准长篇',
    minWords: 80,
    maxWords: 120,
    openEnded: false,
    volumesRange: [4, 5],
    volumes: 4,
    perVolumeWords: [20, 25],
    volumeMode: 'custom',
    productCheckExempt: false,
    coverageNote: '4 卷 × 20 万 = 80 万；5 卷 × 25 万 = 125 万，覆盖 80–120 万。',
    words: '80–120 万字',
    desc: '经典升级与换图节奏',
    note: '',
  },
  {
    id: 'epic',
    label: '宏篇连载',
    minWords: 200,
    maxWords: 300,
    openEnded: false,
    volumesRange: [8, 8],
    volumes: 8,
    perVolumeWords: [25, 38],
    volumeMode: 'custom',
    productCheckExempt: false,
    coverageNote: '8 卷 × 25 万 = 200 万；8 卷 × 38 万 = 304 万，覆盖 200–300 万。',
    words: '200–300 万字',
    desc: '长线经营，多地图多势力接力',
    note: '',
  },
  {
    id: 'saga',
    label: '巨构鸿篇',
    minWords: 300,
    maxWords: 500,
    openEnded: true,
    volumesRange: [10, 12],
    volumes: 10,
    perVolumeWords: [30, 42],
    volumeMode: 'custom',
    productCheckExempt: false,
    coverageNote: '10 卷 × 30 万 = 300 万；12 卷 × 42 万 = 504 万，覆盖 300–500 万并可延伸。',
    words: '300–500 万字（可延伸）',
    desc: '多卷长线巨构，力量与地图都需预留天花板',
    note: '巨构连载的主要失败模式是中期力量膨胀与地图空转。建议在立项时先写清：力量体系的天花板在哪、主线在 200 万字后靠什么继续供能、哪些支线必须在中段汇合。',
  },
]

const SCALES_BY_ID = {}
for (const scale of SCALE_SUGGESTIONS) SCALES_BY_ID[scale.id] = scale

/** Look up one tier by id; returns undefined for an unknown id. */
function scaleById(id) {
  return SCALES_BY_ID[id] || undefined
}

/** The tier label plus its word range, for a chip subtitle or a brief. */
function scaleNoteFor(id) {
  const scale = SCALES_BY_ID[id]
  if (!scale) return ''
  return scale.label + ' · ' + scale.words
}

/** Volumes allowed for a tier; templates must land inside this range. */
function volumesRangeFor(id) {
  const scale = SCALES_BY_ID[id]
  return scale ? scale.volumesRange.slice() : null
}
