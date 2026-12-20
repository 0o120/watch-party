import type { Info } from './protocol'
export type ModeName = 'original' | 'auto' | '1080' | '720' | '480' | 'custom'
export type Quality = { mode: ModeName; height: number; mbps: number }
export const original: Quality = { mode: 'original', height: 0, mbps: 0 }
export const profiles: Record<'1080' | '720' | '480', number> = { '1080': 5, '720': 2.5, '480': 1 }

export function quality(mode: string, customHeight = 720, customRate = 2.5): Quality {
  if (mode === 'original') return original
  if (mode === 'auto') return { mode, height: 720, mbps: 2.5 }
  if (mode === '1080' || mode === '720' || mode === '480')
    return { mode, height: Number(mode), mbps: profiles[mode] }
  if (
    mode === 'custom' &&
    [480, 720, 1080].includes(customHeight) &&
    Number.isFinite(customRate) &&
    customRate >= 0.25 &&
    customRate <= 20
  )
    return { mode, height: customHeight, mbps: Math.round(customRate * 100) / 100 }
  throw new Error('Choose a video bitrate between 0.25 and 20 Mbps.')
}

export function streamProfile(source: Info, choice: Quality): Info {
  if (choice.mode === 'original') return source
  const vertical = source.height > source.width
  const long = choice.height === 480 ? 854 : (choice.height * 16) / 9
  const scale = Math.min(
    1,
    (vertical ? choice.height : long) / source.width,
    (vertical ? long : choice.height) / source.height,
  )
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2)
  const fps = Math.max(1, Math.min(30, Math.round(source.fps || 30)))
  const mbps =
    choice.mode === 'auto'
      ? Math.max(0.25, Math.min(2.5, Math.floor(source.mbps * 85) / 100))
      : choice.mbps
  return {
    ...source,
    width: even(source.width),
    height: even(source.height),
    fps,
    mbps,
    mime: source.mime.replace(/codecs="[^,"]+/, 'codecs="avc1.420028'),
  }
}

type Health = { at: number; low: number; goodSince: number; buffer: number; capacity: number }
export class AutoRate {
  private viewers = new Map<string, Health>()
  private changed = 0
  constructor(
    private ceiling: number,
    public rate = ceiling,
  ) {}
  leave(user: string) {
    this.viewers.delete(user)
  }
  report(user: string, now: number, buffer: number, download: number, stalled: boolean) {
    const last = this.viewers.get(user)
    const recent = last && now - last.at < 5500 ? last : undefined
    const low =
      stalled || (buffer < 4 && (download < this.rate || (recent && buffer < recent.buffer)))
    const capacity =
      download > 0 ? Math.max(download, recent?.capacity ?? 0) : (recent?.capacity ?? 0)
    this.viewers.set(user, {
      at: now,
      buffer,
      capacity: low ? capacity : 0,
      low: low ? (recent?.low ?? 0) + 1 : 0,
      goodSince: buffer >= 10 && !stalled ? recent?.goodSince || now : 0,
    })
  }
  update(now: number) {
    const active = [...this.viewers.values()].filter((v) => now - v.at < 5500)
    if (!active.length || (this.changed && now - this.changed < 8000)) return this.rate
    let rate = this.rate
    const struggling = active.filter((v) => v.low >= 2)
    if (struggling.length) {
      const safeRate = Math.min(
        ...struggling.map((v) => (v.capacity > 0 ? v.capacity * 0.7 : Infinity)),
      )
      rate = Math.max(Math.min(0.5, this.ceiling), Math.min(rate * 0.65, safeRate))
    } else if (
      active.every((v) => v.goodSince && now - v.goodSince > 20000) &&
      now - this.changed > 20000
    )
      rate = Math.min(this.ceiling, rate * 1.2)
    if (rate !== this.rate) {
      this.rate = Math.round(rate * 100) / 100
      this.changed = now
      this.viewers.clear()
    }
    return this.rate
  }
}
