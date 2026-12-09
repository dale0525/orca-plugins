/**
 * Settings-file read transport.
 *
 * makes YAML parsing Host-exclusive and forbids the Client any
 * parser. A settings editor still needs structured values, so the file route
 * serves both the raw text and the Host-parsed value. This file pins that
 * contract, because the failure mode is silent: a Client that parsed YAML itself
 * would mis-handle nested lists or a quoted colon and then write a corrupted
 * canon file back.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { FILE_PATH, VOICE_BINDINGS_PATH, mountCoreRoutes } from './support/core-routes.mjs'

function responseCapture() {
  const chunks = []
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; this.headers = headers },
    write(chunk) { chunks.push(Buffer.from(chunk)) },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
      this.ended = true
    },
  }
}

function requestJson(method, url, value) {
  const payload = Buffer.from(JSON.stringify(value ?? {}))
  return {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield payload },
  }
}

/** Write a file into a fresh workspace and run a body against it. */
async function withWorkspace(run) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-settings-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  const previousHome = process.env.NOVEL_WORKBENCH_HOME
  process.env.NOVEL_WORKBENCH_ROOT = root
  process.env.NOVEL_WORKBENCH_HOME = join(root, 'novel-workbench-home')
  try {
    const routes = mountCoreRoutes()
    const read = async (path) => {
      const res = responseCapture()
      await routes.get(FILE_PATH)({ method: 'GET', url: `${FILE_PATH}?path=${encodeURIComponent(path)}`, headers: {} }, res)
      return { status: res.statusCode, json: res.body.length > 0 ? JSON.parse(res.body) : null }
    }
    const put = async (path, value) => {
      const res = responseCapture()
      await routes.get(FILE_PATH)(requestJson('PUT', `${FILE_PATH}?path=${encodeURIComponent(path)}`, value), res)
      return { status: res.statusCode, json: res.body.length > 0 ? JSON.parse(res.body) : null }
    }
    const write = (relative, content) => {
      const full = join(root, relative)
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, content, 'utf8')
    }
    return await run({ root, read, put, write, routes })
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    if (previousHome === undefined) delete process.env.NOVEL_WORKBENCH_HOME
    else process.env.NOVEL_WORKBENCH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  }
}

const WORLD_YAML = `# World Spec V2
schema: novel.world.v2
rules:
  - id: rule_dual_gate
    statement: 双界门仅示例甲血脉可感应开启
    category: physics_and_magic
    boundary: "双向物流需消耗灵力能量，无法无限制倾倒重工业物资"
  - id: rule_merit
    statement: 跨界物流按功德计价
    category: economy_and_rules
`

test('a YAML settings file is served as both raw text and Host-parsed data', async () => {
  await withWorkspace(async ({ read, write }) => {
    write('works/w/canon/world.yaml', WORLD_YAML)
    const result = await read('works/w/canon/world.yaml')
    assert.equal(result.status, 200)

    // The raw text is preserved so an editor can stay byte-exact and point at a line.
    assert.equal(result.json.content, WORLD_YAML)
    assert.equal(typeof result.json.version, 'string')

    // ...and the parsed value is a plain JSON structure the Client can render.
    const data = result.json.data
    assert.equal(data.schema, 'novel.world.v2')
    assert.equal(data.rules.length, 2)
    assert.equal(data.rules[0].id, 'rule_dual_gate')
    assert.equal(data.rules[1].category, 'economy_and_rules')
    // The quoted scalar keeps its colon without being re-split, which is precisely
    // what a hand-rolled client parser gets wrong.
    assert.equal(data.rules[0].boundary, '双向物流需消耗灵力能量，无法无限制倾倒重工业物资')
  })
})

