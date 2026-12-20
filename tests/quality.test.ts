import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AutoRate, avcCodec, convertAudio, original, quality, streamProfile } from '../src/quality'
import type { Info } from '../src/protocol'

const source: Info = {
  width: 1920,
  height: 1080,
  fps: 60,
  duration: 120,
  mbps: 12,
  mime: 'video/mp4; codecs="hev1.1.6.L63.90, mp4a.40.2"',
}

test('broadcast MIME matches encoded AAC and the actual AVC decoder configuration', () => {
  const opus = { ...source, mime: 'video/mp4; codecs="av01.0.12M.10.0.110.09.16.09.0, opus"' }
  assert.equal(streamProfile(opus, original).mime, opus.mime)
  assert.ok(convertAudio(opus.mime))
  assert.ok(!convertAudio(source.mime))
  for (const preset of ['auto', '1080', '480', 'custom']) {
    const converted = streamProfile(opus, quality(preset))
    assert.equal(converted.mime, 'video/mp4; codecs="avc1.420028, mp4a.40.2"')
  }
  const silent = { ...source, mime: 'video/mp4; codecs="avc1.640029"' }
  assert.ok(!convertAudio(silent.mime))
  assert.equal(streamProfile(silent, quality('720')).mime, 'video/mp4; codecs="avc1.420028"')
  const data = new Uint8Array([0, 1, 0x42, 0xc0, 0x28, 0])
  assert.equal(avcCodec(data.subarray(1)), 'avc1.42c028')
  assert.equal(avcCodec(data.slice(1).buffer), 'avc1.42c028')
  assert.equal(avcCodec(data.buffer), undefined)
  assert.equal(avcCodec(undefined), undefined)
})

test('Original is a true bypass and all encodes respect the source aspect and caps', () => {
  assert.equal(streamProfile(source, original), source)
  for (const [mode, w, h, rate] of [
    ['2160', 1920, 1080, 15],
    ['1080', 1920, 1080, 5],
    ['720', 1280, 720, 2.5],
    ['480', 854, 480, 1],
    ['auto', 1280, 720, 2.5],
  ] as const) {
    const out = streamProfile(source, quality(mode))
    assert.deepEqual([out.width, out.height, out.mbps, out.fps], [w, h, rate, 30])
    assert.equal(out.mime, 'video/mp4; codecs="avc1.420028, mp4a.40.2"')
  }
  const custom = streamProfile(
    { ...source, width: 1080, height: 1920 },
    quality('custom', 480, 1.25),
  )
  assert.deepEqual([custom.width, custom.height, custom.mbps], [480, 854, 1.25])
  assert.equal(streamProfile({ ...source, width: 640, height: 360 }, quality('1080')).width, 640)
  assert.equal(streamProfile({ ...source, mbps: 1 }, quality('auto')).mbps, 0.85)
  for (const rate of [NaN, Infinity, 0, 0.24, 20.1])
    assert.throws(() => quality('custom', 720, rate))
  assert.throws(() => quality('custom', 1440, 2))
})
test('4K preset and custom encode at UHD dimensions with matching level, audio and orientation', () => {
  const uhd = { ...source, width: 3840, height: 2160, mbps: 35 }
  for (const setting of [quality('2160'), quality('custom', 2160, 12.5)]) {
    const out = streamProfile(uhd, setting)
    assert.deepEqual([out.width, out.height, out.fps, out.mbps], [3840, 2160, 30, setting.mbps])
    assert.equal(out.mime, 'video/mp4; codecs="avc1.640033, mp4a.40.2"')
  }
  const portrait = streamProfile(
    { ...uhd, width: 4320, height: 7680, mime: 'video/mp4; codecs="avc1.640034"' },
    quality('2160'),
  )
  assert.deepEqual(
    [portrait.width, portrait.height, portrait.mime],
    [2160, 3840, 'video/mp4; codecs="avc1.640033"'],
  )
  assert.equal(streamProfile(uhd, original), uhd)
  assert.equal(
    streamProfile(uhd, quality('1080')).mime,
    'video/mp4; codecs="avc1.420028, mp4a.40.2"',
  )
})
test('Auto needs sustained pressure, ignores departed and stale peers and steps up slowly', () => {
  const auto = new AutoRate(2.5)
  auto.report('a', 9000, 1, 1, true)
  assert.equal(auto.update(9000), 2.5)
  auto.report('a', 11000, 0.5, 0.9, true)
  auto.report('b', 11000, 15, 10, false)
  const low = auto.update(11000)
  assert.equal(low, 0.7)
  auto.report('a', 13500, 0, 0, true)
  auto.report('a', 15500, 0, 0, true)
  assert.equal(auto.update(15500), low)
  auto.leave('a')
  assert.equal(auto.update(19500), low)
  for (let time = 20000; time <= 40000; time += 2000) auto.report('b', time, 16, 0, false)
  assert.equal(auto.update(40000), low)
  auto.report('b', 42000, 15, 3, false)
  assert.ok(auto.update(42000) > low)
  auto.report('stale', 52000, 0, 0, true)
  auto.report('stale', 54000, 0, 0, true)
  const rate = auto.rate
  assert.equal(auto.update(61000), rate)
})
