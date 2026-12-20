import type { Room } from 'trystero'
import { record } from './protocol'

// Membership and the microphone are separate: a listener never needs to grant
// capture permission. Tracks start disabled and are stopped on departure.
export class Voice {
  joined = false
  push = true
  talking = false
  pending = false
  error = ''
  readonly members = new Set<string>()
  readonly speakers = new Set<string>()
  private local?: MediaStream
  private incoming = new Map<string, HTMLAudioElement>()
  private volumes = new Map<string, number>()
  private meters = new Map<string, { node: MediaStreamAudioSourceNode; meter: AnalyserNode }>()
  private context?: AudioContext
  private heard = 0
  private samples = new Float32Array(512)
  private closed = false
  private request = 0
  private attached = new Set<string>()
  constructor(
    private room: Room,
    private announce: (joined: boolean, talking: boolean, target?: string) => void,
  ) {
    room.onPeerStream((stream, { userId, metadata }) => {
      if (
        this.closed ||
        !this.joined ||
        !record(metadata) ||
        metadata.kind !== 'voice' ||
        !this.members.has(userId) ||
        stream.getAudioTracks().length !== 1 ||
        stream.getVideoTracks().length
      )
        return
      this.detach(userId)
      const player = new Audio()
      this.incoming.set(userId, player)
      player.volume = this.volume(userId)
      this.meter(userId, stream)
      player.srcObject = stream
      player.autoplay = true
      void this.play(player)
      stream.getAudioTracks()[0].onended = () => {
        if (this.incoming.get(userId) === player) this.detach(userId)
      }
    })
  }
  private async play(player: HTMLAudioElement) {
    try {
      await player.play()
    } catch {
      if (player.srcObject && this.joined) this.error = 'Tap Enable sound to hear voice chat.'
    }
  }
  resume() {
    this.error = ''
    void this.context?.resume().catch(() => {})
    for (const player of this.incoming.values()) void this.play(player)
  }
  get enabled() {
    return !!this.local
  }
  join() {
    if (this.closed || this.joined) return
    try {
      this.context = new AudioContext()
      void this.context.resume().catch(() => {})
    } catch {
      /* Native voice playback still works without a meter. */
    }
    this.joined = true
    this.announce(true, false)
  }
  sync(target?: string) {
    if (this.joined) this.announce(true, this.talking, target)
  }
  member(id: string, joined: boolean, talking: boolean) {
    if (!joined) {
      this.remove(id)
      return
    }
    const fresh = !this.members.has(id)
    this.members.add(id)
    if (talking) this.speakers.add(id)
    else this.speakers.delete(id)
    if (fresh && this.joined) this.sync(id)
    this.attach(id)
  }
  private attach(id: string) {
    const stream = this.local
    if (!stream || !this.members.has(id) || this.attached.has(id)) return
    this.attached.add(id)
    void this.room.addStream(stream, { target: id, metadata: { kind: 'voice' } }).catch(() => {
      if (this.local !== stream) return
      this.attached.delete(id)
      this.error = 'Could not connect voice. Rejoin voice to retry.'
    })
  }
  private detach(id: string) {
    this.unmeter(id)
    const player = this.incoming.get(id)
    if (player) {
      player.pause()
      player.srcObject = null
      this.incoming.delete(id)
    }
  }
  private unmeter(id: string) {
    const entry = this.meters.get(id)
    entry?.node.disconnect()
    entry?.meter.disconnect()
    this.meters.delete(id)
  }
  private meter(id: string, stream: MediaStream) {
    const ctx = this.context
    if (!ctx) return
    try {
      const node = ctx.createMediaStreamSource(stream)
      const meter = ctx.createAnalyser()
      meter.fftSize = this.samples.length
      node.connect(meter)
      this.meters.set(id, { node, meter })
    } catch {
      /* Fall back to microphone state on unsupported browsers. */
    }
  }
  volume(id: string) {
    return this.volumes.get(id) ?? 1
  }
  setVolume(id: string, value: number) {
    if (!this.members.has(id) || !Number.isFinite(value)) return
    const level = Math.max(0, Math.min(1, value))
    this.volumes.set(id, level)
    const player = this.incoming.get(id)
    if (player) player.volume = level
  }
  speaking() {
    if (!this.joined) return false
    for (const id of [...this.speakers, ...(this.talking ? ['self'] : [])]) {
      if (!this.volume(id)) continue
      const meter = this.meters.get(id)?.meter
      if (!meter || this.context?.state !== 'running') return true
      meter.getFloatTimeDomainData(this.samples)
      let sum = 0
      for (const x of this.samples) sum += x * x
      if (sum / this.samples.length > 0.00035) this.heard = performance.now() + 480
    }
    return performance.now() < this.heard
  }
  remove(id: string) {
    this.members.delete(id)
    this.speakers.delete(id)
    this.detach(id)
    if (this.attached.delete(id) && this.local) this.room.removeStream(this.local, { target: id })
  }
  async enable() {
    if (this.closed || !this.joined || this.local || this.pending) return
    this.pending = true
    this.error = ''
    const attempt = ++this.request
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      })
      if (attempt !== this.request || this.closed || !this.joined) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      this.local = stream
      for (const track of stream.getAudioTracks()) {
        track.enabled = false
        track.onended = () => {
          if (this.local === stream) this.disable()
        }
      }
      for (const id of this.members) this.attach(id)
      this.meter('self', stream)
    } catch {
      if (attempt === this.request)
        this.error = 'Microphone unavailable. Check browser permission or listen only.'
    } finally {
      if (attempt === this.request) this.pending = false
    }
  }
  talk(on: boolean) {
    if (!this.local || this.talking === on) return
    this.talking = on
    for (const track of this.local.getAudioTracks()) track.enabled = on
    this.sync()
  }
  disable() {
    this.unmeter('self')
    this.request++
    this.pending = false
    this.talk(false)
    const stream = this.local
    this.local = undefined
    this.attached.clear()
    if (!stream) return
    stream.getTracks().forEach((t) => t.stop())
    this.room.removeStream(stream)
  }
  leave() {
    this.disable()
    if (this.joined) this.announce(false, false)
    this.joined = false
    for (const id of this.incoming.keys()) this.detach(id)
    void this.context?.close().catch(() => {})
    this.context = undefined
    this.heard = 0
    this.error = ''
  }
  close() {
    this.closed = true
    this.leave()
    this.members.clear()
    this.speakers.clear()
  }
}

export class ScreenLock {
  private lock?: WakeLockSentinel
  private acquiring = false
  private wanted = false
  private retry = 0
  get state() {
    return !navigator.wakeLock
      ? 'Unavailable'
      : this.lock
        ? 'Active'
        : this.retry > performance.now()
          ? 'Blocked'
          : 'Standby'
  }
  update(active: boolean) {
    this.wanted = active && document.visibilityState === 'visible'
    if (!this.wanted) {
      const lock = this.lock
      this.lock = undefined
      if (lock) void lock.release().catch(() => {})
      return
    }
    if (!navigator.wakeLock || this.lock || this.acquiring || performance.now() < this.retry) return
    this.acquiring = true
    void navigator.wakeLock
      .request('screen')
      .then((lock) => {
        if (!this.wanted) return lock.release()
        this.lock = lock
        lock.addEventListener(
          'release',
          () => {
            if (this.lock === lock) this.lock = undefined
          },
          { once: true },
        )
      })
      .catch(() => {
        this.retry = performance.now() + 30000
      })
      .finally(() => {
        this.acquiring = false
      })
  }
}
