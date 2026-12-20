import type { Hdr } from './hdr'
import type { Size } from './room-options'

export const BLOCK = 64 * 1024
// Trystero 0.27 sends actions up to 16 KiB inline, including its header
// and metadata. Larger actions require a network round trip for permission.
export const FRAME = 15 * 1024
export const MAX_LAG = 2
export const MAX_FRAGMENT = 32 * 1024 * 1024
export const MAX_CACHE = 80 * 1024 * 1024
export const STALE = 4200
export const GRACE = 20000
export const uid = /^[a-zA-Z0-9]{22}$/
export const token = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
const id = /^[0-9a-f]{32}$/

export type Invite = { room: string; admin: string; key: string }

// Trystero verifies the identity after "~". Each host creates a new identity
// per room, so the public ID doubles as the unique discovery address.
const roomFor = (admin: string) => 'wp2~' + admin

export function createInvite(admin: string): Invite {
  if (!uid.test(admin)) throw new Error('Invalid host identity')
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const key = btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .slice(0, -2) // Strip the two padding characters from a 128-bit key.
  return { room: roomFor(admin), admin, key }
}

export function inviteUrl(base: string, { room, admin, key }: Invite) {
  return base + '#' + (room === roomFor(admin) ? admin + key : 'v=1&room=' + room + '&key=' + key)
}

export function readInvite(input: string, base: string): Invite | undefined {
  try {
    const url = new URL(input.trim())
    const site = new URL(base)
    if (
      url.origin !== site.origin ||
      url.pathname !== site.pathname ||
      url.search ||
      url.username ||
      url.password
    )
      return
    const fragment = url.hash.slice(1)
    if (fragment.length === 44) {
      const admin = fragment.slice(0, 22)
      const key = fragment.slice(22)
      // The last Base64URL character encodes only two bits for 16 bytes.
      if (!uid.test(admin) || !/^[A-Za-z0-9_-]{21}[AQgw]$/.test(key)) return
      return { room: roomFor(admin), admin, key }
    }
    // Rooms started by earlier versions still use a separate random room ID.
    const parts = new URLSearchParams(fragment)
    const room = parts.get('room'),
      key = parts.get('key')
    if (
      parts.size !== 3 ||
      parts.get('v') !== '1' ||
      !room ||
      !key ||
      !id.test(key) ||
      !/^[0-9a-f]{32}~[a-zA-Z0-9]{22}$/.test(room)
    )
      return
    return { room, key, admin: room.split('~')[1] }
  } catch {
    return
  }
}

export type Info = {
  duration: number
  mime: string
  width: number
  height: number
  fps: number
  mbps: number
  adaptive?: boolean
  hdr?: Hdr
  preserve?: boolean
  mapped?: Hdr
}
function validHdr(value: unknown) {
  return (
    record(value) &&
    (value.transfer === 'pq' || value.transfer === 'hlg') &&
    (value.primaries === 'bt2020' || value.primaries === 'bt709' || value.primaries === 'p3')
  )
}
export type Meta = { n: number; start: number; end: number; size: number; hashes: string[] }
export type Piece = { meta: Meta; bytes: Uint8Array<ArrayBuffer> }
export type Mode =
  'idle' | 'preparing' | 'scheduled' | 'playing' | 'paused' | 'buffering' | 'finished' | 'ended'
export type Snapshot = {
  members?: string[]
  moderators?: string[]
  locked?: boolean
  duck?: boolean
  breakUntil?: number
  window?: number
  variant?: Size
  variants?: Size[]
  primary?: string
  control?: string
  holding?: boolean
  v: 1
  session: string
  media: string
  gen: number
  seq: number
  mode: Mode
  t: number
  rate: number
  at: number
  go: number
  info: Info | null
  seeds: string[]
  first: number
  last: number
}
export const integer = (x: unknown, max = 0x7fffffff): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= max
export const num = (x: unknown, max = Number.MAX_SAFE_INTEGER): x is number =>
  typeof x === 'number' && x >= 0 && x <= max
