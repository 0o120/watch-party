export type Processing = 'auto' | 'preserve' | 'sdr'
export type Hdr = { transfer: 'pq' | 'hlg'; primaries: 'bt2020' | 'bt709' | 'p3' }

// CICP transfer characteristics, as exposed by MP4 and WebCodecs.
// Bit depth, resolution and wide primaries by themselves do not identify HDR.
export function detectHdr(transfer: unknown, primaries: unknown): Hdr | undefined {
  const pq = transfer === 16 || transfer === 'pq' || transfer === 'smpte2084'
  const hlg = transfer === 18 || transfer === 'hlg' || transfer === 'arib-std-b67'
  if (!pq && !hlg) return
  return {
    transfer: pq ? 'pq' : 'hlg',
    primaries:
      primaries === 1 || primaries === 'bt709'
        ? 'bt709'
        : primaries === 12 || primaries === 'smpte432'
          ? 'p3'
          : 'bt2020',
  }
}

export function hdrLabel(hdr: Hdr) {
  return hdr.transfer === 'pq' ? 'HDR · PQ' : 'HDR · HLG'
}
export function mapDisplay(mode: Processing, highRange: boolean) {
  return mode === 'sdr' || (mode === 'auto' && !highRange)
}
