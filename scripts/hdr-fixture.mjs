import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

mkdirSync('.tmp', { recursive: true })
const width = 640,
  height = 360
// Neutral luminance patches in cd/m² followed by a row of colored patches.
const levels = [0, 0.3, 1, 5, 18, 50, 100, 203, 400, 1000]
function signal(nits, hlg) {
  if (hlg) {
    const scene = (nits / 1000) ** (1 / 1.2)
    return scene <= 1 / 12
      ? Math.sqrt(3 * scene)
      : 0.17883277 * Math.log(12 * scene - 0.28466892) + 0.55991073
  }
  const y = (nits / 10000) ** (2610 / 16384)
  return ((3424 / 4096 + (2413 / 128) * y) / (1 + (2392 / 128) * y)) ** (2523 / 32)
}
for (const hlg of [false, true]) {
  const frame = new Uint16Array(width * height * 1.5)
  frame.fill(512)
  for (let x = 0; x < width; x++) {
    const band = Math.floor(x / 64)
    const level = levels[band]
    const rgb = [0, 1, 2].map((i) => signal(i === band % 3 ? 100 : 10, hlg))
    const y = 0.2627 * rgb[0] + 0.678 * rgb[1] + 0.0593 * rgb[2]
    for (let row = 0; row < height; row++) {
      const colored = row >= 240
      frame[row * width + x] = Math.round(64 + 876 * (colored ? y : signal(level, hlg)))
      if (colored && !(x % 2) && !(row % 2)) {
        const i = width * height + (row * width) / 4 + x / 2
        frame[i] = Math.round(512 + (896 * (rgb[2] - y)) / 1.8814)
        frame[i + (width * height) / 4] = Math.round(512 + (896 * (rgb[0] - y)) / 1.4746)
      }
    }
  }
  const file = hlg ? '.tmp/hlg.mkv' : '.tmp/pq.mp4'
  const codec = hlg
    ? [
        '-c:v',
        'libvpx-vp9',
        '-profile:v',
        '2',
        '-deadline',
        'realtime',
        '-cpu-used',
        '6',
        '-b:v',
        '1M',
      ]
    : [
        '-c:v',
        'libx265',
        '-preset',
        'ultrafast',
        '-x265-params',
        'pools=4:log-level=error:repeat-headers=1:max-cll=1000,400:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50)',
        '-tag:v',
        'hvc1',
      ]
  const r = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'yuv420p10le',
      '-s',
      '640x360',
      '-r',
      '24',
      '-i',
      'pipe:0',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-vf',
      'loop=loop=-1:size=1:start=0,setpts=N/24/TB',
      '-t',
      '14',
      '-threads',
      '4',
      '-pix_fmt',
      'yuv420p10le',
      '-color_range',
      'tv',
      '-colorspace',
      'bt2020nc',
      '-color_primaries',
      'bt2020',
      '-color_trc',
      hlg ? 'arib-std-b67' : 'smpte2084',
      '-g',
      '48',
      ...codec,
      '-c:a',
      'aac',
      file,
    ],
    { input: Buffer.from(frame.buffer), stdio: ['pipe', 'inherit', 'inherit'] },
  )
  if (r.error) throw r.error
  if (r.status !== 0) process.exit(1)
  console.log('Generated', file)
}
