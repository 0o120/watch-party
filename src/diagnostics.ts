import { integer, num, record } from './protocol'

const units = ['B', 'KB', 'MB', 'GB']
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

// Decimal units match the Mbps values in the same panel. Promote rounded
// values at the boundary so the display never sticks at "1,000 KB".
export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  let unit = 0,
    value = bytes
  while (value >= 999.995 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return decimal.format(value) + ' ' + units[unit]
}

const states = [
  'Waiting',
  'Connecting',
  'Connected',
  'Good',
  'Fair',
  'Poor',
  'Reconnecting',
  'Offline',
] as const

export type Reading = {
  label: (typeof states)[number]
  ping: number | null
  buffer?: number
  stalled?: boolean
}
export type Report = Reading & { at: number }
export const REPORT_TTL = 12000

export function formatPing(ping: number | null) {
  if (ping === null) return '—'
  return (ping === 0 ? '<1' : String(ping)) + ' ms'
}

// Accept only a peer's rating and rounded milliseconds. Use our own clock
// for expiry, regardless of the sender's clock or playback position.
export function readReport(data: unknown, at: number): Report | undefined {
  if (!record(data) || !(data.ping === null || integer(data.ping, 60000))) return
  const label = states.find((state) => state === data.label)
  if (!label) return
  if (data.buffer !== undefined && !num(data.buffer, 120)) return
  if (data.stalled !== undefined && typeof data.stalled !== 'boolean') return
  return {
    label,
    ping: data.ping,
    at,
    ...(num(data.buffer) ? { buffer: data.buffer, stalled: data.stalled === true } : {}),
  }
}

export function recentReport(report: Report | undefined, at: number) {
  if (report && at - report.at < REPORT_TTL) return report
}

type Signals = {
  host: boolean
  viewers: number
  connected: boolean
  timedOut: boolean
  reconnecting: boolean
  rtt: number | null
  stalled: boolean
  lowBuffer: boolean
  retrying: boolean
}

export function connectionHealth(s: Signals): { label: Reading['label']; reason: string } {
  if (s.timedOut)
    return { label: 'Offline', reason: 'The host is unreachable. Check the invite or retry.' }
  if (s.reconnecting)
    return {
      label: 'Reconnecting',
      reason: s.host
        ? 'A viewer connection was interrupted.'
        : 'Waiting for the host to reconnect.',
    }
  if (s.host && !s.viewers)
    return { label: 'Waiting', reason: 'Health is measured once a viewer joins.' }
  if (!s.connected) return { label: 'Connecting', reason: 'Establishing the room connection.' }
  if (s.stalled)
    return { label: 'Poor', reason: 'Playback has stalled while the video buffer refills.' }
  const delay = s.rtt === null ? null : Math.round(s.rtt)
  const path = s.host ? (s.viewers > 1 ? 'the slowest measured viewer' : 'the viewer') : 'the host'
  const reason = 'Round trip to ' + path + ' is ' + (delay === 0 ? 'under 1' : delay) + ' ms.'
  if (delay !== null && delay >= 350) return { label: 'Poor', reason }
  if (s.lowBuffer)
    return { label: 'Fair', reason: 'The video buffer is running low. A lower bitrate may help.' }
  if (s.retrying) return { label: 'Fair', reason: 'Several video blocks needed a retry recently.' }
  if (delay === null)
    return { label: 'Connected', reason: 'Connected. Waiting for a latency measurement.' }
  return { label: delay >= 150 ? 'Fair' : 'Good', reason }
}
