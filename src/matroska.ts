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
const LIMIT = 'MKV keyframe group too large. Use shorter keyframe intervals.'
const EPSILON = 1e-6

export function join(parts: Uint8Array[], max: number) {
  const size = parts.reduce((total, p) => total + p.length, 0)
  if (!size || size > max) throw new Error('Invalid or oversized MKV fragment.')
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

export async function findAudio(input: Input, supported: string[], firstOnly = false) {
  const all = await input.getAudioTracks()
  // Match the MP4Box path's choice of the first audio stream.
  const tracks = firstOnly ? all.slice(0, 1) : all
  if (!tracks.length) return
  const primary = firstOnly ? tracks[0] : await input.getPrimaryAudioTrack()
  const names = new Set<string>()
  const ordered = primary ? [primary, ...tracks.filter((t) => t !== primary)] : tracks
  let fallback
  for (const track of ordered) {
    const codec = await track.getCodec()
    names.add(codec?.toUpperCase() ?? 'unknown')
    if (!codec || !supported.includes(codec)) continue
    const config = await track.getDecoderConfig()
    if (!config) continue
    // The MSE MIME parameter for MP3 in an MP4 container is an MPEG-4 object type.
    const param = codec === 'mp3' ? 'mp4a.6B' : await track.getCodecParameterString()
    if (!param || !/^[\w.-]+$/.test(param)) continue
    const audio = { track, codec, config, param, sink: new EncodedPacketSink(track) }
    // Prefer a widely supported alternate over platform-specific surround sound.
    if (codec === 'aac' || codec === 'opus') return audio
    fallback ??= audio
  }
  if (fallback) return fallback
  throw new Error(
    'This browser cannot play the MKV audio (' +
      [...names].join(', ') +
      '). Keep the video and convert the audio to AAC locally.',
    { cause: 'unsupported-audio' },
  )
}

export async function openMatroska(file: WorkerSource, supportedAudio: string[]) {
  const input = new Input({
    formats: [MATROSKA],
    source: mediaSource(file),
  })
  const track = await input.getPrimaryVideoTrack()
  const codec = await track?.getCodec()
  if (!track || !codec || !['avc', 'hevc', 'av1', 'vp9'].includes(codec))
    throw new Error('Unsupported MKV video. Try H.264.')
  const config = await track.getDecoderConfig()
  const param = await track.getCodecParameterString()
  if (!config || !param || !/^[\w.]+$/.test(param))
    throw new Error('Missing MKV video configuration.')
  const audio = await findAudio(input, supportedAudio)
  const video = new EncodedPacketSink(track)
  const first = await video.getFirstKeyPacket()
  if (!first) throw new Error('The MKV has no readable video keyframe.')
  // Matroska can start with negative audio preroll or positive video PTS.
  // Anchor movie time zero to the first decodable picture on both players.
  const origin = first.timestamp
  const duration = ((await input.getDurationFromMetadata()) ?? 0) - origin
  if (!(duration > 0 && duration <= 604800))
    throw new Error('This MKV needs a valid duration. Remux it locally first.')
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
    mime: 'video/mp4; codecs="' + [param, audio?.param].filter(Boolean).join(', ') + '"',
  }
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
      const sound = audio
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
    if (end > t + 30 && start > t) return
    if (audio) {
      while (sound && sound.timestamp - origin < end - EPSILON) {
        if (!current()) return
        account(sound)
        // Only the first group after a seek may use a straddling audio frame.
        if (sound.timestamp + sound.duration > start + origin + EPSILON) sounds.push(sound)
        sound = await audio.sink.getNextPacket(sound)
      }
      if (!sounds.length) throw new Error('The MKV audio track has a gap or ends early.')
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
    const as = audio ? new EncodedAudioPacketSource(audio.codec) : undefined
    if (as) output.addAudioTrack(as)
    await output.start()
    for (const [i, packet] of packets.entries()) {
      await vs.add(
        packet.clone({ timestamp: Math.max(0, packet.timestamp - origin) }),
        i ? undefined : { decoderConfig: config },
      )
    }
    if (audio && as)
      for (const [i, packet] of sounds.entries()) {
        await as.add(
          packet.clone({ timestamp: Math.max(0, packet.timestamp - origin) }),
          i ? undefined : { decoderConfig: audio.config },
        )
      }
    await output.finalize()
    if (!current()) return
    const n = cursor.n
    cursor = { generation, n: n + 1, key: end >= duration ? null : key, audio: sound }
    return { n, start, end, init: join(init, 1024 * 1024), bytes: join(frames, MAX_FRAGMENT) }
  }
  return { info, read }
}
