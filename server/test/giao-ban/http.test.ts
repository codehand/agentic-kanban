/**
 * http.test.ts — the Giao ban board over HTTP.
 *
 *  - it listens on 127.0.0.1 and on no other address of the machine;
 *  - a request whose Host header is not that address gets no data (a web page
 *    reaching the board through DNS rebinding sends its own domain as Host);
 *  - host names given as extra (the names of the Mac in the owner's tailnet)
 *    are accepted exactly, without a port, and nothing near them; a setting
 *    that is not a list of plain host names is an error;
 *  - a request that came through Tailscale Funnel gets no data, whatever its Host;
 *  - no cross-origin allowance header, whatever the request sends;
 *  - read only: GET and HEAD, nothing else (the two exceptions are in seen.test.ts and answers.test.ts);
 *  - the page and its two assets are served, and nothing else from the disk;
 *  - the page loads nothing from another host, shows text only as text, makes
 *    no request but the reads of its own data and the two that say what was
 *    pressed, and has no other button that would change anything;
 *  - its colours are those of design-system/theme.css.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { request, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseExtraHosts, startBoardServer } from '../../src/giao-ban/http.js'
import type { BoardSnapshot } from '../../src/giao-ban/board.js'

const WEB_DIR = fileURLToPath(new URL('../../../giao-ban', import.meta.url))
const SECRET_TITLE = 'Việc chỉ chủ máy được thấy'

const snapshot: BoardSnapshot = {
  now: 1_800_000_000_000,
  pollMs: 30_000,
  state: 'ok',
  lastGoodAt: 1_800_000_000_000,
  roster: { readAt: 1_800_000_000_000, error: null },
  away: [],
  unknownStatus: 0,
  projects: { names: [], unread: null },
  waiting: { somebody: [{ bot: '["","bot-1"]', id: 'item-1' }], day: [] },
  seenProblem: null,
  answersProblem: null,
  bots: [
    {
      key: '["","bot-1"]',
      name: 'Mai',
      machine: null,
      mark: '#',
      readAt: 1_800_000_000_000,
      stale: false,
      error: null,
      items: [{ id: 'item-1', number: 54, title: SECRET_TITLE, status: 'waiting', line: 'Đợi bản dựng', project: null, belongsTo: null, waitsFor: 'somebody', next: null, due: null, report: false, seen: null, ask: null, answered: null, at: 1 }],
    },
  ],
}

let server: Server
let port: number

beforeAll(async () => {
  server = await startBoardServer({ port: 0, webDir: WEB_DIR, snapshot: () => snapshot })
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((done) => server.close(() => done()))
})

interface Answer {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

/** A request to the board with any method and any headers (fetch does not let a caller set Host). */
function ask(
  path: string,
  opts: { method?: string; headers?: Record<string, string>; port?: number } = {},
): Promise<Answer> {
  return new Promise((done, fail) => {
    const req = request(
      { host: '127.0.0.1', port: opts.port ?? port, path, method: opts.method ?? 'GET', headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          done({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        )
      },
    )
    req.on('error', fail)
    req.end()
  })
}

describe('where the board listens', () => {
  it('is bound to 127.0.0.1', () => {
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1')
  })

  it('does not answer on another address of this machine', async () => {
    const others = Object.values(networkInterfaces())
      .flat()
      .filter((net) => net && net.family === 'IPv4' && !net.internal)
      .map((net) => net!.address)
    // A machine without a network has nothing to try; the bind address above still holds.
    for (const address of others) {
      const outcome = await new Promise<string>((done) => {
        const socket = connect({ host: address, port, timeout: 1500 })
        socket.on('connect', () => {
          socket.destroy()
          done('connected')
        })
        socket.on('timeout', () => {
          socket.destroy()
          done('no answer')
        })
        socket.on('error', () => done('refused'))
      })
      expect([address, outcome]).not.toEqual([address, 'connected'])
    }
  })
})

describe('the Host header', () => {
  it('serves the address it listens on, by number or as localhost', async () => {
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`]) {
      const res = await ask('/api/board', { headers: { Host: host } })
      expect([host, res.status]).toEqual([host, 200])
      expect(res.body).toContain(SECRET_TITLE)
    }
  })

  it('gives no data to any other name, port or form of the address', async () => {
    const hosts = [
      'evil.example',
      `evil.example:${port}`,
      `127.0.0.1.evil.example:${port}`,
      '127.0.0.1',
      `127.0.0.1:${port + 1}`,
      `localhost:${port}.evil.example`,
      `[::1]:${port}`,
      `0.0.0.0:${port}`,
    ]
    for (const host of hosts) {
      for (const path of ['/api/board', '/', '/board.js', '/healthz']) {
        const res = await ask(path, { headers: { Host: host } })
        expect([host, path, res.status]).toEqual([host, path, 403])
        expect(res.body).not.toContain(SECRET_TITLE)
        expect(res.body).not.toContain('Giao ban')
      }
    }
  })

  it('gives no data to a request without a Host header, or with an empty one', async () => {
    const raw = (head: string) =>
      new Promise<string>((done, fail) => {
        const socket = connect({ host: '127.0.0.1', port })
        let answer = ''
        socket.on('connect', () => socket.write(head))
        socket.on('data', (chunk: Buffer) => (answer += chunk.toString('utf8')))
        socket.on('close', () => done(answer))
        socket.on('error', fail)
      })
    const without = await raw('GET /api/board HTTP/1.0\r\n\r\n') // HTTP/1.0 may leave Host out
    const empty = await raw('GET /api/board HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n')
    for (const answer of [without, empty]) {
      expect(answer).toMatch(/^HTTP\/1\.1 403 /)
      expect(answer).not.toContain(SECRET_TITLE)
    }
  })
})

// Made-up names: a Mac called 'may-ban' in a tailnet called 'example'.
const SHORT = 'may-ban'
const FULL = 'may-ban.example.ts.net'
const PATHS = ['/api/board', '/', '/board.js', '/healthz']

describe('extra host names', () => {
  let open: Server
  let openPort: number

  beforeAll(async () => {
    open = await startBoardServer({ port: 0, webDir: WEB_DIR, snapshot: () => snapshot, extraHosts: [SHORT, FULL] })
    openPort = (open.address() as AddressInfo).port
  })

  afterAll(async () => {
    open.closeAllConnections()
    await new Promise<void>((done) => open.close(() => done()))
  })

  it('without any, the names of the Mac in a tailnet get no data', async () => {
    for (const host of [SHORT, FULL]) {
      for (const path of PATHS) {
        const res = await ask(path, { headers: { Host: host } })
        expect([host, path, res.status]).toEqual([host, path, 403])
        expect(res.body).not.toContain(SECRET_TITLE)
      }
    }
  })

  it('serves exactly those names, in any case of letters, and its own address as before', async () => {
    const hosts = [SHORT, FULL, 'MAY-BAN', 'May-Ban.Example.TS.net', `127.0.0.1:${openPort}`, `localhost:${openPort}`]
    for (const host of hosts) {
      const res = await ask('/api/board', { port: openPort, headers: { Host: host } })
      expect([host, res.status]).toEqual([host, 200])
      expect(res.body).toContain(SECRET_TITLE)
    }
    expect((await ask('/', { port: openPort, headers: { Host: SHORT } })).body).toContain('<title>Giao ban</title>')
  })

  it('gives no data to those names with a port, to names near them, or to an IP address', async () => {
    const hosts = [
      `${SHORT}:80`,
      `${SHORT}:${openPort}`,
      `${FULL}:80`,
      `${FULL}:${openPort}`,
      `${FULL}.`,
      `x${SHORT}`,
      `${SHORT}x`,
      'may-khac.example.ts.net',
      'example.ts.net',
      `${SHORT}.evil.example`,
      `${FULL}.evil.example`,
      'evil.example',
      '100.64.0.7',
      '100.64.0.7:80',
      '[fd7a:115c:a1e0::7]',
      '127.0.0.1',
      'localhost',
      `127.0.0.1:${openPort + 1}`,
    ]
    for (const host of hosts) {
      for (const path of PATHS) {
        const res = await ask(path, { port: openPort, headers: { Host: host } })
        expect([host, path, res.status]).toEqual([host, path, 403])
        expect(res.body).not.toContain(SECRET_TITLE)
        expect(res.body).not.toContain('Giao ban')
      }
    }
  })

  it('stays read only under those names', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ask('/api/board', { port: openPort, method, headers: { Host: FULL } })
      expect([method, res.status, res.headers.allow]).toEqual([method, 405, 'GET, HEAD'])
    }
    const head = await ask('/api/board', { port: openPort, method: 'HEAD', headers: { Host: SHORT } })
    expect([head.status, head.body]).toEqual([200, ''])
  })

  it('a request that came through Tailscale Funnel gets no data, also under a right name', async () => {
    const hosts = [SHORT, FULL, `127.0.0.1:${openPort}`, `localhost:${openPort}`]
    for (const host of hosts) {
      for (const funnel of [{ 'Tailscale-Funnel-Request': '?1' }, { 'tailscale-funnel-request': '' }]) {
        for (const path of PATHS) {
          const res = await ask(path, { port: openPort, headers: { Host: host, ...funnel } })
          expect([host, path, res.status]).toEqual([host, path, 403])
          expect(res.body).not.toContain(SECRET_TITLE)
          expect(res.body).not.toContain('Giao ban')
        }
      }
    }
    // The same for a board without extra names.
    const res = await ask('/api/board', { headers: { 'Tailscale-Funnel-Request': '?1' } })
    expect(res.status).toBe(403)
    expect(res.body).not.toContain(SECRET_TITLE)
  })
})

describe('the setting of the extra host names', () => {
  it('is empty by default', () => {
    for (const value of [undefined, '', '   ']) expect(parseExtraHosts(value)).toEqual([])
  })

  it('is a list of plain host names with commas', () => {
    expect(parseExtraHosts(SHORT)).toEqual([SHORT])
    expect(parseExtraHosts(`${SHORT},${FULL}`)).toEqual([SHORT, FULL])
    expect(parseExtraHosts(' May-Ban , may-ban.EXAMPLE.ts.net ')).toEqual([SHORT, FULL])
  })

  it('is an error when one entry is not a plain host name, never an entry left out', () => {
    const wrong = [
      `${SHORT}:80`, // a port
      `${FULL}:4780`,
      '*',
      '*.example.ts.net', // a pattern
      'may-*',
      '100.64.0.7', // an IP address, in every form a browser reads as one
      '127.1',
      '2130706433',
      '0x7f000001',
      'may-ban.0x7f',
      '::1',
      '[::1]',
      '[fd7a:115c:a1e0::7]',
      `${FULL}.`, // not a host name
      `.${FULL}`,
      'may..ban',
      'may_ban',
      'may ban',
      '-may-ban',
      'may-ban-',
      `http://${FULL}`,
      `${FULL}/`,
      'máy-bàn',
      'a'.repeat(64),
      `${'a'.repeat(63)}.`.repeat(4), // 256 characters
      `${SHORT},`, // an empty entry
      `,${SHORT}`,
      `${SHORT},,${FULL}`,
      `${SHORT} ${FULL}`,
      `${SHORT};${FULL}`,
    ]
    for (const value of wrong) {
      expect(() => parseExtraHosts(value), value).toThrow(/^GIAO_BAN_EXTRA_HOSTS: ".*" is not a plain host name/)
      // One wrong entry spoils a list of right ones.
      expect(() => parseExtraHosts(`${SHORT},${value},${FULL}`), value).toThrow(/GIAO_BAN_EXTRA_HOSTS/)
    }
    expect(() => parseExtraHosts(`${SHORT}, 100.64.0.7`)).toThrow('GIAO_BAN_EXTRA_HOSTS: "100.64.0.7" is not')
  })

  it('takes the longest names that are still host names', () => {
    const label = 'a'.repeat(63)
    const longest = `${label}.${label}.${label}.${'a'.repeat(61)}` // 253 characters
    expect(parseExtraHosts(longest)).toEqual([longest])
    expect(() => parseExtraHosts(`${longest}a`)).toThrow(/GIAO_BAN_EXTRA_HOSTS/)
  })
})

