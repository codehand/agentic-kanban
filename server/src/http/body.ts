import type { IncomingMessage } from 'node:http'

/** The largest request body the JSON API and /mcp accept. */
export const MAX_BODY_BYTES = 5 * 1024 * 1024

/**
 * Read a request body. Resolves null as soon as it is longer than
 * MAX_BODY_BYTES; what is still to come is then read and dropped.
 */
export function readLimitedBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= MAX_BODY_BYTES) {
        chunks.push(chunk)
        return
      }
      chunks = []
      resolve(null)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}
