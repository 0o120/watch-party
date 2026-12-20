import { test, expect } from '@playwright/test'
import { run, live, advancing, frame, delay } from './browser.mjs'

const phone = { touch: true, viewport: { width: 392, height: 714 } }
const overlayKeyboard = (context) =>
  context.addInitScript(() => {
    const keyboard = Object.assign(new EventTarget(), {
      overlaysContent: false,
      boundingRect: new DOMRect(),
    })
    Object.defineProperty(navigator, 'virtualKeyboard', { value: keyboard })
    window.keyboardAt = (top, visibleHeight = innerHeight) => {
      // The keyboard and visual viewport can change on different frames.
      Object.defineProperty(visualViewport, 'height', { value: visibleHeight, configurable: true })
      keyboard.boundingRect = top
        ? new DOMRect(0, top, innerWidth, innerHeight - top)
        : new DOMRect()
      keyboard.dispatchEvent(new Event('geometrychange'))
    }
  })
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

// Check dismissal before simulating any response from the OS. The send
// itself must release focus and return the field to the conversation.
async function sentOnPhone(page) {
  const input = page.locator('#message')
  await expect(input).toHaveValue('')
  await expect(input).not.toBeFocused({ timeout: 1200 })
  await expect(page.locator('#dismissKeyboard')).toBeHidden()
  await expect(page.locator('#room')).not.toHaveClass(/\btyping\b/)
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
    await sentOnPhone(v)
    await v.setViewportSize(phone.viewport)
    await v.tap('#message')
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
    await v.setViewportSize({ width: 392, height: 338 })
    await aboveKeyboard(v, 338)
    await v.keyboard.press('Enter')
    await expect(h.locator('#messages')).toContainText('An unsent draft')
    await sentOnPhone(v)
    await delay(400)
    expect((await frame(v)).t).toBeGreaterThan(time + 0.3)
    await v.setViewportSize({ width: 653, height: 346 })
    expect((await bounds(v, 'stage'))[2]).toBeGreaterThan(625)
    expect((await bounds(v, 'side'))[1]).toBeGreaterThanOrEqual((await bounds(v, 'stage'))[4])
  })
})

test('phone chat reopens at the keyboard edge without tapping elsewhere', async ({
  browser,
  baseURL,
}) => {
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const v = await join(link, 'Casey', phone)
      await h.setInputFiles('#file', '.tmp/sync.mp4')
      await h.click('#play')
      await advancing(v, 0.3)
      const input = v.locator('#message')
      const original = await bounds(v, 'side')
      await input.tap()
      await v.evaluate(() => window.keyboardAt(402))
      await aboveKeyboard(v, 402)
      await v.keyboard.type('Keep this draft')
      for (const [y, visible] of [
        [402, 302],
        [356, 714],
        [402, 402],
      ]) {
        // Android Back hides the keyboard without firing a textarea blur.
        await v.evaluate(() => window.keyboardAt(0))
        await expect(v.locator('#dismissKeyboard')).toBeHidden()
        await expect(input).not.toBeFocused()
        expect(await v.evaluate(() => navigator.virtualKeyboard.overlaysContent)).toBe(false)
        await input.tap()
        await v.evaluate(([top, height]) => window.keyboardAt(top, height), [y, visible])
        await aboveKeyboard(v, y)
        await expect(input).toHaveValue('Keep this draft')
        await expect.poll(() => bounds(v, 'side')).toEqual(original)
        await expect
          .poll(async () => (await bounds(v, 'film'))[4])
          .toBe((await bounds(v, 'typeBar'))[1])
      }
      await v.tap('#send')
      await expect(h.locator('#messages .line').filter({ hasText: 'Keep this draft' })).toHaveCount(
        1,
      )
      await sentOnPhone(v)
      await v.evaluate(() => window.keyboardAt(0))
      await expect(input).not.toBeFocused()
      expect(await v.evaluate(() => navigator.virtualKeyboard.overlaysContent)).toBe(false)
    },
    overlayKeyboard,
  )
})

