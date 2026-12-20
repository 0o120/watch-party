import { expect, test, webkit } from '@playwright/test'
import { localRelay } from './relay.mjs'
import { advancing } from './browser.mjs'

// Independently check the real encoded fragments through Apple's media
// stack. This isolates codec/append failures from ICE and signaling.
test('macOS WebKit decodes the host’s actual 1080p SDR and AAC fragments', async ({ browser }) => {
  test.skip(!process.env.MAC_WEBKIT && !process.env.CHECK_DECODER, 'Dedicated decoder check')
  const viewer = process.env.MAC_WEBKIT
    ? await webkit.launch({ channel: undefined, args: [] })
    : browser
  const ctx = await browser.newContext()
  const root = 'http://localhost:5173/watch-party/'
  try {
    await localRelay()(ctx)
    const h = await ctx.newPage()
    await h.goto(root + 'tests/probe.html')
    await h.waitForFunction(() => window.opened)
    await h.setInputFiles('input', '.tmp/opus-hdr.mkv')
    await h.waitForFunction(() => window.party.info && !window.party.loading)
    await h.evaluate(() =>
      window.party.setQuality({ mode: '1080', height: 1080, mbps: 5, processing: 'sdr' }),
    )
    await h.click('button')
    await h.waitForFunction(
      () => window.party.last >= 3 || window.party.notice || window.party.error,
    )
    const media = await h.evaluate(() => {
      const p = window.party
      const blocks = [0, 1, 2, 3].map((n) => {
        const meta = p.transfer.metas.get(n)
        if (!meta) throw new Error(p.error || p.notice || 'Missing encoded fragment')
        return { meta, bytes: p.transfer.read(meta) }
      })
      return { blocks, info: p.streamInfo }
    })
    const v = await viewer.newPage()
    await v.goto(root)
    console.log(
      'Codec support',
      await v.evaluate(
        (mime) => ({
          mse: typeof window.MediaSource,
          managed: typeof window.ManagedMediaSource,
          old: window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.420028, opus"'),
          actual: mime,
          supported: window.MediaSource?.isTypeSupported(mime),
        }),
        media.info.mime,
      ),
    )
    await v.evaluate(async ({ blocks, info }) => {
      const { Reader } = await import('./src/player.ts')
      const video = document.createElement('video')
      video.style.cssText = 'position:static;display:block;width:640px;height:360px'
      video.playsInline = true
      video.controls = true
      const play = document.createElement('button')
      play.textContent = 'Start decoder check'
      play.onclick = () => video.play()
      document.body.replaceChildren(play, video)
      const metas = new Map(blocks.map((x) => [x.meta.n, x.meta]))
      const reader = new Reader(video, info, (why) => {
        window.decodeError = why
      })
      window.reader = reader
      for (let i = 0; i < 2; i++) {
        await reader.feed(
          0,
          metas,
          (m) => blocks[m.n].bytes,
          () => {},
        )
        if (window.decodeError) throw new Error(window.decodeError)
      }
    }, media)
    await v.getByRole('button', { name: 'Start decoder check' }).click()
    await advancing(v, 2.25)
    const output = await v
      .locator('video')
      .evaluate((v) => [v.videoWidth, v.videoHeight, v.audioTracks?.length, v.currentTime])
    console.log('Decoded width, height, audio tracks and time', output)
    expect(output.slice(0, 2)).toEqual([1920, 1080])
    if (process.env.MAC_WEBKIT) expect(output[2]).toBe(1)
    await v.close()
  } finally {
    await ctx.close()
    if (viewer !== browser) await viewer.close()
  }
})
