import { readBytes, type WorkerSource } from './media-source'
import { plainText, type CaptionBlock } from './captions'
import { clean } from './protocol'
import type { Chapter } from './room-options'

const clusterId = 0x1f43b675
const decoder = new TextDecoder()
// Matroska variable-length integers retain the marker for IDs only.
function vint(b: Uint8Array, p: number, id = false) {
  if (!b[p]) return
  let mask = 128,
    n = 1
  while (!(b[p] & mask)) {
    n++
    mask >>= 1
  }
  if (n > (id ? 4 : 8) || p + n > b.length) return
  let value = id ? b[p] : b[p] & (mask - 1)
  for (let i = 1; i < n; i++) value = value * 256 + b[p + i]
  return { value, n }
}
function header(b: Uint8Array, p: number) {
  const tag = vint(b, p, true)
  if (!tag) return
  const len = vint(b, p + tag.n)
  if (!len) return
  const from = p + tag.n + len.n
  return { id: tag.value, from, to: from + len.value }
}
function* fields(b: Uint8Array) {
  for (let pos = 0; pos < b.length;) {
    const h = header(b, pos)
    if (!h) break
    yield { id: h.id, data: b.subarray(h.from, h.to), from: h.from }
    pos = h.to
  }
}
function uint(b: Uint8Array) {
  return b.length <= 8 ? b.reduce((x, y) => 256 * x + y, 0) : 0
}
function chapterList(data: Uint8Array, origin: number) {
  const chapters: Chapter[] = []
  function visit(b: Uint8Array, depth: number) {
    if (depth > 8 || chapters.length >= 160) return
    for (const node of fields(b)) {
      if (chapters.length >= 160) break
      if (node.id !== 0xb6) continue
      let t = -1,
        title = '',
        hidden = false
      for (const v of fields(node.data)) {
        if (v.id === 0x91) t = uint(v.data) / 1e9
        if (v.id === 0x98 && uint(v.data)) hidden = true
        if (v.id === 0x80 && !title)
          for (const f of fields(v.data))
            if (f.id === 0x85) title = clean(decoder.decode(f.data)).slice(0, 80)
      }
      if (!hidden && t >= 0)
        chapters.push({
          t: Math.max(0, t - origin),
          title: title || 'Chapter ' + (chapters.length + 1),
        })
      visit(node.data, depth + 1)
    }
  }
  for (const e of fields(data)) {
    if (e.id === 0x45b9) {
      visit(e.data, 0)
      if (chapters.length) break
    }
  }
  return chapters.sort((a, b) => a.t - b.t)
}

export async function mkvChapters(file: WorkerSource, origin: number) {
  const b = await readBytes(file, 0, Math.min(file.size, 128 * 1024))
  const segment = Array.from(fields(b)).find((e) => e.id === 0x18538067)
  if (!segment) return []
  const id = 0x1043a770
  let pos = 0
  for (const node of fields(segment.data)) {
    if (node.id === clusterId) break
    if (node.id === id) return chapterList(node.data, origin)
    if (node.id !== 0x114d9b74) continue
    for (const seek of fields(node.data)) {
      if (seek.id !== 0x4dbb) continue
      const values = Array.from(fields(seek.data))
      const type = values.find((v) => v.id === 0x53ab)
      const offset = values.find((v) => v.id === 0x53ac)
      if (type && uint(type.data) === id && offset) pos = segment.from + uint(offset.data)
    }
  }
  if (pos > 0 && pos < file.size) {
    const range = await readBytes(file, pos, Math.min(file.size, pos + 256 * 1024))
    const h = header(range, 0)
    if (h?.id === id) return chapterList(range.subarray(h.from, h.to), origin)
  }
  return []
}
type Track = { id: string; label: string; ass: boolean }

