import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseProductionCommand, ProductionCommandError } from '../../../plugins/novel-workbench/runtime/core/src/production-command.mjs'

test('Mode B parses the planned Chinese H3 request into stable shot selectors', () => {
  const command = parseProductionCommand('把第 1 集前两个镜头用 H3 生成视频')
  assert.deepEqual(command, {
    schema: 'novel.production-command.v1',
    mode: 'h3_ref2va',
    episode_id: 'ep01',
    shot_start: 1,
    shot_end: 2,
    shot_ids: ['shot-001', 'shot-002'],
    source_text: '把第 1 集前两个镜头用 H3 生成视频',
    confirmation_required: true,
  })
})

test('Mode B accepts a single shot and Chinese composite numbers', () => {
  const single = parseProductionCommand('把第 1 集镜头 1 用 H3 生成视频')
  assert.deepEqual(single.shot_ids, ['shot-001'])
  const composite = parseProductionCommand('把第二十一集前两个镜头用 H3 生成视频')
  assert.equal(composite.episode_id, 'ep21')
})

test('Mode B accepts explicit numeric range and Ref2VA spelling', () => {
  const command = parseProductionCommand('请用 Ref2VA 生成第3集镜头2-4的视频')
  assert.equal(command.episode_id, 'ep03')
  assert.equal(command.shot_start, 2)
  assert.equal(command.shot_end, 4)
  assert.deepEqual(command.shot_ids, ['shot-002', 'shot-003', 'shot-004'])
})

test('Mode B remains fail-closed for ambiguous or non-H3 requests', () => {
  assert.throws(
    () => parseProductionCommand('把第 1 集前两个镜头生成视频'),
    (error) => error instanceof ProductionCommandError && error.code === 'missing_h3_mode',
  )
  assert.throws(
    () => parseProductionCommand('用 H3 生成第一集视频'),
    (error) => error instanceof ProductionCommandError && error.code === 'missing_shot_range',
  )
})
