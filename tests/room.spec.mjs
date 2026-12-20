import { test, expect, chromium } from '@playwright/test'
import { existsSync } from 'node:fs'
import { run, delay, advancing, frame, seek, inSync, live, metric, number } from './browser.mjs'

async function setting(p, id, value = true) {
  await p.click('#roomSettings')
  await p.locator('#' + id).setChecked(value)
  await p.click('#preferences .done')
}

test('viewer controls require a host grant, sync both viewers, and can be revoked', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Jules')
    await h.setInputFiles('#file', '.tmp/sync.mp4')
    await expect(h.locator('#compatibility')).toContainText('All viewers')
    await h.click('#speedTest')
    await expect(h.locator('#speedResult')).toContainText('Mbps', { timeout: 12500 })
    expect(await number(v, 'From host')).toBe(0)
    await expect(v.locator('#transport')).toBeHidden()
    await setting(h, 'viewerControl')
    await expect(v.locator('#transport')).toBeHidden()
    await h.click('#play')
    await advancing(v, 0.3)
    await expect(v.locator('#transport')).toBeVisible()
    const w = await join(link, 'Taylor', { touch: true, viewport: { width: 360, height: 740 } })
    await advancing(w, 0.3)
    await expect(w.locator('#scrub')).toBeVisible()
    await v.click('#play')
    await expect(h.locator('#status')).toHaveText('Paused')
    await seek(w, 41)
    await expect.poll(async () => Math.abs((await frame(h)).t - 41)).toBeLessThan(0.1)
    await inSync([h, v, w])
    await v.click('#play')
    await advancing(w, 41.2)
    await expect(h.locator('#people .reserve').last()).toContainText('buffered')
    await setting(h, 'viewerControl', false)
    for (const guest of [v, w]) {
      await expect(guest.locator('#transport')).toBeHidden()
      await expect(guest.locator('#progress')).toBeVisible()
      await expect(guest.locator('#scrub')).toBeHidden()
      expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await seek(guest, 55)
    }
    await delay(400)
    expect((await frame(h)).t).toBeLessThan(54)
  })
})

test('typing, reactions, fullscreen chat and screen wake lock', async ({ browser, baseURL }) => {
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const v = await join(link, 'Sasha')
      await h.fill('#message', 'typing a secret')
      await expect(v.locator('#typing')).toContainText('Jamie is typing')
      await expect(v.locator('#messages')).not.toContainText('typing a secret')
      await h.fill('#message', '')
      await expect(v.locator('#typing')).toBeEmpty()
      await h.setInputFiles('#file', '.tmp/sync.mp4')
      await h.click('#play')
      await advancing(v, 0.4)
      await expect.poll(() => v.evaluate(() => window.activeLocks)).toBe(1)
      await v.click('#full')
      await h.fill('#message', 'Nice shot!')
      await h.press('#message', 'Enter')
      await expect(v.locator('#overlayChat')).toContainText('Nice shot!')
      await h.click('#react')
      await h.click('#reactions button:nth-child(2)')
      await expect(v.locator('#reactionLayer')).toContainText('😂')
      await v.locator('#film').hover()
      await v.click('#full')
      await setting(v, 'showChat', false)
      await v.click('#full')
      await h.fill('#message', 'Second message')
      await h.press('#message', 'Enter')
      await expect(v.locator('#messages')).toContainText('Second message')
      await expect(v.locator('#overlayChat')).toBeEmpty()
      await h.click('#play')
      await expect.poll(() => v.evaluate(() => window.activeLocks)).toBe(0)
    },
    (c) =>
      c.addInitScript(() => {
        window.activeLocks = 0
        Object.defineProperty(navigator, 'wakeLock', {
          value: {
            request: async () => {
              window.activeLocks++
              const lock = new EventTarget()
              lock.release = async () => {
                window.activeLocks--
                lock.dispatchEvent(new Event('release'))
              }
              return lock
            },
          },
        })
      }),
  )
})

