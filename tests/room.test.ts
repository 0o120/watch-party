import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSubtitles, Captions, plainText } from '../src/captions'
import { movieKey } from '../src/library'
import { readReport } from '../src/diagnostics'
import { recommended } from '../src/preflight'
import { validState, token } from '../src/protocol'

test('subtitle formats are text-only, bounded, timed and kept in a short window', () => {
  const srt = parseSubtitles(
    '1\r\n00:00:05,250 --> 00:00:08,840\r\n<b>Hi</b>\r\nthere\r\n\r\n2\r\n00:01:03,200 --> 00:01:09,400\r\nLater',
  )
  assert.deepEqual(srt[0], { start: 5.25, end: 8.84, text: 'Hi\nthere' })
  const vtt = parseSubtitles(
    'WEBVTT\n\n00:01.010 --> 00:02.000 align:start\n<i>Here &amp; there</i>',
  )
  assert.equal(vtt[0].text, 'Here & there')
  assert.throws(() => parseSubtitles('no timing'))
  assert.equal(plainText('{\\b1}hey\\Nthere'), 'hey\nthere')
  const cc = new Captions()
  cc.local = [{ id: 'ext-' + token(), label: 'English', cues: srt }]
  const v = new Captions()
  v.receive(cc.window(5))
  assert.equal(v.remote[0].cues.length, 1)
  v.selected = v.remote[0].id
  assert.equal(v.text(6), 'Hi\nthere')
  v.offset = 2
  assert.equal(v.text(6), '')
  assert.equal(v.text(8), 'Hi\nthere')
  v.receive([{ id: 'mkv-2', label: 'x', cues: [{ text: 'bad', start: 5, end: 1 }] }])
  assert.equal(v.text(8), 'Hi\nthere')
  v.reset()
  assert.equal(v.text(8), '')
})
test('playback position keys depend on contents and size, never a raw file or URL', async () => {
  const id = await movieKey(new File(['test'], 'private.mkv'))
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.equal(id, await movieKey(new File(['test'], 'renamed.mkv')))
  assert.notEqual(id, await movieKey(new File(['other'], 'private.mkv')))
})
test('buffer reports and playback grants have bounded representations', () => {
  assert.equal(readReport({ label: 'Good', ping: 1, buffer: 9.8, stalled: false }, 3)?.buffer, 9.8)
  for (const buffer of [-1, Infinity, '2', 121])
    assert.equal(readReport({ label: 'Good', ping: 5, buffer }, 3), undefined)
  const state = {
    v: 1,
    session: token(),
    media: '',
    mode: 'idle',
    t: 0,
    at: 0,
    gen: 0,
    seq: 0,
    rate: 1,
    go: 0,
    seeds: [],
    info: null,
    first: 0,
    last: 0,
  }
  assert.equal(validState({ ...state, control: token() }), true)
  assert.equal(validState({ ...state, control: true }), false)
  assert.equal(validState({ ...state, holding: 'true' }), false)
})
test('bandwidth advice reserves headroom for audio and variable delivery', () => {
  assert.equal(recommended(12, 2), 'Original quality')
  assert.equal(recommended(12, 20), '1080p')
  assert.equal(recommended(4.5, 12), '720p')
  assert.equal(recommended(2, 12), '480p')
  assert.match(recommended(0.9, 12), /Auto/)
})
