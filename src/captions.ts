import { clean, num, record, token } from './protocol'

export type Cue = { start: number; end: number; text: string }
export type CaptionTrack = { id: string; label: string; cues: Cue[] }
export type CaptionBlock = Cue & { id: string }
const clock = (s: string) => {
  const [a, b, c] = s.replace(',', '.').split(':').map(Number)
  return c === undefined ? a * 60 + b : a * 3600 + b * 60 + c
}
export function plainText(text: string) {
  return text
    .replace(/<[^>\n]{1,100}>/g, '')
    .replace(/\{\\[^}]{1,512}\}/g, '')
    .replace(/\\[Nn]/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map(clean)
    .filter(Boolean)
    .slice(0, 5)
    .join('\n')
    .slice(0, 600)
}
export function parseSubtitles(input: string) {
  if (input.length > 3 * 1024 * 1024) throw new Error('Choose a subtitle file under 3 MB.')
  const cues: Cue[] = []
  for (const block of input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n+/)) {
    const lines = block.trim().split('\n')
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue
    const index = lines.findIndex((s, i) => i <= 1 && s.includes('-->'))
    if (index < 0) continue
    const match =
      /^((?:\d+:)?\d{2}:\d{2}[,.]\d{1,3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[,.]\d{1,3})/.exec(
        lines[index].trim(),
      )
    if (!match) continue
    const start = clock(match[1]),
      end = clock(match[2])
    const text = plainText(lines.slice(index + 1).join('\n'))
    if (text && end > start && end <= 604800) cues.push({ start, end, text })
    if (cues.length > 30000) throw new Error('This subtitle file has more than 30,000 cues.')
  }
  if (!cues.length) throw new Error('No subtitles found. Choose a UTF-8 SRT or WebVTT file.')
  return cues.sort((a, b) => a.start - b.start)
}
export function linesAt(cues: Cue[], time: number) {
  let low = 0,
    high = cues.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (cues[mid].start <= time) low = mid + 1
    else high = mid
  }
  return cues.slice(Math.max(0, low - 20), low).filter((c) => time < c.end)
}
export class Captions {
  embedded: CaptionTrack[] = []
  remote: CaptionTrack[] = []
  local: CaptionTrack[] = []
  selected = ''
  size = 100
  offset = 0
  private revision = 0
  private media = ''
  get tracks() {
    return [...this.embedded, ...this.remote, ...this.local]
  }
  text(t: number) {
    const track = this.tracks.find((t) => t.id === this.selected)
    return track
      ? linesAt(track.cues, t - this.offset)
          .slice(-3)
          .map((c) => c.text)
          .join('\n')
      : ''
  }
  async add(file: File) {
    if (file.size > 3 * 1024 * 1024) throw new Error('Choose a subtitle file under 3 MB.')
    if (this.local.length >= 4) throw new Error('Remove a subtitle file before adding another.')
    const revision = this.revision
    const cues = parseSubtitles(await file.text())
    if (this.revision !== revision) return
    const id = 'ext-' + token()
    this.local.push({
      id,
      cues,
      label:
        'External ' +
        (this.local.length + 1) +
        ' · ' +
        (file.name.toLowerCase().endsWith('.srt') ? 'SRT' : 'WebVTT'),
    })
    this.selected = id
  }
  reset(keepFiles = false) {
    this.revision++
    this.embedded = []
    this.remote = []
    this.media = ''
    if (!keepFiles) {
      this.selected = ''
      this.local = []
      this.offset = 0
    }
  }
  follow(media: string) {
    if (this.media === media) return
    const old = this.media
    this.media = media
    this.remote = []
    if (old && !this.local.some((t) => t.id === this.selected)) this.selected = ''
  }
  insert(blocks: CaptionBlock[], t: number) {
    for (const tr of this.embedded) {
      tr.cues = tr.cues.filter((c) => c.end >= t - 16 && c.start < t + 65)
      for (const b of blocks) {
        if (
          b.id === tr.id &&
          !tr.cues.some((c) => c.start === b.start && c.text === b.text) &&
          tr.cues.length < 300
        )
          tr.cues.push({ start: b.start, end: b.end, text: b.text })
      }
      tr.cues.sort((a, b) => a.start - b.start)
    }
  }
  // Limit shared text to a short playback window, including for late joins.
  window(at: number) {
    let left = 8500
    return [...this.embedded, ...this.local].map((track) => {
      const cues: Cue[] = []
      for (const c of track.cues) {
        if (c.start > at + 12) break
        if (c.end < at - 8 || c.start < at - 180) continue
        if (left < c.text.length + 70 || cues.length >= 40) break
        left -= c.text.length + 70
        cues.push(c)
      }
      return { id: track.id, label: track.label, cues }
    })
  }
  receive(data: unknown, keepFrom?: number) {
    if (!Array.isArray(data) || data.length > 20) return
    const tracks: CaptionTrack[] = []
    for (const tr of data) {
      if (
        !record(tr) ||
        typeof tr.id !== 'string' ||
        !/^(?:mkv-\d{1,9}|ext-[a-f0-9]{32})$/.test(tr.id) ||
        typeof tr.label !== 'string' ||
        tr.label.length > 80 ||
        !Array.isArray(tr.cues) ||
        tr.cues.length > 40
      )
        return
      const cues: Cue[] = []
      for (const c of tr.cues) {
        if (
          !record(c) ||
          !num(c.start, 604800) ||
          !num(c.end, 604800) ||
          c.start >= c.end ||
          typeof c.text !== 'string' ||
          c.text.length > 600
        )
          return
        cues.push({ start: c.start, end: c.end, text: plainText(c.text) })
      }
      // Keep already delivered cues alongside local replay. The host still
      // sends just its short live window, and removed tracks disappear.
      if (keepFrom !== undefined) {
        const previous = this.remote.find((t) => t.id === tr.id)
        for (const c of previous?.cues.slice().reverse() ?? []) {
          if (cues.length >= 256 || c.end < keepFrom) continue
          if (!cues.some((next) => next.start === c.start && next.text === c.text)) cues.push(c)
        }
      }
      tracks.push({
        id: tr.id,
        label: clean(tr.label),
        cues: cues.sort((a, b) => a.start - b.start),
      })
    }
    this.remote = tracks
  }
}