test('queue advances only after Play and the host can resume a reopened file', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join, enter }) => {
    const { h, link } = await host()
    const v = await join(link, 'Lee')
    await h.setInputFiles('#file', ['.tmp/silent.mp4', '.tmp/sync.mp4', '.tmp/sync.mkv'])
    await expect(h.locator('#queueCount')).toHaveText('2')
    await h.click('#queueButton')
    await h.locator('#queueItems button[aria-label^="Move up"]').last().click()
    await expect(h.locator('#queueItems li').first()).toContainText('sync.mkv')
    await h.locator('#queueItems button[aria-label^=Remove]').last().click()
    await h.keyboard.press('Escape')
    expect(await number(v, 'From host')).toBe(0)
    await seek(h, 10.2)
    await h.click('#play')
    await expect(h.locator('#spec')).toContainText('2:00', { timeout: 18000 })
    await advancing(v, 0.5)
    await expect(h.locator('#queueCount')).toBeHidden()
    await seek(h, 32)
    await advancing(v, 32.3)
    await h.click('#play')
    await h.click('#stop')
    await h.reload()
    await enter(h, 'Jamie')
    await h.setInputFiles('#file', '.tmp/sync.mkv')
    await expect(h.locator('#resume')).toContainText('Resume at 0:3')
    expect(await h.evaluate(() => JSON.stringify(localStorage).includes('sync.mkv'))).toBe(false)
    await h.click('#resume')
    await advancing(h, 32.5)
    await setting(h, 'remember', false)
    expect(await h.evaluate(() => localStorage.getItem('wp:positions:1'))).toBeNull()
  })
})
test('multilingual audio, shared MKV text, private SRT and shared VTT survive seeks', async ({
  browser,
  baseURL,
}) => {
  test.skip(!existsSync('.tmp/tracks.mkv'), 'Generate room fixtures first')
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Morgan')
    await h.setInputFiles('#file', '.tmp/tracks.mkv')
    await expect(h.locator('#track')).toBeVisible()
    await expect(h.locator('#track option')).toHaveCount(2)
    await h.click('#cc')
    await h.setInputFiles('#subtitleFile', {
      name: 'private-name.vtt',
      mimeType: 'text/vtt',
      buffer: Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:22.000\nShared line'),
    })
    await h.click('#captionPanel .done')
    await expect(h.locator('#subtitles')).toHaveText('Shared line')
    expect(await number(v, 'From host')).toBe(0)
    await h.click('#play')
    await advancing(v, 0.4)
    await h.click('#play')
    await v.click('#cc')
    await expect(v.locator('#subtitleTrack option')).toHaveCount(3)
    await v.selectOption('#subtitleTrack', { index: 1 })
    await v.click('#captionPanel .done')
    await seek(h, 15)
    await expect(v.locator('#subtitles')).toHaveText('After the seek', { timeout: 9500 })
    await expect(h.locator('#subtitles')).toHaveText('Shared line')
    await v.click('#cc')
    await v.selectOption('#subtitleTrack', { index: 2 })
    await expect(v.locator('#subtitles')).toHaveText('Shared line')
    await v.setInputFiles('#subtitleFile', '.tmp/room.srt')
    await expect(v.locator('#subtitles')).toHaveText('After the seek')
    await v.fill('#subDelay', '3')
    await v.locator('#subDelay').blur()
    await expect(v.locator('#subtitles')).toBeHidden()
    await v.click('#captionPanel .done')
    await h.selectOption('#track', '1')
    await expect(h.locator('#track')).toHaveValue('1')
    await expect(h.locator('#status')).toHaveText('Paused')
    await inSync([h, v])
    await h.click('#play')
    await advancing(v, 15.4)
    expect((await frame(v)).audio).toBeGreaterThan(0)
    const audio = await v.evaluate(async () => {
      const ctx = new AudioContext()
      await ctx.resume()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 8192
      ctx.createMediaElementSource(document.querySelector('video')).connect(analyser)
      analyser.connect(ctx.destination)
      await new Promise((r) => setTimeout(r, 550))
      const bins = new Float32Array(analyser.frequencyBinCount)
      analyser.getFloatFrequencyData(bins)
      return (bins.indexOf(Math.max(...bins)) * ctx.sampleRate) / analyser.fftSize
    })
    expect(Math.abs(audio - 270)).toBeLessThan(15)
    await h.setInputFiles('#file', '.tmp/tracks.mp4')
    await h.selectOption('#track', '1')
    await expect(h.locator('#track')).toHaveValue('1')
    await h.selectOption('#qualityMode', '480')
    await h.click('#play')
    await advancing(v, 0.4)
    expect(await metric(v, 'Stream resolution')).toBe('854 × 480')
  })
})

