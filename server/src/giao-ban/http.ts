/**
 * http.ts — the Giao ban board over HTTP: one page, its two assets, one JSON read.
 *
 *   GET /            the page (giao-ban/index.html)
 *   GET /board.css   GET /board.js
 *   GET /api/board   the board's data (BoardSnapshot)
 *   GET /healthz     {"status":"ok"}
 *
 * Read only: every method but GET and HEAD is refused.
 *
 * The board has no login, so it must only ever answer the Mac it runs on:
 *   - the server binds 127.0.0.1 only;
 *   - a request whose Host header is not this address is refused. A web page
 *     that points its own domain name at 127.0.0.1 (DNS rebinding) sends its
 *     own name as Host and gets nothing;
 *   - no Access-Control-Allow-Origin header is ever sent, and the answers may
 *     not be embedded by another site.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { guardRequests, type RequestHandler } from '../http/guard.js'
import type { BoardSnapshot } from './board.js'

/** The only files served, by URL path. */
const FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/board.css', { file: 'board.css', type: 'text/css; charset=utf-8' }],
  ['/board.js', { file: 'board.js', type: 'application/javascript; charset=utf-8' }],
])

/** The page may load and call its own origin, and nothing else. */
const CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra = {}): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  })
  res.end(body)
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra = {}): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body), extra)
}

export interface BoardServerOptions {
  /** Port on 127.0.0.1; the Host header of a request must name it. */
  port: number
  /** Directory of the page (giao-ban/). */
  webDir: string
  snapshot: () => BoardSnapshot
}

export function createBoardHandler(opts: BoardServerOptions): RequestHandler {
  const hosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`])

  return (req: IncomingMessage, res: ServerResponse) => {
    if (!hosts.has((req.headers.host ?? '').toLowerCase())) {
      return sendJson(res, 403, { error: 'Forbidden host' })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' })
    }
    const path = (req.url ?? '/').split('?')[0]!
    if (path === '/api/board') return sendJson(res, 200, opts.snapshot())
    if (path === '/healthz') return sendJson(res, 200, { status: 'ok' })
    const asset = FILES.get(path)
    if (asset) return send(res, 200, asset.type, readFileSync(join(opts.webDir, asset.file)))
    return sendJson(res, 404, { error: 'not found' })
  }
}

/**
 * Listen on 127.0.0.1 — never on another address: the board has no login and
 * must not be reachable from the network. Port 0 takes any free port.
 */
export function startBoardServer(opts: BoardServerOptions): Promise<Server> {
  return new Promise((resolve, reject) => {
    let handler: RequestHandler | undefined
    // Same safety net as the hub: a malformed URL is a 400, a failing handler a logged 500.
    const server = createServer(guardRequests((req, res) => handler!(req, res)))
    server.once('error', reject)
    server.listen(opts.port, '127.0.0.1', () => {
      handler = createBoardHandler({ ...opts, port: (server.address() as AddressInfo).port })
      resolve(server)
    })
  })
}
