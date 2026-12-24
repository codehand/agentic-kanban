/**
 * stream-auth.test.ts — the live update stream (GET /api/stream) is an
 * authenticated endpoint like every other /api route.
 *
 *  - no token / invalid token / revoked token → 401 and no stream;
 *  - valid token → text/event-stream, without a cross-origin allowance header;
 *  - revoking a token ends the streams that token has open;
 *  - the web UI opens the stream with the Authorization header (not a URL).
 *
 * The per-project scope filter on the stream is covered by
 * server/src/api/project-scope.test.ts (A8).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { createHttpServer } from '../src/http/server.js'
import { mintToken } from '../src/auth/mint.js'
import { insertProject } from '../src/db/repositories/project.js'
import { _clearClients, getClientCount } from '../src/api/stream.js'

let server: Server
let baseUrl: string
let db: Db
let human: { tokenId: string; secret: string }

beforeAll(async () => {
  db = openMemoryDb()
  runMigrations(db)
  insertProject(db, { id: 'proj_stream', slug: 'stream-proj', name: 'Stream project' })
  human = mintToken(db, 'human', 'stream-human')
  server = createHttpServer(db)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  db.close()
})

beforeEach(() => {
  _clearClients()
})

async function waitFor(cond: () => boolean, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('timeout waiting for condition')
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** Open a real stream; resolves once the server has greeted the connection. */
async function openStream(secret: string): Promise<{ buf: () => string; ended: () => boolean; close: () => void }> {
  const ctrl = new AbortController()
  const res = await fetch(`${baseUrl}/api/stream`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: ctrl.signal,
  })
  expect(res.status).toBe(200)
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  const state = { buf: '', ended: false }
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        state.buf += decoder.decode(value, { stream: true })
      }
    } catch {
      /* aborted by the test */
    }
    state.ended = true
  })()
  await waitFor(() => state.buf.includes('event: connected'))
  return { buf: () => state.buf, ended: () => state.ended, close: () => ctrl.abort() }
}

describe('GET /api/stream requires a valid token', () => {
  it('no Authorization header → 401 JSON, no stream is opened', async () => {
    const res = await fetch(`${baseUrl}/api/stream`, { headers: { Accept: 'text/event-stream' } })
    expect(res.status).toBe(401)
    expect(res.headers.get('content-type')).toMatch(/application\/json/)
    expect(await res.json()).toEqual({ error: 'Missing or malformed Authorization header' })
    expect(getClientCount()).toBe(0)
  })

  it('unknown token → 401', async () => {
    const res = await fetch(`${baseUrl}/api/stream`, { headers: { Authorization: 'Bearer not-a-token' } })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Invalid or revoked token' })
    expect(getClientCount()).toBe(0)
  })

  it('a token in the query string is not accepted', async () => {
    const res = await fetch(`${baseUrl}/api/stream?token=${human.secret}&access_token=${human.secret}`)
    expect(res.status).toBe(401)
    expect(getClientCount()).toBe(0)
  })

  it('valid token → text/event-stream, greeted, and events are delivered', async () => {
    const stream = await openStream(human.secret)
    try {
      expect(getClientCount()).toBe(1)
      const created = await fetch(`${baseUrl}/api/tasks`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${human.secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: 'stream-proj', key: 'STREAM-1', title: 'stream probe' }),
      })
      expect(created.status).toBe(201)
      await waitFor(() => stream.buf().includes('"key":"STREAM-1"'))
      expect(stream.buf()).toContain('event: created')
    } finally {
      stream.close()
    }
  })

  it('the stream response carries no cross-origin allowance header', async () => {
    const ctrl = new AbortController()
    const res = await fetch(`${baseUrl}/api/stream`, {
      headers: { Authorization: `Bearer ${human.secret}`, Origin: 'http://other.example' },
      signal: ctrl.signal,
    })
    try {
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toMatch(/text\/event-stream/)
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    } finally {
      ctrl.abort()
    }
  })
})

describe('revoking a token ends its open streams', () => {
  it('the revoked token\'s stream is closed; other streams stay open; reconnecting gets 401', async () => {
    const agent = mintToken(db, 'implementer', 'stream-agent')
    const agentStream = await openStream(agent.secret)
    const humanStream = await openStream(human.secret)
    try {
      expect(getClientCount()).toBe(2)

      const revoked = await fetch(`${baseUrl}/api/tokens/${agent.tokenId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${human.secret}` },
      })
      expect(revoked.status).toBe(200)

      await waitFor(() => agentStream.ended())
      expect(humanStream.ended()).toBe(false)
      expect(getClientCount()).toBe(1)

      const again = await fetch(`${baseUrl}/api/stream`, { headers: { Authorization: `Bearer ${agent.secret}` } })
      expect(again.status).toBe(401)
    } finally {
      agentStream.close()
      humanStream.close()
    }
  })
})

describe('web UI opens the stream with the Authorization header', () => {
  const apiJs = readFileSync(join(process.cwd(), 'design-system', 'api.js'), 'utf8')

  it('api.js does not use EventSource (it cannot send headers) and never puts the token in a URL', () => {
    expect(apiJs).not.toMatch(/new\s+EventSource\s*\(/)
    expect(apiJs).not.toMatch(/\/api\/stream\?/)
    expect(apiJs).not.toMatch(/[?&](token|access_token|bearer)=/i)
  })

  it('api.js fetches /api/stream with the bearer header', () => {
    expect(apiJs).toMatch(/fetch\('\/api\/stream',\s*\{[^}]*headers:\s*authHeaders\(\)/)
  })
})
