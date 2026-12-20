import {
  AdtsOutputFormat,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  canEncodeAudio,
  NullTarget,
  Output,
  Quality,
  type EncodedPacket,
  type InputAudioTrack,
} from 'mediabunny'

export const audioError =
  'Could not convert the sound to AAC. Try a file with AAC audio or choose Original if every viewer supports the source.'

export function dolbyCodec(codec: string) {
  return codec === 'ac3' || codec === 'eac3'
}

// Probe the selected track, not the file extension or other audio tracks.
// Each media worker has its own codec registry and lives for one file.
async function ensureDecoder(track: InputAudioTrack) {
  if (await track.canDecode()) return
  const codec = await track.getCodec()
  if (!codec || !dolbyCodec(codec)) throw new Error(audioError)
  const { registerAc3Decoder } = await import('@mediabunny/ac3')
  registerAc3Decoder()
}

// Mix each sample as it arrives. A long resampling buffer would hold back
// the first fragment. Keep dialogue from the center channel on both sides.
function stereo(sample: AudioSample) {
  const { numberOfChannels: channels, numberOfFrames: frames, timestamp, sampleRate } = sample
  if (channels === 2) return sample
  const input = new Float32Array(frames * channels)
  sample.copyTo(input, { format: 'f32', planeIndex: 0 })
  const data = new Float32Array(frames * 2)
  for (let i = 0; i < frames; i++) {
    const j = i * channels
    const center = channels >= 3 && channels !== 4 ? input[j + 2] * Math.SQRT1_2 : 0
    for (let side = 0; side < 2; side++) {
      const front = input[j + (channels === 1 ? 0 : side)]
      const rear = channels >= 4 ? input[j + channels - 2 + side] : 0
      const surround = channels === 8 ? input[j + 4 + side] : 0
      const mixed = front + center + (rear + surround) * Math.SQRT1_2
      data[2 * i + side] = Math.max(-1, Math.min(1, mixed))
    }
  }
  return new AudioSample({ data, format: 'f32', sampleRate, numberOfChannels: 2, timestamp })
}

// Keep a single decoder and AAC encoder across fragments. Starting
// a new audio encoder every two seconds would introduce gaps from priming.
// The ADTS sink discards its output. We mux the raw packets into MP4 below.
export async function aacStream(track: InputAudioTrack, origin: number, base: number) {
  await ensureDecoder(track)
  const sampleRate = await track.getSampleRate()
  const quality = new Quality({ bitrate: 160000 })
  if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate, quality }))) {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder')
    registerAacEncoder()
  }
  const output = new Output({ format: new AdtsOutputFormat(), target: new NullTarget() })
  const pending: EncodedPacket[] = []
  let config: AudioDecoderConfig | undefined
  const encoder = new AudioSampleSource({
    codec: 'aac',
    quality,
    onEncodedPacket(packet, metadata) {
      if (metadata?.decoderConfig) config = metadata.decoderConfig
      if (packet.timestamp + packet.duration <= base + 1e-6) return
      // Original video can have keyframe groups up to 30 seconds long.
      if (pending.length >= 4096) throw new Error(audioError)
      pending.push(packet.timestamp < 0 ? packet.clone({ timestamp: 0 }) : packet)
    },
  })
  output.addAudioTrack(encoder)
  await output.start()
  // Decode a little before a seek for codecs such as Opus.
  const samples = new AudioSampleSink(track).samples(Math.max(0, base + origin - 0.12))
  let done = false
  const read = async (end: number, last: boolean, current?: () => boolean) => {
    // Read just past the boundary to account for encoder lookahead. AAC
    // packets straddling a cut belong to the fragment in which they start.
    while (!done && (pending.at(-1)?.timestamp ?? -Infinity) < end - 1e-6) {
      if (current && !current()) return
      const { value: sample } = await samples.next()
      if (!sample) {
        done = true
        await output.finalize()
        break
      }
      try {
        const at = sample.timestamp - origin
        if (at > end + 2) throw new Error(audioError)
        sample.setTimestamp(at)
        const pcm = stereo(sample)
        try {
          await encoder.add(pcm)
        } finally {
          if (pcm !== sample) pcm.close()
        }
      } finally {
        sample.close()
      }
    }
    if (last && !done) {
      done = true
      await samples.return()
      await output.finalize()
    }
    const next = pending.findIndex((p) => p.timestamp >= end - 1e-6)
    const packets = pending.splice(0, next === -1 ? pending.length : next)
    if (!config || !packets.length) throw new Error(audioError)
    return { config, packets }
  }
  // The preview/packaging worker survives seeks. Release the old decoder
  // and its read-ahead queue before starting at the new keyframe.
  const close = async () => {
    if (done) return
    done = true
    await Promise.all([samples.return(), output.cancel()])
  }
  return { read, close }
}