describe('other origins', () => {
  it('sends no cross-origin allowance, also when asked for one', async () => {
    const asked = [
      await ask('/api/board', { headers: { Origin: 'https://evil.example' } }),
      await ask('/', { headers: { Origin: 'https://evil.example' } }),
      await ask('/api/board', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' },
      }),
    ]
    for (const res of asked) {
      for (const name of Object.keys(res.headers)) expect(name).not.toMatch(/^access-control-/)
      expect(res.headers['cross-origin-resource-policy']).toBe('same-origin')
      expect(res.headers['x-content-type-options']).toBe('nosniff')
    }
    expect(asked[2]!.status).toBe(405)
  })
})

describe('read only', () => {
  it('refuses every method that could change something', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      for (const path of ['/api/board', '/', '/api/items', '/api/board/item-1']) {
        const res = await ask(path, { method })
        expect([method, path, res.status]).toEqual([method, path, 405])
        expect(res.headers.allow).toBe('GET, HEAD')
      }
    }
  })

  it('answers HEAD without a body', async () => {
    const res = await ask('/api/board', { method: 'HEAD' })
    expect([res.status, res.body]).toEqual([200, ''])
  })
})

describe('what is served', () => {
  it('the data as JSON that is not kept by the browser', async () => {
    const res = await ask('/api/board')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(JSON.parse(res.body)).toEqual(snapshot)
  })

  it('the page and its two assets, with a policy that allows its own origin only', async () => {
    const types = { '/': 'text/html', '/board.css': 'text/css', '/board.js': 'application/javascript' }
    for (const [path, type] of Object.entries(types)) {
      const res = await ask(path)
      expect([path, res.status]).toEqual([path, 200])
      expect(res.headers['content-type']).toBe(`${type}; charset=utf-8`)
      expect(res.headers['content-security-policy']).toContain("default-src 'none'")
      expect(res.headers['content-security-policy']).toContain("script-src 'self'")
      expect(res.headers['content-security-policy']).not.toMatch(/unsafe-inline|unsafe-eval|https?:|\*/)
    }
    expect((await ask('/')).body).toContain('<title>Giao ban</title>')
    expect((await ask('/healthz')).body).toBe('{"status":"ok"}')
  })

  it('nothing else: no other file, no path out of the page directory', async () => {
    const paths = [
      '/index.html',
      '/board.css.map',
      '/package.json',
      '/../package.json',
      '/..%2fpackage.json',
      '/%2e%2e/%2e%2e/etc/passwd',
      '/theme.css',
      '/api',
      '/api/board/',
      // The two reads of an item belong to a board that was given a detail (detail-http.test.ts).
      '/api/item',
      '/api/item?bot=x&id=item-1',
      '/api/worker?bot=x&id=item-1&worker=y',
      '/api/stream',
      '/api/share/abc',
      '/s/abc',
      '/mcp',
      '/constructor',
      '/__proto__',
    ]
    for (const path of paths) {
      const res = await ask(path)
      expect([path, res.status]).toEqual([path, 404])
    }
    expect((await ask('/%E0%A4%A')).status).toBe(400) // malformed URL: the hub's request guard
  })
})

