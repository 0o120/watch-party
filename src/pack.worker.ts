import { createFile, DataStream, MP4BoxBuffer, type Movie, type Sample, type Track } from 'mp4box'
import { piece, MAX_FRAGMENT, type Info } from './protocol'
import type { openRemux } from './matroska'
import { detectHdr } from './hdr'
import { readBytes, type WorkerSource } from './media-source'
import type { Chapter } from './room-options'
import { clean } from './protocol'

const file = createFile(false)
let source: WorkerSource
let info: Info
let remux: Awaited<ReturnType<typeof openRemux>> | undefined
type Run = { samples: Sample[]; offset: number; scale: number }
let video: Run, audio: Run | undefined
type Cut = { v: number; a: number; time: number }
const cuts: Cut[] = []
let gen = 0
let busy = false
let wanted: { t: number; generation: number; lead: number } | undefined
const fail = (message: string): never => {
  throw new Error(message)
}
const report = (error: unknown) =>
  self.postMessage({
    error: error instanceof Error ? error.message : 'Could not parse this file.',
    actionable:
      error instanceof Error && ['unsupported-audio', 'remote'].includes(String(error.cause)),
  })

function run(track: Track): Run {
  const samples = file.getTrackSamplesInfo(track.id)
  if (!samples?.length || !track.timescale) return fail('Missing sample index.')
  const edits = track.edits ?? []
  const media = edits.filter((e) => e.media_time >= 0)
  if (
    media.length > 1 ||
    edits.length > 2 ||
    media.some((e) => e.media_rate_integer !== 1 || e.media_rate_fraction)
  )
    fail('Complex edit lists are unsupported.')
  // Keep the original edit list in the init segment. Map presentation time back
  // to the movie clock for scheduling, including encoder delay and empty edits.
  const offset =
    (edits[0]?.media_time === -1 ? edits[0].segment_duration / track.movie_timescale : 0) -
    (media[0]?.media_time ?? 0) / track.timescale
  file.setSegmentOptions(track.id, null, { nbSamples: 100 })
  return { samples, offset, scale: track.timescale }
}
const pts = (r: Run, i: number) => r.samples[i].cts / r.scale + r.offset

let chapters: Chapter[] = []
async function mp4Chapters(movie: Movie, blob: WorkerSource) {
  // Nero chpl entries use 100-nanosecond units. QuickTime also supports
  // a referenced timed-text track, whose samples can be read by offset.
  const list: Chapter[] = []
  const box = (file as unknown as { getBox(id: string): { data?: Uint8Array } | undefined }).getBox(
    'chpl',
  )
  const decoder = new TextDecoder()
  if (box?.data?.length) {
    const data = box.data
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    let at = data[0] === 1 ? 8 : 4
    const count = Math.min(160, data[at++])
    for (let i = 0; i < count && at + 9 <= data.length; i++) {
      const t = Number(view.getBigUint64(at)) / 1e7
      at += 8
      const length = data[at++]
      const title = clean(decoder.decode(data.subarray(at, at + length))).slice(0, 80)
      at += length
      list.push({ t, title: title || 'Chapter ' + (i + 1) })
    }
  }
  if (!list.length) {
    const ref = movie.tracks.flatMap((t) => t.references ?? []).find((r) => r.type === 'chap')
    const track = movie.tracks.find((t) => t.id === ref?.track_ids[0])
    if (track)
      for (const sample of file.getTrackSamplesInfo(track.id).slice(0, 160)) {
        if (sample.size < 2 || sample.size > 2048 || sample.offset + sample.size > blob.size)
          continue
        const bytes = await readBytes(blob, sample.offset, sample.offset + sample.size)
        const title = clean(decoder.decode(bytes.subarray(2, 2 + bytes[0] * 256 + bytes[1]))).slice(
          0,
          80,
        )
        list.push({
          t: sample.cts / track.timescale,
          title: title || 'Chapter ' + (list.length + 1),
        })
      }
  }
  return list
}

