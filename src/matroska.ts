import {
  BlobSource,
  BufferSource,
  CustomSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MATROSKA,
  MP4,
  Mp4OutputFormat,
  NullTarget,
  Output,
  type EncodedPacket,
} from 'mediabunny'
import { MAX_FRAGMENT, type Info } from './protocol'
import { detectHdr } from './hdr'
import { readBytes, type WorkerSource } from './media-source'
import { aacStream, dolbyCodec } from './aac'
import { aac } from './quality'
import { mkvText, mkvChapters } from './mkv-text'
import { clean } from './protocol'

export function mediaSource(file: WorkerSource) {
  const maxCacheSize = 8 * 1024 * 1024
  if (file instanceof File) return new BlobSource(file, { maxCacheSize, useStreamReader: false })
  return new CustomSource({
    getSize: () => file.size,
    read: (start, end) => readBytes(file, start, end),
    prefetchProfile: 'fileSystem',
    maxCacheSize,
  })
}

// The initialization segment contains codec parameter sets. Inspect them
// when MP4 has no explicit colr box, without loading a second file index.
export async function mp4Hdr(init: ArrayBuffer) {
  const input = new Input({ formats: [MP4], source: new BufferSource(init) })
  try {
    const track = (await input.getVideoTracks())[0]
    const color = await track?.getColorSpace()
    return detectHdr(color?.transfer, color?.primaries)
  } finally {
    input.dispose()
  }
}

const MAX_TIME = 30
const TAIL = 0.5
const LIMIT = 'Video keyframe group too large. Use shorter keyframe intervals.'
const EPSILON = 1e-6

