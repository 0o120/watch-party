import type { JsonValue, MessageAction, Room } from 'trystero'
import { integer, record, token, type Info } from './protocol'
import { compatible } from './player'

export type Fit = 'Supported' | 'Try 720p' | 'Unsupported' | 'Checking' | 'Unknown'
type Result = { fit: Fit; mbps?: number }
const part = 12 * 1024
const now = () => performance.now()
const safeId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)
const statuses = ['Supported', 'Try 720p', 'Unsupported'] as const
export function recommended(rate: number, source?: number) {
  const budget = rate * 0.7
  if (source && source * 1.15 <= budget) return 'Original quality'
  if (budget >= 15.3) return '2160p'
  if (budget >= 5.3) return '1080p'
  if (budget >= 2.8) return '720p'
  if (budget >= 1.3) return '480p'
  return 'Auto at a reduced bitrate'
}

// Never offer the URL, filename or movie data for a compatibility check.
// The optional upload test uses a separate, fixed-size non-media action.
export class Preflight {
  readonly results = new Map<string, Result>()
  private check: MessageAction<JsonValue>
  private probe: MessageAction<Uint8Array>
  private offer?: {
    id: string
    mime: string
    width: number
    height: number
    fps: number
    mbps: number
  }
  private sentAt = 0
  private inspected = ''
  private lastCheck = -Infinity
  private trial?: {
    id: string
    at: number
    parts: number
    cancel: AbortController
    waiting: Set<string>
  }
  private receiving?: { id: string; count: number; at: number; parts: number }
  private lastTrial = -Infinity
  private closed = false
  result = ''
  local: Fit | '' = ''
  constructor(
    room: Room,
    private host: boolean,
    private admin: string,
    private active: () => boolean,
  ) {
    this.check = room.makeAction<JsonValue>('wp-check')
    this.probe = room.makeAction<Uint8Array>('wp-speed', { roles: 'admin' })
    this.check.onReceive(({ byteLength }) => byteLength < 512)
    this.check.onMessage((data, { userId }) => {
      if (this.closed || !record(data) || !safeId(data.id)) return
      const id = data.id
      if (host) {
        const row = this.results.get(userId)
        if (!row) return
        if (id === this.offer?.id && data.type === 'fit') {
          const fit = statuses.find((x) => x === data.fit)
          if (fit) row.fit = fit
        }
        const trial = this.trial
        if (
          data.type === 'go' &&
          trial &&
          id === trial.id &&
          trial.waiting.has(userId) &&
          !this.sending.has(userId)
        ) {
          this.sending.add(userId)
          void this.sendTest(userId, id, trial.parts, trial.cancel.signal)
        }
        if (data.type === 'done' && trial && trial.id === id && trial.waiting.delete(userId)) {
          const elapsed = Math.max(1, now() - trial.at)
          row.mbps = Math.min(1000, (part * trial.parts * 8) / elapsed / 1000)
          if (!trial.waiting.size) this.finish()
        }
      } else if (userId === this.admin) {
        if (data.type === 'clear') {
          this.local = ''
          this.inspected = ''
        } else if (
          data.type === 'probe' &&
          integer(data.parts, 96) &&
          data.parts >= 8 &&
          !active() &&
          now() - this.lastTrial > 4000
        ) {
          this.lastTrial = now()
          this.receiving = { id, parts: data.parts, count: 0, at: now() }
          this.send({ type: 'go', id }, this.admin)
        } else if (
          data.type === 'format' &&
          now() - this.lastCheck > 100 &&
          typeof data.mime === 'string' &&
          /^video\/mp4; codecs="[a-z0-9.]+(, [a-z0-9.-]+)?"$/i.test(data.mime) &&
          integer(data.width, 16384) &&
          integer(data.height, 16384) &&
          typeof data.fps === 'number' &&
          data.fps > 0 &&
          data.fps < 1000 &&
          typeof data.mbps === 'number' &&
          data.mbps >= 0 &&
          data.mbps < 10000
        ) {
          this.lastCheck = now()
          void this.inspect(id, {
            mime: data.mime,
            width: data.width,
            height: data.height,
            fps: data.fps,
            mbps: data.mbps,
            duration: 1,
          })
        }
      }
    })
    this.probe.onReceive(
      ({ userId, byteLength }) => !host && userId === admin && byteLength === part,
    )
    this.probe.onMessage((bytes, { userId, metadata }) => {
      const r = this.receiving
      if (
        this.closed ||
        host ||
        userId !== admin ||
        !r ||
        metadata !== r.id ||
        bytes.byteLength !== part ||
        now() - r.at > 12000 ||
        active()
      )
        return
      if (++r.count === r.parts) {
        this.receiving = undefined
        this.send({ type: 'done', id: r.id }, admin)
      }
    })
  }
  private sending = new Set<string>()
  private async sendTest(target: string, id: string, count: number, signal: AbortSignal) {
    const data = new Uint8Array(part)
    try {
      for (let i = 0; i < count && !signal.aborted && !this.active(); i++) {
        await this.probe.send(data, { target, metadata: id, signal })
        if (i % 8 === 7) await new Promise((resolve) => setTimeout(resolve, 4))
      }
    } catch {
      /* Closed or interrupted links time out in finish(). */
    }
  }
  private send(data: JsonValue, target?: string) {
    const to = target ?? [...this.results.keys()]
    if (!this.closed && to.length) void this.check.send(data, { target: to }).catch(() => {})
  }
  private async inspect(id: string, info: Info) {
    this.inspected = id
    let fit: Fit = 'Supported'
    try {
      compatible(info)
      if (navigator.mediaCapabilities?.decodingInfo) {
        const result = await navigator.mediaCapabilities
          .decodingInfo({
            type: 'media-source',
            video: {
              contentType: info.mime.replace(/, [^"]+/, ''),
              width: info.width,
              height: info.height,
              bitrate: Math.max(1, Math.round(info.mbps * 1e6)),
              framerate: info.fps,
            },
          })
          .catch(() => undefined)
        if (result && (!result.supported || !result.smooth)) fit = 'Try 720p'
      }
    } catch {
      fit = 'Unsupported'
    }
    if (this.inspected !== id || this.closed) return
    this.local = fit
    this.send({ type: 'fit', id, fit }, this.admin)
  }
  join(id: string) {
    if (!this.host || this.results.has(id)) return
    this.results.set(id, { fit: this.offer ? 'Checking' : 'Unknown' })
    if (this.offer) {
      this.sentAt = now()
      this.send({ type: 'format', ...this.offer }, id)
    }
    this.result = ''
  }
  leave(id: string) {
    this.results.delete(id)
    this.trial?.waiting.delete(id)
    this.result = ''
  }
  preview(info?: Info) {
    if (!this.host) return
    if (!info) {
      if (this.offer) this.send({ type: 'clear', id: this.offer.id })
      this.offer = undefined
      this.result = ''
      for (const row of this.results.values()) row.mbps = undefined
      return
    }
    const { width, height, mime, mbps } = info
    this.sentAt = now()
    this.offer = { width, height, mime, mbps, fps: info.fps || 24, id: token() }
    for (const row of this.results.values()) row.fit = 'Checking'
    this.send({ type: 'format', ...this.offer })
  }
  get running() {
    return !!this.trial
  }
  get cooldown() {
    return now() - this.lastTrial < 4500
  }
  start() {
    if (!this.host || this.active() || this.running || !this.results.size || this.cooldown) return
    const parts = Math.min(80, Math.floor(512 / this.results.size))
    const id = token()
    this.sending.clear()
    this.lastTrial = now()
    this.result = ''
    for (const row of this.results.values()) row.mbps = undefined
    this.trial = {
      id,
      parts,
      at: now(),
      cancel: new AbortController(),
      waiting: new Set(this.results.keys()),
    }
    this.send({ type: 'probe', id, parts })
  }
  private finish() {
    const trial = this.trial
    if (!trial) return
    this.cancel()
    const rates = [...this.results.values()].flatMap((x) => (x.mbps === undefined ? [] : [x.mbps]))
    if (!rates.length) {
      this.result = 'No test results. Check the connection and try again.'
      return
    }
    const low = Math.min(...rates)
    const issues = [...this.results.values()].some(
      (r) => r.fit === 'Unsupported' || r.fit === 'Try 720p',
    )
    this.result =
      low.toFixed(1) +
      ' Mbps slowest · Try ' +
      (issues ? 'Auto for compatibility' : recommended(low, this.offer?.mbps)) +
      (trial.waiting.size ? ' · Partial results' : '')
  }
  cancel() {
    this.trial?.cancel.abort()
    this.trial = undefined
    this.receiving = undefined
  }
  tick() {
    if (this.trial && now() - this.trial.at > 11000) this.finish()
    if (this.host && this.offer && now() - this.sentAt > 2500) {
      for (const [id, row] of this.results) {
        if (row.fit === 'Checking') {
          row.fit = 'Unknown'
          this.send({ type: 'format', ...this.offer }, id)
        }
      }
    }
  }
  close() {
    this.closed = true
    this.cancel()
    this.results.clear()
  }
}
