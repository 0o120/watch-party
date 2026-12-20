import { adjust, bufferAt, MAX_LAG, resumePoint, type Info, type Meta } from './protocol'

export const conversion =
  'Convert locally to MP4 with H.264 video, two-second keyframes and AAC-LC audio.'
function mediaSources() {
  const { ManagedMediaSource } = window as Window & { ManagedMediaSource?: typeof MediaSource }
  return [window.MediaSource, ManagedMediaSource].filter(
    (ms): ms is typeof MediaSource => typeof ms?.isTypeSupported === 'function',
  )
}
export function supportedAudio() {
  const sources = mediaSources()
  const params = {
    aac: 'mp4a.40.2',
    opus: 'opus',
    mp3: 'mp4a.6B',
    flac: 'flac',
    ac3: 'ac-3',
    eac3: 'ec-3',
  }
  return Object.entries(params)
    .filter(([, codec]) =>
      sources.some((ms) => ms.isTypeSupported('audio/mp4; codecs="' + codec + '"')),
    )
    .map(([name]) => name)
}
export function compatible(info: Pick<Info, 'mime'>, viewer = false) {
  const sources = mediaSources()
  if (!sources.length)
    throw new Error(
      'Media Source playback is unavailable. Update your browser and operating system, then rejoin.',
    )
  // Probe the complete combination on each API. Pass the successful MIME
  // string unchanged to addSourceBuffer, including codec-list spacing.
  for (const Media of sources) {
    for (const mime of new Set([info.mime, info.mime.replace(', ', ',')])) {
      if (Media.isTypeSupported(mime)) return { Media, mime }
    }
  }
  const [video, audio] = info.mime.split('"')[1].split(', ')
  const rejected = []
  if (!sources.some((ms) => ms.isTypeSupported('video/mp4; codecs="' + video + '"')))
    rejected.push('video (' + video + ')')
  if (audio && !sources.some((ms) => ms.isTypeSupported('audio/mp4; codecs="' + audio + '"')))
    rejected.push('audio (' + audio + ')')
  const reason = rejected.length
    ? rejected.join(' and ')
    : 'codec combination (' + [video, audio].filter(Boolean).join(', ') + ')'
  const fix = !viewer
    ? conversion
    : video.startsWith('avc1.') && (!audio || audio === 'mp4a.40.2')
      ? 'Ask the host to try 720p, or update your browser and operating system.'
      : 'Ask the host to apply Auto or 1080p for H.264 video and AAC audio.'
  throw new Error('This browser cannot play the stream’s ' + reason + '. ' + fix)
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
  private mime: string
  private url: string
  private source?: SourceBuffer
  private working = false
  private opened: Promise<void>
  private initialized = false
  private first = true
  private next = 0
  private removed = 0
  private repairs = new Map<number, number>()
  private lastRepair = -Infinity
  // Lower this when the device cannot hold the entire network reserve in MSE.
  appendLimit = Infinity
  constructor(
    private video: HTMLVideoElement,
    private info: Info,
    private error: (why: string) => void,
  ) {
    const { Media, mime } = compatible(info, true)
    this.mime = mime
    video.disableRemotePlayback = true
    this.ms = new Media()
    this.url = URL.createObjectURL(this.ms)
    this.opened = wait(this.ms, 'sourceopen', this.abort.signal)
    void this.opened.catch(() => {})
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
  private async append(data: Uint8Array<ArrayBuffer>, t: number) {
    const source = this.source!
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.abort.signal.aborted) return false
      try {
        source.appendBuffer(data)
        await wait(source, 'updateend', this.abort.signal)
        return true
      } catch (e) {
        if (!(e instanceof DOMException && e.name === 'QuotaExceededError')) throw e
        if (!attempt) {
          await this.evict(t, true)
          continue
        }
        // Leave the remaining verified fragments in the bounded cache and
        // append as space becomes available, instead of killing the session.
        const ahead = bufferAt(this.video, t)
        if (ahead < 1.5) throw e
        this.appendLimit = Math.max(1, Math.floor(ahead - 0.5))
      }
    }
    return false
  }

  private async repair(
    t: number,
    metas: Map<number, Meta>,
    read: (m: Meta) => Uint8Array<ArrayBuffer> | undefined,
  ) {
    // Mobile media sources can evict even future ranges. The append cursor
    // alone cannot tell us whether a previously appended fragment survived.
    if (this.first || this.next <= 1 || performance.now() - this.lastRepair < 150) return false
    const ahead = bufferAt(this.video, t)
    if (ahead >= Math.min(this.appendLimit, 8)) return false
    const edge = t + ahead
    const missing = [...metas.values()].find(
      (m) => m.n > 0 && m.n < this.next && m.start <= edge + 0.08 && m.end > edge + 0.1,
    )
    if (!missing) return false
    for (const n of this.repairs.keys()) if (!metas.has(n)) this.repairs.delete(n)
    const attempts = this.repairs.get(missing.n) ?? 0
    if (attempts >= 2) return false
    const data = read(missing)
    if (!data) return false
    this.lastRepair = performance.now()
    this.repairs.set(missing.n, attempts + 1)
    const ended = this.ms.readyState === 'ended'
    if ((await this.append(data, t)) && ended && !this.abort.signal.aborted) this.ms.endOfStream()
    return true
  }
  async feed(
    target: number,
    metas: Map<number, Meta>,
    read: (m: Meta) => Uint8Array<ArrayBuffer> | undefined,
    appended: (m: Meta) => void,
    maxAhead = Infinity,
  ) {
    if (this.working || this.abort.signal.aborted) return
    this.working = true
    try {
      await this.opened
      if (!this.source) {
        this.source = this.ms.addSourceBuffer(this.mime)
        this.ms.duration = this.info.duration
      }
      const focus =
        !this.video.paused && Math.abs(target - this.video.currentTime) <= MAX_LAG
          ? this.video.currentTime
          : target
      if (
        (await this.repair(focus, metas, read)) ||
        this.ms.readyState === 'ended' ||
        this.abort.signal.aborted
      )
        return
      // Pick a preceding RAP for a late join, or resume at the current RAP
      // after a prolonged outage that outlasted the entire repair window.
      const expected = metas.get(this.next)
      if (this.initialized && (!expected || expected.end < target - MAX_LAG - 0.25)) {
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
        if (bufferAt(this.video, focus) > Math.min(maxAhead, this.appendLimit)) return
        const data = read(m)
        if (!data) return
        if (this.initialized) await this.evict(Math.min(target, this.video.currentTime))
        if (this.abort.signal.aborted) return
        if (!(await this.append(data, focus)) || this.abort.signal.aborted) return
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
  private waitingSince = 0
  private filling = true
  stressed = false
  get buffering() {
    return this.filling && this.waitingSince > 0
  }
  constructor(private video: HTMLVideoElement) {}
  reset(continuePlaying = false) {
    this.drift = null
    this.filling = !continuePlaying
    this.correcting = false
    this.waitingSince = 0
    this.jump = -Infinity
    this.stressed = false
    this.blocked = false
    this.video.playbackRate = 1
  }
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
  align(t: number, playing: boolean, rate: number, goal: number, force = false) {
    const v = this.video
    const error = t - v.currentTime
    this.drift = v.readyState >= 2 ? -error * 1000 : null
    const buffered = bufferAt(v, t)
    const local = bufferAt(v, v.currentTime)
    const now = performance.now()
    if (!playing) {
      if (!v.paused) v.pause()
      this.filling = true
      this.waitingSince = 0
      this.correcting = false
    } else {
      // Stop the media element's automatic short restart after a real stall.
      // Pausing here lets successive fragments accumulate first.
      if (
        !this.filling &&
        !this.trying &&
        !v.seeking &&
        !this.blocked &&
        v.readyState < 3 &&
        local < 0.12 &&
        t < v.duration - 0.15
      ) {
        v.pause()
        this.filling = true
        this.stressed = true
      }
      if (this.filling) this.waitingSince ||= now
      else if (!v.paused && local < 2.5 && t < v.duration - 3) this.stressed = true
    }
    if (v.readyState < 1) return
    // A platform seek can land outside all buffered ranges and remain pending.
    // Allow one correction back to an available frame without chasing a stall.
    if (v.seeking && (Math.abs(error) < 0.5 || now - this.jump < 700)) return
    if (playing && this.filling) {
      const start =
        force && buffered > 0
          ? t
          : resumePoint(t, v.duration, buffered, goal, now - this.waitingSince)
      if (start === undefined || (start < t && bufferAt(v, start) < buffered + t - start - 0.1))
        return
      if (Math.abs(start - v.currentTime) > 0.06) {
        v.currentTime = start
        this.jump = now
      }
      this.filling = false
      this.waitingSince = 0
      this.correcting = false
      v.playbackRate = rate
      if (v.paused && !this.blocked) void this.play()
      return
    }
    const safeJump = buffered >= Math.min(3, Math.max(0, v.duration - t - 0.12))
    if (
      (force || (playing ? Math.abs(error) > MAX_LAG && safeJump : Math.abs(error) > 0.004)) &&
      buffered > 0 &&
      (force || now - this.jump > (playing ? 550 : 130))
    ) {
      v.currentTime = t
      this.jump = now
      this.correcting = false
      v.playbackRate = rate
    } else {
      // Do not speed up a viewer whose buffer is running low. A small
      // offset is preferable to skipping a scene or draining the last frame.
      const ratio = playing && (error < 0 || local >= goal) ? adjust(error, this.correcting) : 1
      this.correcting = ratio !== 1
      if (Math.abs(v.playbackRate - rate * ratio) > 0.0005) v.playbackRate = rate * ratio
    }
    if (playing && v.paused && !this.blocked && buffered > 0) void this.play()
  }
}
