import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ReplayHistory, MAX_HISTORY, PersonalPlayback } from '../src/replay'
import type { Meta } from '../src/protocol'
import { Captions } from '../src/captions'

const segment = (n: number, size = 1): Meta => ({
  n,
  start: 2 * (n - 1),
  end: n * 2,
  size,
  hashes: ['fixture'],
})

test('rewind walks backwards through delivered segments and stops at gaps or an incomplete fragment', () => {
  const history = new ReplayHistory()
  const live = {
    metas: new Map([4, 5, 6].map((n) => [n, segment(n)])),
    complete: (m: Meta) => m.n !== 4,
  }
  history.retain(segment(1), new Uint8Array(1), 12)
  history.retain(segment(3), new Uint8Array(1), 12)
  assert.equal(history.earliest(12, live), 8)
  live.complete = () => true
  assert.equal(history.earliest(12, live), 4)
  history.retain(segment(2), new Uint8Array(1), 12)
  assert.equal(history.earliest(12, live), 0)
  assert.equal(history.earliest(12, live, 7), 0)
  // Combining the two windows for the decoder never publishes old data.
  assert.equal(history.metadata(live.metas).size, 6)
  assert.deepEqual([...live.metas.keys()], [4, 5, 6])
  history.seconds = 10
  history.trim(12)
  assert.equal(history.earliest(12, live), 2)
  assert.equal(history.read(segment(1)), undefined)
  assert.equal(history.bytes, 2)
  history.clear()
  assert.equal(history.bytes, 0)
  assert.equal(history.earliest(12, live), 6)
})

test('history bounds high bitrate bursts and grants a pending decoder seek only a brief grace period', () => {
  const history = new ReplayHistory()
  const data = new Uint8Array(MAX_HISTORY / 8)
  for (let n = 1; n <= 10; n++) history.retain(segment(n, data.length), data, 24)
  assert.equal(history.bytes, MAX_HISTORY)
  assert.equal(history.read(segment(2)), undefined)
  assert.equal(history.read(segment(3)), data)
  history.retain(segment(10, data.length), data, 24)
  history.retain(segment(0, data.length), data, 24)
  history.retain(segment(11, data.length), new Uint8Array(2), 24)
  assert.equal(history.bytes, MAX_HISTORY)
  assert.equal(history.read(segment(11)), undefined)
  history.trim(66.1, 5.95)
  assert.equal(history.read(segment(3)), data)
  history.trim(67.1, 5.95)
  assert.equal(history.read(segment(3)), undefined)
  history.trim(81)
  assert.equal(history.bytes, 0)
})

test('personal catch-up respects host holds and headroom and restores the ordinary clock', () => {
  let end = 25
  const video = {
    currentTime: 12,
    readyState: 4,
    paused: true,
    seeking: false,
    playbackRate: 1,
    preservesPitch: false,
    pause() {
      this.paused = true
    },
    buffered: { length: 1, start: () => 5, end: () => end },
  }
  const r = new PersonalPlayback(video as unknown as HTMLVideoElement)
  const play = () => {
    video.paused = false
  }
  r.pause()
  r.tick(16, 1, false, play)
  assert.ok(video.paused)
  r.resume(true)
  r.tick(16, 1, true, play)
  assert.ok(video.paused)
  r.tick(16, 1, false, play)
  assert.equal(video.paused, false)
  assert.equal(video.playbackRate, 1.25)
  assert.equal(video.preservesPitch, true)
  end = 12.3
  r.tick(16, 1, false, play)
  assert.equal(video.playbackRate, 1)
  end = 21
  video.currentTime = 15.95
  assert.equal(r.tick(16, 1, false, play), 'live')
  r.reset()
  assert.equal(r.active, false)
  assert.equal(video.playbackRate, 1)
})

test('replayed captions merge the same track once, expire, and disappear with that track', () => {
  const cc = new Captions()
  cc.follow('movie')
  cc.selected = 'mkv-1'
  const update = (t: number, from: number) =>
    cc.receive(
      [{ id: 'mkv-1', label: 'English', cues: [{ start: t, end: t + 2, text: 'Line ' + t }] }],
      from,
    )
  update(1, 0)
  update(1, 0)
  update(21, 0)
  assert.equal(cc.text(2), 'Line 1')
  assert.equal(cc.text(22), 'Line 21')
  update(66, 5)
  assert.equal(cc.text(2), '')
  cc.receive([], 5)
  assert.equal(cc.text(22), '')
})
