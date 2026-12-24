/**
 * V2 save route tests.
 *
 * The route is the transport the Focus Drawer will use, so its two-phase shape
 * and its refusal semantics are the feature's real contract.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { FileVersionStore } from '../../../plugins/novel-workbench/runtime/core/src/workspace-version.mjs'
import { scaffoldWork } from '../../../plugins/novel-workbench/runtime/core/src/story-scaffold.mjs'
import { buildChapterFrontmatter } from '../../../plugins/novel-workbench/runtime/core/src/story-chapters.mjs'
import { composeChapterFile } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'
import { SCHEMA_IDS } from '../../../plugins/novel-workbench/runtime/core/src/story-schema.mjs'
import { handleStorySave, STORY_SAVE_PATH } from '../../../plugins/novel-workbench/runtime/core/src/story-save-route.mjs'

async function withWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-save-route-'))
  try {
    scaffoldWork({ workspaceRoot: root, slug: 'w' })
    const composed = composeChapterFile({
      frontmatterData: buildChapterFrontmatter({ id: 'chapter_001', ordinal: 1, volumeId: null, title: '序章' }),
      body: '\n# 序章\n\n',
      hasExistingFile: false,
    })
    assert.equal(composed.ok, true, JSON.stringify(composed.errors))
    writeFileSync(join(root, 'works/w/01_novel/chapters/chapter_001_序章.md'), composed.content, 'utf8')
    const resolveProjectPath = (value) => {
      if (value !== 'works/w') {
        const error = new Error('project_path must look like works/<作品目录>')
        error.code = 'invalid_project_path'
        throw error
      }
      return { normalized: 'works/w', absolute: join(root, 'works/w') }
    }
    return await run({ root, resolveProjectPath, store: new FileVersionStore(root) })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const CHAPTER_META = {
  schema: SCHEMA_IDS.chapter,
  id: 'chapter_001',
  ordinal: 1,
  volume_id: null,
  title: '序章',
  summary: '',
  summary_status: 'empty',
  follow_goal: '',
  story_events: {},
}

function chapterFile(root) {
  return {
    path: 'works/w/01_novel/chapters/chapter_001_序章.md',
    kind: 'chapter',
    frontmatterData: { ...CHAPTER_META, summary_status: 'generated', summary: '示例甲在交接日拒绝继续背锅，决定抽身离开并保留证据。' },
    body: '## 场景\n\n保留这段正文的每个字节。\n',
  }
}

test('the route path is the registered constant', () => {
  assert.equal(STORY_SAVE_PATH, '/api/novel/story-save')
})

test('a save without a token previews and writes nothing', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const before = readFileSync(join(root, 'works/w/01_novel/chapters/chapter_001_序章.md'), 'utf8')
    const result = await handleStorySave({
      input: { project_path: 'works/w', files: [chapterFile(root)] },
      workspaceRoot: root,
      resolveProjectPath,
      store,
    })

    assert.equal(result.status, 200)
    assert.equal(result.body.confirmation_required, true)
    assert.equal(result.body.confirm_token, 'WRITE 1 FILES')
    assert.equal(result.body.summary.changed, 1)
    assert.equal(
      readFileSync(join(root, 'works/w/01_novel/chapters/chapter_001_序章.md'), 'utf8'),
      before,
      'a preview must not touch the file',
    )
  })
})

test('a save with the token applies, preserving the body byte for byte', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const file = chapterFile(root)
    const preview = await handleStorySave({
      input: { project_path: 'works/w', files: [file] },
      workspaceRoot: root, resolveProjectPath, store,
    })
    const applied = await handleStorySave({
      input: { project_path: 'works/w', files: [file], confirm_token: preview.body.confirm_token },
      workspaceRoot: root, resolveProjectPath, store,
    })

    assert.equal(applied.status, 200)
    assert.equal(applied.body.status, 'written')
    const onDisk = readFileSync(join(root, 'works/w/01_novel/chapters/chapter_001_序章.md'), 'utf8')
    assert.ok(onDisk.endsWith(file.body), 'the authored prose must survive verbatim')
    assert.match(onDisk, /summary_status: generated/)
  })
})

test('a file path outside the project is refused before anything is read or written', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const result = await handleStorySave({
      input: {
        project_path: 'works/w',
        files: [{ path: 'works/other/canon/book.yaml', kind: 'yaml', data: { schema: SCHEMA_IDS.book, title: 'x' } }],
      },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(result.status, 422)
    assert.equal(result.body.code, 'invalid_path')
  })
})

test('an empty or oversized file list is refused', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const empty = await handleStorySave({
      input: { project_path: 'works/w', files: [] },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(empty.status, 422)
    assert.equal(empty.body.code, 'missing_files')

    const many = await handleStorySave({
      input: { project_path: 'works/w', files: Array.from({ length: 65 }, () => chapterFile(root)) },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(many.status, 413)
    assert.equal(many.body.code, 'too_many_files')
  })
})

test('one invalid file blocks the whole request, so a save is never half-applied', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const before = readFileSync(join(root, 'works/w/01_novel/chapters/chapter_001_序章.md'), 'utf8')
    const result = await handleStorySave({
      input: {
        project_path: 'works/w',
        files: [
          chapterFile(root),
          {
            // An out-of-vocabulary relation type: rejected by the Spec.
            path: 'works/w/canon/relations.yaml',
            kind: 'yaml',
            data: { schema: SCHEMA_IDS.relations, relations: [{ id: 'rel_a', from: 'char_a', to: 'char_b', type: 'siblings' }] },
          },
        ],
      },
      workspaceRoot: root, resolveProjectPath, store,
    })

    assert.equal(result.status, 422)
    assert.equal(result.body.confirmation_required, false)
    assert.equal(result.body.rejected.length, 1)
    // The valid file is named as accepted but nothing was written.
    assert.deepEqual(result.body.accepted, [chapterFile(root).path])
    assert.equal(
      readFileSync(join(root, 'works/w/01_novel/chapters/chapter_001_序章.md'), 'utf8'),
      before,
      'a rejected batch must leave every file untouched',
    )
  })
})

test('a stale baseVersion surfaces as a conflict rather than overwriting', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const file = { ...chapterFile(root), baseVersion: 'stale-version' }
    const result = await handleStorySave({
      input: { project_path: 'works/w', files: [file] },
      workspaceRoot: root, resolveProjectPath, store,
    })
    // The preview reports the conflict instead of promising a write it cannot make.
    assert.equal(result.status, 200)
    assert.equal(result.body.blocking.length, 1)
    assert.equal(result.body.blocking[0].code, 'version_mismatch')
  })
})

test('creating a new canon file works, and the confirmation token counts every file', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const files = [
      {
        path: 'works/w/canon/entities/char_lu.yaml',
        kind: 'yaml',
        data: { schema: SCHEMA_IDS.character, id: 'char_lu', type: 'character', name: '示例甲', aliases: ['示例经理'], role: 'protagonist' },
      },
      chapterFile(root),
    ]
    const preview = await handleStorySave({
      input: { project_path: 'works/w', files },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(preview.body.confirm_token, 'WRITE 2 FILES')
    assert.equal(preview.body.summary.create, 1)
    assert.equal(preview.body.summary.update, 1)

    const applied = await handleStorySave({
      input: { project_path: 'works/w', files, confirm_token: preview.body.confirm_token },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(applied.body.status, 'written')
    const entity = readFileSync(join(root, 'works/w/canon/entities/char_lu.yaml'), 'utf8')
    assert.match(entity, /id: char_lu/)
    assert.match(entity, /示例经理/)
  })
})

test('an event save is validated against the Event Spec through the route', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const file = {
      path: 'works/w/01_novel/events/unit_v01_u01/001.md',
      kind: 'event',
      frontmatterData: {
        schema: SCHEMA_IDS.event, unit_id: 'unit_v01_u01', ordinal: 1, outline_text: '开场。', word_count: 0,
      },
      body: '雨落在窗台上。\n',
    }
    const preview = await handleStorySave({
      input: { project_path: 'works/w', files: [file] },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(preview.status, 200)
    // `kind: 'event'` must survive the route's normalisation: collapsing it to
    // `chapter` would validate against the wrong Spec and reject `unit_id`.
    assert.equal(preview.body.summary.create, 1)
    assert.deepEqual(preview.body.blocking, [])

    const applied = await handleStorySave({
      input: { project_path: 'works/w', files: [file], confirm_token: preview.body.confirm_token },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(applied.body.status, 'written')
    const onDisk = readFileSync(join(root, file.path), 'utf8')
    assert.match(onDisk, /unit_id: unit_v01_u01/)
    assert.ok(onDisk.endsWith(file.body), 'the authored prose must survive verbatim')

    // A path that disagrees with the record's own unit is refused before any write.
    const mismatched = await handleStorySave({
      input: {
        project_path: 'works/w',
        files: [{ ...file, path: 'works/w/01_novel/events/unit_v02_u01/001.md' }],
      },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(mismatched.status, 422)
    assert.equal(mismatched.body.code, 'invalid_path')
  })
})

test('an invalid project path is surfaced, not swallowed', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    await assert.rejects(
      handleStorySave({
        input: { project_path: 'not-a-work', files: [chapterFile(root)] },
        workspaceRoot: root, resolveProjectPath, store,
      }),
      /project_path/,
    )
  })
})

test('unparseable existing YAML blocks the save and preserves the file', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const target = join(root, 'works/w/canon/world.yaml')
    const broken = 'schema: novel.world.v2\n  bogus: [\n'
    writeFileSync(target, broken, 'utf8')

    const result = await handleStorySave({
      input: {
        project_path: 'works/w',
        files: [{ path: 'works/w/canon/world.yaml', kind: 'yaml', data: { schema: SCHEMA_IDS.world, rules: [] } }],
      },
      workspaceRoot: root, resolveProjectPath, store,
    })

    assert.equal(result.status, 422)
    assert.equal(result.body.code, 'yaml_parse_error')
    assert.equal(readFileSync(target, 'utf8'), broken, 'the damaged file is left exactly as it was')
  })
})

test('warnings travel with a successful save instead of blocking it', async () => {
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    // An ordinal gap and an empty generated summary are warnings/info, not errors.
    const result = await handleStorySave({
      input: {
        project_path: 'works/w',
        files: [{
          ...chapterFile(root),
          frontmatterData: { ...CHAPTER_META, summary: '', summary_status: 'empty', ordinal: 1 },
        }],
      },
      workspaceRoot: root, resolveProjectPath, store,
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.confirmation_required, true)
    assert.ok(Array.isArray(result.body.warnings))
  })
})

test('a marker addressing nothing blocks the save and names the id', async () => {
  // The marker is a broken address: saving it would record a locator that leads
  // nowhere, and the author would only find out when the continuity lint ran. It is
  // refused before any write, like a schema error, and the message names the id.
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const result = await handleStorySave({
      input: {
        project_path: 'works/w',
        files: [{ ...chapterFile(root), body: '\n他把棋子按回去。〖fs:fs_ghost·plant〗\n' }],
      },
      workspaceRoot: root,
      resolveProjectPath,
      store,
      resolveKnownIds: async () => new Set(['fs_real']),
    })
    assert.equal(result.status, 422)
    assert.equal(result.body.code, 'prose_anchor_unknown_id')
    assert.match(result.body.error, /fs_ghost/)
    assert.equal(result.body.confirmation_required, false)
    assert.deepEqual(result.body.accepted, [])
  })
})

test('a marker whose record is missing saves, and the warning travels with it', async () => {
  // The pointer outlived the fact. A finished chapter edited by its author must still
  // save; the disagreement is reported so it can be fixed, not enforced.
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const result = await handleStorySave({
      input: {
        project_path: 'works/w',
        files: [{
          ...chapterFile(root),
          body: '\n他把棋子按回去。〖fs:fs_real·plant〗\n',
          frontmatterData: { ...CHAPTER_META, story_events: { foreshadowing: [] } },
        }],
      },
      workspaceRoot: root,
      resolveProjectPath,
      store,
      resolveKnownIds: async () => new Set(['fs_real']),
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.confirmation_required, true)
    const unrecorded = result.body.warnings.filter((warning) => warning.code === 'prose_anchor_unrecorded')
    assert.equal(unrecorded.length, 1, 'the missing record is reported')
    assert.equal(unrecorded[0].severity, 'warning', 'as a warning, not a refusal')
    assert.equal(unrecorded[0].path, chapterFile(root).path, 'and names the file it came from')
  })
})

test('a chapter with no markers is checked for nothing and saves as before', async () => {
  // Every chapter written before the marker existed is in this state. The anchor
  // reconciliation must not turn them into warnings or refusals.
  await withWorkspace(async ({ root, resolveProjectPath, store }) => {
    const result = await handleStorySave({
      input: { project_path: 'works/w', files: [chapterFile(root)] },
      workspaceRoot: root,
      resolveProjectPath,
      store,
      resolveKnownIds: async () => new Set(['fs_real']),
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.confirmation_required, true)
    assert.deepEqual(result.body.warnings.filter((warning) => String(warning.code || '').startsWith('prose_anchor')), [])
  })
})