test('a nested and commented document parses correctly on the Host', async () => {
  await withWorkspace(async ({ read, write }) => {
    const document = `# 顶层注释
schema: novel.chapter.v2
id: chapter_001
story_events:
  entities_active:
    - char_lu
    - char_jiang
  character_state_changes:
    char_lu: 从继续善后转为决定抽身离职
  domain_state:
    risk: 高
    staff:
      - 甲
      - 乙
  foreshadowing:
    - thread_id: fs_crash
      action: plant
      description: 埋下隐患 # 行内注释
`
    write('works/w/canon/note.yaml', document)
    const result = await read('works/w/canon/note.yaml')
    assert.equal(result.status, 200)
    const events = result.json.data.story_events
    assert.deepEqual(events.entities_active, ['char_lu', 'char_jiang'])
    assert.equal(events.character_state_changes.char_lu, '从继续善后转为决定抽身离职')
    assert.deepEqual(events.domain_state, { risk: '高', staff: ['甲', '乙'] })
    assert.equal(events.foreshadowing[0].description, '埋下隐患')
  })
})

test('a broken YAML document reports its error line instead of partial data', async () => {
  await withWorkspace(async ({ read, write }) => {
    const broken = 'schema: novel.world.v2\nrules:\n  - id: rule_a\n    statement: [\n'
    write('works/w/canon/world.yaml', broken)
    const result = await read('works/w/canon/world.yaml')

    assert.equal(result.status, 200, 'the raw file is still readable so the editor can show it')
    assert.equal(result.json.content, broken)
    // No partial parse: the editor must not populate a form from a damaged file.
    assert.equal(result.json.data, null)
    assert.ok(Array.isArray(result.json.yaml_error) && result.json.yaml_error.length > 0)
    assert.ok(Number.isInteger(result.json.yaml_error[0].line))
    assert.equal(typeof result.json.yaml_error[0].message, 'string')
  })
})

test('a Frontmatter document is served as raw text, structured data and its body', async () => {
  // has the Client submit `frontmatterData` and `body` separately and
  // let the Host compose the file, so the Host must be the one that split them.
  // Otherwise the editor has to carry raw Frontmatter text and re-split the
  // document itself, which is the arrangement the rule removes.
  await withWorkspace(async ({ read, write }) => {
    write(
      'works/w/01_novel/chapters/chapter_001_序章.md',
      '---\nschema: novel.chapter.v2\nid: chapter_001\nordinal: 1\ntitle: 序章\n---\n\n# 序章\n\n正文。\n',
    )
    const result = await read('works/w/01_novel/chapters/chapter_001_序章.md')
    assert.equal(result.status, 200)
    assert.equal(result.json.data.id, 'chapter_001')
    assert.equal(result.json.data.ordinal, 1)
    assert.equal(result.json.data.title, '序章')
    assert.equal(result.json.body, '\n# 序章\n\n正文。\n', 'the prose is served ready to edit')
    assert.equal(result.json.has_frontmatter, true)
  })
})

test('a document outside the Frontmatter directories is not parsed', async () => {
  // The shape is recognised by where a file lives, never by what it contains, so
  // the Client cannot develop the habit of branching on content.
  await withWorkspace(async ({ read, write }) => {
    write('works/w/canon/notes.md', '---\nid: chapter_001\n---\n\n# 随笔\n')
    const result = await read('works/w/canon/notes.md')
    assert.equal(result.status, 200)
    assert.equal('data' in result.json, false, 'a prose canon document is not a Frontmatter record')
    assert.equal('yaml_error' in result.json, false)
  })
})

test('a YAML conflict returns the current file parsed as well as raw', async () => {
  // Exercised over a YAML file with no registered Spec, because a Spec record is no
  // longer writable through this route at all (see the refusal tests below). The
  // rule under test is unchanged: a 412 hands back both the raw text and the
  // Host-parsed value, since the Client has no parser of its own.
  await withWorkspace(async ({ read, put, write }) => {
    write('works/w/canon/notes.yaml', 'items: []\n')
    const initial = await read('works/w/canon/notes.yaml')

    // Someone else changes the file after the editor read it.
    const updated = 'items:\n  - id: rule_external\n    statement: 外部加入\n'
    write('works/w/canon/notes.yaml', updated)

    const conflict = await put('works/w/canon/notes.yaml', {
      content: 'items: []\n',
      baseVersion: initial.json.version,
    })
    assert.equal(conflict.status, 412)
    assert.equal(conflict.json.error, 'file changed on disk')
    assert.equal(conflict.json.current.content, updated)
    assert.equal(conflict.json.current.data.items.length, 1)
    assert.equal(conflict.json.current.data.items[0].id, 'rule_external')
  })
})