async function startRemux(
  blob: WorkerSource,
  audioCodecs: string[],
  mp4: boolean,
  selected?: number,
) {
  const { openRemux } = await import('./matroska')
  remux = await openRemux(blob, audioCodecs, mp4, selected)
  const first = await remux.read(0, -1, 2, () => true)
  if (!first) throw new Error('No playable video found.')
  const p = await piece(0, 0, 0, first.init)
  const preview = await piece(1, first.start, first.end, first.bytes)
  self.postMessage(
    {
      info: remux.info,
      chapters: mp4 ? chapters : remux.chapters,
      dolby: remux.dolby,
      choices: remux.choices,
      selected: remux.selected,
      subtitles: remux.subtitles,
      cues: first.cues,
      p,
      preview,
    },
    { transfer: [p.bytes.buffer, preview.bytes.buffer] },
  )
}

async function open(blob: WorkerSource, audioCodecs: string[], selected?: number) {
  // Detect EBML by its signature. A file picker can supply a blank or incorrect MIME type.
  const header = await readBytes(blob, 0, 4)
  if (header.length === 4 && new DataView(header.buffer).getUint32(0) === 0x1a45dfa3)
    return startRemux(blob, audioCodecs, false, selected)
  if (blob instanceof File && /\.mkv$/i.test(blob.name)) fail('Missing or invalid MKV header.')
  source = blob
  let parsed: Movie | undefined
  file.onReady = (m) => {
    parsed = m
  }
  file.onError = () => fail('Could not read the MP4 index.')
  let pos = 0,
    total = 0
  while (!parsed && pos < blob.size && total < 96 * 1024 * 1024) {
    const part = (await readBytes(blob, pos, pos + 512 * 1024)).buffer
    total += part.byteLength
    const next = file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(part, pos))
    if (!parsed && (!Number.isFinite(next) || next <= pos)) break
    pos = next
  }
  if (!parsed) return fail('No usable MP4 index found.')
  const movie = parsed as Movie
  chapters = await mp4Chapters(movie, blob).catch(() => [])
  const v = movie.videoTracks[0],
    a = movie.audioTracks[0]
  if (
    !movie.isFragmented &&
    v &&
    a &&
    (movie.audioTracks.length > 1 || /^(ac-3|ec-3)$/i.test(a.codec))
  )
    return startRemux(blob, audioCodecs, true, selected)
  if (
    movie.isFragmented ||
    !v ||
    !/^(avc[13]|hvc1|hev1|av01|vp09)\./i.test(v.codec) ||
    (a && !/^mp4a\.40\.(2|5|29)$/i.test(a.codec))
  )
    fail('Choose an ordinary MP4 with H.264 video and optional AAC audio.')
  const duration = movie.duration / movie.timescale
  if (!duration || duration > 604800 || !Number.isFinite(duration)) fail('Invalid movie duration.')
  video = run(v)
  if (a) audio = run(a)
  info = {
    duration,
    mime: 'video/mp4; codecs="' + [v.codec, a?.codec].filter(Boolean).join(', ') + '"',
    width: v.video!.width,
    height: v.video!.height,
    fps: (v.nb_samples * v.timescale) / v.samples_duration,
    mbps: (8 * blob.size) / duration / 1e6,
  }

  // Segment boundaries are random access points. Find the closest matching audio frame.
  let ai = 0
  for (let i = 0; i < video.samples.length; i++) {
    if (!video.samples[i].is_sync) continue
    const time = i === 0 ? 0 : pts(video, i)
    if (cuts.length && time - cuts.at(-1)!.time < 1.75) continue
    if (time >= duration) break
    if (audio && i) while (ai < audio.samples.length && pts(audio, ai) < time) ai++
    cuts.push({ v: i, a: ai, time })
  }
  if (!cuts.length || cuts[0].v !== 0) fail('Video must begin at a keyframe.')
  cuts.push({ v: video.samples.length, a: audio?.samples.length ?? 0, time: duration })
  if (cuts.some((c, i) => i && c.time - cuts[i - 1].time > 30))
    fail('Keyframes are more than 30 seconds apart. Convert with shorter keyframe intervals.')
  file.onSegment = () => {}
  const init = file.initializeSegmentation().buffer
  if (init.byteLength > 1024 * 1024) fail('Initialization data is too large.')
  const color = (
    video.samples[0].description as {
      colr?: { transfer_characteristics?: number; colour_primaries?: number }
    }
  ).colr
  const transfer = color?.transfer_characteristics
  let hdr = detectHdr(transfer, color?.colour_primaries)
  if (!transfer || transfer === 2) {
    const { mp4Hdr } = await import('./matroska')
    hdr = await mp4Hdr(init).catch(() => undefined)
  }
  if (hdr) info.hdr = hdr
  const p = await piece(0, 0, 0, new Uint8Array(init))
  if (!(blob instanceof File)) {
    // Use MSE for the private preview too. Assigning the URL to <video>
    // would download the source a second time outside our range cache.
    const preview = await fragment(1, gen)
    if (!preview) return
    self.postMessage(
      { info, p, preview, chapters },
      { transfer: [p.bytes.buffer, preview.bytes.buffer] },
    )
    return
  }
  self.postMessage({ info, p, chapters }, { transfer: [p.bytes.buffer] })
}