test('incompatible viewers are identified before Play and changing quality rechecks support', async ({
  browser,
  baseURL,
}) => {
  test.skip(live || !existsSync('.tmp/opus-sdr.mkv'), 'Local incompatible viewer')
  let count = 0
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      await h.setInputFiles('#file', '.tmp/opus-sdr.mkv')
      await expect(h.locator('#status')).toHaveText('Private preview')
      const v = await join(link, 'Casey')
      await expect(h.locator('#people .fit').last()).toHaveText(/Unsupported/)
      await expect(h.locator('#compatibility')).toContainText('720p')
      await setting(h, 'smartBitrate')
      await expect(h.locator('#qualityMode')).toHaveValue('auto')
      await expect(h.locator('#compatibility')).toContainText('All viewers')
      expect(await number(v, 'From host')).toBe(0)
      await setting(h, 'smartBitrate', false)
      await expect(h.locator('#qualityMode')).toHaveValue('720')
      await h.click('#play')
      await advancing(v, 0.3)
    },
    async (c) => {
      if (++count !== 2) return
      await c.addInitScript(() => {
        const check = MediaSource.isTypeSupported.bind(MediaSource)
        MediaSource.isTypeSupported = (mime) => !mime.includes('opus') && check(mime)
      })
    },
  )
})
test('voice is opt-in and push-to-talk sends real audio only while held', async ({ baseURL }) => {
  test.skip(live, 'Use a synthetic microphone only on localhost')
  const browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--disable-background-timer-throttling',
      '--autoplay-policy=no-user-gesture-required',
    ],
  })
  try {
    await run(
      browser,
      baseURL,
      async ({ host, join }) => {
        const { h, link } = await host()
        const v = await join(link, 'Alex')
        await h.click('#dashboardButton')
        await h.click('[data-tab="streams"]')
        await expect(h.locator('#duck')).not.toBeChecked()
        await h.keyboard.press('Escape')
        await h.setInputFiles('#file', '.tmp/sync.mp4')
        await h.click('#play')
        await advancing(v, 0.3)
        await v.click('#voice')
        await h.click('#voice')
        expect(await h.evaluate(() => window.captured)).toBeUndefined()
        await h.click('#enableMic')
        await expect(h.locator('#talk')).toBeVisible({ timeout: 8000 })
        await expect.poll(() => h.evaluate(() => window.captured.enabled)).toBe(false)
        await expect
          .poll(() => v.evaluate(() => !!window.receivedVoice), { timeout: 14000 })
          .toBe(true)
        await h.locator('#talk').hover()
        await h.mouse.down()
        await expect.poll(() => h.evaluate(() => window.captured.enabled)).toBe(true)
        await expect(v.locator('#people')).toContainText('Talking')
        const level = await v.evaluate(async () => {
          const ctx = new AudioContext()
          await ctx.resume()
          const analyser = ctx.createAnalyser()
          ctx.createMediaStreamSource(window.receivedVoice).connect(analyser)
          let level = 0
          for (let i = 0; i < 80; i++) {
            const samples = new Float32Array(2048)
            analyser.getFloatTimeDomainData(samples)
            for (const s of samples) level = Math.max(level, Math.abs(s))
            if (level > 0.01) break
            await new Promise((r) => setTimeout(r, 25))
          }
          return level
        })
        expect(level).toBeGreaterThan(0.001)
        expect(await v.locator('#film').evaluate((el) => el.volume)).toBe(1)
        await h.mouse.up()
        await expect.poll(() => h.evaluate(() => window.captured.enabled)).toBe(false)
        await v.click('#voiceSettings')
        await v.locator('#voiceLevels input').fill('45')
        await expect.poll(() => v.evaluate(() => window.voicePlayer.volume)).toBeCloseTo(0.45, 2)
        await v.click('#voicePanel .done')
        await h.click('#dashboardButton')
        await h.click('[data-tab="streams"]')
        await h.check('#duck')
        await h.keyboard.press('Escape')
        await h.keyboard.down('v')
        await expect.poll(() => v.locator('#film').evaluate((el) => el.volume)).toBeLessThan(0.5)
        await h.keyboard.up('v')
        await expect.poll(() => v.locator('#film').evaluate((el) => el.volume)).toBe(1)
        await inSync([h, v], 0.3)
        await h.click('#voice')
        expect(await h.evaluate(() => window.captured.readyState)).toBe('ended')
        expect(await v.evaluate(() => window.captured)).toBeUndefined()
      },
      (c) =>
        c.addInitScript(() => {
          const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
          navigator.mediaDevices.getUserMedia = async (constraints) => {
            if (constraints.video) throw new Error('Unexpected camera access')
            const stream = await gum(constraints)
            window.captured = stream.getAudioTracks()[0]
            return stream
          }
          const proto = HTMLMediaElement.prototype
          const orig = Object.getOwnPropertyDescriptor(proto, 'srcObject')
          Object.defineProperty(proto, 'srcObject', {
            ...orig,
            set(stream) {
              if (this.tagName === 'AUDIO' && stream) {
                window.receivedVoice = stream
                window.voicePlayer = this
              }
              orig.set.call(this, stream)
            },
          })
        }),
    )
  } finally {
    await browser.close()
  }
})
