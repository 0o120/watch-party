import { test, expect } from '@playwright/test'
import { run, live, advancing, frame, delay } from './browser.mjs'

const phone = { touch: true, viewport: { width: 392, height: 714 } }
async function bounds(page, id) {
  return page.locator('#' + id).evaluate((el) => {
    const box = el.getBoundingClientRect()
    return [box.x, box.y, box.width, box.height, box.bottom].map(Math.round)
  })
}

async function aboveKeyboard(page, y) {
  await expect(page.locator('#dismissKeyboard')).toBeVisible()
  await expect.poll(async () => (await bounds(page, 'typeBar'))[4]).toBe(y)
  await expect(page.locator('#message')).toBeFocused()
  const [x, top, w, h, bottom] = await bounds(page, 'message')
  expect(x).toBeGreaterThanOrEqual(0)
  expect(w).toBeGreaterThan(140)
  expect(h).toBeGreaterThanOrEqual(36)
  expect(top).toBeGreaterThanOrEqual(0)
  expect(bottom).toBeLessThan(y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('phone chat stays stacked and typing stays visible when the viewport shrinks', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Robin', phone)
    await h.setInputFiles('#file', '.tmp/sync.mp4')
    await h.click('#play')
    await advancing(v, 0.4)
    await h.fill('#message', 'We are all here!')
    await h.press('#message', 'Enter')
    await expect(v.locator('#messages')).toContainText('We are all here!')
    const original = await bounds(v, 'side')
    const time = (await frame(v)).t
    await v.tap('#message')
    await v.setViewportSize({ width: 392, height: 338 })
    await aboveKeyboard(v, 338)
    await expect.poll(() => bounds(v, 'side')).toEqual(original)
    const [left, top, width, height, end] = await bounds(v, 'film')
    expect(width).toBeGreaterThan(366)
    expect(left).toBe(0)
    expect(top).toBe(0)
    expect(height).toBeGreaterThan(200)
    expect(end).toBeLessThanOrEqual((await bounds(v, 'typeBar'))[1])
    const draft = 'I loved that scene! How did you know that was going to happen?'
    await v.keyboard.type(draft)
    await aboveKeyboard(v, 338)
    expect((await bounds(v, 'message'))[3]).toBeGreaterThan(36)
    await v.tap('#emoji')
    await v.locator('#picker button').first().tap()
    await expect(v.locator('#message')).toHaveValue(draft + '🍿')
    await aboveKeyboard(v, 338)
    await v.tap('#send')
    await expect(h.locator('#messages .line').filter({ hasText: draft + '🍿' })).toHaveCount(1)
    await expect(v.locator('#message')).toHaveValue('')
    await aboveKeyboard(v, 338)
    await v.keyboard.type('An unsent draft')
    await v.setViewportSize({ width: 392, height: 289 })
    await aboveKeyboard(v, 289)
    await v.tap('#dismissKeyboard')
    await v.setViewportSize(phone.viewport)
    await expect(v.locator('#dismissKeyboard')).toBeHidden()
    await expect(v.locator('#message')).toHaveValue('An unsent draft')
    await expect.poll(() => bounds(v, 'side')).toEqual(original)
    await expect(v.locator('#chatTitle')).toBeVisible()
    await v.tap('#message')
    await v.keyboard.press('Enter')
    await expect(h.locator('#messages')).toContainText('An unsent draft')
    await delay(400)
    expect((await frame(v)).t).toBeGreaterThan(time + 0.3)
    await v.locator('#message').blur()
    await v.setViewportSize({ width: 653, height: 346 })
    expect((await bounds(v, 'stage'))[2]).toBeGreaterThan(625)
    expect((await bounds(v, 'side'))[1]).toBeGreaterThanOrEqual((await bounds(v, 'stage'))[4])
  })
})

