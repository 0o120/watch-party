import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  Assembly,
  FRAME,
  frameLength,
  bufferPlan,
  resumePoint,
  Clock,
  project,
  adjust,
  validState,
  newer,
  token,
  createInvite,
  inviteUrl,
  readInvite,
  clean,
  BLOCK,
  STALE,
  MAX_FRAGMENT,
  digest,
  validMeta,
  permitted,
  expectedLength,
  type Snapshot,
} from '../src/protocol'

const state: Snapshot = {
  v: 1,
  gen: 2,
  session: token(),
  media: token(),
  seq: 12,
  at: 1200,
  rate: 1,
  go: 0,
  mode: 'playing',
  t: 600,
  seeds: [],
  first: 296,
  last: 308,
  info: {
    width: 1920,
    height: 1080,
    duration: 3600,
    fps: 30,
    mbps: 8,
    mime: 'video/mp4; codecs="avc1.640028, mp4a.40.2"',
  },
}
const meta = {
  n: 300,
  start: 598,
  end: 600,
  size: BLOCK + 12,
  hashes: ['a'.repeat(64), 'b'.repeat(64)],
}
test('compact invites keep the full host ID and 128-bit secret in 81 characters on Pages', () => {
  const base = 'https://0o120.github.io/watch-party/'
  const admin = 'Aa0Bb1Cc2Dd3Ee4Ff5Gg6Z'
  const invite = createInvite(admin)
  const url = inviteUrl(base, invite)
  assert.equal(url.length, 81)
  assert.ok(url.startsWith(base + '#' + admin))
  assert.equal(invite.room, 'wp2~' + admin)
  assert.equal(Buffer.from(invite.key, 'base64url').length, 16)
  assert.equal(Buffer.from(invite.key, 'base64url').toString('base64url'), invite.key)
  assert.notEqual(createInvite(admin).key, invite.key)
  assert.deepEqual(readInvite(' ' + url + ' ', base), invite)
  assert.throws(() => createInvite(admin.slice(1)))
  for (const last of 'AQgw') {
    const key = '-_'.repeat(10) + 'a' + last
    const parsed = readInvite(base + '#' + admin + key, base)
    assert.deepEqual(parsed, { ...invite, key })
    assert.equal(inviteUrl(base, parsed), base + '#' + admin + key)
  }
  for (const bad of [
    url.slice(0, -1),
    url + 'A',
    url.slice(0, -1) + 'B',
    url.replace(admin, '-' + admin.slice(1)),
    url.slice(0, -2) + '+A',
    url.replace('#', '?secret=s#'),
    url.replace('0o120', 'other'),
    url.replace('https:', 'http:'),
    url.replace('watch-party', 'wrong'),
    url.replace('https://', 'https://user:pass@'),
    url + '&key=x',
  ]) {
    assert.equal(readInvite(bad, base), undefined)
  }
})

