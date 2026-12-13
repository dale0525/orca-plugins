import assert from 'node:assert/strict'
import { test } from 'node:test'
import { flowStatusMeta, laneChipClass, laneDotClass } from '../src/ui/format.ts'

// Aligned to Orca's native three-colour dots: working yellow, blocked/waiting deep orange-red,
// needs-confirm green, done green.
test('the lane dots follow the native three-colour semantics', () => {
  assert.equal(laneDotClass('in_progress'), 'tf-dot--working', '进行中 → 黄')
  assert.equal(laneDotClass('done'), 'tf-dot--success', '完成 → 绿')
  assert.equal(laneDotClass('blocked'), 'tf-dot--danger', '异常阻塞 → 红')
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

test('flow status tones map working/waiting to yellow, blocked/failed to red, delivered to grey', () => {
  assert.equal(flowStatusMeta('working').tone, 'working')
  assert.equal(flowStatusMeta('working').breathe, true)
  assert.equal(flowStatusMeta('working').label, '推进中')
  assert.equal(flowStatusMeta('waiting').tone, 'working', 'ordinary waiting is推进中, not异常阻塞')
  assert.equal(flowStatusMeta('waiting').label, '推进中')
  assert.equal(flowStatusMeta('blocked').tone, 'danger', 'only real faults are异常阻塞 (red)')
  assert.equal(flowStatusMeta('blocked').label, '异常阻塞')
  assert.equal(flowStatusMeta('failed').tone, 'danger')
  assert.equal(flowStatusMeta('needs_you').tone, 'confirm')
  assert.equal(flowStatusMeta('needs_you').label, '等你拍板')
  assert.equal(flowStatusMeta('done').tone, 'success')
  assert.equal(flowStatusMeta('done').label, '已完成')
  assert.equal(flowStatusMeta('closed').label, '已完成')
  assert.equal(flowStatusMeta('planned').tone, 'planned')
  assert.equal(flowStatusMeta('planned').label, '本轮已交付')
  assert.equal(flowStatusMeta('idle').label, '本轮已交付')
  // No English status word ever leaks through.
  for (const status of ['working', 'waiting', 'needs_you', 'blocked', 'failed', 'planned', 'idle', 'done', 'closed'] as const) {
    assert.doesNotMatch(flowStatusMeta(status).label, /[A-Za-z]/)
  }
})
