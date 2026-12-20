import {
  Input,
  MATROSKA,
  MP4,
  VideoSampleSink,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  EncodedAudioPacketSource,
  Mp4OutputFormat,
  NullTarget,
  Output,
  type VideoSample,
} from 'mediabunny'
import { findAudio, join, mediaSource } from './matroska'
import type { WorkerSource } from './media-source'
import { MAX_FRAGMENT, piece, type Info } from './protocol'
import { aac, avcCodec, encoderCodec } from './quality'
import { aacStream, audioError, dolbyCodec } from './aac'
import { ToneMapper } from './tone-map'

type Start = {
  file: WorkerSource
  profile: Info
  t: number
  audioCodecs: string[]
  software?: boolean
  selected?: number
}
const unsupported =
  'This browser cannot encode this file as H.264. Choose Original or try another browser.'

async function configuration(profile: Info, software = false) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined')
    throw new Error('Missing WebCodecs. ' + unsupported)
  const { width, height, fps, mbps } = profile
  const preferences: HardwareAcceleration[] = software
    ? ['prefer-software']
    : ['prefer-hardware', 'no-preference']
  for (const hardwareAcceleration of preferences) {
    for (const bitrateMode of ['constant', 'variable'] as const) {
      const config: VideoEncoderConfig = {
        codec: encoderCodec(width, height),
        width,
        height,
        framerate: fps,
        bitrate: Math.round(mbps * 1e6),
        bitrateMode,
        hardwareAcceleration,
        latencyMode: 'quality',
        avc: { format: 'avc' },
      }
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config
    }
  }
  throw new Error(
    'This browser cannot encode ' +
      width +
      ' × ' +
      height +
      '. Try a lower resolution or Original.',
  )
}

function frameFor(
  sample: VideoSample,
  context: OffscreenCanvasRenderingContext2D | null,
  tone: { renderer: ToneMapper; canvas: OffscreenCanvas } | undefined,
  timestamp: number,
  duration: number,
) {
  if (context) {
    sample.draw(context, 0, 0, context.canvas.width, context.canvas.height)
    return new VideoFrame(context.canvas, { timestamp, duration })
  }
  // WebCodecs resizes to the configured coded dimensions. Keep the decoded
  // surface on the fast path for unrotated files and only replace its timing.
  const frame = sample.toVideoFrame()
  try {
    if (tone) {
      tone.renderer.draw(frame)
      return new VideoFrame(tone.canvas, { timestamp, duration })
    }
    return new VideoFrame(frame, { timestamp, duration })
  } finally {
    frame.close()
  }
}

