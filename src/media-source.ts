import type { RemoteVideo } from './remote'

export type VideoSource = File | RemoteVideo
export type WorkerSource = File | { size: number; port: MessagePort }

// The workers never see a remote address. Each gets its own read-only port
// that is closed on stop, replacement or an encoder restart.
export function startWorker(worker: Worker, source: VideoSource, options: object) {
  if (source instanceof File) {
    worker.postMessage({ ...options, file: source })
    return
  }
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = async ({ data: { start, end }, ports: [reply] }) => {
    try {
      const bytes = await source.read(start, end)
      reply.postMessage(bytes, [bytes.buffer])
    } catch (error) {
      reply.postMessage(error instanceof Error ? error.message : 'Could not read the remote file.')
    } finally {
      reply.close()
    }
  }
  worker.postMessage({ ...options, file: { size: source.size, port: port2 } }, [port2])
  return () => port1.close()
}

export async function readBytes(file: WorkerSource, start: number, end: number) {
  if (file instanceof File) return new Uint8Array(await file.slice(start, end).arrayBuffer())
  const { port1, port2 } = new MessageChannel()
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    port1.onmessage = ({ data }) => {
      port1.close()
      if (typeof data === 'string') reject(new Error(data, { cause: 'remote' }))
      else resolve(data)
    }
    file.port.postMessage({ start, end: Math.min(end, file.size) }, [port2])
  })
}
