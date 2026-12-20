import { writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
mkdirSync('.tmp', { recursive: true })
writeFileSync(
  '.tmp/chapters.txt',
  ';FFMETADATA1\n' +
    [
      [0, 6, 'Opening'],
      [6, 14, 'Middle'],
      [14, 24, 'Finale'],
    ]
      .map(([t, end, title]) =>
        [
          '[CHAPTER]',
          'TIMEBASE=1/1000',
          'START=' + t * 1000,
          'END=' + end * 1000,
          'title=' + title,
          '',
        ].join('\n'),
      )
      .join(''),
)
for (const ext of ['mp4', 'mkv']) {
  const result = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-i',
      '.tmp/sync.mp4',
      '-f',
      'ffmetadata',
      '-i',
      '.tmp/chapters.txt',
      '-map',
      '0',
      '-map_chapters',
      '1',
      '-c',
      'copy',
      '-t',
      '24',
      '.tmp/chapters.' + ext,
    ],
    { stdio: 'inherit' },
  )
  if (result.error) throw result.error
  if (result.status) process.exit(result.status)
}
