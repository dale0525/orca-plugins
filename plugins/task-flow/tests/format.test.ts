import assert from 'node:assert/strict'
import { test } from 'node:test'
import { flowStatusMeta, laneChipClass, laneDotClass } from '../src/ui/format.ts'

// Aligned to Orca's native three-colour dots: working yellow, blocked/waiting deep orange-red,
// needs-confirm green, done green.
test('the lane dots follow the native three-colour semantics', () => {
  assert.equal(laneDotClass('in_progress'), 'tf-dot--working', '进行中 → 黄')
  assert.equal(laneDotClass('done'), 'tf-dot--success', '完成 → 绿')
  assert.equal(laneDotClass('blocked'), 'tf-dot--blocked', '阻塞 → 深橙')
  assert.equal(laneDotClass('needs_confirm'), 'tf-dot--confirm', '待确认 → 绿')
  assert.equal(laneDotClass('unassigned'), 'tf-dot--idle')
})

test('the lane chips follow the same tones', () => {
  assert.equal(laneChipClass('in_progress'), 'tf-chip--working')
  assert.equal(laneChipClass('done'), 'tf-chip--success')
  assert.equal(laneChipClass('blocked'), 'tf-chip--blocked')
  assert.equal(laneChipClass('needs_confirm'), 'tf-chip--confirm')
  assert.equal(laneChipClass('unassigned'), '')
})

test('flow status tones map working to yellow and waiting/blocked to deep orange', () => {
  assert.equal(flowStatusMeta('working').tone, 'working')
  assert.equal(flowStatusMeta('working').breathe, true)
  assert.equal(flowStatusMeta('waiting').tone, 'blocked')
  assert.equal(flowStatusMeta('blocked').tone, 'blocked')
  assert.equal(flowStatusMeta('needs_you').tone, 'confirm')
  assert.equal(flowStatusMeta('done').tone, 'success')
  assert.equal(flowStatusMeta('failed').tone, 'danger')
  assert.equal(flowStatusMeta('planned').tone, 'planned')
  assert.equal(flowStatusMeta('idle').tone, 'idle')
})