test('overlay keyboards keep the same draft, selection and message history', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Simulated keyboard geometry')
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host(),
        v = await join(link, 'Long display name on this screen', phone)
      for (let i = 0; i < 5; i++) {
        await h.fill('#message', 'Scene ' + i + ' ' + 'sample '.repeat(12))
        await h.press('#message', 'Enter')
      }
      await expect(v.locator('#messages .line')).toHaveCount(5)
      await v.locator('#messages').evaluate((el) => (el.scrollTop = 0))
      await delay(80)
      await v.tap('#message')
      await v.keyboard.type('Here and there')
      await v.locator('#message').evaluate((el) => el.setSelectionRange(5, 8))
      await v.evaluate(() => window.keyboardAt(327))
      await aboveKeyboard(v, 327)
      expect(
        await v.locator('#message').evaluate((el) => [el.selectionStart, el.selectionEnd]),
      ).toEqual([5, 8])
      await v.keyboard.type('or')
      await v.evaluate(() => window.keyboardAt(410))
      await aboveKeyboard(v, 410)
      await h.fill('#message', 'Newest message')
      await h.press('#message', 'Enter')
      await expect(v.locator('#unread')).toHaveText('1')
      await v.evaluate(() => window.keyboardAt(0))
      await expect(v.locator('#dismissKeyboard')).toBeHidden()
      await expect(v.locator('#message')).toHaveValue('Here or there')
      expect(await v.locator('#messages').evaluate((el) => el.scrollTop)).toBeLessThan(10)
      await v.tap('#latest')
      await expect(v.locator('#unread')).toBeHidden()
      await v.tap('#roster summary')
      await expect(v.locator('#people')).toBeVisible()
    },
    (context) =>
      context.addInitScript(() => {
        const keyboard = Object.assign(new EventTarget(), {
          overlaysContent: false,
          boundingRect: new DOMRect(),
        })
        Object.defineProperty(navigator, 'virtualKeyboard', { value: keyboard })
        window.keyboardAt = (top) => {
          keyboard.boundingRect = top
            ? new DOMRect(0, top, innerWidth, innerHeight - top)
            : new DOMRect()
          keyboard.dispatchEvent(new Event('geometrychange'))
        }
      }),
  )
})

test('visual-only keyboards follow browser panning and mobile Send submits once', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Simulated visual viewport')
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host(),
        v = await join(link, 'Sol', phone)
      await v.tap('#message')
      await v.evaluate(() => window.resizeVisibleArea(351, 0))
      await aboveKeyboard(v, 351)
      await v.keyboard.type('I can see this message')
      await v.evaluate(() => window.resizeVisibleArea(308, 48))
      await aboveKeyboard(v, 356)
      await v.locator('#message').evaluate((input) => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
        )
      })
      await expect(v.locator('#message')).toHaveValue('I can see this message')
      await v.locator('#message').evaluate((input) => {
        input.dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'insertLineBreak',
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      await expect(h.locator('#messages .line')).toHaveCount(1)
      await expect(v.locator('#message')).toHaveValue('')
      await v.evaluate(() => window.resizeVisibleArea(innerHeight, 0))
      await expect(v.locator('#dismissKeyboard')).toBeHidden()
      await v.locator('#message').blur()
      await v.setViewportSize({ width: 844, height: 390 })
      await v.tap('#message')
      await v.evaluate(() => window.resizeVisibleArea(170, 0))
      await expect(v.locator('#dismissKeyboard')).toBeVisible()
      await expect.poll(async () => (await bounds(v, 'typeBar'))[4]).toBe(170)
      expect((await bounds(v, 'typeBar'))[0]).toBeGreaterThan(500)
      await v.keyboard.type('wide screen')
      await v.tap('#send')
      await expect(h.locator('#messages')).toContainText('wide screen')
    },
    (context) =>
      context.addInitScript(() => {
        Object.defineProperty(navigator, 'virtualKeyboard', { value: undefined })
        window.resizeVisibleArea = (height, offsetTop) => {
          Object.defineProperties(visualViewport, {
            height: { value: height, configurable: true },
            offsetTop: { value: offsetTop, configurable: true },
          })
          visualViewport.dispatchEvent(new Event('resize'))
        }
      }),
  )
})
