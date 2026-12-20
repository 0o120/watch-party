import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectHdr, mapDisplay } from '../src/hdr'
import { quality, streamProfile } from '../src/quality'
import { validState, type Info } from '../src/protocol'

test('PQ and HLG transfer functions identify HDR without treating wide-gamut SDR as HDR', () => {
  assert.deepEqual(detectHdr(16, 9), { transfer: 'pq', primaries: 'bt2020' })
  assert.deepEqual(detectHdr('pq', 'bt2020'), detectHdr('smpte2084', 9))
  assert.deepEqual(detectHdr('hlg', 'bt709'), detectHdr(18, 1))
  assert.deepEqual(detectHdr('arib-std-b67', 12), { transfer: 'hlg', primaries: 'p3' })
  for (const transfer of [1, 2, 14, 15, 'bt709', 'iec61966-2-1', null, undefined])
    assert.equal(detectHdr(transfer, 'bt2020'), undefined)
  assert.equal(mapDisplay('auto', true), false)
  assert.equal(mapDisplay('auto', false), true)
  for (const high of [true, false]) {
    assert.equal(mapDisplay('preserve', high), false)
    assert.equal(mapDisplay('sdr', high), true)
  }
})

test('HDR passthrough keeps the original codec and tone-mapped streams cannot be mapped twice', () => {
  const hdr = detectHdr(16, 9)!
  const source: Info = {
    duration: 120,
    fps: 24,
    width: 3840,
    height: 2160,
    mbps: 20,
    mime: 'video/mp4; codecs="hvc1.2.4.L153.90, mp4a.40.2"',
    hdr,
  }
  const base = {
    v: 1,
    session: 'b'.repeat(32),
    media: 'c'.repeat(32),
    gen: 1,
    seq: 1,
    mode: 'playing',
    t: 0,
    at: 0,
    go: 0,
    rate: 1,
    seeds: [],
    first: 0,
    last: 1,
  }
  const original = streamProfile(source, { ...quality('original'), processing: 'preserve' })
  assert.equal(original.preserve, true)
  assert.equal(original.mime, source.mime)
  assert.ok(validState({ ...base, info: original }))
  for (const mode of ['auto', '2160', '1080', '720', '480', 'custom']) {
    const out = streamProfile(source, quality(mode))
    assert.equal(out.hdr, undefined)
    assert.deepEqual(out.mapped, hdr)
    assert.match(out.mime, /avc1/)
    assert.ok(validState({ ...base, info: out }))
    assert.ok(!validState({ ...base, info: { ...out, hdr } }))
    assert.ok(!validState({ ...base, info: { ...out, preserve: true } }))
  }
  assert.ok(
    !validState({ ...base, info: { ...source, hdr: { transfer: 'bad', primaries: 'bt2020' } } }),
  )
})