test('a conflict on a prose file returns the current file parsed as well as raw', async () => {
  await withWorkspace(async ({ read, put, write }) => {
    write('works/w/02_screenplay/改编总规划.md', '第一版。\n')
    const initial = await read('works/w/02_screenplay/改编总规划.md')

    // Someone else changes the file after the editor read it.
    write('works/w/02_screenplay/改编总规划.md', '外部改过的版本。\n')

    const conflict = await put('works/w/02_screenplay/改编总规划.md', {
      content: '本地版本。\n',
      baseVersion: initial.json.version,
    })
    assert.equal(conflict.status, 412)
    assert.equal(conflict.json.error, 'file changed on disk')
    assert.equal(conflict.json.current.content, '外部改过的版本。\n')
  })
})

test('an oversized file is still refused before any parsing effort', async () => {
  await withWorkspace(async ({ read, write }) => {
    write('works/w/canon/big.yaml', `schema: novel.world.v2\nrules: []\n# ${'x'.repeat(3 * 1024 * 1024)}\n`)
    const result = await read('works/w/canon/big.yaml')
    assert.equal(result.status, 413)
  })
})

// ── Spec records must not be writable through the raw file route ──────────────
// `GET /file` stays open to every editable path, because the editor needs the raw
// text of any document. The PUT side is different: a file with a registered Spec
// has a closed field set, and this route applies no validation, so allowing a raw
// write here would let a caller bypass `story-save` and persist a project.yaml
// with an illegal enum or the forbidden `title` field.

const PROJECT_YAML = 'schema: novel.project.v2\nproject_id: project_orig\ncurrent_stage: 01_novel\n'

test('the raw PUT route refuses to write a registered YAML Spec record', async () => {
  await withWorkspace(async ({ put, read, write }) => {
    write('works/w/project.yaml', PROJECT_YAML)
    const result = await put('works/w/project.yaml', {
      content: 'schema: novel.project.v2\nproject_id: HIJACKED\ncurrent_stage: BOGUS\ntitle: 偷来的书名\n',
      baseVersion: 'any',
    })
    assert.equal(result.status, 422, 'a raw PUT must not write a Spec record')
    assert.equal(result.json.code, 'spec_record_requires_story_save')
    // The point of the refusal is that the bad content never lands on disk.
    const after = await read('works/w/project.yaml')
    assert.equal(after.json.content, PROJECT_YAML)
  })
})

test('the refusal covers canon Spec files and Frontmatter documents too', async () => {
  await withWorkspace(async ({ put, write }) => {
    write('works/w/canon/book.yaml', 'schema: novel.book.v2\ntitle: 原书名\n')
    for (const path of [
      'works/w/canon/book.yaml',
      'works/w/canon/world.yaml',
      'works/w/canon/relations.yaml',
      'works/w/01_novel/outlines/blueprint.yaml',
      'works/w/canon/entities/char_lu.yaml',
      'works/w/canon/entities/item_mirror.yaml',
      'works/w/canon/entities/art_sword.yaml',
      'works/w/canon/foreshadowing/fs_a.yaml',
      'works/w/01_novel/chapters/chapter_001_序章.md',
      'works/w/01_novel/events/unit_v01_u01/001.md',
      'works/w/02_screenplay/episodes/ep01/scenes/scene_001.md',
    ]) {
      const result = await put(path, { content: 'replaced', baseVersion: 'any' })
      assert.equal(result.status, 422, `${path} must be refused`)
      assert.equal(result.json.code, 'spec_record_requires_story_save')
      assert.match(result.json.error, /story-save/)
    }
  })
})

