import { test, expect } from '@playwright/test'
import { advancing, delay, frame, inSync, live, number, run, seek, sound } from './browser.mjs'

test('MKV streaming, private preview, sound, seeks and viewer forwarding', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const a = await join(link, 'Alice')
    await expect(h.locator('#file')).toHaveAttribute('accept', /\.mkv/)
    await h.setInputFiles('#file', '.tmp/sync.mkv')
    await expect(h.locator('#status')).toHaveText('Private preview', { timeout: 12000 })
    await expect(h.locator('#spec')).toContainText('avc1')
    await seek(h, 31.3)
    await expect.poll(async () => Math.abs((await frame(h)).t - 31.3)).toBeLessThan(0.04)
    expect((await frame(h)).start).toBeGreaterThan(28)
    expect(await number(a, 'From host')).toBe(0)
    await h.click('#play')
    await advancing(a, 31.8)
    const levels = await Promise.all([h, a].map(sound))
    expect(Math.min(...levels)).toBeGreaterThan(0.001)
    await inSync([h, a])
    await seek(h, 80.25)
    await advancing(a, 80.5)
    const b = await join(link, 'Bob')
    await advancing(b, 80.5)
    const pages = [h, a, b]
    await expect(a.locator('#count')).toHaveText('3', { timeout: 12000 })
    await h.click('#play')
    await expect(b.locator('#status')).toHaveText('Host paused')
    await inSync(pages, 0.04)
    await seek(h, 12.1)
    for (const p of pages)
      await expect.poll(async () => Math.abs((await frame(p)).t - 12.1)).toBeLessThan(0.04)
    await h.click('#play')
    await Promise.all(pages.map((p) => advancing(p, 16.4)))
    await inSync(pages)
    const peers = await Promise.all([a, b].map((p) => number(p, 'Peer bytes appended')))
    expect(Math.min(...peers)).toBeGreaterThan(0)
    const times = await Promise.all(pages.map(frame))
    console.log(
      'MKV audio peaks, peer bytes appended and player times',
      levels,
      peers,
      times.map((x) => x.t),
    )
    expect(times.every((f) => f.frames > 100 && f.audio > 0 && f.end < 48)).toBeTruthy()
    await h.click('#stop')
    for (const p of pages) await expect.poll(() => number(p, 'Cached')).toBe(0)
  })
})

test('MKV alternate audio, short tail, silent video, replacement and malformed input', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Local fixtures')
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const a = await join(link, 'Avery')
    await h.setInputFiles('#file', '.tmp/alternate.mkv')
    await expect(h.locator('#spec')).toContainText('mp4a.40.2')
    await h.click('#play')
    await advancing(a, 0.4)
    expect((await frame(a)).audio).toBeGreaterThan(0)
    await seek(h, 10.6)
    await expect(h.locator('#status')).toHaveText('Ended', { timeout: 10000 })
    await h.click('#play')
    await advancing(a, 0.3)
    expect((await frame(a)).t).toBeLessThan(4)
    for (const path of ['.tmp/silent.mp4', '.tmp/silent.mkv']) {
      await h.setInputFiles('#file', path)
      await expect(h.locator('#status')).toHaveText('Private preview')
      await h.click('#play')
      await advancing(a, 0.4)
      await inSync([h, a])
      expect((await frame(a)).audio).toBe(0)
    }
    await h.setInputFiles('#file', {
      name: 'broken.mkv',
      mimeType: 'video/x-matroska',
      buffer: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x81]),
    })
    await expect(h.locator('#warning')).toBeVisible()
    await expect(a.locator('#waiting')).toBeVisible()
    await delay(400)
    expect(await number(a, 'Cached')).toBe(0)
  })
})