export function join(parts: Uint8Array[], max: number) {
  const size = parts.reduce((total, p) => total + p.length, 0)
  if (!size || size > max) throw new Error('Invalid or oversized media fragment.')
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

export async function findAudio(
  input: Input,
  supported: string[],
  firstOnly = false,
  selected?: number,
) {
  const all = await input.getAudioTracks()
  // Match the MP4Box path's choice of the first audio stream.
  const tracks =
    selected !== undefined ? all.slice(selected, selected + 1) : firstOnly ? all.slice(0, 1) : all
  if (!tracks.length) return
  const primary =
    firstOnly || selected !== undefined ? tracks[0] : await input.getPrimaryAudioTrack()
  const names = new Set<string>()
  const ordered = primary ? [primary, ...tracks.filter((t) => t !== primary)] : tracks
  let fallback
  let dolby
  for (const track of ordered) {
    const codec = await track.getCodec()
    names.add(codec?.toUpperCase() ?? 'unknown')
    if (!codec || !supported.includes(dolbyCodec(codec) ? 'aac' : codec)) continue
    const config = await track.getDecoderConfig()
    if (!config) continue
    // The MSE MIME parameter for MP3 in an MP4 container is an MPEG-4 object type.
    const param = codec === 'mp3' ? 'mp4a.6B' : await track.getCodecParameterString()
    if (!param || !/^[\w.-]+$/.test(param)) continue
    const audio = {
      track,
      index: all.indexOf(track),
      codec,
      config,
      param,
      sink: new EncodedPacketSink(track),
    }
    // Prefer a widely supported alternate over platform-specific surround sound.
    if (codec === 'aac' || codec === 'opus') return audio
    if (dolbyCodec(codec)) dolby ??= audio
    else fallback ??= audio
  }
  if (fallback) return fallback
  if (dolby) return dolby
  throw new Error(
    'This browser cannot play the audio (' +
      [...names].join(', ') +
      '). Keep the video and convert the audio to AAC locally.',
    { cause: 'unsupported-audio' },
  )
}

export type AudioChoice = { index: number; label: string; supported: boolean }
export async function openRemux(
  file: WorkerSource,
  supportedAudio: string[],
  mp4: boolean,
  selected?: number,
) {
  const input = new Input({
    formats: [mp4 ? MP4 : MATROSKA],
    source: mediaSource(file),
  })
  const track = mp4 ? (await input.getVideoTracks())[0] : await input.getPrimaryVideoTrack()
  const codec = await track?.getCodec()
  if (!track || !codec || !['avc', 'hevc', 'av1', 'vp9'].includes(codec))
    throw new Error('Unsupported video. Try H.264.')
  const config = await track.getDecoderConfig()
  const param = await track.getCodecParameterString()
  if (!config || !param || !/^[\w.]+$/.test(param)) throw new Error('Missing video configuration.')
  const tracks = await input.getAudioTracks()
  const choices: AudioChoice[] = await Promise.all(
    tracks.slice(0, 64).map(async (t, index) => {
      const codec = await t.getCodec()
      const language = await t.getLanguageCode()
      const name = clean((await t.getName()) ?? '').slice(0, 64)
      let label = language
      if (language && language !== 'und') {
        try {
          label = new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language
        } catch {
          /* Legacy language code */
        }
      }
      return {
        index,
        label: [
          String(index + 1),
          name,
          label === 'und' || name.toLowerCase() === label.toLowerCase() ? '' : label,
          codec?.toUpperCase() ?? 'Unknown',
        ]
          .filter(Boolean)
          .join(' · '),
        supported:
          !!codec &&
          supportedAudio.includes(dolbyCodec(codec) ? 'aac' : codec) &&
          !!(await t.getDecoderConfig().catch(() => null)),
      }
    }),
  )
  const audio = await findAudio(input, supportedAudio, mp4 && tracks.length === 1, selected)
  const dolby = audio && dolbyCodec(audio.codec) ? audio.codec : undefined
  const audioFailure = (error: unknown): never => {
    if (error instanceof Error && error.cause === 'remote') throw error
    throw new Error(
      'Could not convert the ' +
        dolby?.toUpperCase() +
        ' track to stereo AAC. Reopen the file or try a copy with AAC audio.',
      { cause: 'unsupported-audio' },
    )
  }
  const video = new EncodedPacketSink(track)
  const first = await video.getFirstKeyPacket()
  if (!first) throw new Error('No readable video keyframe.')
  // Audio preroll can give the first video frame a positive timestamp.
  // Anchor remuxed files to that picture for preview and every viewer.
  const origin = first.timestamp
  const chapters = mp4 ? [] : await mkvChapters(file, origin).catch(() => [])
  const captions = mp4 ? undefined : await mkvText(file, origin).catch(() => undefined)
  const duration = ((await input.getDurationFromMetadata()) ?? 0) - origin
  if (!(duration > 0 && duration <= 604800))
    throw new Error('This file needs a valid duration. Remux it locally first.')
  const stats = await track.computePacketStats(48, { metadataOnly: true })
  const rotation = await track.getRotation()
  const color = await track.getColorSpace()
  const hdr = detectHdr(color.transfer, color.primaries)
  const info: Info = {
    ...(hdr ? { hdr } : {}),
    duration,
    width: await track.getDisplayWidth(),
    height: await track.getDisplayHeight(),
    fps: Number.isFinite(stats.averagePacketRate) ? stats.averagePacketRate : 0,
    mbps: (file.size * 8) / duration / 1e6,
    mime:
      'video/mp4; codecs="' + [param, dolby ? aac : audio?.param].filter(Boolean).join(', ') + '"',
  }
  let convert: Awaited<ReturnType<typeof aacStream>> | undefined
  let cursor:
    | { generation: number; n: number; key: EncodedPacket | null; audio: EncodedPacket | null }
    | undefined

  // Cues locate a cold seek. Subsequent groups carry the exact next packets,
  // avoiding a second lookup and audio duplication at rounded MKV timestamps.
  const read = async (t: number, generation: number, lead: number, current: () => boolean) => {
    if (!cursor || cursor.generation !== generation) {
      // A stream copy may leave a final keyframe a few milliseconds beyond
      // the last audio sample. Keep that tail with the previous group.
      const at = Math.min(t, Math.max(0, duration - TAIL))
      const key = at <= 0 ? first : ((await video.getKeyPacket(at + origin)) ?? first)
      await convert?.close()
      if (!current()) return
      convert =
        dolby && audio
          ? await aacStream(audio.track, origin, Math.max(0, key.timestamp - origin)).catch(
              audioFailure,
            )
          : undefined
      const sound =
        audio && !convert
          ? ((await audio.sink.getPacket(key.timestamp)) ?? (await audio.sink.getFirstPacket()))
          : null
      cursor = { generation, n: 1, key, audio: sound }
    }
    let key = cursor.key
    if (!key || key.timestamp - origin >= t + lead) return
    const start = Math.max(0, key.timestamp - origin)
    let sound = cursor.audio
    let size = 0
    const packets: EncodedPacket[] = []
    const sounds: EncodedPacket[] = []
    function account(packet: EncodedPacket) {
      size += packet.byteLength
      if (size > MAX_FRAGMENT || packets.length + sounds.length > 16000) throw new Error(LIMIT)
    }
    while (key) {
      if (!current()) return
      if (
        packets.length &&
        key.type === 'key' &&
        key.timestamp - origin - start >= 1.75 &&
        (duration - (key.timestamp - origin) >= TAIL || duration - start > MAX_TIME)
      )
        break
      if (key.timestamp - origin - start > MAX_TIME) throw new Error(LIMIT)
      account(key)
      packets.push(key)
      key = await video.getNextPacket(key)
    }
    const end = key ? Math.min(duration, key.timestamp - origin) : duration
    if (end <= start || end - start > MAX_TIME) throw new Error(LIMIT)
    if (end > t + Math.max(30, lead) && start > t) return
    let audioConfig = audio?.config
    if (convert) {
      // Keep the video packets intact, including HDR. Convert only the
      // selected Dolby audio, using the same timeline as the video.
      const group = await convert.read(end, end >= duration - EPSILON, current).catch(audioFailure)
      if (!group || !current()) return
      audioConfig = group.config
      for (const packet of group.packets) {
        account(packet)
        sounds.push(packet)
      }
    } else if (audio) {
      while (sound && sound.timestamp - origin < end - EPSILON) {
        if (!current()) return
        account(sound)
        // Only the first group after a seek may use a straddling audio frame.
        if (sound.timestamp + sound.duration > start + origin + EPSILON) sounds.push(sound)
        sound = await audio.sink.getNextPacket(sound)
      }
      if (!sounds.length) throw new Error('The audio track has a gap or ends early.')
    }
    if (!current()) return
    // Each output owns at most one keyframe group. Fragmented mode preserves
    // the absolute presentation timeline and handles B-frame decode order.
    const init: Uint8Array[] = [],
      frames: Uint8Array[] = []
    const output = new Output({
      target: new NullTarget(),
      format: new Mp4OutputFormat({
        fastStart: 'fragmented',
        minimumFragmentDuration: MAX_TIME + 1,
        onFtyp: (data) => init.push(data),
        onMoov: (data) => init.push(data),
        onMoof: (data) => frames.push(data),
        onMdat: (data) => frames.push(data),
      }),
    })
    const vs = new EncodedVideoPacketSource(codec)
    output.addVideoTrack(vs, { rotation })
    const as = audio ? new EncodedAudioPacketSource(convert ? 'aac' : audio.codec) : undefined
    if (as) output.addAudioTrack(as)
    await output.start()
    for (const [i, packet] of packets.entries()) {
      await vs.add(
        packet.clone({ timestamp: Math.max(0, packet.timestamp - origin) }),
        i ? undefined : { decoderConfig: config },
      )
    }
    if (audioConfig && as)
      for (const [i, packet] of sounds.entries()) {
        await as.add(
          convert ? packet : packet.clone({ timestamp: Math.max(0, packet.timestamp - origin) }),
          i ? undefined : { decoderConfig: audioConfig },
        )
      }
    await output.finalize()
    if (!current()) return
    const cues = await captions
      ?.read(packets[0].sequenceNumber, key?.sequenceNumber ?? file.size, current)
      .catch(() => [])
    if (!current()) return
    const n = cursor.n
    cursor = { generation, n: n + 1, key: end >= duration ? null : key, audio: sound }
    return { n, start, end, cues, init: join(init, 1024 * 1024), bytes: join(frames, MAX_FRAGMENT) }
  }
  return {
    info,
    read,
    dolby,
    choices,
    selected: audio?.index,
    subtitles: captions?.labels,
    chapters,
  }
}
