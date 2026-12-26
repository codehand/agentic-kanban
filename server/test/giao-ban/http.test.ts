/**
 * http.test.ts — the Giao ban board over HTTP.
 *
 *  - it listens on 127.0.0.1 and on no other address of the machine;
 *  - a request whose Host header is not that address gets no data (a web page
 *    reaching the board through DNS rebinding sends its own domain as Host);
 *  - no cross-origin allowance header, whatever the request sends;
 *  - read only: GET and HEAD, nothing else;
 *  - the page and its two assets are served, and nothing else from the disk;
 *  - the page loads nothing from another host, shows text only as text, makes
 *    no request but the read of its own data, and has no button that would
 *    change anything;
 *  - its colours are those of design-system/theme.css.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { request, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startBoardServer } from '../../src/giao-ban/http.js'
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
  bots: [
    {
      key: '["","bot-1"]',
      name: 'Mai',
      machine: null,
      readAt: 1_800_000_000_000,
      stale: false,
      error: null,
      items: [{ id: 'item-1', title: SECRET_TITLE, status: 'waiting', line: 'Đợi bản dựng', project: null, at: 1 }],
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
function ask(path: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((done, fail) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers },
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

  it('makes one kind of request: the read of its own data', () => {
    expect(js.match(/fetch\([^,)]*/g)).toEqual(["fetch('/api/board'"])
    expect(js).not.toMatch(/XMLHttpRequest|sendBeacon|WebSocket|EventSource|method\s*:|\.submit\(|<form/)
    expect(html).not.toMatch(/<form|<input|<textarea|<a\s/)
  })

  it('has no button but the two that switch the view', () => {
    expect(html.match(/<button\b[^>]*>[^<]*/g)).toEqual([
      '<button type="button" id="view-status" aria-pressed="true">Theo trạng thái',
      '<button type="button" id="view-bot" aria-pressed="false">Theo bot',
    ])
    // The one button the script adds opens or closes a long column.
    expect(js.match(/el\('button'[^)]*\)/g)).toEqual(["el('button', 'more')"])
    expect(html + js).not.toMatch(/Giao việc|Làm đi|Để sau|Đã bật/)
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
