import { createHash } from 'node:crypto'

export const REF2VA_SCHEMA_VERSION = '0.1.0'
const SHA256 = /^[0-9a-f]{64}$/i

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

function hash(value) {
  const canonical = typeof value === 'string' ? value : stableJson(value)
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

function requiredString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('missing required Ref2VA field: ' + field)
  return value.trim()
}

function referenceEntry(input, role, defaultAssetId) {
  const value = input && typeof input === 'object' ? input : {}
  const path = typeof value.path === 'string' ? value.path : ''
  const sha256 = typeof value.sha256 === 'string' ? value.sha256.toLowerCase() : ''
  const attached = Boolean(path && SHA256.test(sha256))
  return {
    asset_id: value.asset_id || defaultAssetId,
    role,
    path_or_uri: path || null,
    sha256: attached ? sha256 : null,
    attached,
    transport: attached ? 'workspace-route' : 'none',
  }
}

function renderPrompt(promptIr, outputContract) {
  return [
    'Subject/state: ' + promptIr.subject.ids.join(', ') + '. ' + promptIr.subject.state,
    'Action start: ' + promptIr.action.start,
    'Action: ' + promptIr.action.motion,
    'Action end: ' + promptIr.action.end,
    'Environment: ' + promptIr.environment.location_id + ', ' + promptIr.environment.time,
    'Composition: ' + promptIr.camera.framing + ', position ' + promptIr.camera.position + ', movement ' + promptIr.camera.movement + '.',
    'Lighting: ' + promptIr.lighting.key + '; temporal order ' + promptIr.lighting.temporal_order + '.',
    'Continuity invariants: ' + promptIr.continuity_invariants.join('; ') + '.',
    'Negative constraints: ' + promptIr.negative_constraints.join('; ') + '.',
    'Action steps: ' + promptIr.action_steps.map((step) => step.step_id + ' ' + step.action + ' → ' + step.end_state).join('; ') + '.',
    'Output: ' + outputContract.duration_sec + ' seconds, ' + outputContract.aspect_ratio + '.',
  ].join('\n')
}

export function prepareRef2VAShot(input) {
  if (!input || typeof input !== 'object') throw new Error('Ref2VA input must be an object')
  const shotId = requiredString(input.shot_id || input.shotId, 'shot_id')
  const sceneId = requiredString(input.scene_id || input.sceneId || 'ep01', 'scene_id')
  const prompt = requiredString(input.prompt, 'prompt')
  const picture = referenceEntry(input.picture, 'picture_1', shotId + '-picture-1')
  const audio = referenceEntry(input.audio, 'audio_1', shotId + '-audio-1')
  const expected = [picture, audio].map(({ asset_id, role }) => ({ asset_id, role }))
  const attached = [picture, audio]
    .filter((entry) => entry.attached)
    .map(({ asset_id, role, path_or_uri, sha256, transport }) => ({ asset_id, role, path_or_uri, sha256, transport }))
  const missingReferences = [picture, audio].filter((entry) => !entry.attached).map((entry) => entry.role)
  const adapterId = typeof input.adapter_id === 'string' && input.adapter_id.trim() ? input.adapter_id.trim() : null
  const promptIr = {
    subject: {
      ids: Array.isArray(input.subject_ids) ? input.subject_ids : [shotId + '-subject'],
      state: input.subject_state || '角色状态待由视觉圣经确认',
    },
    action: {
      start: input.action_start || '人物处于场次起始状态',
      motion: input.primary_action || prompt,
      end: input.action_end || '动作完成并保留可剪辑退出状态',
    },
    environment: {
      location_id: input.location_id || 'LOC-UNSPECIFIED',
      time: input.time || 'unspecified',
    },
    camera: {
      framing: input.framing || 'medium_shot',
      position: input.camera_position || 'eye_level',
      movement: input.camera_movement || 'locked',
    },
    lighting: {
      key: input.key_light || 'scene-consistent key light',
      temporal_order: input.temporal_order || 'continuous within clip',
    },
    continuity_invariants: Array.isArray(input.continuity_invariants) ? input.continuity_invariants : [],
    negative_constraints: Array.isArray(input.negative_constraints) ? input.negative_constraints : ['no identity drift', 'no unmotivated camera movement'],
    action_steps: Array.isArray(input.action_steps) ? input.action_steps : [{ step_id: 'A01', action: prompt, end_state: 'primary action complete' }],
  }
  const outputContract = {
    duration_sec: Number.isFinite(input.duration_sec) ? input.duration_sec : 5,
    aspect_ratio: input.aspect_ratio || '16:9',
    resolution: input.resolution || null,
    fps: input.fps || null,
    audio: input.audio_contract || 'separate reference audio; verify provider support',
  }
  const renderedPrompt = renderPrompt(promptIr, outputContract)
  const inputMaterial = {
    picture_asset_id: picture.asset_id,
    picture_path: picture.attached ? picture.path_or_uri : null,
    picture_sha256: picture.sha256,
    audio_asset_id: audio.asset_id,
    audio_binding_key: input.audio_binding_key || null,
    audio_path: audio.attached ? audio.path_or_uri : null,
    audio_sha256: audio.sha256,
    prompt,
    adapter_id: adapterId,
    model_family: input.model_family || 'minimax-h3-ref2va',
    output_contract: outputContract,
    prompt_ir: promptIr,
  }
  const missingRequirements = missingReferences.slice()
  if (!adapterId) missingRequirements.push('adapter_id')
  const productionStatus = missingRequirements.length === 0 ? 'production_ready' : 'diagnostic_preview'

  return {
    schema_version: REF2VA_SCHEMA_VERSION,
    shot_id: shotId,
    scene_id: sceneId,
    generation_method: input.generation_method || 'image_first_frame',
    model_family: input.model_family || 'minimax-h3-ref2va',
    adapter_id: adapterId,
    reference_inputs_expected: expected,
    reference_inputs_attached: attached,
    reference_transport: [picture, audio].map(({ asset_id, role, attached: isAttached, transport }) => ({ asset_id, role, attached: isAttached, transport })),
    missing_requirements: missingRequirements,
    prompt_ir: promptIr,
    rendered_prompt: renderedPrompt,
    prompt_hash: hash(renderedPrompt),
    input_material: inputMaterial,
    input_hash: hash(inputMaterial),
    output_contract: outputContract,
    production_status: productionStatus,
  }
}

export default prepareRef2VAShot
