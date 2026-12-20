import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const libraries = [
  '@fontsource-variable/manrope',
  'lucide',
  'mp4box',
  'mediabunny',
  '@mediabunny/aac-encoder',
  '@mediabunny/ac3',
  'trystero',
  '@trystero-p2p/core',
  '@trystero-p2p/nostr',
  '@noble/secp256k1',
]
const notices =
  'Mediabunny source (MPL-2.0)\nhttps://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz\n\n' +
  'AAC encoder source and rebuild instructions (MPL-2.0)\nhttps://registry.npmjs.org/@mediabunny/aac-encoder/-/aac-encoder-1.66.8.tgz\n' +
  'AC-3 decoder source, FFmpeg patch and rebuild instructions (MPL-2.0)\nhttps://registry.npmjs.org/@mediabunny/ac3/-/ac3-1.66.8.tgz\n' +
  'FFmpeg source (LGPL-2.1 or later)\nhttps://github.com/FFmpeg/FFmpeg/archive/60a2818f76dcd1fee3155b1791304af104a0fc1b.tar.gz\n\n' +
  ['COPYING.LGPLv2.1', 'LICENSE.md']
    .map((name) =>
      readFileSync('node_modules/@mediabunny/aac-encoder/licenses/ffmpeg/' + name, 'utf8'),
    )
    .join('\n\n') +
  '\n\n' +
  libraries
    .map((name) => name + '\n\n' + readFileSync('node_modules/' + name + '/LICENSE', 'utf8'))
    .join('\n\n')
writeFileSync('dist/third-party.txt', notices)
const html = readFileSync('dist/index.html', 'utf8')
for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
  if (!url.startsWith('/watch-party/assets/')) throw new Error('Asset outside project base')
}
const assets = readdirSync('dist/assets')
for (const ext of ['.js', '.css', '.svg', '.woff2', '.webp']) {
  if (!assets.some((name) => name.endsWith(ext))) throw new Error('Missing ' + ext)
}
if (!assets.some((name) => name.startsWith('media.worker-')))
  throw new Error('Missing media worker')
if (!assets.some((name) => name.startsWith('pack.worker-'))) throw new Error('Missing packager')
if (assets.filter((name) => name.startsWith('mediabunny-ac3-')).length !== 1)
  throw new Error('Expected a single on-demand Dolby decoder')
if (!assets.some((name) => name.startsWith('encode.worker-'))) throw new Error('Missing encoder')
if (!assets.some((name) => name.startsWith('matroska-'))) throw new Error('Missing Matroska module')
for (const file of readdirSync('dist', { recursive: true })) {
  const name = file.replaceAll('\\', '/')
  if (
    !['index.html', 'third-party.txt', 'assets'].includes(name) &&
    !/^assets\/[\w.-]+\.(js|css|svg|woff2|webp)$/.test(name)
  )
    throw new Error('Unexpected output file')
  if (
    /\.(js|html|css)$/.test(name) &&
    /WATCH_PARTY_SYNC_TEST|routeWebSocket|tests\/probe|localhost:5173|#v=1&room=[0-9a-f]{32}|#[A-Za-z0-9]{22}[A-Za-z0-9_-]{22}/.test(
      readFileSync('dist/' + file, 'utf8'),
    )
  )
    throw new Error('Test or private data in build')
}
console.log('Verified static project assets and third-party notices.')
