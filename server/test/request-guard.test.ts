/**
 * request-guard.test.ts — request-level safety net (http/guard.ts).
 *
 *  - a request URL that is not well-formed is answered 400 on every surface
 *    (JSON API, static files, share links, /mcp) and the server keeps serving;
 *  - a failure inside a request handler ends as a 500 for that request only;
 *  - every REST 5xx is logged with method, path and stack, and the log line
 *    never carries a bearer token, a share token, a query string or a body.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { createHttpServer } from '../src/http/server.js'
import { guardRequests } from '../src/http/guard.js'
import { mintToken } from '../src/auth/mint.js'
import { logger } from '../src/logger.js'

let server: Server
let baseUrl: string
let db: Db
let secret: string

async function listen(s: Server): Promise<string> {
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}

async function close(s: Server): Promise<void> {
  s.closeAllConnections()
  await new Promise<void>((resolve) => s.close(() => resolve()))
}

async function healthy(): Promise<boolean> {
  const res = await fetch(`${baseUrl}/healthz`)
  return res.status === 200
}

beforeEach(async () => {
  db = openMemoryDb()
  runMigrations(db)
  secret = mintToken(db, 'human', 'guard-test').secret
  server = createHttpServer(db)
  baseUrl = await listen(server)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await close(server)
  db.close()
})

// ---------------------------------------------------------------------------
// Malformed request URLs
// ---------------------------------------------------------------------------

describe('request URL that is not well-formed → 400', () => {
  const BAD = '%'
  const cases: Array<[string, string]> = [
    ['JSON API query string', `/api/tasks?project=${BAD}`],
    ['JSON API path segment', `/api/tasks/${BAD}E0${BAD}A4?project=demo`],
    ['static file query string', `/index.html?v=${BAD}`],
    ['static project-prefixed path', `/${BAD}zz/index.html`],
    ['share viewer page', `/s/${BAD}`],
    ['share link API', `/api/share/${BAD}`],
    ['/mcp', `/mcp?session=${BAD}`],
    ['/healthz', `/healthz?${BAD}`],
  ]

  it.each(cases)('%s', async (_label, path) => {
    const res = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${secret}` } })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Malformed URL' })
    // The server keeps serving after the rejected request.
    expect(await healthy()).toBe(true)
  })

  it('needs no credentials: the URL is checked before authentication', async () => {
    const res = await fetch(`${baseUrl}/api/tasks?project=${BAD}`)
    expect(res.status).toBe(400)
    expect(await healthy()).toBe(true)
  })

  it('well-formed percent-encoding is still accepted', async () => {
    const res = await fetch(`${baseUrl}/api/tasks?project=${encodeURIComponent('dự án')}`, {
      headers: { Authorization: `Bearer ${secret}` },
    })
    expect(res.status).toBe(404) // unknown project, but a valid request
  })
})

// ---------------------------------------------------------------------------
// A failing handler affects only its own request
// ---------------------------------------------------------------------------

describe('a failure inside a request handler is contained to that request', () => {
  it('async handler that rejects → 500 JSON, next request is served', async () => {
    const s = createServer(
      guardRequests(async (req, res) => {
        if (req.url === '/fail') throw new Error('handler failed')
        res.end('ok')
      }),
    )
    const url = await listen(s)
    try {
      vi.spyOn(logger, 'error').mockImplementation(() => {})
      const failed = await fetch(`${url}/fail`)
      expect(failed.status).toBe(500)
      expect(await failed.json()).toEqual({ error: 'Internal server error' })
      const next = await fetch(`${url}/`)
      expect(await next.text()).toBe('ok')
    } finally {
      await close(s)
    }
  })

  it('sync handler that throws → 500 JSON', async () => {
    const s = createServer(
      guardRequests(() => {
        throw new Error('handler failed')
      }),
    )
    const url = await listen(s)
    try {
      vi.spyOn(logger, 'error').mockImplementation(() => {})
      expect((await fetch(`${url}/`)).status).toBe(500)
    } finally {
      await close(s)
    }
  })

  it('failure after the response started → that connection is dropped, server keeps serving', async () => {
    const s = createServer(
      guardRequests(async (req, res) => {
        if (req.url === '/late') {
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          res.write('partial')
          throw new Error('handler failed late')
        }
        res.end('ok')
      }),
    )
    const url = await listen(s)
    try {
      vi.spyOn(logger, 'error').mockImplementation(() => {})
      await expect(fetch(`${url}/late`).then((r) => r.text())).rejects.toThrow()
      expect(await (await fetch(`${url}/`)).text()).toBe('ok')
    } finally {
      await close(s)
    }
  })

  it('JSON API: a storage failure before the route is resolved → 500, server keeps serving', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {})
    db.exec('DROP TABLE token') // authentication lookup now fails
    const res = await fetch(`${baseUrl}/api/projects`, { headers: { Authorization: `Bearer ${secret}` } })
    expect(res.status).toBe(500)
    expect(await healthy()).toBe(true)
  })

  it('/mcp: a storage failure during authentication → 500, server keeps serving', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => {})
    db.exec('DROP TABLE token')
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(res.status).toBe(500)
    expect(await healthy()).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// REST 5xx logging
// ---------------------------------------------------------------------------

describe('every REST 5xx is logged with method, path and stack — and nothing secret', () => {
  /** Flatten one logger.error call into the text an operator would see. */
  function rendered(call: unknown[]): string {
    const [fields, msg] = call as [{ method?: string; path?: string; err?: Error }, string]
    return [fields.method, fields.path, fields.err?.message, fields.err?.stack, msg, JSON.stringify(fields)].join('\n')
  }

  it('GET that fails in a route handler', async () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    db.exec('DROP TABLE project')
    const res = await fetch(`${baseUrl}/api/projects?note=QUERY-MARKER`, {
      headers: { Authorization: `Bearer ${secret}` },
    })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })

    expect(spy).toHaveBeenCalledTimes(1)
    const [fields] = spy.mock.calls[0] as unknown as [{ method: string; path: string; err: Error }]
    expect(fields.method).toBe('GET')
    expect(fields.path).toBe('/api/projects')
    expect(fields.err).toBeInstanceOf(Error)
    expect(fields.err.stack).toContain('at ')

    const text = rendered(spy.mock.calls[0] as unknown[])
    expect(text).not.toContain(secret)
    expect(text).not.toContain('QUERY-MARKER')
  })

  it('POST that fails: the request body is not logged', async () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    db.exec('DROP TABLE project')
    const res = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'body-marker-slug', name: 'BODY-MARKER' }),
    })
    expect(res.status).toBe(500)

    expect(spy).toHaveBeenCalledTimes(1)
    const [fields] = spy.mock.calls[0] as unknown as [{ method: string; path: string }]
    expect(fields.method).toBe('POST')
    expect(fields.path).toBe('/api/projects')
    const text = rendered(spy.mock.calls[0] as unknown[])
    expect(text).not.toContain(secret)
    expect(text).not.toContain('body-marker-slug')
    expect(text).not.toContain('BODY-MARKER')
  })

  it('share link lookup that fails: the share token is masked in the logged path', async () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const shareToken = 'A'.repeat(22)
    db.exec('DROP TABLE task_share')
    const res = await fetch(`${baseUrl}/api/share/${shareToken}`)
    expect(res.status).toBe(500)

    expect(spy).toHaveBeenCalledTimes(1)
    const [fields] = spy.mock.calls[0] as unknown as [{ method: string; path: string; err: Error }]
    expect(fields.method).toBe('GET')
    expect(fields.path).toBe('/api/share/[redacted]')
    expect(fields.err.stack).toContain('at ')
    expect(rendered(spy.mock.calls[0] as unknown[])).not.toContain(shareToken)
  })

  it('4xx responses are not logged as errors', async () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => {})
    expect((await fetch(`${baseUrl}/api/projects`)).status).toBe(401)
    expect((await fetch(`${baseUrl}/api/nope`, { headers: { Authorization: `Bearer ${secret}` } })).status).toBe(404)
    expect(spy).not.toHaveBeenCalled()
  })
})