test('phone chat Send posts the visible draft while the keyboard is still composing', async ({
  browser,
  baseURL,
}) => {
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const v = await join(link, 'River', phone)
      const input = v.locator('#message')
      const session = await v.context().newCDPSession(v)
      await input.tap()
      await v.evaluate(() => window.keyboardAt(402))
      await aboveKeyboard(v, 402)
      await v.keyboard.type('This is ')
      await session.send('Input.imeSetComposition', {
        text: 'great',
        selectionStart: 5,
        selectionEnd: 5,
      })
      await expect(input).toHaveValue('This is great')
      await v.tap('#send')
      await expect(input).toHaveValue('', { timeout: 1500 })
      await expect(h.locator('#messages .line .messageText')).toHaveText(['This is great'])
      await sentOnPhone(v)
      await v.evaluate(() => window.keyboardAt(0))
      await input.tap()
      await v.evaluate(() => window.keyboardAt(402))
      await aboveKeyboard(v, 402)
      await session.send('Input.imeSetComposition', {
        text: 'Next',
        selectionStart: 4,
        selectionEnd: 4,
      })
      await expect(input).toHaveValue('Next')
      await v.tap('#send')
      await expect(h.locator('#messages .line .messageText')).toHaveText(['This is great', 'Next'])
      await sentOnPhone(v)
      await session.detach()
    },
    overlayKeyboard,
  )
})

test('a rapid keyboard reopen cancels pending blur and remeasures after animation', async ({
  browser,
  baseURL,
}) => {
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { link } = await host()
      const v = await join(link, 'Robin', phone)
      const input = v.locator('#message')
      await input.tap()
      await v.evaluate(() => window.keyboardAt(402))
      await aboveKeyboard(v, 402)
      await v.keyboard.type('Still here')
      // Retap the very next frame, before the OS finishes the close transition.
      await input.evaluate(async (field) => {
        window.keyboardAt(0)
        await new Promise((resolve) => requestAnimationFrame(resolve))
        field.dispatchEvent(
          new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }),
        )
      })
      await delay(230)
      await expect(input).toBeFocused()
      await v.evaluate(() => {
        window.keyboardAt(302)
        // Some keyboards finalize their geometry without a final resize event.
        setTimeout(() => {
          navigator.virtualKeyboard.boundingRect = new DOMRect(
            0,
            402,
            innerWidth,
            innerHeight - 402,
          )
        }, 100)
      })
      await aboveKeyboard(v, 402)
      await expect(input).toHaveValue('Still here')
      await v.evaluate(() => window.keyboardAt(0))
      await expect(input).not.toBeFocused()
    },
    overlayKeyboard,
  )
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
    overlayKeyboard,
  )
})

test('a rejected send keeps the phone keyboard open and desktop Enter keeps focus', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Local input checks')
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const v = await join(link, 'Morgan', phone)
      await h.fill('#message', 'Hello')
      await h.press('#message', 'Enter')
      await expect(h.locator('#message')).toBeFocused()
      await v.tap('#message')
      await v.evaluate(() => window.keyboardAt(402))
      await aboveKeyboard(v, 402)
      await v.keyboard.type('   ')
      await v.tap('#send')
      await aboveKeyboard(v, 402)
      await expect(v.locator('#message')).toHaveValue('   ')
      await expect(h.locator('#messages .line')).toHaveCount(1)
    },
    overlayKeyboard,
  )
})

test('visual-only keyboards follow browser panning and mobile Send submits once', async ({
  browser,
  baseURL,
}) => {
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
      await sentOnPhone(v)
      await v.evaluate(() => window.resizeVisibleArea(innerHeight, 0))
      await expect(v.locator('#dismissKeyboard')).toBeHidden()
      await expect(v.locator('#message')).not.toBeFocused({ timeout: 1200 })
      await v.tap('#message')
      await v.evaluate(() => window.resizeVisibleArea(332, 16))
      await aboveKeyboard(v, 348)
      await v.evaluate(() => window.resizeVisibleArea(innerHeight, 0))
      await expect(v.locator('#message')).not.toBeFocused()
      await v.setViewportSize({ width: 844, height: 390 })
      await v.tap('#message')
      await v.evaluate(() => window.resizeVisibleArea(170, 0))
      await expect(v.locator('#dismissKeyboard')).toBeVisible()
      await expect.poll(async () => (await bounds(v, 'typeBar'))[4]).toBe(170)
      expect((await bounds(v, 'typeBar'))[0]).toBeGreaterThan(500)
      await v.keyboard.type('wide screen')
      await v.tap('#send')
      await expect(h.locator('#messages')).toContainText('wide screen')
      await sentOnPhone(v)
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
