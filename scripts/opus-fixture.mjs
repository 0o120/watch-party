import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

mkdirSync('.tmp', { recursive: true })
// The test tone is present only in the center (dialogue) channel.
// The macOS VM is the viewer test. Its virtual Chrome host lacks reliable
// AV1 HDR encoding inputs, so give it SDR AVC and the identical Opus track.
const sdr = process.argv.includes('--sdr')
const size = sdr ? '1920x1080' : '3840x2160'
const video = sdr
  ? ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p']
  : [
      '-c:v',
      'libsvtav1',
      '-preset',
      '10',
      '-pix_fmt',
      'yuv420p10le',
      '-color_range',
      'tv',
      '-colorspace',
      'bt2020nc',
      '-color_primaries',
      'bt2020',
      '-color_trc',
      'smpte2084',
    ]
const result = spawnSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'smptebars=size=' + size + ':rate=24',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0|0|0.28*sin(2*PI*440*t)*lt(mod(t\\,1)\\,0.3)|0|0|0:s=48000:c=5.1',
    '-t',
    '20',
    ...video,
    '-g',
    '48',
    '-c:a',
    'libopus',
    '-b:a',
    '192k',
    sdr ? '.tmp/opus-sdr.mkv' : '.tmp/opus-hdr.mkv',
  ],
  { stdio: 'inherit' },
)
if (result.error) throw result.error
if (result.status) process.exit(result.status)
