import { MAX_FRAGMENT } from './protocol'

// Only the host page owns the URL. Both media workers read through this
// bounded cache, so the encoder and original-quality preview can reuse bytes.
const BLOCK = 1024 * 1024
const CACHE_BLOCKS = 16
const SMALL_FILE = 32 * BLOCK
const rangeError =
  'This server must support byte ranges and report the file size. Try downloading the file and choosing it locally.'
const directError = 'Use a direct MP4 or MKV file link. A webpage or playlist won’t work.'
const networkError =
  'Could not read the video. Check the link and make sure the server allows cross-origin access (CORS).'

export function videoUrl(value: string) {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('Enter a complete HTTPS video URL.')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw new Error('Use an HTTPS video URL.')
  if (url.username || url.password)
    throw new Error('Remove the username and password from the URL.')
  url.hash = ''
  return url.href
}

async function request(url: string, signal: AbortSignal, options: RequestInit) {
  const response = await fetch(url, {
    ...options,
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal,
  })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      throw new Error('Access denied. Use a fresh direct link that works without signing in.')
    if (response.status === 404) throw new Error('Video not found. Check the file link.')
    throw new Error(
      'The video server returned HTTP ' + response.status + '. Check the link or try again.',
    )
  }
  if (
    /^(text\/(html|xml)|application\/(json|.*mpegurl|dash\+xml|xml))/i.test(
      response.headers.get('Content-Type') ?? '',
    )
  )
    throw new Error(directError)
  return response
}

async function fileSize(url: string, signal: AbortSignal) {
  const head = await request(url, signal, { method: 'HEAD' }).catch(() => undefined)
  const length = Number(head?.headers.get('Content-Length'))
  if (length > 0) return length
  // Some signed links only authorize GET. Read its headers and immediately
  // cancel the full response without consuming the movie.
  signal.throwIfAborted()
  const response = await request(url, signal, {})
  void response.body?.cancel().catch(() => {})
  return response.status === 200 ? Number(response.headers.get('Content-Length')) : 0
}

async function bytes(response: Response, limit: number) {
  const tooLarge =
    'This server does not support byte ranges for large videos. Choose a local file or a different link.'
  const length = Number(response.headers.get('Content-Length'))
  if (length > limit) throw new Error(tooLarge)
  const reader = response.body?.getReader()
  if (!reader) throw new Error('The video file is empty.')
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) throw new Error(tooLarge)
    parts.push(value)
  }
  if (!size || (length && length !== size))
    throw new Error('The server sent incomplete video data. Try the link again.')
  const data = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    data.set(part, offset)
    offset += part.length
  }
  return data
}

type Version = { size: number; tag: string | null }

async function fetchBlock(url: string, start: number, signal: AbortSignal, version?: Version) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  let timer = setTimeout(cancel, 15000)
  try {
    const end = Math.min(start + BLOCK, version?.size ?? Infinity)
    const response = await request(url, controller.signal, {
      headers: { Range: 'bytes=' + start + '-' + (end - 1) },
    })
    if (response.status === 200 && !version) {
      // A small static download can still work when a server ignores Range.
      clearTimeout(timer)
      timer = setTimeout(cancel, 90000)
      const data = await bytes(response, SMALL_FILE)
      return { data, size: data.length, tag: null }
    }
    if (response.status !== 206) throw new Error(rangeError)
    const header = response.headers.get('Content-Range')
    const range = header?.match(/^bytes (\d+)-(\d+)\/(\d+)$/i)
    if (header && !range) throw new Error(rangeError)
    // Many CORS servers hide Content-Range. A HEAD response can still
    // expose the whole length, unlike Content-Length on the partial GET.
    const size = range
      ? Number(range[3])
      : (version?.size ?? (await fileSize(url, controller.signal)))
    if (!Number.isSafeInteger(size) || size <= start) throw new Error(rangeError)
    const tag = response.headers.get('ETag') ?? response.headers.get('Last-Modified')
    if (version && (version.size !== size || version.tag !== tag))
      throw new Error('The remote file changed. Open its link again.')
    const stop = Math.min(end, size)
    if (range && (Number(range[1]) !== start || Number(range[2]) !== stop - 1))
      throw new Error(rangeError)
    const data = await bytes(response, stop - start)
    if (data.length !== stop - start) throw new Error(rangeError)
    return { data, size, tag }
  } catch (error) {
    if (controller.signal.aborted)
      throw new Error('The video server took too long to respond. Try again.', { cause: error })
    if (error instanceof TypeError) throw new Error(networkError, { cause: error })
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    controller.abort()
  }
}

export class RemoteVideo {
  private cache = new Map<number, Promise<Uint8Array>>()
  private abort = new AbortController()
  private complete?: Uint8Array
  private constructor(
    private url: string,
    private version: Version,
    first: Uint8Array,
  ) {
    if (first.length === version.size) this.complete = first
    else this.cache.set(0, Promise.resolve(first))
  }
  static async open(value: string, signal: AbortSignal) {
    const url = videoUrl(value)
    const { size, tag, data } = await fetchBlock(url, 0, signal)
    const mkv = size >= 4 && new DataView(data.buffer).getUint32(0) === 0x1a45dfa3
    const box = new TextDecoder().decode(data.subarray(4, 8))
    if (!mkv && !['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'uuid'].includes(box))
      throw new Error(directError)
    return new RemoteVideo(url, { size, tag }, data)
  }
  get size() {
    return this.version.size
  }
  private block(start: number) {
    const cached = this.cache.get(start)
    if (cached) this.cache.delete(start)
    const pending =
      cached ??
      fetchBlock(this.url, start, this.abort.signal, this.version)
        .then(({ data }) => data)
        .catch((e) => {
          this.cache.delete(start)
          throw e
        })
    this.cache.set(start, pending)
    if (this.cache.size > CACHE_BLOCKS) this.cache.delete(this.cache.keys().next().value!)
    return pending
  }
  async read(start: number, end: number) {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= end ||
      end > this.size ||
      end - start > MAX_FRAGMENT
    )
      throw new Error('Invalid video byte range.')
    if (this.complete) return this.complete.slice(start, end)
    const result = new Uint8Array(end - start)
    for (let pos = start; pos < end;) {
      this.abort.signal.throwIfAborted()
      const offset = Math.floor(pos / BLOCK) * BLOCK
      const block = await this.block(offset)
      const part = block.subarray(pos - offset, end - offset)
      result.set(part, pos - start)
      pos += part.length
    }
    return result
  }
  close() {
    this.abort.abort()
    this.complete = undefined
    this.cache.clear()
  }
}
