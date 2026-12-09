// Novel Workbench workbench V3 — project → canvas model.
//
// This is the seam between the Host's catalogue and the canvas. It turns one
// project record into the asset lists layoutPipeline understands, and it is
// deliberately strict about one thing: it never invents an asset. A work with no
// screenplay gets no screenplay node, and an empty shot ledger yields no shot
// cards, because a canvas that shows phantom work is worse than one that shows
// an honest gap.

/**
 * Strip the decorative numbering the Host puts in chapter titles.
 * Files are named `001_高楼新令.md`; the canvas shows the human title and states
 * the ordinal separately, so the prefix is removed rather than repeated.
 * @param {object} chapter - catalogue chapter record.
 * @returns {string} display title.
 */
function chapterDisplayTitle(chapter) {
  const raw = String((chapter && chapter.title) || '').replace(/\.md$/i, '')
  return raw.replace(/^\d+[_\-\s]+/, '') || raw || '未命名章节'
}


/**
 * Build the chapter asset list for the canvas.
 * @param {object} project - catalogue project record.
 * @returns {Array} chapter assets with semantic ids and card link fields.
 */
function chapterAssetsFor(project) {
  const chapters = project && Array.isArray(project.chapters) ? project.chapters : []
  return chapters.map((chapter) => {
    const rawId = chapter.id ? String(chapter.id).replace(/\.md$/i, '') : ''
    const semanticId = rawId.startsWith('chapter_')
      ? rawId
      : (chapter.ordinal !== undefined ? ('chapter_' + String(chapter.ordinal).padStart(3, '0')) : (rawId || 'chapter_000'))
    return {
      id: semanticId,
      path: chapter.path || null,
      ordinal: Number(chapter.ordinal) || 0,
      volume_id: chapter.volume_id || null,
      title: chapterDisplayTitle(chapter),
      summary: typeof chapter.summary === 'string' ? chapter.summary : '',
      summary_status: chapter.summary_status || 'empty',
      word_count: Number(chapter.word_count || chapter.words || 0),
      follow_goal: chapter.follow_goal || '',
    }
  })
}