test('a plain prose document is still writable through the raw route', async () => {
  // keeps 改编总规划.md as a planning document with no Spec, and the
  // screenplay view saves it here. Tightening must not break that path.
  await withWorkspace(async ({ put, read, write }) => {
    write('works/w/02_screenplay/改编总规划.md', '初稿。\n')
    const before = await read('works/w/02_screenplay/改编总规划.md')
    const result = await put('works/w/02_screenplay/改编总规划.md', {
      content: '改过的规划。\n',
      baseVersion: before.json.version,
    })
    assert.equal(result.status, 200, 'a prose document must remain editable')
    assert.equal(result.json.content, '改过的规划。\n')
  })
})

test('an unregistered YAML file is still writable through the raw route', async () => {
  await withWorkspace(async ({ put, read, write }) => {
    write('works/w/canon/scratch.yaml', 'a: 1\n')
    // The real version, not a placeholder: a stale `baseVersion` earns a 412, and a
    // 412 carries no `code`, so asserting only "not the refusal code" would pass
    // without ever proving the write reached disk.
    const before = await read('works/w/canon/scratch.yaml')
    const result = await put('works/w/canon/scratch.yaml', {
      content: 'a: 2\n',
      baseVersion: before.json.version,
    })
    // No Spec is registered for this path, so there is no field set to protect.
    assert.equal(result.status, 200, 'an unregistered YAML file must still be writable')
    assert.equal(result.json.content, 'a: 2\n')
    assert.equal((await read('works/w/canon/scratch.yaml')).json.content, 'a: 2\n')
  })
})

// ── Voice bindings must not be writable through the raw file route ───────────
// make `03_production/voices/bindings.yaml` the sole authority for
// voice binding. It carries no Spec in `story-save` because its authoritative
// writer is `VOICE_BINDINGS_PATH` (`/api/novel/voice-bindings`), which validates
// characters against the voice library and updates hashes and versions.
// A raw PUT here would bypass all voice validation and corrupt character bindings.

const VOICE_BINDINGS_YAML = `work_slug: w
status: unassigned
characters:
  - name: 示例主角
    role: 女主
    voice_status: unassigned
    resolved_voice:
      selection_status: unassigned
speech_manifests: []
`

test('the raw PUT route refuses to write a voice bindings configuration', async () => {
  await withWorkspace(async ({ put, read, write }) => {
    write('works/w/03_production/voices/bindings.yaml', VOICE_BINDINGS_YAML)
    const before = await read('works/w/03_production/voices/bindings.yaml')
    const result = await put('works/w/03_production/voices/bindings.yaml', {
      content: 'characters: "corrupted"\n',
      baseVersion: before.json.version,
    })
    assert.equal(result.status, 422, 'a raw PUT must not write bindings.yaml')
    assert.equal(result.json.code, 'binding_config_requires_voice_route')
    assert.match(result.json.error, new RegExp(VOICE_BINDINGS_PATH))
    // The point of the refusal is that the bad content never lands on disk.
    const after = await read('works/w/03_production/voices/bindings.yaml')
    assert.equal(after.json.content, VOICE_BINDINGS_YAML)
  })
})

test('the raw GET route can still read a voice bindings configuration', async () => {
  await withWorkspace(async ({ read, write }) => {
    write('works/w/03_production/voices/bindings.yaml', VOICE_BINDINGS_YAML)
    const result = await read('works/w/03_production/voices/bindings.yaml')
    assert.equal(result.status, 200, 'raw GET must remain available for bindings.yaml')
    assert.equal(result.json.content, VOICE_BINDINGS_YAML)
    assert.equal(result.json.data.work_slug, 'w')
    assert.equal(result.json.data.characters[0].name, '示例主角')
  })
})

