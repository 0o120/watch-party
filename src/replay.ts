import { bufferAt, type Meta, type Piece } from './protocol'
import type { Transfer } from './transfer'

// This history is local to one viewer and one playback generation. Nothing
// in the peer-serving code can look up a retired fragment.
export const MAX_HISTORY = 64 * 1024 * 1024
export const rewindSteps = [10, 30, 60] as const
export type HistorySeconds = (typeof rewindSteps)[number]

export class ReplayHistory {
  private past = new Map<number, Piece>()
  bytes = 0
  seconds: HistorySeconds = 60
  private forget(n: number) {
    const part = this.past.get(n)
    if (part) {
      this.bytes -= part.bytes.byteLength
      this.past.delete(n)
    }
  }
  trim(live: number, pending?: number) {
    // Opening the media source takes a few frames. Keep the starting
    // keyframe through that handoff even at the very edge of the window.
    const floor = live - this.seconds
    const limit = pending !== undefined ? Math.max(floor - 1, Math.min(floor, pending)) : floor
    for (const [n, { meta }] of this.past) if (meta.end <= limit) this.forget(n)
  }
  retain(meta: Meta, data: Uint8Array<ArrayBuffer> | undefined, live: number) {
    if (
      !meta.n ||
      !data ||
      data.length !== meta.size ||
      meta.end <= live - this.seconds ||
      meta.start >= live ||
      data.length > MAX_HISTORY
    )
      return
    this.forget(meta.n)
    this.past.set(meta.n, { meta, bytes: data })
    this.bytes += data.length
    while (this.bytes > MAX_HISTORY || this.past.size > 64)
      this.forget(this.past.keys().next().value!)
  }
  metadata(active: Map<number, Meta>) {
    if (!this.past.size) return active
    const all = new Map<number, Meta>()
    for (const [n, { meta }] of this.past) all.set(n, meta)
    for (const [n, m] of active) all.set(n, m)
    return all
  }
  read(meta: Meta) {
    return this.past.get(meta.n)?.bytes
  }
  // Stop at the first gap, including late joins and incomplete downloads.
  earliest(live: number, transfer: Pick<Transfer, 'metas' | 'complete'>, from = live) {
    const floor = Math.max(0, live - this.seconds)
    let start = Math.min(from, live)
    const metas = this.metadata(transfer.metas)
    const ordered = [...metas.values()].sort((a, b) => b.start - a.start)
    for (const m of ordered) {
      if (!m.n || m.start >= start) continue
      if (m.end < start - 0.05 || (!this.past.has(m.n) && !transfer.complete(m))) break
      start = m.start
      if (start <= floor) return floor
    }
    return Math.max(floor, start)
  }
  clear() {
    this.past.clear()
    this.bytes = 0
  }
}

type Mode = 'live' | 'paused' | 'watching' | 'catchup'
export class PersonalPlayback {
  readonly history = new ReplayHistory()
  mode: Mode = 'live'
  pending?: number
  waitingForRoom = false
  private stalledSince = 0
  constructor(private video: HTMLVideoElement) {}
  get active() {
    return this.mode !== 'live'
  }
  get paused() {
    return this.mode === 'paused'
  }
  get catching() {
    return this.mode === 'catchup'
  }
  get position() {
    return this.pending ?? this.video.currentTime
  }
  behind(live: number) {
    return Math.max(0, live - this.position)
  }
  expired(live: number, transfer: Transfer) {
    if (!this.active) return false
    if (this.pending !== undefined) return this.behind(live) > this.history.seconds + 1
    return (
      this.behind(live) > this.history.seconds + 0.6 ||
      (bufferAt(this.video, this.position) < 0.04 &&
        this.position + 0.5 < this.history.earliest(live, transfer))
    )
  }
  seek(t: number) {
    this.pending = t
    this.stalledSince = 0
    this.waitingForRoom = false
    if (!this.paused) this.mode = 'watching'
    this.video.pause()
    this.video.playbackRate = 1
  }
  pause() {
    this.mode = 'paused'
    this.video.pause()
    this.video.playbackRate = 1
  }
  resume(catchup = false) {
    this.mode = catchup ? 'catchup' : 'watching'
    this.waitingForRoom = false
    this.stalledSince = 0
  }
  reset(clear = false) {
    this.mode = 'live'
    this.pending = undefined
    this.waitingForRoom = false
    this.stalledSince = 0
    this.video.playbackRate = 1
    if (clear) this.history.clear()
  }
  // Personal playback uses the decoder's clock, not a second projected
  // room clock. A stall therefore costs time instead of skipping a scene.
  tick(live: number, rate: number, hold: boolean, play: () => void) {
    const v = this.video
    if (
      this.pending !== undefined &&
      !v.seeking &&
      v.readyState >= 2 &&
      Math.abs(v.currentTime - this.pending) < 0.2
    )
      this.pending = undefined
    if (this.paused || hold || this.waitingForRoom) {
      if (!v.paused) v.pause()
      if (v.playbackRate !== 1) v.playbackRate = 1
      return
    }
    if (this.behind(live) < (this.catching ? 0.06 : 0.18)) return 'live'
    const headroom = bufferAt(v, this.position)
    if (this.pending !== undefined || v.seeking || v.readyState < 2 || headroom < 0.03) {
      this.stalledSince ||= performance.now()
      if (performance.now() - this.stalledSince > 8000) return 'live'
      return
    }
    this.stalledSince = 0
    const speed = this.catching && headroom > 0.5 ? 1.25 : 1
    if (v.playbackRate !== rate * speed) {
      v.preservesPitch = true
      v.playbackRate = rate * speed
    }
    if (v.paused) play()
  }
}