export const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x)
export const validUser = (x: unknown): x is string => typeof x === 'string' && uid.test(x)
export const clean = (s: string) => s.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim()
export function validState(s: unknown): s is Snapshot {
  if (
    !record(s) ||
    (s.members !== undefined &&
      (!Array.isArray(s.members) || s.members.length > 24 || !s.members.every(validUser))) ||
    (s.moderators !== undefined &&
      (!Array.isArray(s.moderators) ||
        s.moderators.length > 24 ||
        !s.moderators.every(validUser))) ||
    (s.locked !== undefined && typeof s.locked !== 'boolean') ||
    (s.duck !== undefined && typeof s.duck !== 'boolean') ||
    (s.breakUntil !== undefined &&
      (!num(s.breakUntil) || !num(s.at) || s.breakUntil > s.at + 3601000)) ||
    (s.window !== undefined && s.window !== 30 && s.window !== 60) ||
    (s.variants !== undefined &&
      (!Array.isArray(s.variants) ||
        s.variants.length > 4 ||
        !s.variants.every((x) => typeof x === 'string' && /^(480|720|1080|2160)$/.test(x)))) ||
    (s.variant !== undefined && (!Array.isArray(s.variants) || !s.variants.includes(s.variant))) ||
    (s.primary !== undefined && (typeof s.primary !== 'string' || s.primary.length > 48)) ||
    (s.control !== undefined && (typeof s.control !== 'string' || !id.test(s.control))) ||
    (s.holding !== undefined && typeof s.holding !== 'boolean') ||
    s.v !== 1 ||
    typeof s.session !== 'string' ||
    !id.test(s.session) ||
    typeof s.media !== 'string' ||
    !integer(s.gen) ||
    !integer(s.seq) ||
    !num(s.t, 604800) ||
    !num(s.rate, 4) ||
    s.rate < 0.25 ||
    !num(s.at) ||
    !num(s.go) ||
    !integer(s.first) ||
    !integer(s.last) ||
    s.last < s.first ||
    s.last - s.first > 48 ||
    !Array.isArray(s.seeds) ||
    s.seeds.length > 32 ||
    !s.seeds.every(validUser)
  )
    return false
  if (s.mode === 'idle' || s.mode === 'ended') return s.info === null && s.media === ''
  const i = s.info
  return (
    id.test(s.media) &&
    typeof s.mode === 'string' &&
    ['preparing', 'scheduled', 'playing', 'paused', 'buffering', 'finished'].includes(s.mode) &&
    record(i) &&
    num(i.duration, 604800) &&
    i.duration > 0 &&
    s.t <= i.duration + 0.2 &&
    typeof i.mime === 'string' &&
    i.mime.length < 120 &&
    /^video\/mp4; codecs="[a-z0-9.]+(, [a-z0-9.-]+)?"$/i.test(i.mime) &&
    num(i.width, 16384) &&
    num(i.height, 16384) &&
    num(i.fps, 1000) &&
    (i.adaptive === undefined || typeof i.adaptive === 'boolean') &&
    (i.hdr === undefined || validHdr(i.hdr)) &&
    (i.mapped === undefined || (i.hdr === undefined && validHdr(i.mapped))) &&
    (i.preserve === undefined || (i.preserve === true && i.hdr !== undefined)) &&
    num(i.mbps, 10000)
  )
}
export function newer(s: Snapshot, prev?: Snapshot) {
  return (
    !prev ||
    (s.session === prev.session &&
      s.seq > prev.seq &&
      s.gen >= prev.gen &&
      (s.gen !== prev.gen || s.media === prev.media))
  )
}
export const scope = (s: Snapshot) => s.media + '.' + s.gen + (s.variant ? '.' + s.variant : '')
export const blockId = (n: number, i: number) => n + '-' + i
export function validMeta(m: unknown): m is Meta {
  return (
    record(m) &&
    integer(m.n) &&
    num(m.start, 604800) &&
    num(m.end, 604800) &&
    (m.n === 0 ? m.start === 0 && m.end === 0 : m.end > m.start && m.end - m.start <= 30) &&
    integer(m.size, m.n ? MAX_FRAGMENT : 1024 * 1024) &&
    m.size > 0 &&
    Array.isArray(m.hashes) &&
    m.hashes.length === Math.ceil(m.size / BLOCK) &&
    m.hashes.every((x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x))
  )
}
export const permitted = (m: Meta, s: Snapshot, time: number, age = 0) =>
  !!s.info &&
  age < STALE &&
  (m.n === 0 ||
    (m.n >= s.first &&
      m.n <= s.last &&
      m.end > time - 10 &&
      m.start < time + (s.window === 60 ? 60 : 30) &&
      m.end <= s.info.duration + 0.1))

