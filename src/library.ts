import { RemoteVideo, videoUrl } from './remote'
import type { VideoSource } from './media-source'
import type { Party } from './party'
import { num, record, clean } from './protocol'
import type { Quality } from './quality'

type Item = { source: File | string; title: string }
const key = 'wp:positions:1'
const preference = 'wp:remember'
type History = Record<string, { time: number; at: number }>
function load(): History {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (!record(data)) return {}
    return Object.fromEntries(
      Object.entries(data)
        .filter(
          ([id, p]) =>
            /^[a-f0-9]{64}$/.test(id) &&
            record(p) &&
            num(p.time, 604800) &&
            num(p.at) &&
            Date.now() - p.at < 90 * 86400000,
        )
        .slice(-60),
    ) as History
  } catch {
    return {}
  }
}
export async function movieKey(file: VideoSource) {
  const size = Math.min(file.size, 65536)
  const head =
    file instanceof File
      ? new Uint8Array(await file.slice(0, size).arrayBuffer())
      : await file.read(0, size)
  const data = new Uint8Array(head.length + 8)
  new DataView(data.buffer).setFloat64(0, file.size)
  data.set(head, 8)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export class Library {
  queue: Item[] = []
  title = ''
  remember = true
  auto = true
  error = ''
  resumeAt = 0
  revision = 0
  private id = ''
  private selection = 0
  private loading?: AbortController
  private advance?: number
  private startNext?: { quality: Quality; smart: boolean }
  private last = -1
  private previous = ''
  constructor(private party: Party) {
    try {
      this.remember = localStorage.getItem(preference) !== 'off'
    } catch {
      this.remember = false
    }
  }
  get busy() {
    return !!this.loading
  }
  save(force = false) {
    const p = this.party
    if (!this.id || !this.remember || !p.active || !p.info || p.loading) return
    const t = Math.floor(p.position)
    if (!force && (this.last === t || Math.abs(this.last - t) < 4)) return
    this.last = t
    const entries = load()
    delete entries[this.id]
    if (t >= 3 && t < p.info.duration - 2 && p.mode !== 'finished')
      entries[this.id] = { time: t, at: Date.now() }
    try {
      localStorage.setItem(
        key,
        JSON.stringify(Object.fromEntries(Object.entries(entries).slice(-60))),
      )
    } catch {
      this.remember = false
    }
  }
  setRemember(on: boolean) {
    this.remember = on
    try {
      localStorage.setItem(preference, on ? 'on' : 'off')
      if (!on) localStorage.removeItem(key)
    } catch {
      this.remember = false
    }
    if (!on) this.resumeAt = 0
  }
  add(source: File | string) {
    if (this.queue.length >= 50) {
      this.error = 'The queue holds up to 50 videos.'
      return
    }
    const title =
      typeof source === 'string'
        ? 'Remote video · ' + new URL(videoUrl(source)).hostname
        : clean(source.name)
    this.queue.push({ source, title })
    this.revision++
  }
  files(files: File[], append = false) {
    const [first, ...rest] = files
    if (!first) return
    if (append && (this.party.info || this.party.loading || this.busy || this.queue.length))
      this.add(first)
    else this.select(first, first.name)
    for (const file of rest) this.add(file)
  }
  select(file: VideoSource, title: string, play?: { quality: Quality; smart: boolean }) {
    this.save(true)
    this.cancel()
    this.error = ''
    this.title = clean(title)
    this.id = ''
    this.resumeAt = 0
    this.last = -1
    this.startNext = play
    this.revision++
    const selection = ++this.selection
    this.party.select(file)
    void movieKey(file)
      .then((id) => {
        if (selection !== this.selection) return
        this.id = id
        if (this.remember && !play && !this.party.active) this.resumeAt = load()[id]?.time ?? 0
      })
      .catch(() => {})
  }
  modify(index: number, delta: number) {
    if (this.busy || index < 0 || index >= this.queue.length) return
    const [item] = this.queue.splice(index, 1)
    if (delta) this.queue.splice(Math.max(0, index + delta), 0, item)
    this.revision++
  }
  cancel() {
    clearTimeout(this.advance)
    this.loading?.abort()
    this.loading = undefined
    this.startNext = undefined
  }
  async next(play: boolean) {
    if (!this.queue.length || this.busy) return
    const p = this.party
    const item = this.queue[0]
    const attempt = (this.loading = new AbortController())
    const setting = play ? { quality: p.quality, smart: p.smart } : undefined
    this.error = ''
    try {
      const file =
        typeof item.source === 'string'
          ? await RemoteVideo.open(item.source, attempt.signal)
          : item.source
      if (attempt.signal.aborted) {
        if (file instanceof RemoteVideo) file.close()
        return
      }
      this.queue.shift()
      this.loading = undefined
      this.select(file, item.title, setting)
    } catch (e) {
      if (!attempt.signal.aborted) {
        this.error = e instanceof Error ? e.message : 'Could not load next video.'
        this.loading = undefined
      }
    }
  }
  finished() {
    this.save(true)
    if (!this.auto || !this.queue.length) return
    clearTimeout(this.advance)
    this.advance = window.setTimeout(() => {
      if (this.auto && this.party.mode === 'finished') void this.next(true)
    }, 450)
  }
  tick() {
    const p = this.party
    if (p.error) this.startNext = undefined
    if (p.active) this.resumeAt = 0
    if (p.error && !p.info && !p.loading && this.title) {
      this.title = ''
      this.revision++
    }
    if (p.info && !p.loading && this.startNext) {
      const { quality, smart } = this.startNext
      this.startNext = undefined
      p.smart = smart
      p.setQuality(p.info.hdr ? quality : { ...quality, processing: undefined })
      p.toggle()
    }
    const mode = p.mode
    this.save(mode !== this.previous)
    this.previous = mode
  }
  stop() {
    this.save(true)
    this.cancel()
    this.selection++
    this.id = ''
    this.title = ''
    this.resumeAt = 0
    this.revision++
    this.party.stop()
  }
  close() {
    this.save(true)
    this.selection++
    this.cancel()
    this.queue = []
  }
}
