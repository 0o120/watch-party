import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { run, live, frame, seek, number, advancing, sound, inSync, delay } from './browser.mjs'

const size = (p) => p.locator('video').evaluate((v) => [v.videoWidth, v.videoHeight])
async function waitSize(p, w, h) {
  await expect.poll(() => size(p), { timeout: 17000 }).toEqual([w, h])
}

test('2160p 4K preset and Custom play real UHD frames with sound', async ({ browser, baseURL }) => {
  test.skip(!existsSync('.tmp/uhd.mp4'), 'Generate the UHD test source')
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host(),
      v = await join(link, 'Robin', { touch: true, viewport: { width: 390, height: 844 } })
    await h.setInputFiles('#file', '.tmp/uhd.mp4')
    await expect(h.locator('#qualityMode')).toHaveValue('original')
    await h.selectOption('#qualityMode', '2160')
    await expect(h.locator('#qualityHint')).toContainText('3840 × 2160 · 15 Mbps')
    expect(await number(v, 'From host')).toBe(0)
    const start = Date.now()
    await h.click('#play')
    await advancing(v, 0.5)
    await waitSize(h, 3840, 2160)
    await waitSize(v, 3840, 2160)
    const startup = Date.now() - start
    const before = await frame(v)
    const peak = await sound(v)
    expect(peak).toBeGreaterThan(0.001)
    await advancing(v, 8)
    await inSync([h, v], 0.25)
    const after = await frame(v)
    const rate = await number(h, 'Encoded stream')
    console.log('UHD preset', {
      startup,
      rate,
      peak,
      frames: after.frames - before.frames,
      buffer: after.end - after.t,
    })
    expect(after.frames - before.frames).toBeGreaterThan(140)
    expect(rate).toBeGreaterThan(1)
    expect(rate).toBeLessThan(18)
    await h.click('#play')
    await expect(v.locator('#status')).toHaveText('Host paused')
    await h.selectOption('#qualityMode', 'custom')
    await h.selectOption('#qualitySize', '2160')
    await h.fill('#qualityRate', '10')
    await h.click('#applyQuality')
    await expect(h.locator('#qualityHint')).toContainText('3840 × 2160 · 10 Mbps')
    await inSync([h, v], 0.05)
    await h.click('#play')
    await advancing(v, 11)
    await waitSize(v, 3840, 2160)
    const custom = await number(h, 'Encoded stream')
    console.log('UHD custom Mbps', custom)
    expect(custom).toBeGreaterThan(1)
    expect(custom).toBeLessThan(rate)
    await h.click('#stop')
    await expect.poll(() => number(v, 'Cached')).toBe(0)
  })
})
test('broadcast quality keeps local detail and returns to Original mid-film', async ({
  browser,
  baseURL,
}) => {
  test.skip(!existsSync('.tmp/long.mp4'), 'Generate the 1080p test source')
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host(),
      a = await join(link, 'Morgan')
    await h.setInputFiles('#file', '.tmp/long.mp4')
    await expect(h.locator('#qualityMode')).toHaveValue('original')
    await expect(a.locator('#quality')).toBeHidden()
    await h.selectOption('#qualityMode', '720')
    await seek(h, 34)
    await delay(400)
    expect(await number(a, 'From host')).toBe(0)
    await h.click('#play')
    await advancing(a, 34.5)
    await waitSize(h, 1920, 1080)
    await waitSize(a, 1280, 720)
    await inSync([h, a])
    const peaks = await Promise.all([h, a].map(sound))
    expect(Math.min(...peaks)).toBeGreaterThan(0.001)
    const rate = await number(h, 'Encoded stream')
    console.log('720p measured Mbps with audio', rate, 'audio peaks', peaks)
    expect(rate).toBeGreaterThan(0.2)
    expect(rate).toBeLessThan(4)
    const b = await join(link, 'Rae')
    await advancing(b, 34.5)
    await waitSize(b, 1280, 720)
    await seek(h, 142)
    await Promise.all([a, b].map((p) => advancing(p, 142.2)))
    await inSync([h, a, b])
    for (const p of [a, b])
      await expect.poll(() => number(p, 'Peer bytes appended')).toBeGreaterThan(0)
    await h.click('#play')
    await expect(a.locator('#status')).toHaveText('Host paused')
    await inSync([h, a, b], 0.04)
    const at = (await frame(h)).t
    await h.selectOption('#qualityMode', 'original')
    await h.click('#applyQuality')
    await waitSize(a, 1920, 1080)
    await inSync([h, a, b], 0.04)
    expect(Math.abs((await frame(h)).t - at)).toBeLessThan(0.05)
    await h.click('#play')
    await advancing(a, at + 0.5)
    await h.click('#stop')
    await expect.poll(() => number(a, 'Cached')).toBe(0)
  })
})

test('MKV custom bitrate, 480p live switch and source replacement', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Local fixtures')
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host(),
      v = await join(link, 'Kit')
    await h.setInputFiles('#file', '.tmp/sync.mkv')
    await h.selectOption('#qualityMode', 'custom')
    await h.selectOption('#qualitySize', '480')
    await h.fill('#qualityRate', '0')
    await expect(h.locator('#play')).toBeDisabled()
    await h.fill('#qualityRate', '0.65')
    await h.click('#play')
    await advancing(v, 0.5)
    await waitSize(v, 854, 480)
    await waitSize(h, 1280, 720)
    expect((await frame(v)).audio).toBeGreaterThan(0)
    const low = await number(h, 'Encoded stream')
    await h.selectOption('#qualityMode', '480')
    await h.click('#applyQuality')
    await expect(h.locator('#qualityHint')).toContainText('1 Mbps')
    await advancing(v, 3)
    await inSync([h, v])
    console.log('MKV custom and 480p Mbps', low, await number(h, 'Encoded stream'))
    expect(low).toBeLessThan(1.2)
    await h.setInputFiles('#file', '.tmp/silent.mp4')
    await expect(h.locator('#qualityMode')).toHaveValue('original')
    await h.selectOption('#qualityMode', '1080')
    await h.click('#play')
    await advancing(v, 0.5)
    await waitSize(v, 1280, 720)
    expect((await frame(v)).audio).toBe(0)
    await seek(h, 10.8)
    await expect(h.locator('#status')).toHaveText('Ended', { timeout: 12000 })
    await h.click('#play')
    await advancing(v, 0.25)
    expect((await frame(v)).t).toBeLessThan(5)
  })
})

test('Original stays available when the host lacks WebCodecs', async ({ browser, baseURL }) => {
  test.skip(live, 'Simulated unsupported device')
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host(),
        a = await join(link, 'Terry')
      await h.setInputFiles('#file', '.tmp/sync.mp4')
      await expect(h.locator('#qualityHint')).toContainText('WebCodecs')
      expect(await h.locator('#qualityMode option:disabled').count()).toBe(6)
      await h.click('#play')
      await advancing(a, 0.3)
    },
    (c) =>
      c.addInitScript(() => Object.defineProperty(window, 'VideoEncoder', { value: undefined })),
  )
})
