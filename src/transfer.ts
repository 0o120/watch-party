import type { Room, MessageAction, JsonValue } from 'trystero'
import {
  BLOCK,
  FRAME,
  MAX_LAG,
  Assembly,
  MAX_CACHE,
  STALE,
  blockId,
  digest,
  expectedLength,
  frameLength,
  integer,
  permitted,
  record,
  scope,
  validMeta,
  type Piece,
  type Meta,
  type Snapshot,
} from './protocol'

type Block = { data: Uint8Array<ArrayBuffer>; source: string }
type Job = { id: string; n: number; i: number; key: string; ticket?: number }
type Inflight = { from: string; at: number; ticket: number; parts?: Assembly; verifying?: boolean }
// At most 1 MiB of requested media, shared across all sources.
const PIPELINE = 16
type Peer = {
  queue: Job[]
  sending: boolean
  pending: number
  speed: number
  rtt: number
  failures: number
  last: number
  credit: number
}
const now = () => performance.now()
const ignore = () => {}
export class Transfer {
  limit = 0
  metas = new Map<number, Meta>()
  private blocks = new Map<string, Block>()
  private counted = new WeakSet<Meta>()
  private peers = new Map<string, Peer>()
  private available = new Map<string, Set<string>>()
  private requests = new Map<string, Inflight>()
  private ticket = 0
  private announced = new Map<number, number>()
  private tries = new Map<string, number>()
  private jobs = new AbortController()
  private wire: MessageAction<Uint8Array>
  private offer: MessageAction<JsonValue>
  private index: MessageAction<JsonValue>
  private pull: MessageAction<JsonValue>
  private key = ''
  private s?: Snapshot
  private updated = 0
  private t = 0
  private announceAt = 0
  private pending = new Set<string>()
  cached = 0
  fromHost = 0
  fromGuests = 0
  upload = 0
  raw = 0
  retries = 0
  rejected = 0
  corrupt = 0
  forwarded = 0
  usableGuest = 0
  sample = ''
  firstSample = ''
  history: { n: number; start: number; end: number; gen: number; bytes: number }[] = []
  assist = true
  private tick = now()
  private budget = 1024 * 1024
  constructor(
    private host: boolean,
    private me: string,
    private admin: string,
    room: Room,
    private audience?: () => string[],
    suffix = '',
  ) {
    this.wire = room.makeAction<Uint8Array>('wp1-block' + suffix)
    this.pull = room.makeAction<JsonValue>('wp1-pull' + suffix)
    this.index = room.makeAction<JsonValue>('wp1-index' + suffix, { roles: 'admin' })
    this.offer = room.makeAction<JsonValue>('wp1-have' + suffix)
    this.wire.onReceive(
      ({ userId, metadata, byteLength }) =>
        this.expected(userId, metadata) === byteLength && byteLength > 0,
    )
    this.wire.onMessage((data, { metadata, userId }) => void this.receive(userId, metadata, data))
    this.index.onReceive(({ userId, byteLength }) => userId === admin && byteLength <= 48000)
    this.index.onMessage((msg, { userId }) => {
      if (
        this.host ||
        userId !== admin ||
        !record(msg) ||
        msg.key !== this.key ||
        !validMeta(msg.m) ||
        !this.allowed(msg.m) ||
        this.metas.has(msg.m.n)
      )
        return
      if (this.size + msg.m.size > MAX_CACHE) return
      this.metas.set(msg.m.n, msg.m)
      this.announced.set(msg.m.n, now())
      this.request()
    })
    this.offer.onReceive(({ byteLength }) => byteLength < 8192)
    this.offer.onMessage((msg, { userId }) => {
      if (
        this.host ||
        userId === admin ||
        !record(msg) ||
        msg.key !== this.key ||
        !Array.isArray(msg.ids) ||
        msg.ids.length > 512
      )
        return
      const ids = this.available.get(userId)
      if (!ids) return
      for (const id of msg.ids) if (typeof id === 'string' && this.lookup(id)) ids.add(id)
      this.request()
    })
    this.pull.onReceive(({ byteLength }) => byteLength <= 512)
    this.pull.onMessage((msg, { userId, metadata }) => {
      const peer = this.peers.get(userId)
      if (
        !peer ||
        (this.audience && !this.audience().includes(userId)) ||
        (!this.host && !this.assist) ||
        !record(msg) ||
        msg.key !== this.key ||
        typeof msg.id !== 'string' ||
        Object.keys(msg).length !== 2
      ) {
        this.rejected++
        return
      }
      const job = this.lookup(msg.id)
      if (
        !job ||
        !this.blocks.has(job.id) ||
        peer.queue.length >= 20 ||
        peer.queue.some((j) => j.id === job.id)
      ) {
        this.rejected++
        return
      }
      // A ticket opts this pull into framed delivery. Older clients omit it.
      peer.queue.push({ ...job, ticket: integer(metadata) ? metadata : undefined })
      void this.serve(userId, peer)
    })
  }
  get size() {
    let bytes = 0
    for (const m of this.metas.values()) bytes += m.size
    return bytes
  }
  join(user: string) {
    this.peers.set(user, {
      queue: [],
      sending: false,
      pending: 0,
      speed: 0,
      rtt: 0,
      failures: 0,
      credit: 512 * 1024,
      last: now(),
    })
    this.available.set(user, new Set())
  }
  leave(user: string) {
    this.peers.delete(user)
    this.available.delete(user)
    for (const [id, r] of this.requests) if (r.from === user) this.requests.delete(id)
  }
  clear() {
    this.jobs.abort()
    this.jobs = new AbortController()
    this.s = undefined
    this.key = ''
    this.cached = 0
    this.blocks.clear()
    this.announced.clear()
    this.metas.clear()
    this.requests.clear()
    this.tries.clear()
    this.pending.clear()
    for (const p of this.peers.values()) {
      p.queue = []
      p.pending = 0
    }
    for (const set of this.available.values()) set.clear()
  }
  setAssist(value: boolean) {
    this.assist = value
    if (!value && !this.host) {
      for (const p of this.peers.values()) p.queue = []
      this.jobs.abort()
      this.jobs = new AbortController()
      this.pending.clear()
    } else this.advertise()
  }
  state(s: Snapshot, t: number, age: number, retire?: (meta: Meta) => void) {
    if (this.key !== scope(s)) {
      this.clear()
      this.key = scope(s)
    }
    this.s = s
    this.updated = now() - age
    this.t = t
    for (const [n, m] of this.metas) {
      if (n && (m.end <= t - 8 || n < s.first || n > s.last)) {
        if (!this.host && m.end <= t && this.complete(m)) retire?.(m)
        this.metas.delete(n)
        this.announced.delete(n)
        m.hashes.forEach((_, i) => {
          const id = blockId(n, i)
          this.cached -= this.blocks.get(id)?.data.length ?? 0
          this.blocks.delete(id)
          this.tries.delete(id)
          this.pending.delete(id)
          this.finish(id)
          for (const set of this.available.values()) set.delete(id)
        })
      }
    }
  }
  private allowed(m: Meta) {
    return this.s && permitted(m, this.s, this.t, this.host ? 0 : now() - this.updated)
  }
  private lookup(id: string) {
    if (!/^\d{1,10}-\d{1,3}$/.test(id)) return
    const [n, i] = id.split('-').map(Number)
    const m = this.metas.get(n)
    if (m && this.allowed(m) && integer(i, m.hashes.length - 1) && blockId(n, i) === id)
      return { id, n, i, key: this.key }
  }
  private expected(from: string, md: unknown) {
    if (
      this.host ||
      !record(md) ||
      md.key !== this.key ||
      typeof md.id !== 'string' ||
      this.blocks.has(md.id) ||
      this.requests.get(md.id)?.from !== from
    )
      return 0
    const job = this.lookup(md.id)
    const req = this.requests.get(md.id)!
    if (!job || req.verifying) return 0
    const length = expectedLength(this.metas.get(job.n)!, job.i)
    if (md.ticket === undefined && md.part === undefined) return length
    return md.ticket === req.ticket ? frameLength(length, md.part) : 0
  }
  add(p: Piece) {
    if (
      !this.host ||
      this.metas.has(p.meta.n) ||
      !this.allowed(p.meta) ||
      !validMeta(p.meta) ||
      this.size + p.bytes.length > MAX_CACHE
    )
      return false
    this.metas.set(p.meta.n, p.meta)
    p.meta.hashes.forEach((_, i) => {
      this.blocks.set(blockId(p.meta.n, i), {
        data: p.bytes.subarray(i * BLOCK, (i + 1) * BLOCK),
        source: this.me,
      })
    })
    this.cached += p.bytes.length
    this.sendIndex(p.meta)
    return true
  }
  private sendIndex(m: Meta, target?: string) {
    const group = this.audience?.()
    if (group && (!group.length || (target && !group.includes(target)))) return
    if (this.allowed(m))
      void this.index
        .send({ key: this.key, m }, { target: target ?? group, signal: this.jobs.signal })
        .catch(ignore)
  }
  announce(target?: string) {
    for (const m of this.metas.values())
      if (!m.n || m.end > this.t - 0.001) this.sendIndex(m, target)
  }
  private async serve(user: string, p: Peer) {
    if (p.sending) return
    p.sending = true
    try {
      while (p.queue.length && this.peers.get(user) === p) {
        const job = p.queue[0]
        const block = this.blocks.get(job.id)
        if (
          !block ||
          job.key !== this.key ||
          !this.lookup(job.id) ||
          (!this.host && !this.assist)
        ) {
          p.queue.shift()
          continue
        }
        const time = now()
        this.budget = Math.min(
          1024 * 1024,
          this.budget + (time - this.tick) * (this.host ? 16000 : 6000),
        )
        this.tick = time
        p.credit = Math.min(512 * 1024, p.credit + (time - p.last) * (this.host ? 10000 : 4000))
        p.last = time
        const length = block.data.length
        if (this.budget < length || p.credit < length) {
          await new Promise((resolve) => setTimeout(resolve, 12))
          continue
        }
        p.queue.shift()
        this.budget -= length
        p.credit -= length
        // Inline sends await local channel backpressure only. Never enqueue a
        // whole movie fragment ahead of a pending chat or timeline update.
        const signal = this.jobs.signal
        try {
          const step = job.ticket === undefined ? length : FRAME
          for (let offset = 0; offset < length; offset += step) {
            if (
              signal.aborted ||
              this.peers.get(user) !== p ||
              !this.lookup(job.id) ||
              (this.audience && !this.audience().includes(user))
            )
              return
            const data = block.data.subarray(offset, offset + step)
            const metadata: JsonValue = { key: job.key, id: job.id }
            if (job.ticket !== undefined) {
              metadata.ticket = job.ticket
              metadata.part = offset / FRAME
            }
            await this.wire.send(data, { target: user, metadata, signal })
            this.upload += data.length
            if (!this.host) this.forwarded += data.length
          }
          const m = this.metas.get(job.n)
          if (m && job.key === this.key && this.s && m.n) {
            this.history.push({
              n: m.n,
              start: m.start,
              end: m.end,
              gen: this.s.gen,
              bytes: length,
            })
            if (this.history.length > 256) this.history.shift()
          }
        } catch {
          break
        }
      }
    } finally {
      p.sending = false
    }
  }
  private finish(id: string) {
    const r = this.requests.get(id)
    if (r) {
      const p = this.peers.get(r.from)
      if (p) p.pending = Math.max(0, p.pending - 1)
      this.requests.delete(id)
    }
  }
  private async receive(user: string, md: unknown, data: Uint8Array) {
    if (!(data instanceof Uint8Array)) return
    this.raw += data.length
    if (
      !record(md) ||
      typeof md.id !== 'string' ||
      !data.length ||
      this.expected(user, md) !== data.length
    )
      return
    const id = md.id
    const { n, i } = this.lookup(id)!
    const m = this.metas.get(n)!
    const req = this.requests.get(id)!
    let bytes: Uint8Array<ArrayBuffer> | undefined
    if (typeof md.part === 'number') {
      req.parts ??= new Assembly(expectedLength(m, i))
      bytes = req.parts.add(md.part, data)
      if (!bytes) return
    } else bytes = new Uint8Array(data)
    req.verifying = true
    const hash = await digest(bytes)
    if (this.requests.get(id) !== req || !this.allowed(m)) return
    const peer = this.peers.get(user)
    this.finish(id)
    if (hash !== m.hashes[i]) {
      this.corrupt++
      this.available.get(user)?.delete(id)
      if (peer) peer.failures += 3
      return
    }
    if (peer) {
      const elapsed = Math.max(1, now() - req.at)
      peer.speed = peer.speed * 0.7 + (0.3 * bytes.length) / elapsed
      peer.rtt = peer.rtt * 0.7 + 0.3 * elapsed
      peer.failures = Math.max(0, peer.failures - 0.1)
    }
    this.blocks.set(id, { data: bytes, source: user })
    this.cached += bytes.length
    if (user === this.admin) this.fromHost += bytes.length
    else this.fromGuests += bytes.length
    if (this.assist && n && this.peers.size > 1) this.pending.add(id)
    this.request()
  }
  advertise(all = true) {
    if (this.host || !this.assist || !this.key || now() - this.updated >= STALE) return
    const ids = [...(all ? this.blocks.keys() : this.pending)].filter((id) => !id.startsWith('0-'))
    this.pending.clear()
    const target = [...this.peers.keys()].filter((p) => p !== this.admin)
    if (!target.length) return
    for (let i = 0; i < ids.length; i += 400)
      void this.offer
        .send({ key: this.key, ids: ids.slice(i, i + 400) }, { target, signal: this.jobs.signal })
        .catch(ignore)
  }
  pump() {
    for (const [u, p] of this.peers) if (p.queue.length) void this.serve(u, p)
    if (this.host) return
    if (this.pending.size || now() - this.announceAt > 3500) {
      const all = now() - this.announceAt > 3500
      if (all) this.announceAt = now()
      this.advertise(all)
    }
    this.request()
  }
  private request() {
    const s = this.s
    const time = now()
    if (this.host || !s || time - this.updated >= STALE || !this.peers.has(this.admin)) return
    for (const [id, r] of this.requests) {
      const p = this.peers.get(r.from)
      const m = this.metas.get(Number(id.split('-')[0]))
      if (
        !p ||
        !m ||
        time - r.at >
          (r.from === this.admin
            ? Math.min(14000, Math.max(3500, p.rtt * 3))
            : Math.min(1700, Math.max(550, p.rtt * 4))) ||
        (r.from !== this.admin &&
          s.mode === 'playing' &&
          m.start < this.t + 0.65 &&
          time - r.at > 260)
      ) {
        this.finish(id)
        if (p) p.failures++
        this.available.get(r.from)?.delete(id)
      }
    }
    for (const m of [...this.metas.values()].sort((a, b) => a.n - b.n)) {
      if (this.limit && m.n && m.start >= this.t + this.limit) continue
      if (!this.allowed(m) || (m.n && m.end < this.t - MAX_LAG - 0.25)) continue
      for (let i = 0; i < m.hashes.length; i++) {
        if (this.requests.size >= PIPELINE) return
        const id = blockId(m.n, i)
        if (this.blocks.has(id) || this.requests.has(id)) continue
        const tries = this.tries.get(id) ?? 0
        if (tries >= 6) continue
        let from = this.admin
        if (m.n && s.seeds.length > 1 && tries < 2) {
          const seed = s.seeds[(m.n + i) % s.seeds.length]
          let score = -Infinity
          for (const [user, ids] of this.available) {
            const p = this.peers.get(user)!
            if (!ids.has(id) || !s.seeds.includes(user) || p.pending >= 6 || p.failures >= 3)
              continue
            const value = Math.log(1 + p.speed) - p.rtt / 300 - p.pending - p.failures * 2
            if (value > score) {
              score = value
              from = user
            }
          }
          const reserved =
            seed !== this.me && this.peers.has(seed) && time - this.announced.get(m.n)! < 900
          if (
            !tries &&
            from === this.admin &&
            reserved &&
            (s.mode !== 'playing' || m.start > this.t + 1.2)
          )
            continue
        }
        const peer = this.peers.get(from)!
        // Avoid repeatedly timing out the back of a deep queue on a slow
        // link. A few outstanding blocks still keep the data channel busy.
        if (peer.pending >= (peer.rtt > 1200 ? 4 : PIPELINE)) continue
        peer.pending++
        if (tries) this.retries++
        this.tries.set(id, tries + 1)
        const ticket = (this.ticket = (this.ticket + 1) & 0x7fffffff)
        this.requests.set(id, { from, at: time, ticket })
        void this.pull
          .send({ key: this.key, id }, { target: from, metadata: ticket, signal: this.jobs.signal })
          .catch(ignore)
      }
    }
  }
  complete(m: Meta) {
    return m.hashes.every((_, i) => this.blocks.has(blockId(m.n, i)))
  }
  // While the viewer is replaying, MSE may contain only their local
  // position. Measure the verified reserve at the room's clock separately.
  ahead(t: number) {
    let end = t
    for (const m of [...this.metas.values()].sort((a, b) => a.n - b.n)) {
      if (!m.n || m.end <= end) continue
      if (m.start > end + 0.08 || !this.complete(m)) break
      end = m.end
    }
    return end - t
  }
  read(m: Meta) {
    const parts = m.hashes.map((_, i) => this.blocks.get(blockId(m.n, i)))
    if (parts.some((p) => !p)) return
    const bytes = new Uint8Array(m.size)
    parts.forEach((p, i) => bytes.set(p!.data, i * BLOCK))
    return bytes
  }
  appended(m: Meta) {
    if (this.counted.has(m)) return
    this.counted.add(m)
    m.hashes.forEach((_, i) => {
      const id = blockId(m.n, i)
      const b = this.blocks.get(id)
      if (b && b.source !== this.admin) {
        this.usableGuest += b.data.length
        this.sample = `${id} · ${b.data.length} B · ${m.start.toFixed(2)}–${m.end.toFixed(2)} s`
        this.firstSample ||= this.sample
      }
    })
  }
}
