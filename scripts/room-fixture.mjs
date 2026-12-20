import { mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

mkdirSync('.tmp', { recursive: true })
writeFileSync(
  '.tmp/room.srt',
  [
    '1\n00:00:00,100 --> 00:00:04,000\nOpening scene',
    '2\n00:00:06,000 --> 00:00:09,000\nSecond caption',
    '3\n00:00:14,000 --> 00:00:18,000\nAfter the seek',
    '4\n00:00:20,000 --> 00:00:23,000\nFinal scene',
  ].join('\n\n') + '\n',
)
for (const ext of ['mkv', 'mp4']) {
  const args = [
    '-loglevel',
    'error',
    '-y',
    '-i',
    '.tmp/sync.mp4',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=270:sample_rate=48000',
    '-i',
    '.tmp/room.srt',
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
    '-map',
    '1:a:0',
    '-t',
    '24',
    '-c:v',
    'copy',
    '-c:a:0',
    'copy',
    '-c:a:1',
    'aac',
    '-metadata:s:a:0',
    'language=eng',
    '-metadata:s:a:1',
    'language=spa',
    '-metadata:s:a:1',
    'title=Spanish',
  ]
  if (ext === 'mkv')
    args.push(
      '-map',
      '2:s:0',
      '-c:s',
      'srt',
      '-metadata:s:s:0',
      'language=eng',
      '-metadata:s:s:0',
      'title=English',
    )
  const result = spawnSync('ffmpeg', [...args, '.tmp/tracks.' + ext], { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status) process.exit(result.status)
}
