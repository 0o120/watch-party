import { existsSync } from 'node:fs'
import { test, expect } from '@playwright/test'
import {
  run,
  live,
  advancing,
  delay,
  frame,
  inSync,
  metric,
  number,
  seek,
  sound,
} from './browser.mjs'

const decoderRequests = (page) => {
  const requests = []
  page.context().on('request', (r) => {
    if (/\/assets\/mediabunny-ac3-[\w-]+\.js$/.test(r.url())) requests.push(r.url())
  })
  return requests
}

for (const codec of ['ac3', 'eac3']) {
  test(
    codec.toUpperCase() + ' automatic audio for MKV preview, original video and transcode',
    async ({ browser, baseURL }) => {
      const file = '.tmp/' + codec + '.mkv'
      test.skip(!existsSync(file), 'Generate Dolby fixtures first')
      await run(browser, baseURL, async ({ host, join }) => {
        const { h, link } = await host()
        const viewer = await join(link, 'Casey')
        const hostLoads = decoderRequests(h)
        const guestLoads = decoderRequests(viewer)
        const native = await h.evaluate(
          async (codec) =>
            typeof AudioDecoder !== 'undefined' &&
            (
              await AudioDecoder.isConfigSupported({
                codec: codec === 'ac3' ? 'ac-3' : 'ec-3',
                numberOfChannels: 6,
                sampleRate: 48000,
              })
            ).supported,
          codec,
        )
        await h.setInputFiles('#file', file)
        await expect(h.locator('#status')).toHaveText('Private preview', { timeout: 15000 })
        await expect(h.locator('#qualityMode')).toHaveValue('original')
        await expect(h.locator('#qualityHint')).toContainText(
          codec.toUpperCase() + ' audio converted to stereo AAC',
        )
        await expect(h.locator('#spec')).toContainText(codec.toUpperCase())
        expect(hostLoads.length > 0).toBe(!native)
        await seek(h, 12.5)
        await expect.poll(async () => Math.abs((await frame(h)).t - 12.5)).toBeLessThan(0.08)
        expect(await number(viewer, 'From host')).toBe(0)
        await h.click('#play')
        await advancing(viewer, 13)
        await inSync([h, viewer])
        const output = await metric(viewer, 'Stream codecs')
        expect(output).toMatch(/^avc1\.[\da-f]+, mp4a\.40\.2$/i)
        expect((await h.locator('#spec').innerText()).includes(output.split(',')[0])).toBe(true)
        const levels = await Promise.all([h, viewer].map(sound))
        expect(Math.min(...levels)).toBeGreaterThan(0.005)
        console.log(codec, 'decoder', native ? 'native' : 'built-in', 'audio peaks', levels, output)
        await h.selectOption('#qualityMode', '480')
        await h.click('#applyQuality')
        await expect
          .poll(() => metric(viewer, 'Stream resolution'), { timeout: 14000 })
          .toBe('854 × 480')
        await seek(h, 4)
        await expect
          .poll(async () => Math.abs((await frame(viewer)).t - 4), { timeout: 14000 })
          .toBeLessThan(1.5)
        await advancing(viewer, 4.5)
        await inSync([h, viewer], 0.25)
        expect((await frame(viewer)).audio).toBeGreaterThan(0)
        expect(await metric(viewer, 'Stream codecs')).toContain('mp4a.40.2')
        expect(guestLoads).toHaveLength(0)
        expect(new Set(hostLoads).size).toBe(native ? 0 : 1)
        await h.click('#stop')
        await expect(viewer.locator('#waiting')).toBeVisible()
        await expect.poll(() => number(viewer, 'Cached')).toBe(0)
      })
    },
  )
}

test('AAC, silent and alternate-track files skip the Dolby decoder', async ({
  browser,
  baseURL,
}) => {
  test.skip(live, 'Local fixtures')
  await run(browser, baseURL, async ({ host }) => {
    const { h } = await host()
    const loads = decoderRequests(h)
    for (const name of ['alternate.mkv', 'silent.mp4', 'sync.mkv', 'sync.mp4']) {
      await h.setInputFiles('#file', '.tmp/' + name)
      await expect(h.locator('#status')).toHaveText('Private preview')
      if (name === 'alternate.mkv') await expect(h.locator('#spec')).toContainText('mp4a.40.2')
      await expect(h.locator('#qualityHint')).not.toContainText('converted')
      await h.click('#play')
      await advancing(h, 0.2)
      await h.click('#stop')
    }
    expect(loads).toHaveLength(0)
  })
})

test('Dolby MP4 handles audio preroll, remote files and a host without native audio codecs', async ({
  browser,
  baseURL,
}) => {
  test.skip(live || !existsSync('.tmp/eac3.mp4'), 'Local software fallback and HTTP fixture')
  let requests = 0
  await run(
    browser,
    baseURL,
    async ({ host, join }) => {
      const { h, link } = await host()
      const viewer = await join(link, 'Jade')
      const loads = decoderRequests(h)
      for (const codec of ['ac3', 'eac3']) {
        if (codec === 'ac3') await h.setInputFiles('#file', '.tmp/ac3.mp4')
        else {
          await h.click('#pasteUrl')
          await h.fill('#videoUrl', 'https://media.example.test/dolby.mp4')
          await h.click('#loadUrl')
        }
        await expect(h.locator('#status')).toHaveText('Private preview', { timeout: 15000 })
        await expect(h.locator('#qualityHint')).toContainText(
          codec.toUpperCase() + ' audio converted to stereo AAC',
        )
        await h.click('#play')
        await advancing(viewer, 0.4)
        await seek(h, 22)
        await advancing(viewer, 22.5)
        await inSync([h, viewer])
        expect((await frame(viewer)).audio).toBeGreaterThan(0)
        await h.click('#stop')
        await expect(viewer.locator('#waiting')).toBeVisible()
        await delay(200)
      }
      expect(requests).toBe(1)
      expect(loads.length).toBeGreaterThan(0)
    },
    async (context) => {
      await context.route('https://media.example.test/dolby.mp4', (r) => {
        requests++
        return r.fulfill({ path: '.tmp/eac3.mp4', headers: { 'access-control-allow-origin': '*' } })
      })
      await context.route('**/assets/media.worker-*.js', async (route) => {
        const response = await route.fetch()
        await route.fulfill({
          response,
          body:
            'globalThis.AudioDecoder=undefined;globalThis.AudioEncoder=undefined;\n' +
            (await response.text()),
        })
      })
    },
  )
})
