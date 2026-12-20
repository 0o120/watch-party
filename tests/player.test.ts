import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compatible, supportedAudio } from '../src/player'

const info = {
  width: 1920,
  height: 1080,
  fps: 24,
  duration: 20,
  mbps: 5,
  mime: 'video/mp4; codecs="avc1.42c028, mp4a.40.2"',
}

test('player checks both media source APIs and keeps the exact supported MIME', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const fallback = {
    isTypeSupported: (mime: string) =>
      mime === info.mime.replace(', ', ',') || mime === 'audio/mp4; codecs="mp4a.40.2"',
  }
  const scope: Record<string, unknown> = {}
  Object.defineProperty(globalThis, 'window', { value: scope, configurable: true })
  try {
    assert.throws(() => compatible(info, true), /Media Source playback is unavailable/)
    scope.MediaSource = {
      isTypeSupported: (mime: string) => mime === 'video/mp4; codecs="avc1.42c028"',
    }
    scope.ManagedMediaSource = fallback
    assert.deepEqual(supportedAudio(), ['aac'])
    assert.deepEqual(compatible(info, true), {
      Media: fallback,
      mime: info.mime.replace(', ', ','),
    })
    const unsupported = { ...info, mime: info.mime.replace('mp4a.40.2', 'opus') }
    assert.throws(() => compatible(unsupported, true), /audio \(opus\).*1080p/)
    delete scope.MediaSource
    assert.equal(compatible(info, true).Media, fallback)
  } finally {
    if (saved) Object.defineProperty(globalThis, 'window', saved)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
