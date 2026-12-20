import { test, expect } from '@playwright/test'
import { existsSync, openSync, closeSync, statSync, readSync } from 'node:fs'
import { run, advancing, delay, frame, inSync, number, seek, sound } from './browser.mjs'

// Only the media origin is mocked. The production host, worker, decoder,
// viewer and WebRTC connections run normally. No test video leaves the host
// browser except through the same room transport used by local files.
const origin = 'https://media.example.test/'
const token = 'test-signature'
function media() {
  const reads = []
  let contexts = 0
  const setup = async (context) => {
    const host = ++contexts === 1
    await context.route(origin + '**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const range = req.headers().range
      const headers = {
        'access-control-allow-origin': '*',
        'content-type': 'application/octet-stream',
        ...(!url.searchParams.has('hidden')
          ? { 'access-control-expose-headers': 'Content-Range, ETag' }
          : {}),
      }
      const log = {
        host,
        method: req.method(),
        range,
        referrer: req.headers().referer,
        path: url.pathname,
        signed: url.searchParams.get('sig') === token,
      }
      reads.push(log)
      if (url.pathname === '/webpage')
        return route.fulfill({
          headers: { ...headers, 'content-type': 'text/html' },
          body: '<html>Not a video</html>',
        })
      if (url.pathname === '/wait') await delay(800)
      const path =
        '.tmp/' +
        (url.pathname === '/movie'
          ? 'long.mp4'
          : url.pathname === '/show'
            ? 'sync.mkv'
            : 'silent.mp4')
      const size = statSync(path).size
      if (req.method() === 'HEAD')
        return route.fulfill({ headers: { ...headers, 'content-length': String(size) } })
      if (url.searchParams.has('whole')) return route.fulfill({ headers, path })
      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
      if (!match) return route.abort()
      const start = Number(match[1])
      const end = Math.min(size - 1, Number(match[2]))
      const body = Buffer.alloc(end - start + 1)
      const f = openSync(path, 'r')
      try {
        readSync(f, body, 0, body.length, start)
      } finally {
        closeSync(f)
      }
      log.start = start
      log.bytes = body.length
      return route.fulfill({
        status: 206,
        headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}` },
        body,
      })
    })
  }
  return { reads, setup }
}
async function preview(h, path, change = false) {
  await h.click(change ? '#change' : '#pasteUrl')
  await h.fill('#videoUrl', origin + path)
  await h.press('#videoUrl', 'Enter')
  await expect(h.locator('#dialog')).not.toBeVisible({ timeout: 12000 })
  await expect(h.locator('#status')).toHaveText('Private preview', { timeout: 20000 })
  await expect(h.locator('#spec')).toContainText('Remote')
  await expect(h.locator('#videoUrl')).toHaveValue('')
}
test('remote MP4 only fetches host ranges for preview, seeking and transcoding', async ({
  browser,
  baseURL,
}) => {
  test.skip(!existsSync('.tmp/long.mp4'), 'Generate the long MP4 fixture first')
  const { reads, setup } = media()
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const v = await join(link, 'Robin')
      await expect(v.locator('#pasteUrl')).toBeHidden()
      await preview(h, 'movie?sig=' + token)
      expect(reads.some((x) => x.start > 190000000)).toBe(true)
      const previewBytes = reads.reduce((s, x) => s + x.bytes, 0)
      expect(previewBytes).toBeLessThan(8000000)
      await seek(h, 148)
      await expect
        .poll(async () => Math.abs((await frame(h)).t - 148), { timeout: 10000 })
        .toBeLessThan(0.05)
      expect(await number(v, 'From host')).toBe(0)
      expect(await v.evaluate((key) => document.body.innerText.includes(key), token)).toBe(false)
      await h.click('#play')
      await advancing(v, 148.5)
      expect(await sound(v)).toBeGreaterThan(0.001)
      await inSync([h, v])
      await h.click('#play')
      await expect(v.locator('#status')).toHaveText('Host paused')
      await h.selectOption('#qualityMode', '720')
      await h.click('#applyQuality')
      await expect
        .poll(() => v.locator('video').evaluate((video) => video.videoWidth), { timeout: 18000 })
        .toBe(1280)
      expect(await h.locator('video').evaluate((video) => video.videoWidth)).toBe(1920)
      await h.click('#play')
      await advancing(v, 151)
      await seek(h, 12)
      await expect.poll(async () => (await frame(v)).t, { timeout: 16000 }).toBeLessThan(20)
      await advancing(v, 12.5)
      await inSync([h, v])
      expect(reads.every((r) => r.host && r.signed && !r.referrer && r.bytes <= 1048576)).toBe(true)
      expect(reads.some((r) => r.start > 60000000 && r.start < 135000000)).toBe(false)
      console.log(
        'Remote MP4 preview bytes, host requests, viewer direct requests',
        previewBytes,
        reads.length,
        reads.filter((x) => !x.host).length,
      )
      await h.click('#stop')
      await expect(v.locator('#waiting')).toBeVisible()
      await expect(h.locator('#pasteUrl')).toBeVisible()
      const count = reads.length
      await delay(1100)
      expect(reads.length).toBe(count)
    },
    setup,
  )
})
test('remote MKV, hidden range headers and switching back to a local video', async ({
  browser,
  baseURL,
}) => {
  const { reads, setup } = media()
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const v = await join(link, 'Sam')
      await h.setInputFiles('#file', '.tmp/silent.mp4')
      await expect(h.locator('#status')).toHaveText('Private preview')
      await preview(h, 'show?hidden=1', true)
      expect(reads.some((r) => r.method === 'HEAD')).toBe(true)
      await seek(h, 65)
      await expect
        .poll(async () => Math.abs((await frame(h)).t - 65), { timeout: 10000 })
        .toBeLessThan(0.1)
      expect(await number(v, 'From host')).toBe(0)
      await h.click('#play')
      await advancing(v, 65.6)
      await inSync([h, v])
      expect(await sound(v)).toBeGreaterThan(0.001)
      await h.click('#change')
      await h.fill('#videoUrl', origin + 'webpage')
      await h.click('#loadUrl')
      await expect(h.locator('#urlError')).toContainText('direct MP4')
      await expect(h.locator('#stop')).toBeVisible()
      const chooser = h.waitForEvent('filechooser')
      await h.click('#browse')
      await (await chooser).setFiles('.tmp/sync.mp4')
      await expect(h.locator('#status')).toHaveText('Private preview')
      await expect(h.locator('#spec')).not.toContainText('Remote')
      await expect(v.locator('#waiting')).toBeVisible()
      expect(reads.every((r) => r.host)).toBe(true)
      await h.click('#play')
      await advancing(v, 0.5)
      expect((await frame(v)).t).toBeLessThan(5)
    },
    setup,
  )
})
test('mobile URL validation, cancellation, small non-range video and local picker', async ({
  browser,
  baseURL,
}) => {
  const { reads, setup } = media()
  await run(
    browser,
    baseURL,
    async ({ open, enter }) => {
      const h = await open(baseURL, { touch: true, viewport: { width: 320, height: 680 } })
      await enter(h, 'Jamie')
      await h.tap('#pasteUrl')
      await expect(h.locator('#videoUrl')).toBeFocused()
      expect(await h.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      )
      await h.fill('#videoUrl', 'javascript:alert(1)')
      await h.tap('#loadUrl')
      await expect(h.locator('#urlError')).toContainText('HTTPS')
      expect(reads.length).toBe(0)
      await h.fill('#videoUrl', origin + 'wait')
      await h.tap('#loadUrl')
      await expect(h.locator('#loadUrl')).toBeDisabled()
      await h.tap('#cancelUrl')
      await delay(950)
      await expect(h.locator('#choose')).toBeVisible()
      await preview(h, 'clip?whole')
      await seek(h, 9)
      await expect.poll(async () => Math.abs((await frame(h)).t - 9)).toBeLessThan(0.08)
      expect(reads.filter((r) => r.path === '/clip').length).toBe(1)
      await h.tap('#play')
      await advancing(h, 9.2)
      await h.tap('#stop')
      const chooser = h.waitForEvent('filechooser')
      await h.tap('#choose')
      await (await chooser).setFiles('.tmp/silent.mp4')
      await expect(h.locator('#status')).toHaveText('Private preview')
      expect(await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    },
    setup,
  )
})
