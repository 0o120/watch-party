import { test, expect } from '@playwright/test'
import { run, live, advancing, delay, frame } from './browser.mjs'

const viewport = { width: 844, height: 390 }

test('fullscreen viewer gets a full-size picture and tap-to-reveal controls', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Casey', { touch: true, viewport })
    const bar = v.locator('#controls')
    await h.setInputFiles('#file', '.tmp/sync.mp4')
    await h.click('#play')
    await advancing(v, 0.3)
    await v.tap('#full')
    await expect(v.locator('#full')).toHaveAttribute('aria-label', 'Exit fullscreen')
    await expect(bar).toBeVisible()
    const size = await v.locator('#film').boundingBox()
    expect(size.height).toBeGreaterThanOrEqual(viewport.height - 1)
    const start = await frame(v)
    await delay(2000)
    await expect(bar).toBeVisible()
    await expect(bar).toBeHidden({ timeout: 2500 })
    await delay(750)
    await expect(bar).toBeHidden()
    expect(await v.locator('#film').boundingBox()).toEqual(size)
    const after = await frame(v)
    expect(after.t - start.t).toBeGreaterThan(3)
    expect(after.paused).toBe(false)
    await v.touchscreen.tap(400, 160)
    await expect(bar).toBeVisible()
    await v.tap('#adjust')
    await delay(3500)
    await expect(v.locator('#tuning')).toBeVisible()
    await expect(bar).toBeVisible()
    await v.tap('#adjust')
    await expect(bar).toBeHidden({ timeout: 4800 })
    await h.click('#play')
    await expect(v.locator('#status')).toHaveText('Host paused')
    await expect(bar).toBeVisible()
    await delay(3400)
    await expect(bar).toBeVisible()
    await h.click('#play')
    await advancing(v, after.t)
    await expect(bar).toBeHidden({ timeout: 5000 })
    await v.touchscreen.tap(200, 140)
    await v.tap('#full')
    await expect(v.locator('#full')).toHaveAttribute('aria-label', 'Fullscreen')
    await delay(3400)
    await expect(bar).toBeVisible()
  })
})

test('expanded fullscreen handles mouse, slider holds, keyboard focus and Escape', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Force the fallback locally')
  await run(
    browser,
    baseURL,
    async ({ host }) => {
      const { h } = await host()
      await h.setViewportSize({ width: 390, height: 844 })
      await h.setInputFiles('#file', '.tmp/sync.mp4')
      await h.click('#play')
      await advancing(h, 0.2)
      await h.click('#full')
      await expect(h.locator('#stage')).toHaveClass(/expanded/)
      const bar = h.locator('#controls')
      const scrub = await h.locator('#scrub').boundingBox()
      await h.mouse.move(scrub.x + 50, scrub.y + scrub.height / 2)
      await h.mouse.down()
      await delay(3500)
      await expect(bar).toBeVisible()
      await h.mouse.up()
      await expect(bar).toBeHidden({ timeout: 6000 })
      await h.mouse.move(100, 200)
      await expect(bar).toBeVisible()
      await h.locator('#sound').focus()
      await h.keyboard.press('Tab')
      await delay(3500)
      await expect(bar).toBeVisible()
      await h.keyboard.press('Escape')
      await expect(h.locator('#stage')).not.toHaveClass(/expanded/)
      await expect(bar).toBeVisible()
    },
    (c) =>
      c.addInitScript(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false })),
  )
})
