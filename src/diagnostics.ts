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

export function connectionHealth(s: Signals) {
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
