import { test, expect } from '@playwright/test'
import { advancing, clip, delay, frame, inSync, number, run, seek } from './browser.mjs'

const phone = { touch: true, viewport: { width: 360, height: 748 } }
test('reaction names stay in the picture on small phones and respect the overlay setting', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const name = '<b>A very long display name</b>'
    const v = await join(link, name, phone)
    await h.setInputFiles('#file', '.tmp/sync.mp4')
    await h.click('#play')
    await advancing(v, 0.4)
    await v.emulateMedia({ reducedMotion: 'reduce' })
    await v.setViewportSize({ width: 320, height: 700 })
    const layer = v.locator('#reactionLayer')
    await v.click('#react')
    await v.click('#reactions button:first-child')
    await expect(layer.locator('bdi')).toHaveText(name)
    await expect(layer.locator('b')).toHaveCount(0)
    await expect(h.locator('#reactionLayer bdi')).toHaveText(name)
    await h.click('#react')
    await h.click('#reactions button:nth-child(2)')
    await expect(layer.locator('bdi')).toHaveCount(2)
    const boxes = await layer.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return Array.from(el.children, (child) => {
        const b = child.getBoundingClientRect()
        return {
          top: b.top,
          bottom: b.bottom,
          inside: b.left > r.left + r.width / 2 && b.right <= r.right,
          motion: getComputedStyle(child).animationName,
        }
      })
    })
    expect(boxes.every((b) => b.inside && b.motion === 'none')).toBe(true)
    expect(boxes[0].bottom).toBeLessThan(boxes[1].top)
    await v.click('#roomSettings')
    await v.uncheck('#showReactions')
    await v.click('#preferences .done')
    await expect(layer).toBeEmpty()
    await v.click('#react')
    await v.click('#reactions button:nth-child(3)')
    await expect(h.locator('#reactionLayer')).toContainText('👏')
    await expect(layer).toBeEmpty()
    for (const width of [320, 360, 375, 390, 414, 600, 708]) {
      await v.setViewportSize({ width, height: 760 })
      expect(
        await v.locator('#controls').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true)
    }
  })
})
async function rewind(p, seconds) {
  await p.click('#replay')
  await p.click('#back' + seconds)
}

test('personal replay restores a minute from local memory with audio and subtitles', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(150000)
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Taylor', phone)
    await h.setInputFiles('#file', '.tmp/sync.mp4')
    await h.click('#cc')
    await h.setInputFiles('#subtitleFile', {
      name: 'local.vtt',
      mimeType: 'text/vtt',
      buffer: Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:14.000\nFirst scene'),
    })
    await h.click('#captionPanel .done')
    await h.click('#play')
    await advancing(v, 0.5)
    await v.click('#cc')
    await expect(v.locator('#subtitleTrack option')).toHaveCount(2)
    await v.selectOption('#subtitleTrack', { index: 1 })
    await v.click('#captionPanel .done')
    await expect(v.locator('#subtitles')).toHaveText('First scene')
    await expect
      .poll(async () => (await frame(v)).t, { timeout: 80000, intervals: [1000] })
      .toBeGreaterThan(62)
    await h.click('#play')
    await inSync([h, v])
    await delay(1500)
    const live = await frame(h)
    expect((await frame(v)).start).toBeGreaterThan(20)
    expect(await number(v, 'Replay history')).toBeGreaterThan(0)
    const before = await number(v, 'From host')
    await v.click('#replay')
    await expect(v.locator('#replayAvailable')).toHaveText('60s available')
    await v.click('#back60')
    await advancing(v, live.t - 59.6)
    const past = await frame(v)
    expect(past.t).toBeLessThan(live.t - 57)
    await expect(v.locator('#subtitles')).toHaveText('First scene')
    await delay(900)
    const playing = await frame(v)
    expect(playing.frames).toBeGreaterThan(past.frames)
    if (playing.audio !== undefined) expect(playing.audio).toBeGreaterThan(past.audio)
    await v.click('#jumpLive')
    await inSync([h, v])
    expect((await frame(h)).t).toBeCloseTo(live.t, 2)
    expect(await number(v, 'From host')).toBe(before)
    await expect(v.locator('#subtitles')).toBeHidden()
    await rewind(v, 30)
    await advancing(v, live.t - 29.6)
    expect((await frame(v)).t).toBeLessThan(live.t - 27)
    await rewind(v, 10)
    await advancing(v, live.t - 39)
    expect((await frame(v)).t).toBeLessThan(live.t - 36)
    await v.click('#jumpLive')
    await inSync([h, v])
    expect(await number(v, 'From host')).toBe(before)
    console.log(
      'Rewind while room paused, seconds',
      Math.round(live.t - past.t),
      'extra host media bytes',
      (await number(v, 'From host')) - before,
    )
    await h.click('#play')
    await advancing(v, live.t + 1)
    await rewind(v, 60)
    await advancing(v, live.t - 57)
    const lag = (await frame(h)).t - (await frame(v)).t
    expect(lag).toBeGreaterThan(58)
    expect(lag).toBeLessThan(61)
    await v.click('#jumpLive')
    await inSync([h, v], 0.25)
  })
})

