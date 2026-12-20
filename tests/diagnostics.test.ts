import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  connectionHealth,
  formatBytes,
  formatPing,
  readReport,
  recentReport,
} from '../src/diagnostics'

test('roster reports retain only a bounded ping, known health label and local receipt time', () => {
  const report = readReport({ label: 'Good', ping: 24, at: Infinity, user: 'someone else' }, 3000)
  assert.deepEqual(report, { label: 'Good', ping: 24, at: 3000 })
  assert.equal(recentReport(report, 14999), report)
  assert.equal(recentReport(report, 15000), undefined)
  assert.equal(recentReport(undefined, 7000), undefined)
  assert.equal(readReport({ label: 'Reconnecting', ping: null }, 0)?.ping, null)
  for (const ping of [-10, 1.5, NaN, Infinity, 60001, '3', undefined]) {
    assert.equal(readReport({ label: 'Good', ping }, 0), undefined)
  }
  for (const label of ['<b>Good</b>', 'Unknown', {}, [], 1, null]) {
    assert.equal(readReport({ label, ping: 81 }, 0), undefined)
  }
  assert.equal(formatPing(null), '—')
  assert.equal(formatPing(0), '<1 ms')
  assert.equal(formatPing(280), '280 ms')
})

test('transfer counters use decimal units without rounding up to 1,000 of a smaller unit', () => {
  for (const [bytes, label] of [
    [0, '0 B'],
    [1, '1 B'],
    [999, '999 B'],
    [1000, '1 KB'],
    [65536, '65.54 KB'],
    [999994, '999.99 KB'],
    [999999, '1 MB'],
    [1000000, '1 MB'],
    [1585014, '1.59 MB'],
    [1000000000, '1 GB'],
    [2150000000, '2.15 GB'],
    [-1, '—'],
    [NaN, '—'],
  ] as const)
    assert.equal(formatBytes(bytes), label)
})
const viewer = {
  host: false,
  viewers: 1,
  connected: true,
  timedOut: false,
  reconnecting: false,
  rtt: 41,
  stalled: false,
  lowBuffer: false,
  retrying: false,
}
test('connection health distinguishes measurement, latency, interruptions and buffer pressure', () => {
  const label = (override: Partial<Parameters<typeof connectionHealth>[0]>) =>
    connectionHealth({ ...viewer, ...override }).label
  assert.equal(label({ host: true, viewers: 0 }), 'Waiting')
  assert.equal(label({ connected: false }), 'Connecting')
  assert.equal(label({ rtt: null }), 'Connected')
  assert.equal(label({ rtt: 0 }), 'Good')
  assert.equal(label({ rtt: 149 }), 'Good')
  assert.equal(label({ rtt: 150 }), 'Fair')
  assert.equal(label({ rtt: 350, lowBuffer: true }), 'Poor')
  assert.equal(label({ stalled: true }), 'Poor')
  assert.equal(label({ lowBuffer: true }), 'Fair')
  assert.equal(label({ retrying: true }), 'Fair')
  assert.equal(label({ reconnecting: true, stalled: true }), 'Reconnecting')
  assert.equal(label({ timedOut: true }), 'Offline')
  assert.match(
    connectionHealth({ ...viewer, host: true, viewers: 3 }).reason,
    /slowest measured viewer/,
  )
})
