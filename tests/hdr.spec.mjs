import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { run, live, frame, inSync, advancing, seek, sound, number } from './browser.mjs'

async function inspect(p) {
  return p.evaluate(() => {
    const v = document.querySelector('video'),
      mapped = document.querySelector('#mappedVideo')
    const vf = new VideoFrame(v)
    const transfer = vf.colorSpace.transfer
    vf.close()
    const c = new OffscreenCanvas(640, 360).getContext('2d', { willReadFrequently: true })
    c.drawImage(mapped.hidden ? v : mapped, 0, 0, 640, 360)
    const rgb = (x, y) => Array.from(c.getImageData(x, y, 1, 1).data).slice(0, 3)
    return {
      transfer,
      local: !mapped.hidden,
      gray: Array.from({ length: 10 }, (_, i) => rgb(32 + i * 64, 90)[0]),
      colors: [32, 96, 160].map((x) => rgb(x, 300)),
    }
  })
}

function checkLevels({ gray, colors }) {
  expect(gray[0]).toBeLessThan(6)
  expect(gray[4]).toBeGreaterThan(78)
  expect(gray[6]).toBeGreaterThan(160)
  expect(gray[6]).toBeLessThan(211)
  expect(gray[9]).toBeGreaterThan(232)
  for (let i = 1; i < gray.length; i++) expect(gray[i] - gray[i - 1]).toBeGreaterThan(2)
  colors.forEach((rgb, i) => expect(rgb[i]).toBe(Math.max(...rgb)))
}

for (const [file, tag] of [
  ['pq.mp4', 'pq'],
  ['hlg.mkv', 'hlg'],
]) {
  test(
    'HDR playback ' + tag + ' preserves original and converts to SDR with sound',
    async ({ browser, baseURL }) => {
      test.skip(!existsSync('.tmp/' + file), 'Generate the HDR fixtures first')
      await run(browser, baseURL, async ({ host, join }) => {
        const { h, link } = await host()
        if (tag === 'pq')
          test.skip(
            !(await h.evaluate(() =>
              MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L63.90, mp4a.40.2"'),
            )),
            'HEVC Main 10 unavailable on this device',
          )
        const v = await join(link, 'Reese')
        await h.setInputFiles('#file', '.tmp/' + file)
        await expect(h.locator('#hdrMode')).toHaveValue('auto')
        await expect(h.locator('#hdrHint')).toContainText(tag.toUpperCase())
        await expect(v.locator('#hdrMode')).toBeHidden()
        const sdrScreen = await h.evaluate(() => !matchMedia('(dynamic-range: high)').matches)
        if (sdrScreen) {
          await expect(h.locator('#mappedVideo')).toBeVisible()
          checkLevels(await inspect(h))
        }
        expect(await number(v, 'From host')).toBe(0)
        await h.click('#play')
        await advancing(v, 0.3)
        const received = await inspect(v)
        expect(received.transfer).toBe(tag)
        expect(received.local).toBe(sdrScreen)
        if (sdrScreen) checkLevels(received)

        await h.selectOption('#hdrMode', 'preserve')
        await expect(h.locator('#qualityMode')).toHaveValue('original')
        await h.click('#applyQuality')
        await expect(v.locator('#localColor')).toContainText('Native playback')
        await advancing(v, 0.5)
        const native = await inspect(v)
        expect(native.transfer).toBe(tag)
        expect(native.local).toBe(false)
        await h.selectOption('#hdrMode', 'sdr')
        await expect(h.locator('#qualityMode')).toHaveValue('auto')
        await h.click('#applyQuality')
        await expect(v.locator('#localColor')).toContainText('SDR by host')
        await advancing(v, 1)
        const sdr = await inspect(v)
        console.log(
          'HDR conversion',
          tag,
          'native gray',
          native.gray,
          'SDR gray',
          sdr.gray,
          'output',
          sdr.transfer,
        )
        expect(['bt709', 'iec61966-2-1', 'smpte170m']).toContain(sdr.transfer)
        expect(sdr.local).toBe(false)
        checkLevels(sdr)
        expect(await sound(v)).toBeGreaterThan(0.001)
        await seek(h, 9)
        await advancing(v, 9.2)
        await inSync([h, v], 0.25)
        checkLevels(await inspect(v))
        await h.click('#stop')
        await expect(v.locator('#mappedVideo')).toBeHidden()
        await expect.poll(() => number(v, 'Cached')).toBe(0)
      })
    },
  )
}

// Look at the composited screen so the test exercises the actual SVG/CSS
// filters. The test chart is synthetic and these pixels never go to disk.
async function shadowPatch(p) {
  const box = await p.locator('#film').boundingBox()
  const width = Math.min(box.width, (box.height * 16) / 9)
  const x = box.x + box.width / 2 - width * 0.35
  const pixels = await p.screenshot({
    clip: { x: Math.round(x), y: Math.round(box.y + box.height * 0.35), width: 6, height: 6 },
  })
  return p.evaluate(
    async (bytes) => {
      const img = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
      const ctx = new OffscreenCanvas(6, 6).getContext('2d')
      ctx.drawImage(img, 0, 0)
      img.close()
      return ctx.getImageData(3, 3, 1, 1).data[0]
    },
    [...pixels],
  )
}

test('local picture controls change only one screen, reset and survive fullscreen', async ({
  browser,
  baseURL,
}) => {
  test.skip(live || !existsSync('.tmp/hlg.mkv'), 'Local fixtures')
  await run(browser, baseURL, async ({ host, join }) => {
    const { h, link } = await host()
    const v = await join(link, 'Chris')
    await h.setInputFiles('#file', '.tmp/hlg.mkv')
    await h.click('#play')
    await advancing(v, 0.5)
    await h.click('#play')
    await expect(v.locator('#status')).toHaveText('Host paused')
    await inSync([h, v], 0.05)
    const before = await shadowPatch(v)
    const t = (await frame(v)).t
    await v.click('#adjust')
    await v.locator('#shadows').press('End')
    await expect(v.locator('#shadowsValue')).toHaveText('100%')
    const lifted = await shadowPatch(v)
    expect(lifted).toBeGreaterThan(before + 5)
    await v.locator('#brightness').press('End')
    await v.locator('#contrast').press('Home')
    await expect(h.locator('#brightness')).toHaveValue('100')
    await expect(h.locator('#contrast')).toHaveValue('100')
    await expect(h.locator('#shadows')).toHaveValue('0')
    expect((await frame(v)).t).toBeCloseTo(t, 2)
    await v.click('#resetPicture')
    expect(Math.abs((await shadowPatch(v)) - before)).toBeLessThan(4)
    await v.click('#full')
    await v.click('#adjust')
    await expect(v.locator('#brightness')).toBeVisible()
    await v.click('#full')
    for (const width of [390, 360, 320]) {
      await v.setViewportSize({ width, height: 780 })
      expect(await v.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    await h.setInputFiles('#file', '.tmp/sync.mp4')
    await expect(h.locator('#status')).toHaveText('Private preview')
    await expect(h.locator('#hdrMode')).toBeHidden()
    await expect(h.locator('#mappedVideo')).toBeHidden()
    await expect(h.locator('#localColor')).toHaveText('SDR')
  })
})
