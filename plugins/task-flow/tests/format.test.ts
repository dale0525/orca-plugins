import assert from 'node:assert/strict'
import { test } from 'node:test'
import { flowStatusMeta, laneChipClass, laneDotClass, participantFaceSplit } from '../src/ui/format.ts'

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

// A five-bot card must keep its secondary row inside the card: three faces stay flat, the rest fold
// into a「+N」chip, and the branches that need a person are the ones still visible.
test('the participant faces cap at three and keep the active/blocked/needs-you branches visible', () => {
  const participants = [
    { botName: '调研专家', status: 'done', isDelivered: true },
    { botName: '项目经理', status: 'working' },
    { botName: '运维专家', status: 'blocked' },
    { botName: '测试工程师', status: 'needs_you' },
    { botName: '接口工程师', status: 'working', isActiveFocus: true },
  ] as const
  const { shown, hidden } = participantFaceSplit(participants)
  assert.deepEqual(shown.map((entry) => entry.botName), ['接口工程师', '运维专家', '测试工程师'])
  assert.deepEqual(hidden.map((entry) => entry.botName), ['项目经理', '调研专家'])
  assert.equal(shown.length + hidden.length, participants.length, 'no participant is ever dropped')
})

test('three or fewer participants never need the overflow chip', () => {
  const two = [{ botName: 'A', status: 'working' }, { botName: 'B', status: 'done', isDelivered: true }] as const
  assert.equal(participantFaceSplit(two).hidden.length, 0)
  const three = [
    { botName: 'A', status: 'working' },
    { botName: 'B', status: 'blocked' },
    { botName: 'C', status: 'needs_you' },
  ] as const
  assert.equal(participantFaceSplit(three).shown.length, 3)
  assert.equal(participantFaceSplit(three).hidden.length, 0)
})
