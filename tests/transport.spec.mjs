import { test, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { localRelay } from './relay.mjs'
import { advancing, clip, delay, frame, inSync, live } from './browser.mjs'

// Only the development harness exposes the transport to these fault injections.
// Neither this entry point nor the relay is in Vite's production graph.
test.skip(live, 'Local development probe')
const url = 'http://localhost:5173/watch-party/tests/probe.html'
async function probe(browser, scenario) {
  const contexts = []
  const relay = localRelay()
  const open = async (host) => {
    const c = await browser.newContext()
    contexts.push(c)
    await relay(c)
    const p = await c.newPage()
    try {
      await p.goto(host ? await host.evaluate(() => window.party.link) : url)
    } catch {
      throw new Error('Test harness unavailable')
    }
    await p.waitForFunction(() => window.opened)
    await p.click('body', { position: { x: 3, y: 3 } })
    if (host) await p.waitForFunction(() => window.party.received > 0)
    return p
  }
  try {
    const h = await open()
    const a = await open(h)
    const start = async (file = clip) => {
      await h.setInputFiles('input', file)
      await h.waitForFunction(() => window.party.info)
      await h.click('button')
    }
    await scenario({ h, a, open: () => open(h), start })
  } finally {
    await Promise.all(contexts.map((c) => c.close()))
  }
}

test('a revoked viewer grant and old seek generations cannot change the clock', async ({
  browser,
}) => {
  await probe(browser, async ({ h, a, start }) => {
    await start()
    await advancing(a, 0.3)
    await h.evaluate(() => window.party.setViewerControl(true))
    await a.waitForFunction(() => window.party.canControl)
    await a.evaluate(() => {
      const p = window.party
      const { session, media, gen, seq, control } = p.state
      window.old = { type: 'transport', op: 'seek', session, media, gen, seq, control, t: 61 }
    })
    await h.evaluate(() => window.party.setViewerControl(false))
    await a.waitForFunction(() => !window.party.canControl)
    const submit = () => a.evaluate(() => window.party.msg(window.old, window.party.admin))
    await submit()
    await delay(300)
    expect((await frame(h)).t).toBeLessThan(10)
    await h.evaluate(() => window.party.setViewerControl(true))
    await a.waitForFunction(() => window.party.canControl)
    await submit()
    await delay(300)
    expect((await frame(h)).t).toBeLessThan(10)
    await a.evaluate(() => {
      const p = window.party
      window.old.control = p.state.control
      p.seek(26)
    })
    await advancing(a, 26)
    await submit()
    await delay(400)
    expect((await frame(h)).t).toBeLessThan(40)
  })
})

test('viewer can rejoin the same active room after losing the data connection', async ({
  browser,
}) => {
  await probe(browser, async ({ a, h, start }) => {
    await start()
    await advancing(a, 1)
    await a.evaluate(async () => {
      const p = window.party
      window.previousRoom = p.room
      await p.room.leave()
      p.lost()
    })
    await a.waitForFunction(
      () => window.party.room !== window.previousRoom && window.party.offline === 0,
      null,
      { timeout: 17500 },
    )
    await advancing(a, 4)
    await inSync([h, a], 2.1)
    expect(await a.evaluate(() => window.ended)).toBeUndefined()
  })
})

test('a sustained stall can pause and automatically resume the room only when enabled', async ({
  browser,
}) => {
  await probe(browser, async ({ h, a, start }) => {
    await start()
    await advancing(a, 0.5)
    await h.evaluate(() => {
      window.party.pauseOnStall = true
    })
    await a.evaluate(() => {
      const p = window.party
      window.realConnection = p.shareConnection
      p.shareConnection = () =>
        p.msg({
          type: 'connection',
          label: 'Poor',
          ping: 90,
          stalled: true,
          buffer: 0,
          media: p.state.media,
          gen: p.state.gen,
        })
    })
    await delay(1500)
    expect((await frame(h)).paused).toBe(false)
    await h.waitForFunction(() => window.party.holding, null, { timeout: 8500 })
    expect((await frame(h)).paused).toBe(true)
    await a.evaluate(() => {
      window.party.shareConnection = window.realConnection
      window.party.shared = undefined
    })
    await h.waitForFunction(() => !window.party.holding && !window.party.video.paused, null, {
      timeout: 8000,
    })
    await inSync([h, a], 2.1)
  })
})

test('Auto lowers the stream target on a constrained upload without resetting the timeline', async ({
  browser,
}) => {
  test.skip(!existsSync('.tmp/long.mp4'), 'Generate the 1080p test source')
  await probe(browser, async ({ h, a }) => {
    await h.setInputFiles('input', '.tmp/long.mp4')
    await h.waitForFunction(() => window.party.info)
    await h.evaluate(() => {
      const p = window.party,
        wire = p.transfer.wire
      p.setQuality({ mode: 'auto', height: 720, mbps: 2.5 })
      // Pace actual media payloads below the initial rate. Timeline messages,
      // feedback and decoding remain untouched.
      p.transfer.wire = {
        send: async (data, opts) => {
          await new Promise((r) => setTimeout(r, (data.byteLength * 8) / 1900))
          return wire.send(data, opts)
        },
      }
    })
    await h.click('button')
    const gen = await h.evaluate(() => window.party.state.gen)
    await h.waitForFunction(() => window.party?.streamInfo?.mbps < 2.5, null, { timeout: 26000 })
    const reduced = await h.evaluate(() => {
      const p = window.party
      const latest = p.transfer.metas.get(p.last)
      return { rate: p.streamInfo.mbps, start: latest.start, gen: p.state.gen }
    })
    expect(reduced.gen).toBe(gen)
    expect(reduced.rate).toBeGreaterThanOrEqual(0.5)
    await advancing(a, reduced.start + 5)
    await inSync([h, a], 2.1)
    const measured = await h.evaluate((start) => {
      const periods = [...window.party.transfer.metas.values()].filter(
        (m) => m.n && m.start >= start,
      )
      return (
        periods.reduce((sum, m) => sum + 8 * m.size, 0) /
        periods.reduce((sum, m) => sum + m.end - m.start, 0) /
        1e6
      )
    }, reduced.start)
    expect(measured).toBeLessThan(2.3)
    console.log('Auto adjusted target, position and measured Mbps', reduced, measured)
  })
})

test('bounded serving, no middle bytes, forged controls, corrupt, delayed, duplicate and stale data', async ({
  browser,
}) => {
  await probe(browser, async ({ h, a, start }) => {
    await h.evaluate(() => {
      const x = window.party.transfer,
        wire = x.wire
      let first = true
      window.sent = []
      x.wire = {
        send: async (data, opts) => {
          const { key, id } = opts.metadata
          const n = Number(id.split('-')[0])
          const m = x.metas.get(n)
          if (n && m)
            window.sent.push({
              n,
              start: m.start,
              end: m.end,
              time: window.party.position,
              lead: window.party.lead,
              current: key === x.key,
              generation: window.party.state.gen,
            })
          if (first && id !== '0-0') {
            first = false
            const corrupt = data.slice()
            corrupt[0] ^= 1
            await wire.send(corrupt, opts)
            return
          }
          if (id === '2-0') {
            await new Promise((resolve) => setTimeout(resolve, 160))
            await wire.send(data, opts)
            await wire.send(data, opts).catch(() => {})
          } else await wire.send(data, opts)
        },
      }
    })
    await start()
    await advancing(a, 1)
    const guarded = await a.evaluate(async () => {
      const p = window.party
      try {
        await p.timeline.send({ ...p.state, mode: 'ended', seq: 9999 })
        return false
      } catch {
        return true
      }
    })
    expect(guarded).toBeTruthy()
    await h.click('button')
    await inSync([h, a])
    const first = await a.evaluate(() => {
      const x = window.party.transfer
      return {
        corrupt: x.corrupt,
        retries: x.retries,
        key: x.key,
        fromHost: x.fromHost,
        net: x.raw,
        cached: x.cached,
      }
    })
    expect(first.corrupt).toBe(1)
    expect(first.retries).toBeGreaterThan(0)
    expect(first.net).toBeGreaterThan(first.fromHost)
    expect(first.cached).toBe(first.fromHost)
    const refused = await h.evaluate(() => window.party.transfer.rejected)
    await a.evaluate(async () => {
      const p = window.party,
        x = p.transfer
      for (const data of [
        { id: '44-0' },
        { id: '1-999' },
        { id: '1-0', offset: 32000 },
        { id: '1-0', key: 'expired' },
      ])
        await x.pull.send({ key: x.key, ...data }, { target: p.admin })
    })
    await expect.poll(() => h.evaluate(() => window.party.transfer.rejected)).toBe(refused + 4)
    await h.evaluate(() => window.party.seek(88))
    await a.waitForFunction(
      () =>
        Math.abs(window.party.video.currentTime - 88) < 0.05 && window.party.video.readyState >= 2,
    )
    // Inspect real sends before intentionally injecting an obsolete block.
    const sent = await h.evaluate(() => window.sent)
    await h.evaluate(async (old) => {
      const p = window.party,
        x = p.transfer
      await x.wire
        .send(new Uint8Array(2048), {
          target: [...p.people.keys()].find((id) => id !== p.me),
          metadata: { key: old, id: '1-0' },
        })
        .catch(() => {})
    }, first.key)
    const actual = [...new Set(sent.map((s) => s.n))]
    console.log(
      'Sent segment IDs, refusals, corruptions and retries',
      actual,
      'observed leads',
      [...new Set(sent.map((s) => s.lead))],
      refused + 4,
      first.corrupt,
      first.retries,
    )
    // The starting window can grow from 15 s to 21 or 24 s. Check the
    // per-send window and generation rather than assuming a fixed clip ID.
    const initial = Number(first.key.split('.')[1])
    expect(actual).toContain(1)
    expect(actual).toContain(45)
    expect(
      sent.filter(
        (s) =>
          !s.current ||
          ![15, 21, 24].includes(s.lead) ||
          s.start >= s.time + s.lead ||
          s.end <= s.time - 10 ||
          s.end > s.time + 30 ||
          (s.generation === initial
            ? s.time >= 4
            : s.generation !== initial + 1 || s.start < 88 || s.time !== 88),
      ),
    ).toEqual([])
    expect(await a.evaluate(() => window.party.transfer.corrupt)).toBe(1)
    for (const t of [40, 1, 105, 32, 67, 6]) {
      await h.evaluate((t) => window.party.seek(t), t)
      await a.waitForFunction(
        (t) =>
          Math.abs(window.party.video.currentTime - t) < 0.06 && window.party.video.readyState >= 2,
        t,
      )
      expect(await a.evaluate(() => window.party.transfer.cached)).toBeLessThan(2400000)
    }
    await h.evaluate(() => window.party.stop())
    await a.waitForFunction(() => !window.party.active)
    const before = await h.evaluate(() => window.party.transfer.upload)
    await delay(1100)
    expect(await h.evaluate(() => window.party.transfer.upload)).toBe(before)
    expect(await a.evaluate(() => window.party.transfer.cached)).toBe(0)
  })
})

test('in-flight forwarding peer departure and interrupted host snapshots', async ({ browser }) => {
  await probe(browser, async ({ h, a, open, start }) => {
    const b = await open()
    await a.waitForFunction(() => window.party.people.size === 3)
    await b.evaluate(() => {
      const x = window.party.transfer,
        wire = x.wire
      x.wire = {
        send: async (...args) => {
          window.inFlight = true
          await new Promise((r) => setTimeout(r, 750))
          return wire.send(...args)
        },
      }
    })
    await start()
    await b.waitForFunction(() => window.inFlight, null, { timeout: 11000 })
    await b.close()
    await advancing(a, 2)
    await inSync([h, a])
    await h.evaluate(() => {
      const p = window.party
      window.timeline = p.timeline
      p.timeline = { send: async () => {} }
    })
    await a.waitForFunction(() => window.party.offline > 0, null, { timeout: 9000 })
    const stopped = await frame(a)
    expect(stopped.paused).toBe(true)
    expect(await a.evaluate(() => window.party.transfer.cached)).toBe(0)
    const time = Date.now()
    await h.evaluate(() => {
      window.party.timeline = window.timeline
      window.party.send()
    })
    await advancing(a, 5)
    await inSync([h, a])
    console.log('Convergence after host heartbeat recovery (ms)', Date.now() - time)
    await h.close()
    await a.waitForFunction(() => window.party.offline > 0, null, { timeout: 9000 })
    await a.waitForFunction(() => window.ended, null, { timeout: 24000 })
    expect(await a.evaluate(() => window.party.transfer.cached)).toBe(0)
  })
})

test('repairs a browser-evicted range from verified cache without downloading again', async ({
  browser,
}) => {
  await probe(browser, async ({ h, a, start }) => {
    await start()
    await advancing(a, 1)
    await h.click('button')
    await inSync([h, a])
    // A pause at 1.004 s with 15 s of lead requires the entire 16–18 s
    // fragment. Applying a time tolerance before choosing that fragment
    // can mistake its first download for a repair of the 4–10 s gap.
    await h.waitForFunction(
      () => {
        const p = window.party
        const end = p.transfer.metas.get(p.last)?.end
        return p.mode === 'paused' && end >= Math.min(p.info.duration, p.position + p.lead)
      },
      null,
      { timeout: 8000 },
    )
    const last = await h.evaluate(() => window.party.last)
    await a.waitForFunction(
      (last) => {
        const p = window.party
        const end = p.transfer.metas.get(last)?.end
        return (
          p.mode === 'paused' &&
          p.video.buffered.length &&
          p.video.buffered.end(0) >= end - 0.01 &&
          !p.reader.working &&
          !p.transfer.requests.size
        )
      },
      last,
      { timeout: 8000 },
    )
    const before = await a.evaluate(async () => {
      const p = window.party,
        sb = p.reader.source
      const bytes = p.transfer.fromHost
      sb.remove(4, 10)
      await new Promise((resolve) => sb.addEventListener('updateend', resolve, { once: true }))
      return { bytes, end: p.video.buffered.end(0) }
    })
    expect(before.end).toBeLessThan(5)
    await a.waitForFunction(() => window.party.video.buffered.end(0) > 12, null, { timeout: 5000 })
    expect(await a.evaluate(() => window.party.transfer.fromHost)).toBe(before.bytes)
    await h.click('button')
    await advancing(a, 5)
  })
})

test('recovers from an exhausted video buffer while chat and the host clock stay connected', async ({
  browser,
}) => {
  await probe(browser, async ({ h, a, start }) => {
    await start()
    await advancing(a, 1)
    await h.evaluate(() => {
      const transfer = window.party.transfer
      window.savedWire = transfer.wire
      transfer.wire = { send: async () => {} }
    })
    await a.waitForFunction(
      () => window.party.follower.buffering && window.party.video.paused,
      null,
      { timeout: 28000 },
    )
    await a.evaluate(() => {
      const p = window.party
      p.video.addEventListener(
        'playing',
        () => {
          const v = p.video
          window.restarted = v.buffered.end(v.buffered.length - 1) - v.currentTime
        },
        { once: true },
      )
    })
    await delay(1100)
    await h.evaluate(() => {
      window.party.transfer.wire = window.savedWire
    })
    await a.waitForFunction(() => window.restarted > 0, null, { timeout: 13000 })
    const report = await a.evaluate(() => ({
      ahead: window.restarted,
      goal: window.party.startGoal,
    }))
    console.log('Refill after interruption', report)
    expect(report.goal).toBe(8)
    expect(report.ahead).toBeGreaterThan(5)
    await delay(1200)
    expect((await frame(a)).paused).toBe(false)
    expect(Math.abs((await frame(h)).t - (await frame(a)).t)).toBeLessThan(2.1)
  })
})