// Build one moof/mdat pair per track. Read coalesced, indexed sample ranges
// directly, so MP4Box never holds mdat buffers or sample payloads across seeks.
async function fragment(n: number, g: number) {
  const start = cuts[n - 1],
    end = cuts[n]
  const runs = [video.samples.slice(start.v, end.v)]
  if (audio && end.a > start.a) runs.push(audio.samples.slice(start.a, end.a))
  const frames: { sample: Sample; dest: number }[] = []
  const headers: { header: Uint8Array; pos: number }[] = []
  let size = 0
  for (const samples of runs) {
    const moof = file.createMoof(samples)
    const traf = moof.trafs[0]
    traf.tfdt!.baseMediaDecodeTime = samples[0].dts
    const trun = traf.truns[0]
    if (samples.some((s) => s.cts < s.dts)) trun.version = 1
    const out = new DataStream()
    moof.write(out)
    out.adjustUint32(trun.data_offset_position, moof.size + 8)
    out.writeUint32(8 + samples.reduce((t, s) => t + s.size, 0))
    out.writeString('mdat')
    const header = new Uint8Array(out.buffer)
    headers.push({ header, pos: size })
    size += header.length
    for (const sample of samples) {
      if (
        sample.description_index !== 0 ||
        sample.offset < 0 ||
        sample.offset + sample.size > source.size
      )
        fail('Unsupported sample layout.')
      frames.push({ sample, dest: size })
      size += sample.size
    }
  }
  if (size > MAX_FRAGMENT)
    return fail('A keyframe group exceeds 32 MiB. Convert with shorter keyframe intervals.')
  const bytes = new Uint8Array(size)
  for (const h of headers) bytes.set(h.header, h.pos)
  frames.sort((a, b) => a.sample.offset - b.sample.offset)
  for (let i = 0; i < frames.length;) {
    const first = frames[i].sample.offset
    let j = i,
      last = first
    while (j < frames.length) {
      const s = frames[j].sample
      if (j > i && (s.offset - last > 32768 || s.offset + s.size - first > 2 * 1024 * 1024)) break
      last = s.offset + s.size
      j++
    }
    const src = await readBytes(source, first, last)
    if (g !== gen) return
    while (i < j) {
      const { sample: s, dest } = frames[i++]
      bytes.set(src.subarray(s.offset - first, s.offset - first + s.size), dest)
    }
  }
  return piece(n, start.time, end.time, bytes)
}

let next = 0,
  lastGen = -1
async function pump() {
  if (busy) return
  busy = true
  try {
    while (wanted) {
      const { t, generation, lead } = wanted
      wanted = undefined
      if (remux) {
        const group = await remux.read(t, generation, lead, () => gen === generation)
        if (group && gen === generation) {
          const p = await piece(group.n, group.start, group.end, group.bytes)
          if (gen === generation)
            self.postMessage({ p, generation, cues: group.cues }, { transfer: [p.bytes.buffer] })
        }
        continue
      }
      let lo = 0,
        hi = cuts.length - 1
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (cuts[mid].time <= t) lo = mid
        else hi = mid
      }
      if (lastGen !== generation || next < lo + 1) {
        next = lo + 1
        lastGen = generation
      }
      if (
        next >= cuts.length ||
        cuts[next - 1].time >= t + lead ||
        (next > lo + 1 && cuts[next].time > t + Math.max(30, lead))
      ) {
        self.postMessage({ idle: generation })
        continue
      }
      const p = await fragment(next, generation)
      if (p && gen === generation) {
        next++
        self.postMessage({ p, generation }, { transfer: [p.bytes.buffer] })
      }
    }
  } finally {
    busy = false
  }
}
export function handle({ data }: MessageEvent) {
  if (data.file) {
    void open(data.file, data.audioCodecs, data.selected).catch(report)
    return
  }
  gen = data.generation
  wanted = data
  void pump().catch(report)
}
