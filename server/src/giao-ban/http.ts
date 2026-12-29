/**
 * http.ts — the Giao ban board over HTTP: one page, its two assets, JSON reads,
 * the attached files of a card, one write.
 *
 *   GET /            the page (giao-ban/index.html)
 *   GET /board.css   GET /board.js
 *   GET /api/board   the board's data (BoardSnapshot)
 *   GET /api/item?bot=<bot key>&id=<item id>
 *                    what is inside one item of the board (ItemAnswer)
 *   GET /api/item?bot=<bot key>&id=<item id>&named=<'#45'>
 *                    the same for a card that is not on the board and that this open item names
 *   GET /api/file?bot=<bot key>&id=<item id>&place=<n>
 *                    an attached file of an item, by its place in the list of ItemAnswer
 *   GET /api/worker?bot=<bot key>&id=<item id>&worker=<key>[&last=<step key>][&more=1]
 *                    the steps of one worker of that item (WorkerAnswer)
 *   GET /api/seen    the reports the owner has seen and Orca has not closed, for the bots
 *   POST /api/mark   the owner has seen a report, or takes that back
 *   GET /healthz     {"status":"ok"}
 *
 * Every other method is refused: the board only reads, with the one exception
 * of /api/mark. The reads of an item answer 404 for anything that is not
 * on the board now, or named by an open card of it; what they are given is
 * only ever compared with what the board holds (detail.ts).
 *
 * The one door that writes, /api/mark, takes {"bot","id","seen"} and changes
 * only the board's own list of seen reports (seen.ts). Any web page the owner
 * has open could send a request to this address, so it must come from the
 * board's own page: its Origin is this very address, and its body is JSON,
 * which a browser sends to another origin only after asking, and the answer
 * to that question (OPTIONS) is no. Browsers often send no Sec-Fetch-Site
 * over plain http; one that is there must agree.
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
import type { BoardSnapshot, MarkResult, SeenCard } from './board.js'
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

/**
 * For a file a bot made: whatever is in it, it runs no script, loads nothing,
 * sends no form, and has an origin of its own, so it cannot reach the board. A link in it works,
 * but only when the reader presses it: what it opens is a page like any other, outside these rules.
 */
const FILE_POLICY =
  "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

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
  /** The reports the owner has seen. Without it /api/seen answers 404, and nothing here writes. */
  seen?: { cards(): SeenCard[]; mark(botKey: string, itemId: string, seen: boolean): MarkResult }
}

/** A body larger than this is refused. The largest the page sends is a key and an id. */
const MARK_MAX_BYTES = 1024

/** The body of a request; null when it is too large or was cut off. */
async function bodyOf(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > MARK_MAX_BYTES) return null
      chunks.push(chunk)
    }
  } catch {
    return null
  }
  return Buffer.concat(chunks)
}

/** Exactly {"bot": string, "id": string, "seen": boolean}, or null. */
function parseMark(body: Buffer): { bot: string; id: string; seen: boolean } | null {
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { bot, id, seen, ...more } = value as Record<string, unknown>
  if (typeof bot !== 'string' || typeof id !== 'string' || typeof seen !== 'boolean' || Object.keys(more).length > 0) return null
  return { bot, id, seen }
}

export function createBoardHandler(opts: BoardServerOptions): RequestHandler {
  const own = [`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]
  const hosts = new Set([...own, ...(opts.extraHosts ?? [])])

  /** The one door that writes. The Host of the request has been checked. */
  async function mark(req: IncomingMessage, res: ServerResponse, seen: NonNullable<BoardServerOptions['seen']>): Promise<void> {
    const site = req.headers['sec-fetch-site']
    if (req.headers.origin !== `http://${req.headers.host!.toLowerCase()}` || (site !== undefined && site !== 'same-origin')) {
      return sendJson(res, 403, { error: 'Forbidden origin' })
    }
    if (!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      return sendJson(res, 415, { error: 'application/json only' })
    }
    const body = await bodyOf(req)
    if (body === null) return sendJson(res, 413, { error: 'Too large' }, { Connection: 'close' })
    const wanted = parseMark(body)
    if (wanted === null) return sendJson(res, 400, { error: 'Bad request' })
    const result = seen.mark(wanted.bot, wanted.id, wanted.seen)
    if (result === 'unknown') return sendJson(res, 404, { error: 'not found' })
    if (result === 'refused') return sendJson(res, 409, { error: 'not a report to mark' })
    if (result === 'not-saved') return sendJson(res, 503, { error: 'not saved' })
    // The board as it is after the press: the page needs no second request for it.
    return sendJson(res, 200, opts.snapshot())
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    // `tailscale serve` sets this header on a request that came through Funnel,
    // and takes it out of what a client sent: with it, the request is from the internet.
    if (req.headers['tailscale-funnel-request'] !== undefined) {
      return sendJson(res, 403, { error: 'Forbidden: from the internet' })
    }
    if (!hosts.has((req.headers.host ?? '').toLowerCase())) {
      return sendJson(res, 403, { error: 'Forbidden host' })
    }
    const [path, search = ''] = (req.url ?? '/').split(/\?(.*)/s) as [string, string?]
    if (opts.seen && path === '/api/mark') {
      if (req.method === 'POST') return mark(req, res, opts.seen)
      return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' })
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' })
    }
    if (path === '/api/board') return sendJson(res, 200, opts.snapshot())
    if (opts.seen && path === '/api/seen') return sendJson(res, 200, { version: 1, seen: opts.seen.cards() })
    if (opts.detail && (path === '/api/item' || path === '/api/worker')) {
      const query = new URLSearchParams(search)
      const [bot, id, worker] = [query.get('bot'), query.get('id'), query.get('worker')]
      const reading =
        bot === null || id === null
          ? null
          : path === '/api/item'
            ? opts.detail.item(bot, id, query.get('named') ?? undefined)
            : worker === null
              ? null
              : opts.detail.worker(bot, id, worker, query.get('last') ?? undefined, query.get('more') === '1')
      if (reading === null) return sendJson(res, 404, { error: 'not found' })
      return reading.then((answer) =>
        answer === null ? sendJson(res, 404, { error: 'not found' }) : sendJson(res, 200, answer),
      )
    }
    if (opts.detail && path === '/api/file') {
      const query = new URLSearchParams(search)
      const [bot, id, place] = [query.get('bot'), query.get('id'), query.get('place') ?? '']
      if (bot === null || id === null || !/^\d{1,3}$/.test(place)) return sendJson(res, 404, { error: 'not found' })
      return opts.detail.file(bot, id, Number(place)).then((file) =>
        file === null
          ? sendJson(res, 404, { error: 'not found' })
          : send(res, 200, file.type, file.body, { 'Content-Security-Policy': FILE_POLICY, 'X-DNS-Prefetch-Control': 'off' }),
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
