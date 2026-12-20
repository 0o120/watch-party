import type { Info } from './protocol'
import type { Processing } from './hdr'
export const profiles = { '2160': 15, '1080': 5, '720': 2.5, '480': 1 } as const
export type ModeName = 'original' | 'auto' | keyof typeof profiles | 'custom'
export type Quality = { mode: ModeName; height: number; mbps: number; processing?: Processing }
export const original: Quality = { mode: 'original', height: 0, mbps: 0 }
export const aac = 'mp4a.40.2'

// Encoded broadcasts use the same audio format that the viewer is told
// to expect. Avoid a second lossy encode when the source is already AAC-LC.
export function convertAudio(mime: string) {
  return mime.includes(', ') && !mime.endsWith(', ' + aac + '"')
}

// Hardware may return a different AVC profile/level than requested.
// Bytes 1..3 of the AVCDecoderConfigurationRecord describe the actual stream.
export function avcCodec(description: AllowSharedBufferSource | undefined) {
  if (!description || description.byteLength < 4) return
  const bytes = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, 4)
    : new Uint8Array(description, 0, 4)
  if (bytes[0] !== 1) return
  return 'avc1.' + Array.from(bytes.subarray(1), (v) => v.toString(16).padStart(2, '0')).join('')
}

function isPreset(mode: string): mode is keyof typeof profiles {
  return Object.hasOwn(profiles, mode)
}

// Use High Profile, Level 5.1 for UHD at up to 30 fps. Choose from the
// actual output dimensions so a smaller source keeps the existing profile.
export function encoderCodec(width: number, height: number) {
  return Math.max(width, height) > 1920 || Math.min(width, height) > 1080
    ? 'avc1.640033'
    : 'avc1.420028'
}

export function quality(mode: string, customHeight = 720, customRate = 2.5): Quality {
  if (mode === 'original') return original
  if (mode === 'auto') return { mode, height: 720, mbps: 2.5 }
  if (isPreset(mode)) return { mode, height: Number(mode), mbps: profiles[mode] }
  if (
    mode === 'custom' &&
    isPreset(String(customHeight)) &&
    Number.isFinite(customRate) &&
    customRate >= 0.25 &&
    customRate <= 20
  )
    return { mode, height: customHeight, mbps: Math.round(customRate * 100) / 100 }
  throw new Error('Choose a video bitrate between 0.25 and 20 Mbps.')
}

export function streamProfile(source: Info, choice: Quality): Info {
  if (choice.mode === 'original')
    return source.hdr && choice.processing === 'preserve' ? { ...source, preserve: true } : source
  const vertical = source.height > source.width
  const long = choice.height === 480 ? 854 : (choice.height * 16) / 9
  const scale = Math.min(
    1,
    (vertical ? choice.height : long) / source.width,
    (vertical ? long : choice.height) / source.height,
  )
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2)
  const width = even(source.width),
    height = even(source.height)
  const fps = Math.max(1, Math.min(30, Math.round(source.fps || 30)))
  const mbps =
    choice.mode === 'auto'
      ? Math.max(0.25, Math.min(2.5, Math.floor(source.mbps * 85) / 100))
      : choice.mbps
  return {
    duration: source.duration,
    ...(source.hdr ? { mapped: source.hdr } : {}),
    width,
    height,
    fps,
    mbps,
    mime:
      'video/mp4; codecs="' +
      encoderCodec(width, height) +
      (source.mime.includes(', ') ? ', ' + aac : '') +
      '"',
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