test('personal pause, named reactions and pitch-preserving catch-up keep the room playing', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Taylor', phone)
    const w = await join(link, 'Morgan')
    await h.setInputFiles('#file', clip)
    await h.click('#play')
    await advancing(v, 0.6)
    await advancing(w, 0.6)
    await expect(h.locator('#replay')).toBeHidden()
    await expect(v.locator('#transport')).toBeHidden()
    await v.tap('#personalToggle')
    const paused = await frame(v)
    expect(paused.paused).toBe(true)
    await expect(v.locator('#status')).toHaveText('Paused for you')
    await h.click('#react')
    await h.click('#reactions button:nth-child(2)')
    await expect(v.locator('#reactionLayer bdi')).toHaveText('Jamie')
    await expect(v.locator('#reactionLayer')).toContainText('😂')
    await v.click('#react')
    await v.click('#reactions button:first-child')
    await expect(h.locator('#reactionLayer bdi').last()).toHaveText('Taylor')
    await expect(v.locator('#reactionLayer bdi').last()).toHaveText('Taylor')
    await h.fill('#message', 'Still with us?')
    await h.press('#message', 'Enter')
    await expect(v.locator('#messages')).toContainText('Still with us?')
    await advancing(h, paused.t + 1.7)
    await inSync([h, w], 0.35)
    expect((await frame(v)).t).toBeCloseTo(paused.t, 2)
    await expect(v.locator('#replayLag')).toContainText('behind live')
    await v.tap('#personalToggle')
    await advancing(v, paused.t + 0.1)
    expect((await frame(v)).rate).toBe(1)
    await v.locator('#film').evaluate((video) => {
      window.catchUpSeeks = 0
      video.addEventListener('seeking', () => window.catchUpSeeks++)
    })
    await v.tap('#catchUp')
    await expect.poll(async () => (await frame(v)).rate).toBe(1.25)
    expect(await v.locator('#film').evaluate((video) => video.preservesPitch)).toBe(true)
    await expect(v.locator('#replayBar')).toBeHidden({ timeout: 30000 })
    await inSync([h, v, w], 0.25)
    expect(await v.evaluate(() => window.catchUpSeeks)).toBe(0)
    expect((await frame(v)).rate).toBeCloseTo(1, 1)
    await expect(v.locator('#reactionLayer')).toBeEmpty()
    await expect(v.locator('#transport')).toBeHidden()
  })
})

test('replay respects a shorter window and never sends a shared seek with viewer controls enabled', async ({
  browser,
  baseURL,
}) => {
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Taylor', phone)
    await h.click('#roomSettings')
    await expect(h.locator('#replaySettings')).toBeHidden()
    await h.check('#viewerControl')
    await h.click('#preferences .done')
    await v.click('#roomSettings')
    await expect(v.locator('#replayWindow')).toHaveValue('60')
    await v.selectOption('#replayWindow', '10')
    await v.click('#preferences .done')
    await h.setInputFiles('#file', '.tmp/sync.mkv')
    await h.click('#play')
    await advancing(v, 1)
    await expect(v.locator('#transport')).toBeVisible()
    await v.click('#replay')
    await expect(v.locator('#back30')).toBeDisabled()
    await expect(v.locator('#back60')).toBeDisabled()
    await v.click('#personalPause')
    const point = (await frame(v)).t
    await expect(v.locator('#transport')).toBeHidden()
    await advancing(h, point + 12)
    await expect(v.locator('#replayLag')).toHaveText('At replay limit')
    expect((await frame(v)).t).toBeCloseTo(point, 2)
    await v.click('#personalToggle')
    await advancing(v, point + 1)
    const observed = (await frame(h)).t - (await frame(v)).t
    expect(observed).toBeGreaterThan(7)
    expect(observed).toBeLessThanOrEqual(10.5)
    await h.click('#play')
    await expect.poll(async () => (await frame(v)).paused).toBe(true)
    await h.click('#play')
    await advancing(v, point + 1)
    await v.click('#jumpLive')
    await inSync([h, v], 0.25)
    await expect(v.locator('#transport')).toBeVisible()
    await v.click('#replay')
    // Land a rewind exactly during a synchronization seek, before the
    // browser has decoded its new frame. The button must still take effect.
    await v.locator('#back10').evaluate((button) => {
      const video = document.querySelector('video')
      const position = video.currentTime
      video.currentTime = position
      button.click()
    })
    await expect(v.locator('#replayBar')).toBeVisible()
    await expect.poll(async () => (await frame(h)).t - (await frame(v)).t).toBeGreaterThan(9)
    expect((await frame(h)).t).toBeGreaterThan(point + 12)
    await seek(h, 51)
    await advancing(v, 51)
    await inSync([h, v], 0.25)
    await expect(v.locator('#replayBar')).toBeHidden()
    await expect(v.locator('#transport')).toBeVisible()
    expect(await number(v, 'Replay history')).toBe(0)
  })
})