describe('the page', () => {
  const html = readFileSync(resolve(WEB_DIR, 'index.html'), 'utf8')
  const css = readFileSync(resolve(WEB_DIR, 'board.css'), 'utf8')
  const js = readFileSync(resolve(WEB_DIR, 'board.js'), 'utf8')

  it('loads nothing from another host', () => {
    for (const [name, text] of Object.entries({ html, css, js })) {
      expect([name, text.match(/(https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/gi)]).toEqual([name, null])
    }
    expect(css).not.toMatch(/@import|url\(|@font-face/)
    // Its only stylesheet and its only script are its own.
    expect(html.match(/<(link|script|img|iframe|source|object|embed)\b[^>]*>/g)).toEqual([
      '<link rel="stylesheet" href="/board.css" />',
      '<script src="/board.js" defer>',
    ])
    expect(html).not.toMatch(/\son[a-z]+\s*=|style\s*=|<style/i) // nothing inline: the policy would block it
  })

  it('puts text in the page as text, never as HTML', () => {
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\b|new Function/)
    expect(js).toContain('textContent')
  })

  it('makes six kinds of request to its own server: four reads, and the two that say what was pressed', () => {
    expect(js.match(/fetch\([^,)]*/g)).toEqual([
      'fetch(act.door',
      "fetch('/api/item?' + new URLSearchParams({ bot: mine.bot", // which file it is by now
      "fetch('/api/file?' + new URLSearchParams({ bot: mine.bot",
      "fetch('/api/worker?' + query",
      "fetch('/api/item?' + new URLSearchParams({ bot: mine.bot",
      "fetch('/api/board'",
    ])
    expect(js.match(/method\s*:\s*\S+/g)).toEqual(["method: 'POST',"])
    expect(js.match(/\bdoor: .*?,/g)).toEqual(["door: '/api/mark',", "door: '/api/answer',"])
    expect(js).not.toMatch(/XMLHttpRequest|sendBeacon|WebSocket|EventSource|\.submit\(|<form/)
    expect(html).not.toMatch(/<form|<input|<textarea|<a\s/)
  })

  it('changes something with "Đã xem" and with a choice of a question only, each with its way back; the other buttons switch the view, and open, fold and close what is shown', () => {
    expect(html.match(/<button\b[^>]*>[^<]*/g)).toEqual([
      '<button type="button" id="view-status" aria-pressed="true">Theo trạng thái',
      '<button type="button" id="view-bot" aria-pressed="false">Theo bot',
      '<button type="button" id="view-project" aria-pressed="false">Theo project',
      '<button type="button" id="detail-close" class="close">Đóng ',
      '<button type="button" role="tab" id="tab-runs" aria-controls="panel-runs" aria-selected="false" tabindex="-1" hidden>',
      '<button type="button" role="tab" id="tab-history" aria-controls="panel-history" aria-selected="true">Lịch sử',
      '<button type="button" role="tab" id="tab-tools" aria-controls="panel-tools" aria-selected="false" tabindex="-1">Công cụ',
      '<button type="button" id="toast-button" hidden>',
    ])
    // Only a report gets the button, on its card and in its detail.
    expect(js.match(/markButton\(/g)).toHaveLength(3)
    expect(js).toContain("item.report ? [markButton(")
    // The buttons the script adds: a card's title opens it, a long column or text opens and
    // closes, a row of a list (by bot, by project) opens and closes, and so do all rows of
    // it, a worker's earlier steps are shown, and the earlier rounds of a run open and close.
    expect(js.match(/el\('button'[^)]*\)/g)).toEqual([
      "el('button', 'open', item.title)",
      "el('button', 'more')",
      "el('button', 'row')",
      "el('button', 'all')",
      "el('button', className, words)",
      "el('button', 'choice')",
      "el('button', 'to-answer', 'Trả lời ' + questions.length + ' câu hỏi')",
      "el('button', 'fold')",
      "el('button', 'send', busy ? 'Đang lưu…' : 'Gửi')",
      "el('button', 'earlier', 'Xem các bước trước')",
      "el('button', 'fold')",
    ])
    // The one other thing to press is no <button>: a card that a text names, which opens it.
    expect(js.match(/'role', 'button'/g)).toHaveLength(1)
    // A question gets buttons only where the server says that it can be answered here, and nothing can be written into an answer.
    expect(js).toContain('...(item.ask ? askNodes(')
    expect(js.match(/el\('input'\)|input\.type = '\w+'/g)).toEqual(["el('input')", "input.type = 'radio'"])
    expect(html + js).not.toMatch(/contenteditable|textarea|Giao việc|Để sau/i)
    // A run of a tool on another machine is only shown too: nothing approves, rejects, runs or stops one.
    expect(html + js).not.toMatch(/Duyệt lượt|Trả lại lượt|Chạy lại|Dừng lượt|Huỷ lượt/)
  })

  it('makes a link in two places only: for an http or https address, and for a file of the card, and none tells the other site anything', () => {
    expect(js.match(/el\('a'/g)).toHaveLength(2)
    const file = js.slice(js.indexOf("to.href = '/api/file?' + new URLSearchParams("))
    expect(file.slice(0, 200)).toContain("to.rel = 'noopener noreferrer'")
    // `link` makes it, and only from what `webUrl` gives: the URL of an http or https address, or nothing.
    const [webUrl, link] = [js.indexOf('function webUrl('), js.indexOf('function link(')].map((at) => js.slice(at, js.indexOf('\n  }\n', at)))
    expect(webUrl).toContain("return url && (url.protocol === 'http:' || url.protocol === 'https:') ? url : null")
    expect(link).toContain("const url = webUrl(address);\n    if (!url) return el('span', '', text);")
    expect(link).toContain("el('a'")
    expect(link).toContain("node.rel = 'noopener noreferrer'")
    expect(js).not.toMatch(/\.href\s*=(?!\s*(url\.href|'\/api\/file\?' \+ new URLSearchParams\())/) // no other address is ever put into a link
    expect(js).not.toMatch(/location\.(href|assign|replace)|window\.open/)
  })

  it('uses the colours of design-system/theme.css, light and dark', () => {
    const theme = readFileSync(resolve(WEB_DIR, '../design-system/theme.css'), 'utf8')
    const vars = (block: string) =>
      Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
    const block = (text: string, opening: RegExp) => {
      const start = text.search(opening)
      expect(start).toBeGreaterThanOrEqual(0)
      return text.slice(start, text.indexOf('}', start))
    }
    const pairs = [
      [vars(block(css, /^:root \{/m)), vars(block(theme, /^:root \{/m))],
      [vars(block(css, /^ {2}:root \{/m)), vars(block(theme, /^html\.dark \{/m))],
    ] as const
    for (const [board, hub] of pairs) {
      expect(Object.keys(board).length).toBeGreaterThanOrEqual(15)
      for (const [name, value] of Object.entries(board)) expect([name, value]).toEqual([name, hub[name]])
    }
  })
})
