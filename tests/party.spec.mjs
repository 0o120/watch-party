import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import {
  run,
  live,
  clip,
  delay,
  advancing,
  number,
  metric,
  frame,
  inSync,
  seek,
  sound,
} from './browser.mjs'

test('published path, direct invite, chat, preview, video and sound', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join, assets }) => {
    const { h, link } = await host()
    const v = await join(link, 'Robin', { refresh: true })
    await h.fill('#message', 'Hello <em>friends</em> 🍿')
    await h.press('#message', 'Enter')
    await expect(v.locator('#messages')).toContainText('Hello <em>friends</em> 🍿')
    await expect(v.locator('#messages em')).toHaveCount(0)
    await v.fill('#message', 'Ready!')
    await v.press('#message', 'Enter')
    await expect(h.locator('#messages')).toContainText('Ready!')
    await h.setInputFiles('#file', clip)
    await expect(h.locator('#status')).toHaveText('Private preview')
    await delay(700)
    expect(await number(v, 'From host')).toBe(0)
    await h.click('#play')
    await Promise.all([h, v].map((p) => advancing(p, 0.5)))
    const before = await Promise.all([h, v].map(frame))
    const pcm = await Promise.all([h, v].map(sound))
    const after = await Promise.all([h, v].map(frame))
    console.log(
      'Audio peak and decoded frames',
      pcm,
      after.map((f) => f.frames),
      [...assets],
    )
    for (let i = 0; i < 2; i++) {
      expect(pcm[i]).toBeGreaterThan(0.001)
      expect(after[i].frames - before[i].frames).toBeGreaterThan(20)
      expect(after[i].audio).toBeGreaterThan(0)
    }
    expect(await number(v, 'From host')).toBeGreaterThan(100000)
    for (const kind of ['css', 'js', 'svg', 'woff2', 'webp']) expect(assets.has(kind)).toBe(true)
    await expect(v.locator('#transport')).toBeHidden()
    await h.click('#play')
    await expect(v.locator('#status')).toHaveText('Host paused')
    await inSync([h, v], 0.05)
    await h.click('#stop')
    await expect(v.locator('#waiting')).toBeVisible()
    await expect(v.locator('#messages')).toContainText('Ready!')
    await h.click('#leave')
    await h.click('#end')
    await expect(v.locator('#entryMessage')).toContainText('ended the room')
    await expect(v.locator('#messages')).toBeEmpty()
  })
})

test('compact invite works via clipboard and paste after recreating a room', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, enter, open }) => {
    const { h, link: first } = await host()
    await h.click('#leave')
    await h.click('#end')
    await enter(h, 'Jamie')
    // Exercise the normal copy path without writing a real system clipboard.
    await h.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (value) => (window.copied = value) },
      })
    })
    await h.click('#copy')
    await expect(h.locator('#copy')).toContainText('Copied!')
    const link = await h.evaluate(() => window.copied)
    expect(link.startsWith(baseURL + '#')).toBe(true)
    expect(link.length).toBe(first.length)
    expect(link.slice(-44, -22) !== first.slice(-44, -22)).toBe(true)
    expect(link.slice(-22) !== first.slice(-22)).toBe(true)
    const v = await open()
    await v.click('#join')
    await v.fill('#link', link)
    await enter(v, 'Taylor')
    expect(v.url() === link).toBe(true)
    await expect(v.locator('#owner')).toHaveText('Jamie', { timeout: live ? 35000 : 14000 })
    await v.fill('#message', 'Found the new room')
    await v.press('#message', 'Enter')
    await expect(h.locator('#messages')).toContainText('Found the new room')
  })
})

