import { expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { localRelay } from './relay.mjs'

export const live = !!process.env.LIVE_URL
export const clip =
  live || !existsSync('WATCH_PARTY_SYNC_TEST.mp4') ? '.tmp/sync.mp4' : 'WATCH_PARTY_SYNC_TEST.mp4'
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const frame = (p) =>
  p.locator('video').evaluate((v) => ({
    t: v.currentTime,
    wall: performance.timeOrigin + performance.now(),
    paused: v.paused,
    ready: v.readyState,
    rate: v.playbackRate,
    frames: v.getVideoPlaybackQuality().totalVideoFrames,
    audio: v.webkitAudioDecodedByteCount,
    start: v.buffered.length ? v.buffered.start(0) : null,
    end: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : null,
  }))
export const metric = (p, key, exact = false) =>
  p.locator('#metrics').evaluate(
    (el, { key, exact }) => {
      const row = Array.from(el.querySelectorAll('div')).find(
        (r) => r.firstChild.textContent === key,
      )
      if (exact && row?.lastChild.dataset.bytes !== undefined) return row.lastChild.dataset.bytes
      return row?.lastChild.textContent
    },
    { key, exact },
  )
export const number = async (p, key) => parseFloat(await metric(p, key, true))
export async function seek(p, t) {
  await p.locator('#scrub').evaluate((el, t) => {
    el.value = String(t)
    el.dispatchEvent(new Event('input'))
    el.dispatchEvent(new Event('change'))
  }, t)
}
export const advancing = async (p, t = 0) =>
  p.waitForFunction(
    (t) => {
      const v = document.querySelector('video')
      return !v.paused && v.readyState >= 2 && v.currentTime > t
    },
    t,
    { timeout: 20000 },
  )
export async function sound(p) {
  // Measure decoded PCM on the way to the browser audio destination.
  return p.evaluate(async () => {
    const audio = new AudioContext()
    await audio.resume()
    const analyser = audio.createAnalyser()
    const v = document.querySelector('video')
    audio.createMediaElementSource(v).connect(analyser)
    analyser.connect(audio.destination)
    const buf = new Float32Array(analyser.fftSize)
    let peak = 0
    for (let i = 0; i < 80; i++) {
      analyser.getFloatTimeDomainData(buf)
      for (const val of buf) peak = Math.max(peak, Math.abs(val))
      await new Promise((r) => setTimeout(r, 20))
    }
    return peak
  })
}
export async function inSync(pages, limit = 0.15) {
  const started = Date.now()
  await expect
    .poll(
      async () => {
        const frames = await Promise.all(pages.map(frame))
        return frames.every(
          (f) =>
            f.ready >= 2 && f.paused === frames[0].paused && Math.abs(f.t - frames[0].t) < limit,
        )
      },
      { timeout: 18000, intervals: [50, 80, 100] },
    )
    .toBe(true)
  return Date.now() - started
}
export async function run(browser, base, task, setup) {
  const relay = localRelay()
  const contexts = [],
    errors = [],
    assets = new Set()
  const open = async (url = base, options = {}) => {
    const c = await (options.browser ?? browser).newContext({
      viewport: options.viewport ?? { width: 1280, height: 800 },
      hasTouch: options.touch ?? false,
    })
    contexts.push(c)
    if (!live) await relay(c)
    await setup?.(c)
    const p = await c.newPage()
    p.on('pageerror', (e) => errors.push(e.name))
    p.on('console', (m) => {
      if (m.type() === 'error')
        errors.push(m.text().split(' ').slice(0, 4).join(' ').replace(/#\S+/g, '[private]'))
    })
    p.on('response', (r) => {
      const u = new URL(r.url())
      if (u.origin !== new URL(base).origin) return
      if (r.status() >= 400 || u.search || u.hash)
        errors.push('Unexpected asset response ' + r.status())
      if (u.pathname.includes('/assets/')) assets.add(u.pathname.split('.').pop())
    })
    await p.addInitScript(() => {
      // Force the manual copy path so no invite reaches the OS clipboard.
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    })
    if (options.block)
      await p.addInitScript(() => {
        const play = HTMLMediaElement.prototype.play
        let denied = false
        HTMLMediaElement.prototype.play = function () {
          if (!denied) {
            denied = true
            return Promise.reject(new DOMException('Gesture required', 'NotAllowedError'))
          }
          return play.call(this)
        }
      })
    try {
      await p.goto(url, { waitUntil: 'domcontentloaded' })
    } catch {
      throw new Error('Could not open site or invite')
    }
    return p
  }
  const enter = async (p, name) => {
    if (process.env.MAC_WEBKIT && process.env.MAC_TURN_PASSWORD && !live) {
      await p.click('#settings')
      await p.fill('#turn', 'turn:127.0.0.1:3478')
      await p.fill('#turnName', 'viewer')
      await p.fill('#turnPass', process.env.MAC_TURN_PASSWORD)
      await p.click('#turnForm button')
    }
    await p.fill('#name', name)
    await p.click('#start')
    await expect(p.locator('#room')).toBeVisible()
    await p.locator('#details').evaluate((el) => (el.open = true))
  }
  const host = async () => {
    const h = await open()
    await enter(h, 'Jamie')
    await h.click('#copy')
    const link = await h.inputValue('#manualLink')
    expect(link.startsWith(base + '#')).toBe(true)
    expect(/^[a-zA-Z0-9]{22}[a-zA-Z0-9_-]{22}$/.test(link.slice(base.length + 1))).toBe(true)
    if (base === 'https://0o120.github.io/watch-party/') expect(link.length).toBe(81)
    await h.keyboard.press('Escape')
    return { h, link }
  }
  const join = async (link, name, options = {}) => {
    const p = await open(link, options)
    if (options.refresh) await p.reload()
    await expect(p.locator('#start')).toContainText('Join & watch')
    await enter(p, name)
    expect(p.url() === link).toBe(true)
    await expect(p.locator('#owner')).toHaveText('Jamie', {
      timeout: live || options.browser ? 35000 : 14000,
    })
    return p
  }
  try {
    await task({ open, enter, host, join, assets })
    expect([...new Set(errors)]).toEqual([])
  } finally {
    await Promise.all(contexts.map((c) => c.close()))
  }
}
