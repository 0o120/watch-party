import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionHealth, formatBytes } from '../src/diagnostics'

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
