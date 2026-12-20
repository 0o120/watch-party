import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

mkdirSync('.tmp', { recursive: true })
// The test tone is present only in the center (dialogue) channel.
// Use the smaller AVC input for macOS VMs without AV1 hardware.
const av1 = !process.argv.includes('--avc')
const codec = av1
  ? ['-c:v', 'libsvtav1', '-preset', '12', '-svtav1-params', 'lp=4', '-pix_fmt', 'yuv420p10le']
  : ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p']
const size = av1 ? '3840x2160' : '1920x1080'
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
    ...codec,
    '-g',
    '48',
    '-color_range',
    'tv',
    '-colorspace',
    'bt2020nc',
    '-color_primaries',
    'bt2020',
    '-color_trc',
    'smpte2084',
    '-c:a',
    'libopus',
    '-b:a',
    '192k',
    '.tmp/opus-hdr.mkv',
  ],
  { stdio: 'inherit' },
)
if (result.error) throw result.error
if (result.status) process.exit(result.status)
