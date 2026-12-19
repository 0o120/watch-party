import { adjust, bufferAt, type Info, type Meta } from './protocol'

export const conversion =
  'Convert locally to MP4 with H.264 video, two-second keyframes and AAC-LC audio.'
function mediaSource() {
  return (
    window.MediaSource ??
    (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource
  )
}
export function supportedAudio() {
  const ms = mediaSource()
  const params = {
    aac: 'mp4a.40.2',
    opus: 'opus',
    mp3: 'mp4a.6B',
    flac: 'flac',
    ac3: 'ac-3',
    eac3: 'ec-3',
  }
  return Object.entries(params)
    .filter(([, codec]) => ms?.isTypeSupported('audio/mp4; codecs="' + codec + '"'))
    .map(([name]) => name)
}
export function compatible(info: Info) {
  const ms = mediaSource()
  if (!ms || !ms.isTypeSupported(info.mime))
    throw new Error(
      'This browser cannot stream these codecs. Try a current Chrome, Edge or Safari browser. ' +
        conversion,
    )
  return ms
}

function wait(target: EventTarget, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(failure, 12000)
    function done() {
      clearTimeout(timer)
      target.removeEventListener(event, success)
      target.removeEventListener('error', failure)
      signal.removeEventListener('abort', failure)
    }
    function success() {
      done()
      resolve()
    }
    function failure() {
      done()
      reject(new Error('Video buffer could not be updated. Rejoin or try another file.'))
    }
    target.addEventListener(event, success)
    target.addEventListener('error', failure)
    signal.addEventListener('abort', failure)
  })
}

// One reader owns one multiplexed SourceBuffer. A new generation gets a
// fresh media source, so even an in-flight append cannot cross a seek.
export class Reader {
  private abort = new AbortController()
  private ms: MediaSource
  private url: string
  private source?: SourceBuffer
  private working = false
  private opened: Promise<void>
  private initialized = false
  private first = true
  private next = 0
  private removed = 0
  constructor(
    private video: HTMLVideoElement,
    private info: Info,
    private error: (why: string) => void,
  ) {
    const Media = compatible(info)
    this.ms = new Media()
    this.url = URL.createObjectURL(this.ms)
    this.opened = wait(this.ms, 'sourceopen', this.abort.signal)
    void this.opened.catch(() => {})
    video.disableRemotePlayback = true
    video.src = this.url
  }
  close() {
    this.abort.abort()
    if (this.source?.updating && this.ms.readyState === 'open') this.source.abort()
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
    URL.revokeObjectURL(this.url)
  }
  private async evict(t: number, force = false) {
    const end = t - (force ? 2 : 9)
    if (!this.source || end <= 0 || (!force && end - this.removed < 2)) return
    this.source.remove(0, end)
    await wait(this.source, 'updateend', this.abort.signal)
    this.removed = end
  }
  async feed(
    target: number,
    metas: Map<number, Meta>,
    read: (m: Meta) => Uint8Array<ArrayBuffer> | undefined,
    appended: (m: Meta) => void,
  ) {
    if (this.working || this.abort.signal.aborted || this.ms.readyState === 'ended') return
    this.working = true
    try {
      await this.opened
      if (!this.source) {
        this.source = this.ms.addSourceBuffer(this.info.mime)
        this.ms.duration = this.info.duration
      }
      const sb = this.source
      // Pick a preceding RAP for a late join, or resume at the current RAP
      // after a prolonged outage that outlasted the entire repair window.
      const expected = metas.get(this.next)
      if (this.initialized && (!expected || expected.end < target - 0.25)) {
        const start = [...metas.values()].find(
          (m) => m.n && m.start <= target + 0.001 && m.end > target - 0.001,
        )
        if (!start || this.next > start.n) return
        this.next = start.n
        this.first = true
      }
      for (let count = 0; count < 5; count++) {
        const m = metas.get(this.next)
        if (!m) return
        const data = read(m)
        if (!data) return
        if (this.initialized) await this.evict(Math.min(target, this.video.currentTime))
        if (this.abort.signal.aborted) return
        try {
          sb.appendBuffer(data)
        } catch (e) {
          if (!(e instanceof DOMException && e.name === 'QuotaExceededError')) throw e
          await this.evict(target, true)
          sb.appendBuffer(data)
        }
        await wait(sb, 'updateend', this.abort.signal)
        if (this.abort.signal.aborted) return
        appended(m)
        if (!m.n) {
          this.initialized = true
          this.next = -1
          return
        }
        this.next++
        if (this.first) {
          this.first = false
          this.video.currentTime = Math.min(target, Math.max(0, this.info.duration - 0.02))
        }
        if (m.end >= this.info.duration - 0.001) {
          this.ms.endOfStream()
          return
        }
      }
    } catch (e) {
      if (!this.abort.signal.aborted) this.error(e instanceof Error ? e.message : conversion)
    } finally {
      this.working = false
    }
  }
}

export class Follower {
  blocked = false
  drift: number | null = null
  private correcting = false
  private trying = false
  private jump = -Infinity
  private wasPlaying = false
  constructor(private video: HTMLVideoElement) {}
  async play() {
    if (this.trying) return
    this.trying = true
    try {
      await this.video.play()
      this.blocked = false
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotAllowedError') this.blocked = true
    } finally {
      this.trying = false
    }
  }
  align(t: number, playing: boolean, rate: number, force = false) {
    const v = this.video
    const error = t - v.currentTime
    this.drift = v.readyState >= 2 ? -error * 1000 : null
    const buffered = bufferAt(v, t)
    if (!playing && !v.paused) v.pause()
    if (v.readyState < 1) return
    const now = performance.now()
    // A platform seek can land outside all buffered ranges and remain pending.
    // Allow one correction back to an available frame without chasing a stall.
    if (v.seeking && (Math.abs(error) < 0.5 || now - this.jump < 700)) return
    if (
      (force || Math.abs(error) > (playing ? 0.5 : 0.004)) &&
      buffered > 0 &&
      (force || now - this.jump > (playing ? 550 : 130))
    ) {
      v.currentTime = t
      this.jump = now
      this.correcting = false
      v.playbackRate = rate
    } else {
      const ratio = playing ? adjust(error, this.correcting) : 1
      this.correcting = ratio !== 1
      if (Math.abs(v.playbackRate - rate * ratio) > 0.0005) v.playbackRate = rate * ratio
    }
    if (
      playing &&
      v.paused &&
      !this.blocked &&
      buffered > 0 &&
      (this.wasPlaying || buffered >= 0.4 || v.duration - t < 0.5)
    )
      void this.play()
    this.wasPlaying = playing
  }
}
