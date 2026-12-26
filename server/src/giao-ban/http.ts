/**
 * http.ts — the Giao ban board over HTTP: one page, its two assets, three JSON reads.
 *
 *   GET /            the page (giao-ban/index.html)
 *   GET /board.css   GET /board.js
 *   GET /api/board   the board's data (BoardSnapshot)
 *   GET /api/item?bot=<bot key>&id=<item id>
 *                    what is inside one item of the board (ItemAnswer)
 *   GET /api/worker?bot=<bot key>&id=<item id>&worker=<key>[&last=<step key>][&more=1]
 *                    the steps of one worker of that item (WorkerAnswer)
 *   GET /healthz     {"status":"ok"}
 *
 * Read only: every method but GET and HEAD is refused. The two reads of an
 * item answer 404 for anything that is not on the board now; what they are
 * given is only ever compared with what the board holds (detail.ts).
 *
 * The board has no login, so it must only ever answer the Mac it runs on:
 *   - the server binds 127.0.0.1 only;
 *   - a request whose Host header is not this address is refused. A web page
 *     that points its own domain name at 127.0.0.1 (DNS rebinding) sends its
 *     own name as Host and gets nothing;
 *   - no Access-Control-Allow-Origin header is ever sent, and the answers may
 *     not be embedded by another site.
 *
 * The owner may open it to the machines of their own tailnet: `tailscale
 * serve` hands such a request to 127.0.0.1 and keeps its Host header, so the
 * names of this Mac in the tailnet are then accepted as Host too
 * (`extraHosts`). A request that came in from the internet through Tailscale
 * Funnel is refused whatever its Host is.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { guardRequests, type RequestHandler } from '../http/guard.js'
import type { BoardSnapshot } from './board.js'
import type { DetailService } from './detail.js'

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

/** A host name: labels of letters, digits and '-', joined by dots; 253 characters at most. */
const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
const HOST_NAME = new RegExp(`^(?=.{1,253}$)${LABEL}(\\.${LABEL})*$`)

/**
 * A name whose last label is a number is an IP address to a browser:
 * '10.0.0.7', '127.1', '0x7f000001'.
 */
const NUMBER = /^(\d+|0x[0-9a-f]*)$/

/**
 * The extra host names of GIAO_BAN_EXTRA_HOSTS: a list with commas, empty by
 * default. Every entry must be a plain host name. A port, a '*', an IP
 * address or anything else is an error, not an entry that is left out: the
 * list decides who gets the board's data.
 */
export function parseExtraHosts(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return []
  return value.split(',').map((entry) => {
    const name = entry.trim().toLowerCase()
    if (!HOST_NAME.test(name) || NUMBER.test(name.slice(name.lastIndexOf('.') + 1))) {
      const shown = entry.trim()
      throw new Error(
        `GIAO_BAN_EXTRA_HOSTS: "${shown}" is not a plain host name (no port, no "*", no IP address)`
      )
    }
    return name
  })
}

export interface BoardServerOptions {
  /** Port on 127.0.0.1; the Host header of a request must name it. */
  port: number
  /** Host names that are accepted as well, exactly and without a port (from parseExtraHosts). */
  extraHosts?: string[]
  /** Directory of the page (giao-ban/). */
  webDir: string
  snapshot: () => BoardSnapshot
  /** What is inside an item. Without it the two reads of an item answer 404. */
  detail?: DetailService
}

export function createBoardHandler(opts: BoardServerOptions): RequestHandler {
  const own = [`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]
  const hosts = new Set([...own, ...(opts.extraHosts ?? [])])

  return (req: IncomingMessage, res: ServerResponse) => {
    // `tailscale serve` sets this header on a request that came through Funnel,
    // and takes it out of what a client sent: with it, the request is from the internet.
    if (req.headers['tailscale-funnel-request'] !== undefined) {
      return sendJson(res, 403, { error: 'Forbidden: from the internet' })
    }
    if (!hosts.has((req.headers.host ?? '').toLowerCase())) {
      return sendJson(res, 403, { error: 'Forbidden host' })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' })
    }
    const [path, search = ''] = (req.url ?? '/').split(/\?(.*)/s) as [string, string?]
    if (path === '/api/board') return sendJson(res, 200, opts.snapshot())
    if (opts.detail && (path === '/api/item' || path === '/api/worker')) {
      const query = new URLSearchParams(search)
      const [bot, id, worker] = [query.get('bot'), query.get('id'), query.get('worker')]
      const reading =
        bot === null || id === null
          ? null
          : path === '/api/item'
            ? opts.detail.item(bot, id)
            : worker === null
              ? null
              : opts.detail.worker(bot, id, worker, query.get('last') ?? undefined, query.get('more') === '1')
      if (reading === null) return sendJson(res, 404, { error: 'not found' })
      return reading.then((answer) =>
        answer === null ? sendJson(res, 404, { error: 'not found' }) : sendJson(res, 200, answer),
      )
    }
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