test('the voice-bindings dedicated route is unaffected by the raw route refusal', async () => {
  await withWorkspace(async ({ read, write, routes }) => {
    const projectPath = 'works/w'
    const bindingRelative = 'works/w/03_production/voices/bindings.yaml'
    const sampleBytes = Buffer.from('voice sample bytes')
    write('assets/voices/registered/samples/voice.mp3', sampleBytes)
    write('assets/voices/library.json', JSON.stringify({
      assets: [{
        id: 'voice_asset:test',
        name: 'Test Voice',
        audio_asset_path: 'assets/voices/registered/samples/voice.mp3',
        audio_asset_exists: true,
      }],
    }))
    write(bindingRelative, VOICE_BINDINGS_YAML)

    // Verify GET /api/novel/voice-bindings works
    const getRes = responseCapture()
    await routes.get(VOICE_BINDINGS_PATH)(
      { method: 'GET', url: `${VOICE_BINDINGS_PATH}?project_path=${encodeURIComponent(projectPath)}`, headers: {} },
      getRes
    )
    assert.equal(getRes.statusCode, 200)
    const initial = JSON.parse(getRes.body)
    assert.equal(initial.binding.characters[0].voice_status, 'unassigned')

    // Verify PUT /api/novel/voice-bindings writes successfully through the dedicated route
    const updateRes = responseCapture()
    await routes.get(VOICE_BINDINGS_PATH)(
      requestJson('PUT', VOICE_BINDINGS_PATH, {
        project_path: projectPath,
        baseVersion: initial.version,
        character_name: '示例主角',
        voice_id: 'voice_asset:test',
      }),
      updateRes
    )
    assert.equal(updateRes.statusCode, 200)
    const updated = JSON.parse(updateRes.body)
    assert.equal(updated.binding.status, 'assigned')
    assert.equal(updated.binding.characters[0].voice_status, 'assigned')

    // Verify that the disk content was indeed updated and is readable by raw GET
    const after = await read(bindingRelative)
    assert.equal(after.status, 200)
    assert.equal(after.json.data.characters[0].resolved_voice.voice_id, 'voice_asset:test')
  })
})

test('path anchoring ensures non-canonical binding paths are not refused by the voice gatekeeper', async () => {
  await withWorkspace(async ({ put, read, write }) => {
    // 1. works/w/notes/bindings.yaml - different subdirectory
    write('works/w/notes/bindings.yaml', 'note: orig\n')
    const beforeNotes = await read('works/w/notes/bindings.yaml')
    const resNotes = await put('works/w/notes/bindings.yaml', {
      content: 'note: updated\n',
      baseVersion: beforeNotes.json.version,
    })
    assert.equal(resNotes.status, 200, 'works/w/notes/bindings.yaml must not be refused')
    assert.equal(resNotes.json.content, 'note: updated\n')

    // 2. works/w/my_bindings.yaml - different filename
    write('works/w/my_bindings.yaml', 'custom: orig\n')
    const beforeMy = await read('works/w/my_bindings.yaml')
    const resMy = await put('works/w/my_bindings.yaml', {
      content: 'custom: updated\n',
      baseVersion: beforeMy.json.version,
    })
    assert.equal(resMy.status, 200, 'works/w/my_bindings.yaml must not be refused')
    assert.equal(resMy.json.content, 'custom: updated\n')

    // 3. works/w/nested/03_production/voices/bindings.yaml - nested slug
    write('works/w/nested/03_production/voices/bindings.yaml', 'nested: orig\n')
    const beforeNested = await read('works/w/nested/03_production/voices/bindings.yaml')
    const resNested = await put('works/w/nested/03_production/voices/bindings.yaml', {
      content: 'nested: updated\n',
      baseVersion: beforeNested.json.version,
    })
    assert.equal(resNested.status, 200, 'nested path must not be claimed by voice gatekeeper')
    assert.equal(resNested.json.content, 'nested: updated\n')
  })
})
