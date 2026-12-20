import { test, expect, webkit } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { run, advancing, frame, inSync, metric, sound, seek, live } from './browser.mjs'

const mac = process.env.MAC_WEBKIT === '1'
const sdr = mac || process.env.CHECK_DECODER === '1'
const fixture = sdr ? '.tmp/opus-sdr.mkv' : '.tmp/opus-hdr.mkv'

// Leave the WebKit player's normal audio route intact. Copy the received
// AAC to an M4A container without re-encoding, then decode both channels in
// the viewer using an offline context (CI has no physical audio output).
async function receivedSound(page) {
  const state = await page.locator('#film').evaluate((video) => ({
    enabled: video.audioTracks?.[0]?.enabled,
    bytes: video.webkitAudioDecodedByteCount,
    muted: video.muted,
    volume: video.volume,
  }))
  console.log('Viewer audio track', state)
  if (mac) expect(state.enabled).toBe(true)
  expect(state.muted).toBe(false)
  expect(state.volume).toBeGreaterThan(0)
  const chunks = await page.evaluate(() => window.receivedFragments)
  expect(chunks.length).toBeGreaterThanOrEqual(2)
  const path = test.info().outputPath('received.m4a')
  try {
    const result = spawnSync(
      'ffmpeg',
      ['-loglevel', 'error', '-y', '-i', 'pipe:0', '-map', '0:a:0', '-c:a', 'copy', path],
      { input: Buffer.concat(chunks) },
    )
    expect(result.status, result.stderr?.toString()).toBe(0)
    const peaks = await page.evaluate(
      async (bytes) => {
        const ctx = new OfflineAudioContext(2, 1, 48000)
        const audio = await ctx.decodeAudioData(bytes.buffer)
        return Array.from({ length: audio.numberOfChannels }, (_, i) => {
          let peak = 0
          for (const value of audio.getChannelData(i)) peak = Math.max(peak, Math.abs(value))
          return peak
        })
      },
      new Uint8Array(readFileSync(path)),
    )
    expect(peaks.length).toBe(2)
    console.log('Received AAC channel peaks', peaks)
    return Math.min(...peaks)
  } finally {
    if (existsSync(path)) unlinkSync(path)
  }
}
for (const software of [false, true]) {
  test(
    'Safari compatibility with ' +
      (sdr ? 'SDR' : 'HDR') +
      ' and Opus via ' +
      (software ? 'software' : 'default') +
      ' AAC',
    async ({ browser, baseURL }) => {
      test.skip(!mac && !existsSync(fixture), 'Run npm run fixture:opus first')
      test.skip(software && (live || mac), 'Local encoder fallback test')
      // The primary fixture uses Chrome. Do not pass its browser channel
      // or command-line flags to the independent WebKit process.
      const viewer = mac ? await webkit.launch({ channel: undefined, args: [] }) : undefined
      let count = 0
      try {
        await run(
          browser,
          baseURL,
          async ({ host, join }) => {
            const { h, link } = await host()
            const v = await join(link, 'Lee', { browser: viewer })
            if (mac)
              console.log(
                'WebKit joined. Media Source support',
                await v.evaluate(() => ({
                  mse: typeof window.MediaSource,
                  managed: typeof window.ManagedMediaSource,
                  opus: window.MediaSource?.isTypeSupported(
                    'video/mp4; codecs="avc1.420028, opus"',
                  ),
                  aac: window.MediaSource?.isTypeSupported(
                    'video/mp4; codecs="avc1.42c028, mp4a.40.2"',
                  ),
                })),
              )
            await h.setInputFiles('#file', fixture)
            await expect(h.locator('#spec')).toContainText(', opus', { timeout: 14000 })
            if (!sdr) await expect(h.locator('#hdrHint')).toContainText('PQ')
            if (!mac) {
              // An unsupported original should explain the problem. A change in
              // broadcast quality must recover the existing room without a reload.
              await h.click('#play')
              await expect(v.locator('#warning')).toContainText('audio (opus)', { timeout: 12000 })
              await expect(v.locator('#warning')).toContainText('1080p')
            }
            await h.selectOption('#qualityMode', '1080')
            if (!sdr) await h.selectOption('#hdrMode', 'sdr')
            await h.click(mac ? '#play' : '#applyQuality')
            await expect(h.locator('#qualityHint')).toContainText('stereo AAC')
            await expect
              .poll(() => metric(v, 'Stream codecs'), { timeout: 20000 })
              .toMatch(/^avc1\.[\da-f]{6}, mp4a\.40\.2$/i)
            await expect(v.locator('#warning')).not.toContainText('cannot play')
            if (mac) {
              await expect
                .poll(
                  async () => (await v.locator('#allow').isVisible()) || !(await frame(v)).paused,
                  { timeout: 20000 },
                )
                .toBe(true)
              if (await v.locator('#allow').isVisible()) await v.click('#allow')
            }
            await advancing(v, 0.4)
            if (!sdr) await expect(v.locator('#localColor')).toContainText('SDR by host')
            expect(await v.locator('#film').evaluate((x) => [x.videoWidth, x.videoHeight])).toEqual(
              [1920, 1080],
            )
            const level = sdr ? await receivedSound(v) : await sound(v)
            expect(level).toBeGreaterThan(0.005)
            await advancing(v, 3.2)
            await inSync([h, v], 0.3)
            // A short replay starts at the earliest available frame of
            // the transcoded stream, even when less than ten seconds exist.
            await v.click('#replay')
            await v.click('#back10')
            await advancing(v, 0.3)
            expect((await frame(h)).t - (await frame(v)).t).toBeGreaterThan(2)
            await v.click('#jumpLive')
            await inSync([h, v], 0.3)
            const codecs = await metric(v, 'Stream codecs')
            console.log(
              'Viewer',
              mac ? 'macOS WebKit' : 'Opus restricted',
              codecs,
              'center tone peak',
              level,
            )
            await seek(h, 11)
            await advancing(v, 11.5)
            await inSync([h, v], 0.3)
            expect(await metric(v, 'Stream codecs')).toMatch(/mp4a\.40\.2/)
            await h.click('#stop')
            await expect(v.locator('#waiting')).toBeVisible()
          },
          async (context) => {
            const host = ++count === 1
            if (sdr && !host) {
              await context.addInitScript(() => {
                const append = SourceBuffer.prototype.appendBuffer
                window.receivedFragments = []
                SourceBuffer.prototype.appendBuffer = function (data) {
                  const result = append.call(this, data)
                  if (window.receivedFragments.length < 3)
                    window.receivedFragments.push(new Uint8Array(data))
                  return result
                }
              })
            }
            if (mac) {
              // Report state transitions only. Keep SDPs, candidates, peer
              // addresses and invite fragments out of the workflow logs.
              context.on('page', (page) =>
                page.on('console', (m) => {
                  if (
                    /^RTC (new|connecting|connected|disconnected|failed|closed|relay|gathered)$/.test(
                      m.text(),
                    )
                  )
                    console.log(host ? 'Host' : 'Viewer', m.text())
                }),
              )
              await context.addInitScript((relay) => {
                const Peer = window.RTCPeerConnection
                window.RTCPeerConnection = class extends Peer {
                  constructor(config) {
                    super(relay ? { ...config, iceTransportPolicy: 'relay' } : config)
                    this.addEventListener('icecandidate', (event) => {
                      if (!event.candidate) console.log('RTC gathered')
                      else if (event.candidate.type === 'relay') console.log('RTC relay')
                    })
                    const log = () => console.log('RTC ' + this.connectionState)
                    this.addEventListener('connectionstatechange', log)
                    log()
                  }
                }
              }, !!process.env.MAC_TURN_PASSWORD)
            }
            if (host && software) {
              await context.route('**/assets/encode.worker-*.js', async (route) => {
                const response = await route.fetch()
                await route.fulfill({
                  response,
                  body:
                    'Object.defineProperty(globalThis,"AudioEncoder",{value:undefined});\n' +
                    (await response.text()),
                })
              })
            }
            if (!host && !mac) {
              await context.addInitScript(() => {
                const check = MediaSource.isTypeSupported.bind(MediaSource)
                MediaSource.isTypeSupported = (mime) => !/opus/i.test(mime) && check(mime)
              })
            }
          },
        )
      } finally {
        await viewer?.close()
      }
    },
  )
}