test.describe('local production build', () => {
  test.skip(live, 'Synthetic live smoke test only')
  test('real three-player distribution and 60 seconds of independent drift samples', async ({
    browser,
    baseURL,
  }) => {
    await run(browser, baseURL, async ({ host, join }) => {
      const { h, link } = await host()
      const a = await join(link, 'Alex')
      const b = await join(link, 'Sam')
      const pages = [h, a, b]
      await expect(a.locator('#count')).toHaveText('3', { timeout: 10000 })
      await h.setInputFiles('#file', process.env.STEADY_MKV === '1' ? '.tmp/sync.mkv' : clip)
      await h.click('#play')
      await Promise.all(pages.map((p) => advancing(p, 0.4)))
      for (const p of pages)
        await p.evaluate(() => {
          window.stalls = 0
          document.querySelector('video').addEventListener('waiting', () => window.stalls++)
        })
      const errors = [[], []]
      const start = Date.now()
      do {
        const [host, ...guests] = await Promise.all(pages.map(frame))
        for (const [i, guest] of guests.entries()) {
          // Match the separately sampled player times on the wall clock.
          const dt = guest.wall - host.wall
          if (Math.abs(dt) < 50) errors[i].push(Math.abs(1000 * (guest.t - host.t) - dt))
        }
        await delay(240)
      } while (Date.now() - start < 60500)
      const p95 = errors.map((list) => list.sort((a, b) => a - b)[Math.floor(0.95 * list.length)])
      const stalls = await Promise.all(pages.map((p) => p.evaluate(() => window.stalls)))
      const counts = []
      for (const p of [a, b])
        counts.push({
          host: await number(p, 'From host'),
          guest: await number(p, 'From viewers'),
          forwarded: await number(p, 'Forwarded'),
          appended: await number(p, 'Peer bytes appended'),
          first: await metric(p, 'First peer block'),
          retries: await number(p, 'Retries'),
        })
      const upload = await number(h, 'Sent')
      console.log(
        'Steady',
        JSON.stringify({
          p95,
          stalls,
          samples: errors.map((a) => a.length),
          counts,
          upload,
          independent: counts.reduce((s, c) => s + c.host + c.guest, 0),
        }),
      )
      for (const sample of errors) expect(sample.length).toBeGreaterThan(190)
      expect(Math.max(...p95)).toBeLessThan(250)
      expect(Math.max(...stalls)).toBe(0)
      for (const c of counts) {
        expect(c.forwarded).toBeGreaterThan(65536)
        expect(c.appended).toBeGreaterThan(65536)
        expect(c.first).toContain(' B ')
        expect(parseFloat(c.first.split('–')[1])).toBeLessThan((await frame(h)).t)
      }
      expect(upload).toBeLessThan(0.87 * counts.reduce((s, c) => s + c.host + c.guest, 0))
    })
  })

  test('seek, late join, replay, metered mode, replacement, autoplay and leave', async ({
    browser,
    baseURL,
  }) => {
    await run(browser, baseURL, async ({ host, join }) => {
      const { h, link } = await host()
      const v = await join(link, 'A very long guest name for chat', {
        block: true,
        viewport: { width: 390, height: 844 },
      })
      await h.setInputFiles('#file', clip)
      await h.click('#play')
      await v.click('#allow')
      await advancing(v, 0.5)
      let start = Date.now()
      await seek(h, 80)
      await advancing(v, 80.1)
      await inSync([h, v])
      const seekMs = Date.now() - start
      const w = await join(link, 'Morgan')
      await advancing(w, 80)
      start = Date.now()
      await h.click('#play')
      await expect(w.locator('#status')).toHaveText('Host paused')
      await inSync([h, v, w], 0.04)
      const pauseMs = Date.now() - start
      // Identical clocks can still leave adjacent frames on the compositor.
      // Compare decoded pixels locally without writing video frames to disk.
      await expect
        .poll(async () => {
          const frames = await Promise.all(
            [h, v, w].map((p) =>
              p.locator('video').evaluate(async (video) => {
                const canvas = document.createElement('canvas')
                canvas.width = 640
                canvas.height = 360
                const ctx = canvas.getContext('2d')
                ctx.drawImage(video, 0, 0, 640, 360)
                const data = ctx.getImageData(0, 0, 640, 360).data
                return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)))
              }),
            ),
          )
          return new Set(frames.map((f) => f.join(','))).size
        })
        .toBe(1)
      const paused = await Promise.all([h, v, w].map(frame))
      console.log(
        'Pause and seek',
        pauseMs,
        seekMs,
        'frame indices',
        paused.map((f) => Math.floor(f.t * 30)),
      )
      await seek(h, 12)
      await expect.poll(async () => Math.abs((await frame(v)).t - 12)).toBeLessThan(0.05)
      await inSync([h, v, w], 0.04)
      await h.click('#play')
      await advancing(w, 13)
      await expect.poll(() => number(w, 'Forwarded')).toBeGreaterThan(0)
      await v.click('#chatTitle')
      await w.fill('#message', 'one two three')
      await w.press('#message', 'Enter')
      await expect(v.locator('#unread')).toHaveText('1')
      await v.click('#chatTitle')
      await expect(v.locator('#messages')).toContainText('one two three')
      await v.setViewportSize({ width: 844, height: 390 })
      for (const size of [
        { width: 844, height: 390 },
        { width: 360, height: 780 },
        { width: 320, height: 650 },
      ]) {
        await v.setViewportSize(size)
        expect(
          await v.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        ).toBeTruthy()
      }
      await v.uncheck('#forwarding')
      await w.click('#leave')
      await advancing(v, 15)
      await seek(h, 118)
      await expect(h.locator('#status')).toHaveText('Ended', { timeout: 12000 })
      await h.click('#play')
      await advancing(v, 0.25)
      expect((await frame(v)).t).toBeLessThan(5)
      await h.setInputFiles('#file', '.tmp/silent.mp4')
      await expect(v.locator('#waiting')).toBeVisible()
      await h.click('#play')
      await advancing(v, 0.5)
      await expect.poll(() => number(v, 'Cached')).toBeGreaterThan(0)
      await h.click('#stop')
      await expect.poll(() => number(v, 'Cached')).toBe(0)
      await h.setInputFiles('#file', {
        name: 'broken.mp4',
        mimeType: 'video/mp4',
        buffer: Buffer.from('invalid'),
      })
      await expect(h.locator('#warning')).toContainText(/MP4|video/)
    })
  })

  test('wrong secret, isolation and invalid paste', async ({ browser, baseURL }) => {
    await run(browser, baseURL, async ({ host, open, enter }) => {
      const { h, link } = await host()
      const wrong = await open(link.slice(0, -1) + (link.endsWith('A') ? 'Q' : 'A'))
      await expect(wrong.locator('#start')).toContainText('Join & watch')
      await enter(wrong, 'Wrong key')
      const other = await open()
      await other.click('#join')
      await other.fill('#link', 'https://example.org/')
      await other.fill('#name', 'Stranger')
      await other.click('#start')
      await expect(other.locator('#entryMessage')).toContainText('complete invite')
      await other.click('#back')
      await enter(other, 'Another host')
      await delay(2800)
      for (const p of [h, other, wrong]) await expect(p.locator('#count')).toHaveText('1')
    })
  })

  for (const [mode, second] of [
    ['long', 148],
    ['uhd', 10],
  ]) {
    test(
      mode + ' progressive reading, eviction and bounded seeks',
      async ({ browser, baseURL }) => {
        test.skip(!existsSync('.tmp/' + mode + '.mp4'), 'Generate this optional fixture first')
        await run(browser, baseURL, async ({ host, join }) => {
          const { h, link } = await host()
          const v = await join(link, 'Taylor')
          await h.setInputFiles('#file', '.tmp/' + mode + '.mp4')
          const started = Date.now()
          await h.click('#play')
          await advancing(v, 0.5)
          const firstMs = Date.now() - started
          await advancing(v, mode === 'long' ? 15 : 4)
          const before = await frame(v)
          console.log(
            mode,
            'startup ms',
            firstMs,
            'window',
            before.start,
            before.end,
            'rate',
            await metric(v, 'Download'),
            'bytes',
            await number(v, 'From host'),
          )
          if (mode === 'long') expect(before.start).toBeGreaterThan(0)
          await h.click('#play')
          await inSync([h, v])
          await delay(2600)
          const settled = await number(h, 'Sent')
          await delay(1400)
          expect(await number(h, 'Sent')).toBe(settled)
          await seek(h, second)
          await expect
            .poll(async () => Math.abs((await frame(v)).t - second), { timeout: 10000 })
            .toBeLessThan(0.1)
          await h.click('#play')
          await advancing(v, second + 0.5)
          if (mode === 'long') {
            const w = await join(link, 'Late viewer')
            await advancing(w, second)
            await inSync([h, v, w])
            expect((await frame(w)).start).toBeGreaterThan(second - 3)
          }
        })
      },
    )
  }
})
