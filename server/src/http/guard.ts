/**
 * guard.ts — request-level safety net wrapped around the whole router.
 *
 *   1. A request URL that is not well-formed (broken percent-escape, bytes that
 *      are not UTF-8) is answered 400 before any route sees it, so no route —
 *      JSON API, static files, share links, /mcp — ever decodes one.
 *   2. Anything a route handler throws, synchronously or from an async
 *      function, ends as a logged 500 for that request only.
 *   3. Every response says that its type is not to be guessed and that it may
 *      not be shown inside a frame.
 *
 * Route mounts return their handler's result (`return handle(req, res)`) so a
 * rejection anywhere in the chain reaches this guard.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { logger } from '../logger.js'

export type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(data),
  })
  res.end(data)
}

/**
 * The request path as it may appear in logs: never the query string, and with
 * the share token masked (it is the only credential that travels in a path).
 */
export function loggablePath(url: string | undefined): string {
  const path = (url ?? '/').split('?')[0]!
  return path.replace(/^(\/api\/share|\/s)\/[^/]+/, '$1/[redacted]')
}

/**
 * Log a failed request (method, path, stack) and answer 500. When the response
 * has already started the connection is dropped instead — a second status line
 * cannot be sent. SECURITY: headers, query string and body are never logged.
 */
export function failRequest(req: IncomingMessage, res: ServerResponse, err: unknown): void {
  logger.error({ method: req.method, path: loggablePath(req.url), err }, 'request failed')
  if (res.headersSent) {
    res.destroy()
    return
  }
  sendJson(res, 500, { error: 'Internal server error' })
}

/** Wrap the composed router with the guarantees described above. */
export function guardRequests(handler: RequestHandler): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    try {
      decodeURIComponent(req.url ?? '/')
    } catch {
      sendJson(res, 400, { error: 'Malformed URL' })
      return
    }
    try {
      const pending = handler(req, res)
      if (pending) pending.catch((err: unknown) => failRequest(req, res, err))
    } catch (err) {
      failRequest(req, res, err)
    }
  }
}
