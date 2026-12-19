import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

mkdirSync('.tmp', { recursive: true })
const mode = process.argv[2] ?? 'sync'
const presets = {
  sync: ['1280x720', 120, '1500k'],
  long: ['1920x1080', 200, '8000k'],
  uhd: ['3840x2160', 24, '18000k'],
  silent: ['1280x720', 12, '1200k'],
}
if (!Object.hasOwn(presets, mode)) throw new Error('Choose sync, long, uhd or silent.')
const [size, seconds, rate] = presets[mode]
const input = 'testsrc2=size=' + size + ':rate=30'
const overlay =
  "drawtext=font=monospace:text='FRAME %{n}':x=(w-tw)/2:y=(h-th)/2:fontsize=h/9:fontcolor=white:box=1:boxcolor=black:boxborderw=22"
const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', input]
if (mode !== 'silent')
  args.push('-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*880*t)*lt(mod(t\\,1)\\,0.12):s=48000')
args.push(
  '-vf',
  overlay,
  '-t',
  String(seconds),
  '-c:v',
  'libx264',
  '-threads',
  '8',
  '-preset',
  'veryfast',
  '-pix_fmt',
  'yuv420p',
  '-b:v',
  rate,
  '-g',
  '60',
  '-keyint_min',
  '60',
  '-sc_threshold',
  '0',
  '-bf',
  '3',
  '-c:a',
  'aac',
  '-ac',
  '2',
  '-b:a',
  '128k',
)
if (mode !== 'long') args.push('-movflags', '+faststart')
const path = '.tmp/' + mode + '.mp4'
const result = spawnSync('ffmpeg', [...args, path], { stdio: 'inherit' })
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
console.log('Created', path, size, seconds + 's', rate)
function makeMkv(name, options) {
  const target = '.tmp/' + name + '.mkv'
  const remux = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', '-i', path, ...options, target],
    { stdio: 'inherit' },
  )
  if (remux.error) throw remux.error
  if (remux.status !== 0) process.exit(remux.status ?? 1)
  console.log('Created', target)
}
if (mode === 'sync' || mode === 'silent') makeMkv(mode, ['-c', 'copy'])
if (mode === 'sync')
  makeMkv('alternate', [
    '-t',
    '12',
    '-map',
    '0:v',
    '-map',
    '0:a',
    '-map',
    '0:a',
    '-c:v',
    'copy',
    '-c:a:0',
    'ac3',
    '-c:a:1',
    'copy',
    '-disposition:a:0',
    'default',
    '-disposition:a:1',
    '0',
  ])
