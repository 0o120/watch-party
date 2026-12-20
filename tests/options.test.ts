import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AccessList,
  avatarText,
  isBuffer,
  makePoll,
  validPoll,
  validAvatar,
} from '../src/room-options'
import { token, validState, scope, permitted, type Snapshot } from '../src/protocol'
test('individual access overrides global grants and is invalidated on role change or ban', () => {
  const access = new AccessList()
  const a = 'a'.repeat(22),
    b = 'b'.repeat(22)
  assert.ok(access.admit(a))
  assert.equal(access.grant(a), undefined)
  access.setEveryone(true)
  const initial = access.grant(a)
  assert.ok(initial)
  access.set(a, 'watch')
  assert.equal(access.grant(a), undefined)
  access.set(a, 'cohost')
  assert.notEqual(initial, access.grant(a))
  access.locked = true
  assert.ok(!access.admit(b))
  assert.ok(access.admit(a))
  access.remove(a, 'Alex')
  assert.ok(!access.grant(a))
  access.locked = false
  assert.ok(!access.admit(a))
  assert.ok(access.admit(b))
})
test('room profiles and votes accept only preset IDs and bounded choices', () => {
  assert.equal(avatarText('Jamie', 0), 'J')
  assert.equal(avatarText('Jamie', 1), '🦊')
  for (const v of [undefined, -1, 1.4, 'fox', {}, 99]) assert.equal(validAvatar(v), false)
  assert.equal(makePoll('Movie', ['Same', 'same']), undefined)
  assert.equal(makePoll(' ', ['A', 'B']), undefined)
  assert.equal(makePoll('Title', Array(7).fill('X')), undefined)
  const good = makePoll(' Pick one ', [' First ', 'Second'])
  assert.ok(validPoll(good))
  assert.equal(good?.question, 'Pick one')
  assert.ok(!validPoll({ ...good, totals: [0, NaN] }))
  assert.ok(!validPoll({ ...good, mine: 3 }))
})
test('long buffers are explicitly scoped and different encodes keep separate block keys', () => {
  const state: Snapshot = {
    session: token(),
    media: token(),
    seq: 1,
    gen: 4,
    at: 1,
    go: 0,
    t: 0,
    rate: 1,
    mode: 'playing',
    v: 1,
    info: {
      width: 1280,
      height: 720,
      mbps: 3,
      fps: 24,
      mime: 'video/mp4; codecs="avc1.64001f"',
      duration: 120,
    },
    first: 1,
    last: 30,
    seeds: [],
  }
  const meta = { n: 28, size: 20, start: 54, end: 56, hashes: ['0'.repeat(64)] }
  assert.equal(permitted(meta, state, 0, 0), false)
  assert.equal(permitted(meta, { ...state, window: 60 }, 0, 0), true)
  assert.equal(permitted({ ...meta, start: 60, end: 62 }, { ...state, window: 60 }, 0, 0), false)
  assert.ok(validState({ ...state, variants: ['480'], variant: '480', window: 60 }))
  assert.notEqual(scope(state), scope({ ...state, variant: '480' }))
  assert.ok(!validState({ ...state, variants: ['480'], variant: '720' }))
  assert.ok(!validState({ ...state, window: 600 }))
  assert.ok(!validState({ ...state, members: ['invalid'] }))
  for (const n of [0, 15, 30, 60]) assert.ok(isBuffer(n))
  for (const n of [1, 120, Infinity, '15']) assert.ok(!isBuffer(n))
})
