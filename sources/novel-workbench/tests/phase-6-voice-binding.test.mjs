import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JOBS_PATH, VOICE_BINDINGS_PATH, mountCoreRoutes } from './support/core-routes.mjs'
import { parseYaml } from '../../../plugins/novel-workbench/runtime/core/src/story-yaml.mjs'

test('voice binding route reads, validates, hashes, and version-guards character assignments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'novel-voice-binding-'))
  const previousRoot = process.env.NOVEL_WORKBENCH_ROOT
  try {
    process.env.NOVEL_WORKBENCH_ROOT = root
    const projectPath = 'works/demo'
    // the sole authority for voice binding is production config.
    const bindingPath = join(root, projectPath, '03_production', 'voices', 'bindings.yaml')
    const samplePath = join(root, 'assets', 'voices', 'registered', 'samples', 'voice.mp3')
    const sampleBytes = Buffer.from('voice sample bytes')
    await mkdir(join(root, projectPath, '03_production', 'voices'), { recursive: true })
    await mkdir(join(root, 'assets', 'voices', 'registered', 'samples'), { recursive: true })
    await writeFile(samplePath, sampleBytes)
    await writeFile(join(root, 'assets', 'voices', 'library.json'), JSON.stringify({ assets: [{
      id: 'voice_asset:test',
      name: 'Test Voice',
      audio_asset_path: 'assets/voices/registered/samples/voice.mp3',
      audio_asset_exists: true,
    }] }))
    await writeFile(bindingPath, `work_slug: project-demo
status: unassigned
characters:
  - name: 示例主角
    role: 女主
    voice_status: unassigned
    resolved_voice:
      selection_status: unassigned
speech_manifests: []
`)

    const routes = mountCoreRoutes()
    const readResponse = responseCapture()
    await routes.get(VOICE_BINDINGS_PATH)(requestJson('GET', VOICE_BINDINGS_PATH + '?project_path=' + encodeURIComponent(projectPath)), readResponse)
    assert.equal(readResponse.status, 200)
    const initial = JSON.parse(readResponse.body)
    assert.equal(initial.binding.characters[0].voice_status, 'unassigned')
    assert.equal(initial.voices[0].id, 'voice_asset:test')
    assert.equal(typeof initial.version, 'string')

    const updateResponse = responseCapture()
    await routes.get(VOICE_BINDINGS_PATH)(requestJson('PUT', VOICE_BINDINGS_PATH, {
      project_path: projectPath,
      baseVersion: initial.version,
      character_name: '示例主角',
      voice_id: 'voice_asset:test',
    }), updateResponse)
    assert.equal(updateResponse.status, 200)
    const updated = JSON.parse(updateResponse.body)
    const assigned = updated.binding.characters[0]
    assert.equal(updated.binding.status, 'assigned')
    assert.equal(assigned.voice_status, 'assigned')
    assert.equal(assigned.resolved_voice.voice_id, 'voice_asset:test')
    assert.equal(assigned.resolved_voice.sample_path, 'assets/voices/registered/samples/voice.mp3')
    assert.equal(assigned.resolved_voice.sample_sha256, createHash('sha256').update(sampleBytes).digest('hex'))
    assert.notEqual(updated.version, initial.version)

    // The file on disk is legal YAML, not JSON, and the written
    // document round-trips to the same value.
    const persistedText = await readFile(bindingPath, 'utf8')
    assert.equal(persistedText.trimStart().startsWith('{'), false, 'bindings.yaml must not be a JSON blob')
    const persisted = parseYaml(persistedText)
    assert.equal(persisted.ok, true, JSON.stringify(persisted.errors))
    assert.equal(persisted.value.characters[0].resolved_voice.voice_id, 'voice_asset:test')

    const staleResponse = responseCapture()
    await routes.get(VOICE_BINDINGS_PATH)(requestJson('PUT', VOICE_BINDINGS_PATH, {
      project_path: projectPath,
      baseVersion: initial.version,
      character_name: '示例主角',
      voice_id: 'voice_asset:test',
    }), staleResponse)
    assert.equal(staleResponse.status, 412)
    assert.equal(JSON.parse(staleResponse.body).error, 'file changed on disk')

    const invalidVoiceResponse = responseCapture()
    await routes.get(VOICE_BINDINGS_PATH)(requestJson('PUT', VOICE_BINDINGS_PATH, {
      project_path: projectPath,
      baseVersion: updated.version,
      character_name: '示例主角',
      voice_id: 'voice_asset:missing',
    }), invalidVoiceResponse)
    assert.equal(invalidVoiceResponse.status, 422)
    assert.equal(JSON.parse(invalidVoiceResponse.body).code, 'voice_not_found')

    const jobsPath = 'works/demo/03_production/ep01/jobs.jsonl'
    const missingHash = responseCapture()
    await routes.get(JOBS_PATH)(requestJson('POST', JOBS_PATH + '?path=' + encodeURIComponent(jobsPath), {
      job_id: 'job-missing-hash',
      shot_id: 'ep01-shot01',
      ref2va: {
        shot_id: 'ep01-shot01',
        prompt: 'hash required',
        picture: { path: 'works/demo/reference/picture.png' },
        audio: { path: '待绑定/audio.wav' },
      },
    }), missingHash)
    assert.equal(missingHash.status, 400)
    assert.match(JSON.parse(missingHash.body).error, /sha256/)

    const invalidTypeVoicePath = join(root, 'works', 'demo', 'reference', 'video.mp4')
    await mkdir(join(root, 'works', 'demo', 'reference'), { recursive: true })
    await writeFile(invalidTypeVoicePath, 'not audio')
    await writeFile(join(root, 'assets', 'voices', 'library.json'), JSON.stringify({ assets: [{
      id: 'voice_asset:video',
      name: 'Video Voice',
      audio_asset_path: 'works/demo/reference/video.mp4',
      audio_asset_exists: true,
    }] }))
    const invalidTypeResponse = responseCapture()
    await routes.get(VOICE_BINDINGS_PATH)(requestJson('PUT', VOICE_BINDINGS_PATH, {
      project_path: projectPath,
      baseVersion: updated.version,
      character_name: '示例主角',
      voice_id: 'voice_asset:video',
    }), invalidTypeResponse)
    assert.equal(invalidTypeResponse.status, 422)
    assert.equal(JSON.parse(invalidTypeResponse.body).code, 'voice_sample_invalid')

    const outsideRoot = await mkdtemp(join(tmpdir(), 'novel-voice-outside-'))
    try {
      const outsideSample = join(outsideRoot, 'outside.mp3')
      await writeFile(outsideSample, 'outside sample')
      const escapedSample = join(root, 'assets', 'voices', 'registered', 'samples', 'escaped.mp3')
      await symlink(outsideSample, escapedSample)
      await writeFile(join(root, 'assets', 'voices', 'library.json'), JSON.stringify({ assets: [{
        id: 'voice_asset:escaped',
        name: 'Escaped Voice',
        audio_asset_path: 'assets/voices/registered/samples/escaped.mp3',
        audio_asset_exists: true,
      }] }))
      const escapedResponse = responseCapture()
      await routes.get(VOICE_BINDINGS_PATH)(requestJson('PUT', VOICE_BINDINGS_PATH, {
        project_path: projectPath,
        baseVersion: updated.version,
        character_name: '示例主角',
        voice_id: 'voice_asset:escaped',
      }), escapedResponse)
      assert.equal(escapedResponse.status, 422)
      assert.equal(JSON.parse(escapedResponse.body).code, 'voice_sample_invalid')
    } finally {
      await rm(outsideRoot, { recursive: true, force: true })
    }
  } finally {
    if (previousRoot === undefined) delete process.env.NOVEL_WORKBENCH_ROOT
    else process.env.NOVEL_WORKBENCH_ROOT = previousRoot
    await rm(root, { recursive: true, force: true })
  }
})

function requestJson(method, url, value) {
  const payload = value === undefined ? null : Buffer.from(JSON.stringify(value))
  return {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      if (payload) yield payload
    },
  }
}

function responseCapture() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
    },
    end(value = '') { this.body += value.toString() },
  }
}
