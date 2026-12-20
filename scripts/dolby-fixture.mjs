import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

mkdirSync('.tmp', { recursive: true })
function generate(args) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status) process.exit(result.status)
}

// A timed tone in the center channel tests that dialogue survives the downmix.
generate([
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=1280x720:rate=24',
  '-f',
  'lavfi',
  '-i',
  'aevalsrc=0|0|0.28*sin(2*PI*440*t)*lt(mod(t\\,1)\\,0.3)|0|0|0:s=48000:c=5.1',
  '-t',
  '30',
  '-c:v',
  'libx264',
  '-threads',
  '6',
  '-preset',
  'veryfast',
  '-g',
  '48',
  '-keyint_min',
  '48',
  '-sc_threshold',
  '0',
  '-c:a',
  'ac3',
  '-b:a',
  '448k',
  '.tmp/ac3.mkv',
])
generate(['-i', '.tmp/ac3.mkv', '-c:v', 'copy', '-c:a', 'eac3', '-b:a', '448k', '.tmp/eac3.mkv'])
for (const codec of ['ac3', 'eac3']) {
  generate(['-i', '.tmp/' + codec + '.mkv', '-c', 'copy', '.tmp/' + codec + '.mp4'])
}
