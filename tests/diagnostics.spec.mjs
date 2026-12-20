import { test, expect } from '@playwright/test'
import { run, metric, number, advancing, delay } from './browser.mjs'

test('connection details show health and readable counters with exact byte values', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    await expect(h.locator('#health')).toHaveText('Waiting')
    await expect(h.locator('#people .personHealth')).toHaveText('Waiting')
    await expect(h.locator('#people .ping')).toHaveText('Max ping —')
    const v = await join(link, 'Em', { touch: true, viewport: { width: 360, height: 780 } })
    await expect(v.locator('#health')).toHaveText(/Good|Fair|Poor/, { timeout: 8000 })
    await expect(h.locator('#health')).toHaveText(/Good|Fair|Poor|Connected/)
    await v.tap('#roster summary')
    for (const page of [h, v]) {
      const list = page.locator('#people')
      await expect(list.locator('b')).toHaveText(['Jamie', 'Em'])
      await expect(list.locator('.ping')).toHaveText([/^Max ping <?\d+ ms$/, /^Ping <?\d+ ms$/], {
        timeout: 10000,
      })
      await expect(list.locator('.personHealth')).toHaveText([/Good|Fair|Poor/, /Good|Fair|Poor/])
      const own = list.locator('li').filter({ hasText: 'You' })
      await expect(own.locator('.personHealth')).toHaveText(
        await page.locator('#health').innerText(),
      )
    }
    await v.tap('#roster summary')
    await expect.poll(() => metric(v, 'From host')).toBe('0 B')
    await h.setInputFiles('#file', '.tmp/sync.mp4')
    await h.click('#play')
    await advancing(v, 0.5)
    for (const key of ['From host', 'Cached']) {
      await expect.poll(() => metric(v, key)).toMatch(/^[\d.]+ MB$/)
      const bytes = await number(v, key)
      expect(bytes).toBeGreaterThan(1000000)
      const dd = v
        .locator('#metrics div')
        .filter({ has: v.getByText(key, { exact: true }) })
        .locator('dd')
      await expect(dd).toHaveAttribute('title', /^[\d,]+ bytes$/)
    }
    await expect(h.locator('#healthReason')).toContainText('Round trip', { timeout: 8000 })
    console.log(
      'Health and data',
      await h.locator('#health').textContent(),
      await v.locator('#health').textContent(),
      await metric(v, 'From host'),
      await metric(v, 'Cached'),
    )
    await h.click('#play')
    await expect(v.locator('#status')).toHaveText('Host paused')
    await delay(1300)
    await expect(v.locator('#healthReason')).not.toContainText('buffer')
    await v.click('#details summary')
    await expect(v.locator('#health')).toBeVisible()
    expect(await v.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await h.click('#stop')
    await v.click('#details summary')
    await expect.poll(() => metric(v, 'Cached')).toBe('0 B')
    expect(await number(v, 'From host')).toBeGreaterThan(1000000)
    await v.click('#leave')
    await expect(h.locator('#health')).toHaveText('Waiting')
    await expect(h.locator('#people li')).toHaveCount(1)
    await expect(h.locator('#people .ping')).toHaveText('Max ping —')
  })
})