// Read text tracks alongside the keyframes already requested by the packer.
// No whole-movie subtitle scan or extra persistent subtitle index is needed.
export async function mkvText(file: WorkerSource, origin: number) {
  const head = await readBytes(file, 0, Math.min(file.size, 512 * 1024))
  const segment = Array.from(fields(head)).find((e) => e.id === 0x18538067)
  if (!segment) return
  const tracks = new Map<number, Track>()
  let scale = 0.001
  for (const item of fields(segment.data)) {
    if (item.id === clusterId) break
    if (item.id === 0x1549a966) {
      for (const v of fields(item.data)) if (v.id === 0x2ad7b1) scale = uint(v.data) / 1e9
    }
    if (item.id !== 0x1654ae6b) continue
    for (const entry of fields(item.data)) {
      if (entry.id !== 0xae || tracks.size >= 16) continue
      let n = 0,
        codec = '',
        name = '',
        lang = ''
      for (const v of fields(entry.data)) {
        if (v.id === 0xd7) n = uint(v.data)
        if (v.id === 0x86) codec = decoder.decode(v.data)
        if (v.id === 0x536e) name = clean(decoder.decode(v.data))
        if (v.id === 0x22b59c || v.id === 0x22b59d) lang = clean(decoder.decode(v.data))
      }
      if (!n || n > 999999999 || !/^S_TEXT\/(UTF8|ASS|SSA|WEBVTT)$/.test(codec)) continue
      const label = [name || 'Subtitles ' + (tracks.size + 1), lang === 'und' ? '' : lang]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 80)
      tracks.set(n, { id: 'mkv-' + n, label, ass: /ASS|SSA/.test(codec) })
    }
  }
  if (!tracks.size) return
  const cache = new Map<number, { end: number; cues: CaptionBlock[] }>()
  // In the pinned Matroska demuxer the packet sequence number is its
  // byte position. Validate the enclosing EBML element before reading it.
  async function locate(pos: number) {
    for (const [start, cluster] of cache) if (start <= pos && cluster.end > pos) return start
    for (let end = Math.min(file.size, pos + 1); end > 0 && end > pos - 4 * 1024 * 1024;) {
      const start = Math.max(0, end - 256 * 1024)
      const b = await readBytes(file, start, Math.min(file.size, end + 12))
      for (let i = end - start - 1; i >= 0; i--) {
        if (b[i] !== 31 || b[i + 1] !== 67 || b[i + 2] !== 182 || b[i + 3] !== 117) continue
        const h = header(b, i)
        if (h && start + h.to > pos && h.to - i <= 64 * 1024 * 1024) return start + i
      }
      end = start
    }
  }
  async function readCluster(start: number, current: () => boolean) {
    const cached = cache.get(start)
    if (cached) return cached
    let offset = start
    let bytes = await readBytes(file, start, Math.min(start + 128 * 1024, file.size))
    const root = header(bytes, 0)
    if (!root || root.id !== clusterId || root.to > 64 * 1024 * 1024) return
    const end = Math.min(file.size, start + root.to)
    let stamp = 0,
      count = 0
    const cues: CaptionBlock[] = []
    for (let pos = start + root.from; pos < end && count++ < 30000 && current();) {
      if (pos + 12 > offset + bytes.length) {
        offset = pos
        bytes = await readBytes(file, pos, Math.min(end, pos + 128 * 1024))
      }
      const h = header(bytes, pos - offset)
      if (!h || offset + h.to > end) break
      pos = offset + h.to
      if (h.id !== 0xe7 && h.id !== 0xa0 && h.id !== 0xa3) continue
      if (h.to - h.from > 8192) continue
      const data =
        h.to <= bytes.length
          ? bytes.subarray(h.from, h.to)
          : await readBytes(file, offset + h.from, pos)
      if (h.id === 0xe7) {
        stamp = uint(data)
        continue
      }
      let block: Uint8Array = data,
        length = 3 / scale
      if (h.id === 0xa0) {
        for (const field of fields(data)) {
          if (field.id === 0xa1) block = field.data
          if (field.id === 0x9b) length = uint(field.data)
        }
      }
      const num = vint(block, 0)
      if (!num || num.n + 3 >= block.length) continue
      const tr = tracks.get(num.value)
      if (!tr || cues.length >= 500) continue
      const delta = new DataView(block.buffer, block.byteOffset).getInt16(num.n)
      const at = Math.max(0, (stamp + delta) * scale - origin)
      let text = decoder.decode(block.subarray(num.n + 3))
      if (tr.ass) text = text.split(',').slice(8).join(',')
      text = plainText(text)
      if (text && length > 0)
        cues.push({ id: tr.id, start: at, end: at + Math.min(180, length * scale), text })
    }
    if (!current()) return
    cache.set(start, { end, cues })
    if (cache.size > 8) cache.delete(cache.keys().next().value!)
    return { end, cues }
  }
  return {
    labels: [...tracks.values()].map(({ id, label }) => ({ id, label })),
    async read(pos: number, until: number, current: () => boolean) {
      let offset = await locate(pos)
      const cues: CaptionBlock[] = []
      for (let i = 0; offset !== undefined && offset < until && i < 12 && current(); i++) {
        const c = await readCluster(offset, current)
        if (!c) break
        cues.push(...c.cues)
        offset = c.end
      }
      return cues
    },
  }
}
