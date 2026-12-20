import type { Info, Piece } from './protocol'
import { AutoRate, streamProfile, type Quality } from './quality'
import { supportedAudio } from './player'
import { startWorker, type VideoSource } from './media-source'

type Encoded = {
  init?: Piece
  p: Piece
  mbps: number
  codec?: string
  acceleration: HardwareAcceleration
  elapsed: number
}
export class Transcoder {
  readonly profile: Info
  readonly auto?: AutoRate
  private worker?: Worker
  private detach?: () => void
  private pending = 0
  private software = false
  private initialized = false
  private bytes = 0
  private seconds = 0
  acceleration = 'Starting'
  speed = 0

  constructor(
    private file: VideoSource,
    source: Info,
    quality: Quality,
    private ready: (init: Piece | undefined, fragment: Piece) => void,
    private fail: (why: string) => void,
    learned?: AutoRate,
    smart = false,
    private selected?: number,
  ) {
    this.profile = streamProfile(source, quality)
    if (quality.mode === 'auto' || smart) {
      this.auto = learned ?? new AutoRate(this.profile.mbps)
      this.profile.mbps = this.auto.rate
      this.profile.adaptive = true
    }
  }
  get average() {
    return this.seconds ? (this.bytes * 8) / this.seconds / 1e6 : 0
  }

  request(t: number) {
    if (this.pending) {
      if (performance.now() - this.pending > 15000)
        this.fail('Encoding timed out. Try a smaller preset or Original.')
      return
    }
    this.pending = performance.now()
    const mbps = this.auto?.update(this.pending) ?? this.profile.mbps
    if (this.worker) {
      this.worker.postMessage({ mbps })
      return
    }
    const w = (this.worker = new Worker(new URL('./media.worker.ts', import.meta.url), {
      type: 'module',
    }))
    const failure = (reason: string) => {
      if (w !== this.worker) return
      this.close()
      // A successful capability query does not guarantee a free hardware session.
      if (!this.initialized && !this.software) {
        this.software = true
        this.request(t)
      } else this.fail(reason)
    }
    w.onerror = () => failure('Could not start the encoder. Choose Original.')
    w.onmessage = ({ data }: { data: Encoded | { error: string } }) => {
      if (w !== this.worker) return
      if ('error' in data) {
        failure(data.error)
        return
      }
      this.pending = 0
      this.initialized = true
      this.profile.mbps = data.mbps
      this.acceleration =
        data.acceleration === 'prefer-software'
          ? 'Software preferred'
          : data.acceleration === 'prefer-hardware'
            ? 'Hardware preferred'
            : 'Browser selected'
      const speed = ((data.p.meta.end - data.p.meta.start) * 1000) / Math.max(1, data.elapsed)
      this.speed = this.speed ? this.speed * 0.65 + speed * 0.35 : speed
      if (data.init && data.codec)
        this.profile.mime = this.profile.mime.replace(/avc1\.[\da-f]+/i, data.codec)
      this.bytes += data.p.meta.size
      this.seconds += data.p.meta.end - data.p.meta.start
      this.ready(data.init, data.p)
    }
    this.detach = startWorker(w, this.file, {
      profile: this.profile,
      t,
      mbps,
      software: this.software,
      audioCodecs: supportedAudio(),
      selected: this.selected,
    })
  }
  close() {
    this.detach?.()
    this.detach = undefined
    this.worker?.terminate()
    this.worker = undefined
    this.pending = 0
  }
}
