import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { RemoteVideo, videoUrl } from '../src/remote'

const block = 1024 * 1024
const signal = () => new AbortController().signal
const server = async (serve: RequestListener, task: (url: string) => Promise<void>) => {
  const http = createServer(serve).listen(0, '127.0.0.1')
  await once(http, 'listening')
  try {
    const address = http.address()
    assert.ok(address && typeof address !== 'string')
    await task('http://127.0.0.1:' + address.port + '/media?sig=sample')
  } finally {
    http.close()
    http.closeAllConnections()
  }
}

test('remote links preserve query parameters and reject unsafe or incomplete addresses', () => {
  const url = 'https://cdn.example.test/path?sig=a%2Bbc&expiry=3'
  assert.equal(videoUrl('  ' + url + '#chapter 2 '), url)
  for (const bad of [
    '',
    'x.mp4',
    '//example.org/a',
    'javascript:alert(1)',
    'file:///a',
    'data:video/mp4,AAAA',
    'http://example.org/a',
    'https://user:pass@example.org/a',
  ]) {
    assert.throws(() => videoUrl(bad))
  }
})

test('random reads deduplicate in-flight requests, skip intervening data and reject a changed file', async () => {
  const offsets: number[] = []
  const total = 42 * block
  await server(
    (req, res) => {
      const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
      assert.ok(match)
      assert.equal(req.url, '/media?sig=sample')
      const pos = Number(match[1])
      assert.equal(Number(match[2]), pos + block - 1)
      offsets.push(pos)
      const bytes = Buffer.alloc(block, pos / block)
      if (!pos) bytes.write('ftyp', 4)
      res.writeHead(206, {
        'content-range': `bytes ${pos}-${pos + block - 1}/${total}`,
        ETag: pos === 41 * block ? '"changed"' : '"original"',
      })
      res.end(bytes)
    },
    async (url) => {
      const file = await RemoteVideo.open(url, signal())
      assert.equal(file.size, total)
      const [a, b] = await Promise.all([
        file.read(block - 2, block + 3),
        file.read(block, block + 4),
      ])
      assert.deepEqual([...a], [0, 0, 1, 1, 1])
      assert.deepEqual([...b], [1, 1, 1, 1])
      assert.deepEqual([...(await file.read(block * 40, block * 40 + 1))], [40])
      assert.deepEqual(offsets, [0, block, block * 40])
      await assert.rejects(file.read(block * 41, block * 41 + 1), /changed/)
      await assert.rejects(file.read(-1, 4), /Invalid/)
      await assert.rejects(file.read(0, total), /Invalid/)
      file.close()
      await assert.rejects(file.read(0, 8), { name: 'AbortError' })
    },
  )
})

test('a GET-only link with hidden range headers uses the file length without consuming its full body', async () => {
  const methods: string[] = []
  await server(
    (req, res) => {
      methods.push(req.headers.range ? 'range' : req.method!)
      if (req.method === 'HEAD') {
        res.writeHead(403).end()
      } else if (!req.headers.range) {
        res.writeHead(200, { 'Content-Length': block * 100 })
        res.flushHeaders()
      } else {
        const bytes = Buffer.alloc(block)
        bytes.write('ftyp', 4)
        res.writeHead(206).end(bytes)
      }
    },
    async (url) => {
      const file = await RemoteVideo.open(url, signal())
      assert.equal(file.size, 100 * block)
      assert.deepEqual(methods, ['range', 'HEAD', 'GET'])
      file.close()
    },
  )
})

test('remote file failures are bounded and do not echo private links', async () => {
  let i = 0
  await server(
    (_req, res) => {
      switch (i++) {
        case 0:
          res.writeHead(200, { 'Content-Length': block * 40 })
          res.flushHeaders()
          break
        case 1:
          res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>sign in</html>')
          break
        case 2:
          res.writeHead(206, { 'Content-Range': 'bytes 8-15/16' }).end('badbytes')
          break
        case 3:
          res.writeHead(403).end()
          break
        case 4:
          res.writeHead(404).end()
          break
        case 5:
          res.end('#EXTM3U\n')
          break
        default:
          res.writeHead(206, { 'Content-Range': 'bytes 0-9/10' }).end('tiny')
      }
    },
    async (url) => {
      for (const pattern of [
        /byte ranges/,
        /direct MP4/,
        /byte ranges/,
        /denied/,
        /not found/,
        /direct MP4/,
        /byte ranges/,
      ]) {
        await assert.rejects(RemoteVideo.open(url, signal()), (error: Error) => {
          assert.match(error.message, pattern)
          assert.doesNotMatch(error.message, /sig=|127\.0\.0\.1/)
          return true
        })
      }
    },
  )
})