test('legacy invite scope, version, secret and verified host suffix', () => {
  const base = 'https://example.test/watch-party/'
  const room = token() + '~' + 'A'.repeat(22)
  const key = token()
  const url = base + '#v=1&room=' + room + '&key=' + key
  assert.deepEqual(readInvite(url, base), { room, key, admin: 'A'.repeat(22) })
  assert.equal(inviteUrl(base, { room, key, admin: 'A'.repeat(22) }), url)
  for (const bad of [
    url.replace('v=1', 'v=0'),
    url.replace('~', '-'),
    url.replace('example', 'evil'),
    url.replace('/watch-party', '/other'),
    url.replace('#', '?secret=s#'),
    url + '&key=x',
    url.slice(0, -1),
    'javascript:alert(1)',
  ]) {
    assert.equal(readInvite(bad, base), undefined)
  }
  assert.equal(clean('\u0000 A\u202e B '), 'A  B')
})
test('state is bounded and monotone per session, generation and media', () => {
  assert.ok(validState(state))
  for (const patch of [
    { v: 2 },
    { rate: 0 },
    { go: Infinity },
    { seq: 1.5 },
    { t: NaN },
    { mode: 'control' },
    { seeds: ['hi'] },
    { last: 1000 },
    { info: null },
  ])
    assert.ok(!validState({ ...state, ...patch }))
  const s = { ...state, seq: 13 }
  assert.ok(newer(s, state))
  for (const next of [
    state,
    { ...s, session: token() },
    { ...s, gen: 1 },
    { ...s, media: token() },
  ])
    assert.ok(!newer(next, state))
  assert.ok(newer({ ...s, gen: 3, media: token() }, state))
})
test('at minute ten, stale state, far media and unannounced blocks are refused', () => {
  assert.ok(validMeta(meta))
  assert.ok(permitted(meta, state, 600))
  assert.ok(!permitted(meta, state, 600, STALE))
  assert.ok(!permitted({ ...meta, n: 293 }, state, 600))
  assert.ok(!permitted({ ...meta, start: 588, end: 590 }, state, 600))
  assert.ok(!permitted({ ...meta, start: 630, end: 632 }, state, 600))
  assert.ok(!permitted({ ...meta, start: 2700, end: 2702 }, state, 600))
  assert.ok(!permitted(meta, { ...state, info: null }, 600))
  assert.ok(!validMeta({ ...meta, size: MAX_FRAGMENT + 1 }))
  assert.ok(!validMeta({ ...meta, hashes: [] }))
  assert.ok(!validMeta({ ...meta, n: -1 }))
  assert.ok(!validMeta({ ...meta, end: 670 }))
  assert.equal(expectedLength(meta, 0), BLOCK)
  assert.equal(expectedLength(meta, 1), 12)
  assert.equal(expectedLength(meta, 2), 0)
})
test('digest covers exactly the transmitted view', async () => {
  const bytes = new Uint8Array([9, 97, 98, 99, 1])
  assert.equal(
    await digest(bytes.subarray(1, 4)),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
})

test('framing is bounded and tolerates duplicate and reordered data, including a partial tail', () => {
  assert.throws(() => new Assembly(0))
  assert.throws(() => new Assembly(BLOCK + 1))
  assert.equal(frameLength(BLOCK, -1), 0)
  assert.equal(frameLength(BLOCK, 5), 0)
  assert.equal(frameLength(BLOCK, 4), BLOCK - 4 * FRAME)
  assert.equal(frameLength(12, 1), 0)
  const input = Uint8Array.from({ length: BLOCK }, (_, i) => i % 251)
  const parts = new Assembly(BLOCK)
  const frame = (i: number) => input.subarray(i * FRAME, (i + 1) * FRAME)
  assert.equal(parts.add(0, new Uint8Array(FRAME + 1)), undefined)
  assert.equal(parts.add(4, new Uint8Array(1)), undefined)
  for (const i of [3, 0, 4, 3, 2, 0]) assert.equal(parts.add(i, frame(i)), undefined)
  assert.deepEqual(parts.add(1, frame(1)), input)
  assert.equal(parts.add(1, frame(1)), undefined)
})

test('mobile and stressed players hold more media and can restart a little behind', () => {
  assert.deepEqual(bufferPlan(10, false, false), { start: 4, lead: 15 })
  assert.deepEqual(bufferPlan(10, true, false), bufferPlan(93, false, false))
  assert.deepEqual(bufferPlan(93, false, false), { start: 6, lead: 21 })
  assert.deepEqual(bufferPlan(30, true, true), { start: 8, lead: 24 })
  assert.equal(resumePoint(20, 60, 0.5, 6, 200), undefined)
  assert.equal(resumePoint(20, 60, 4.5, 6, 500), undefined)
  assert.equal(resumePoint(20, 60, 4.5, 6, 1500), 18.5)
  assert.equal(resumePoint(20, 60, 3, 6, 1500), undefined)
  assert.equal(resumePoint(20, 60, 3, 6, 6500), 20)
  assert.equal(resumePoint(58, 60, 2, 6, 20), 58)
  assert.equal(resumePoint(20, 60, 0, 6, 8000), undefined)
})
test('four timestamp clock handles distinct origins, variable processing and outliers', () => {
  const c = new Clock()
  for (let i = 0; i < 4; i++) assert.ok(c.add(500, 10510, 10510 + i, 520 + i))
  assert.equal(c.best.delta, 10000)
  assert.equal(c.best.rtt, 20)
  assert.equal(c.add(100, 450, 451, 1100), false)
  assert.equal(c.add(100, 450, 220, 130), false)
  for (let i = 0; i < 30; i++) c.add(500, 10510, 10510, 520)
  assert.ok(c.samples.length <= 16)
})
test('only playing and scheduled timelines advance and rate correction has hysteresis', () => {
  assert.equal(project(state, 3200), 602)
  for (const mode of ['paused', 'preparing', 'buffering', 'finished'] as const)
    assert.equal(project({ ...state, mode }, 3200), 600)
  assert.equal(project({ ...state, mode: 'scheduled', go: 4000 }, 3200), 600)
  assert.equal(project({ ...state, mode: 'scheduled', go: 4000 }, 4250), 600.25)
  assert.equal(adjust(0.07, false), 1)
  assert.ok(adjust(0.07, true) > 1)
  assert.equal(adjust(0.45, false), 1.03)
  assert.equal(adjust(-0.49, false), 0.97)
  assert.equal(adjust(0.02, true), 1)
})
