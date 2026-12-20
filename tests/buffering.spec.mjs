import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { run, frame, advancing, delay, live, number, seek } from './browser.mjs'

// Preserve the actual data channel and decoding. Add propagation delay to
// every send in both directions, without reducing available bandwidth.
const delayed = (context, latency = 45) =>
  context.addInitScript((ms) => {
    const original = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (data) {
      const copy = typeof data === 'string' ? data : data.slice(0)
      setTimeout(() => {
        if (this.readyState === 'open') original.call(this, copy)
      }, window.testLatency ?? ms)
    }
    const metrics = (window.playback = { starts: [], waits: 0 })
    document.addEventListener(
      'playing',
      (event) => {
        const v = event.target
        if (!(v instanceof HTMLVideoElement)) return
        for (let i = 0; i < v.buffered.length; i++)
          if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) >= v.currentTime) {
            metrics.starts.push(v.buffered.end(i) - v.currentTime)
            break
          }
      },
      true,
    )
    document.addEventListener(
      'waiting',
      () => {
        if (metrics.starts.length) metrics.waits++
      },
      true,
    )
  }, latency)

test('the roster distinguishes viewer pings and recovers when latency changes', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Local latency simulation')
  let contexts = 0
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const fast = await join(link, 'Robin', { touch: true, viewport: { width: 320, height: 680 } })
      await fast.tap('#roster summary')
      const name = 'AlexandriaHereWithALongNameToday'
      const slow = await join(link, name)
      const row = (page, name) => page.locator('#people li').filter({ hasText: name })
      for (const p of [h, fast, slow]) {
        await expect(row(p, name).locator('.personHealth')).toHaveText('Poor', { timeout: 10000 })
        await expect(row(p, 'Robin').locator('.personHealth')).toHaveText('Good')
        await expect(row(p, 'Jamie').locator('.personHealth')).toHaveText('Poor')
        const ms = await row(p, name).locator('.ping').innerText()
        expect(parseInt(ms.split(' ')[1])).toBeGreaterThanOrEqual(350)
      }
      await fast.locator('#people').evaluate((el) => (el.scrollTop = el.scrollHeight))
      const before = await fast.locator('#people').evaluate((el) => el.scrollTop)
      expect(before).toBeGreaterThan(0)
      expect(await fast.locator('#people').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      )
      await slow.evaluate(() => (window.testLatency = 0))
      for (const p of [h, fast, slow]) {
        await expect(row(p, name).locator('.personHealth')).toHaveText('Good', { timeout: 10000 })
        await expect(row(p, 'Jamie').locator('.personHealth')).toHaveText('Good')
      }
      expect(await fast.locator('#people').evaluate((el) => el.scrollTop)).toBe(before)
      await slow.click('#leave')
      await expect(row(fast, name)).toHaveCount(0)
      await expect(row(h, name)).toHaveCount(0)
    },
    (context) => (++contexts === 3 ? delayed(context, 400) : undefined),
  )
})

test('connection health detects a high-latency host connection before playback', async ({
  browser,
  baseURL,
}) => {
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { link } = await host()
      const v = await join(link, 'Taylor')
      await expect.poll(() => number(v, 'Clock RTT'), { timeout: 8000 }).toBeGreaterThan(350)
      await expect(v.locator('#health')).toHaveText('Poor')
      await expect(v.locator('#healthReason')).toContainText('to the host')
      console.log('High latency', await v.locator('#healthReason').textContent())
    },
    (context) => delayed(context, 200),
  )
})

test('delayed mobile late join buffers a sustained 8 Mbps stream without stalling', async ({
  browser,
  baseURL,
}) => {
  test.skip(!existsSync('.tmp/long.mp4'), 'Generate the synthetic 1080p fixture first')
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      await h.setInputFiles('#file', '.tmp/long.mp4')
      await h.click('#play')
      await advancing(h, 2.5)
      const v = await join(link, 'Mobile', { touch: true, viewport: { width: 390, height: 844 } })
      await advancing(v, 2.5)
      await h.fill('#message', 'Sound check')
      await h.press('#message', 'Enter')
      await expect(v.locator('#messages')).toContainText('Sound check', { timeout: 2500 })
      const start = await frame(v)
      const rtt = await number(v, 'Clock RTT')
      expect(rtt).toBeGreaterThan(80)
      expect(await number(v, 'Start buffer')).toBeGreaterThanOrEqual(6)
      await delay(17000)
      const end = await frame(v)
      const metrics = await v.evaluate(() => window.playback)
      const buffer = await number(v, 'Buffer')
      console.log('Mobile late join', { rtt, buffer, ...metrics, progress: end.t - start.t })
      expect(metrics.starts[0]).toBeGreaterThan(4.8)
      expect(metrics.waits).toBe(0)
      expect(end.t - start.t).toBeGreaterThan(16)
      expect(buffer).toBeGreaterThan(12)
      expect(buffer).toBeLessThan(30)
      expect(Math.abs((await frame(h)).t - end.t)).toBeLessThan(2.1)

      // An otherwise healthy player slightly behind should keep the scene.
      await v.locator('video').evaluate(
        async (video, hostTime) => {
          video.currentTime = hostTime - 1.5
          await new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }))
          window.corrections = 0
          video.addEventListener('seeking', () => window.corrections++)
        },
        (await frame(h)).t,
      )
      await delay(1500)
      expect(await v.evaluate(() => window.corrections)).toBe(0)
      await h.click('#play')
      await expect(v.locator('#status')).toHaveText('Host paused')
      await expect
        .poll(async () => Math.abs((await frame(h)).t - (await frame(v)).t))
        .toBeLessThan(0.06)
      await seek(h, 140)
      await expect.poll(async () => Math.abs((await frame(v)).t - 140)).toBeLessThan(0.05)
      await h.click('#play')
      await advancing(v, 141)
    },
    delayed,
  )
})