export async function digest(data: Uint8Array<ArrayBuffer>) {
  const sum = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(sum), (b) => b.toString(16).padStart(2, '0')).join('')
}
export function expectedLength(m: Meta, i: number) {
  return integer(i, m.hashes.length - 1) ? Math.min(BLOCK, m.size - i * BLOCK) : 0
}
export function frameLength(total: number, part: unknown) {
  if (!integer(total, BLOCK) || !integer(part, Math.ceil(total / FRAME) - 1)) return 0
  return Math.min(FRAME, total - part * FRAME)
}

// A partial block lives only as long as its outstanding request. Frames may
// arrive out of order, but each position contributes to completion only once.
export class Assembly {
  private bytes: Uint8Array<ArrayBuffer>
  private mask = 0
  private filled = 0
  constructor(length: number) {
    if (!integer(length, BLOCK) || !length) throw new RangeError('Invalid block length')
    this.bytes = new Uint8Array(length)
  }
  add(part: number, data: Uint8Array) {
    if (
      !data.length ||
      data.length !== frameLength(this.bytes.length, part) ||
      this.mask & (1 << part)
    )
      return
    this.mask |= 1 << part
    this.bytes.set(data, part * FRAME)
    this.filled += data.length
    if (this.filled === this.bytes.length) return this.bytes
  }
}
export function bufferAt(v: HTMLVideoElement, t: number) {
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) <= t + 0.08 && v.buffered.end(i) >= t) return v.buffered.end(i) - t
  }
  return 0
}

export function bufferPlan(rtt: number, handheld: boolean, stressed: boolean) {
  if (stressed) return { start: 8, lead: 24 }
  if (handheld || rtt >= 60) return { start: 6, lead: 21 }
  return { start: 4, lead: 15 }
}

// Let a late join or refill use up to two seconds of the existing runway.
// Wait for the live point first, and relax the goal if a small device buffer
// or a very high bitrate prevents the nominal target from fitting.
export function resumePoint(
  t: number,
  duration: number,
  ahead: number,
  goal: number,
  waiting: number,
) {
  if (!(ahead > 0)) return
  const need = waiting >= 6000 ? Math.min(goal, 2.5) : goal
  if (ahead + 0.08 >= need || t + ahead >= duration - 0.12) return t
  const offset = Math.min(t, MAX_LAG, need - ahead)
  if (waiting >= 1000 && ahead + offset + 0.08 >= need) return t - offset
}
export class Clock {
  samples: { rtt: number; delta: number }[] = []
  add(a: number, b: number, c: number, d: number) {
    const rtt = d - a - (c - b)
    if (
      c < b ||
      d < a ||
      rtt < -1 ||
      rtt > 2000 ||
      (this.samples.length >= 3 && rtt > 4 * this.best.rtt + 120)
    )
      return false
    this.samples.push({ rtt: Math.max(0, rtt), delta: (b - a + (c - d)) / 2 })
    if (this.samples.length > 16) this.samples.shift()
    return true
  }
  get best() {
    return [...this.samples]
      .sort((a, b) => a.rtt - b.rtt)
      .slice(0, 3)
      .reduce(
        (a, b, _, list) => ({
          rtt: a.rtt + b.rtt / list.length,
          delta: a.delta + b.delta / list.length,
        }),
        { rtt: 0, delta: 0 },
      )
  }
}
export const project = (s: Snapshot, now: number) =>
  Math.min(
    s.info?.duration ?? 0,
    s.t +
      (s.rate *
        Math.max(0, s.mode === 'playing' ? now - s.at : s.mode === 'scheduled' ? now - s.go : 0)) /
        1000,
  )
export function adjust(error: number, correcting: boolean) {
  return Math.abs(error) < (correcting ? 0.035 : 0.08)
    ? 1
    : 1 + Math.sign(error) * Math.min(0.03, Math.abs(error) * 0.25)
}

export async function piece(
  n: number,
  start: number,
  end: number,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Piece> {
  const hashes = await Promise.all(
    Array.from({ length: Math.ceil(bytes.length / BLOCK) }, (_, i) =>
      digest(bytes.subarray(i * BLOCK, (i + 1) * BLOCK)),
    ),
  )
  return { bytes, meta: { n, start, end, size: bytes.length, hashes } }
}