async function open({ file, profile, t, audioCodecs, software, selected }: Start) {
  const config = await configuration(profile, software)
  const input = new Input({
    formats: [MP4, MATROSKA],
    source: mediaSource(file),
  })
  const isMkv = (await input.getFormat()) === MATROSKA
  const track = isMkv ? await input.getPrimaryVideoTrack() : (await input.getVideoTracks())[0]
  if (!track || !(await track.canDecode()))
    throw new Error('This device cannot decode the source in WebCodecs. Choose Original.')
  const audio = await findAudio(input, audioCodecs, !isMkv, selected)
  const origin =
    isMkv || selected !== undefined || (audio && dolbyCodec(audio.codec))
      ? ((await new EncodedPacketSink(track).getFirstKeyPacket())?.timestamp ?? 0)
      : 0
  const { fps, duration, width, height } = profile
  const base = Math.floor(Math.min(t, Math.max(0, duration - 0.5)) / 2) * 2
  const convert =
    audio && audio.param !== aac
      ? await aacStream(audio.track, origin, base).catch(() => {
          throw new Error(audioError)
        })
      : undefined
  const sink = new VideoSampleSink(track)
  const rotation = await track.getRotation(),
    flip = await track.getFlip()
  let tone: { renderer: ToneMapper; canvas: OffscreenCanvas } | undefined
  if (profile.mapped) {
    try {
      const canvas = new OffscreenCanvas(width, height)
      tone = { renderer: new ToneMapper(canvas, profile.mapped, rotation, flip), canvas }
    } catch {
      // A color-managed sRGB canvas lets the browser do the conversion when
      // offscreen WebGL is unavailable. Never feed untouched HDR to AVC.
    }
  }
  const context =
    !tone && (rotation || flip || profile.mapped)
      ? new OffscreenCanvas(width, height).getContext('2d', { alpha: false, colorSpace: 'srgb' })
      : null
  if (profile.mapped && !tone && !context)
    throw new Error('SDR conversion unavailable. Try Original.')
  function* timestamps() {
    for (let i = 0; base + i / fps < duration - 1e-6; i++) {
      // A small offset accommodates millisecond rounding in Matroska.
      yield origin + Math.min(duration - 1e-6, base + i / fps + 0.0006)
    }
  }
  const samples = sink.samplesAtTimestamps(timestamps())
  let sound =
    audio && !convert
      ? ((await audio.sink.getPacket(base + origin)) ?? (await audio.sink.getFirstPacket()))
      : null
  let videoConfig: VideoDecoderConfig | undefined
  let failed: Error | undefined
  const encoded: EncodedPacket[] = []
  let outputSize = 0
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig) videoConfig = meta.decoderConfig
      outputSize += chunk.byteLength
      if (outputSize > MAX_FRAGMENT) {
        failed = new Error('The encoded group is too large. Choose a lower bitrate.')
        return
      }
      encoded.push(EncodedPacket.fromEncodedChunk(chunk))
    },
    error: (err) => {
      failed = new Error(err.message)
    },
  })
  encoder.configure(config)
  let frameIndex = 0,
    n = 0,
    changed = false
  // One request produces one random-access fragment. The host stops issuing
  // requests at its moving window boundary and terminates this worker on seek.
  return async (mbps: number) => {
    const start = base + frameIndex / fps
    // Avoid requesting an audio-less sliver beyond the last full group.
    const end = duration - start < 2.5 ? duration : start + 2
    if (start >= duration - 1e-6) throw new Error('End of video.')
    if (config.bitrate !== Math.round(mbps * 1e6)) {
      config.bitrate = Math.round(mbps * 1e6)
      encoder.configure(config)
      changed = true
    }
    let keyFrame = true
    encoded.length = 0
    outputSize = 0
    while (base + frameIndex / fps < end - 1e-6) {
      if (failed) throw failed
      const { value: sample } = await samples.next()
      const index = frameIndex++
      if (!sample) continue
      try {
        const timestamp = Math.round((base + index / fps) * 1e6)
        const until = Math.round(Math.min(end, base + (index + 1) / fps) * 1e6)
        const frame = frameFor(sample, context, tone, timestamp, until - timestamp)
        try {
          encoder.encode(frame, { keyFrame })
          keyFrame = false
        } finally {
          frame.close()
        }
      } finally {
        sample.close()
      }
      // Bound queued decoded surfaces even when software encoding falls behind.
      while (encoder.encodeQueueSize >= 5 && !failed)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, 75)
          function done() {
            clearTimeout(timer)
            encoder.removeEventListener('dequeue', done)
            resolve()
          }
          encoder.addEventListener('dequeue', done, { once: true })
        })
    }
    await encoder.flush()
    if (failed) throw failed
    if (!videoConfig || !encoded.length || encoded[0].type !== 'key')
      throw new Error('Could not encode the selected frames. Try Original.')
    const headers: Uint8Array[] = [],
      fragments: Uint8Array[] = []
    const output = new Output({
      target: new NullTarget(),
      format: new Mp4OutputFormat({
        fastStart: 'fragmented',
        minimumFragmentDuration: 3,
        onFtyp: (b) => headers.push(b),
        onMoov: (b) => headers.push(b),
        onMoof: (b) => fragments.push(b),
        onMdat: (b) => fragments.push(b),
      }),
    })
    const vs = new EncodedVideoPacketSource('avc')
    output.addVideoTrack(vs, { frameRate: fps })
    const as = audio ? new EncodedAudioPacketSource(convert ? 'aac' : audio.codec) : undefined
    if (as) output.addAudioTrack(as)
    await output.start()
    for (const [i, p] of encoded.entries()) {
      await vs.add(p, i ? undefined : { decoderConfig: videoConfig })
    }
    if (as && convert) {
      const group = await convert.read(end, end >= duration - 1e-6).catch(() => {
        throw new Error(audioError)
      })
      if (!group) throw new Error(audioError)
      for (const [i, packet] of group.packets.entries()) {
        outputSize += packet.byteLength
        if (outputSize > MAX_FRAGMENT)
          throw new Error('The encoded group is too large. Choose a lower bitrate.')
        await as.add(packet, i ? undefined : { decoderConfig: group.config })
      }
    } else if (as && audio) {
      let count = 0
      while (sound && sound.timestamp - origin < end - 1e-6) {
        if (sound.timestamp + sound.duration > origin + start + 1e-6) {
          outputSize += sound.byteLength
          if (outputSize > MAX_FRAGMENT || count > 4096)
            throw new Error('Unsupported audio layout.')
          await as.add(
            sound.clone({ timestamp: Math.max(0, sound.timestamp - origin) }),
            count++ ? undefined : { decoderConfig: audio.config },
          )
        }
        sound = await audio.sink.getNextPacket(sound)
      }
      if (!count) throw new Error('The audio track ends early. Try Original.')
    }
    await output.finalize()
    // If a reconfiguration changed the AVC parameters, a late joiner may
    // begin on any subsequent fragment. Supply its matching init inline.
    const init = n === 0 ? await piece(0, 0, 0, join(headers, 1024 * 1024)) : undefined
    const p = await piece(
      ++n,
      start,
      end,
      join(changed ? [...headers, ...fragments] : fragments, MAX_FRAGMENT),
    )
    if (end >= duration - 1e-6) {
      await samples.return()
      tone?.renderer.close()
      encoder.close()
      input.dispose()
    }
    return {
      p,
      init,
      mbps,
      codec: init ? avcCodec(videoConfig.description) : undefined,
      acceleration: config.hardwareAcceleration,
    }
  }
}

let read: Awaited<ReturnType<typeof open>> | undefined
export async function handle({ data }: MessageEvent) {
  try {
    if (data.file) read = await open(data)
    if (!read) throw new Error(unsupported)
    const started = performance.now()
    const result = await read(data.mbps)
    const transfer = [result.p.bytes.buffer]
    if (result.init) transfer.push(result.init.bytes.buffer)
    self.postMessage({ ...result, elapsed: performance.now() - started }, { transfer })
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error && (error.message.includes('Original') || error.cause === 'remote')
          ? error.message
          : unsupported,
    })
  }
}
