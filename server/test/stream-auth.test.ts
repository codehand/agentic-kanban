/**
 * stream-auth.test.ts — the live update stream (GET /api/stream) is an
 * authenticated endpoint like every other /api route.
 *
 *  - no token / invalid token / revoked token → 401 and no stream;
 *  - valid token → text/event-stream, without a cross-origin allowance header;
 *  - revoking a token ends the streams that token has open — also for a
 *    client that has stopped reading, whose connection is then closed;
 *  - the web UI opens the stream with the Authorization header (not a URL).
 *
 * The per-project scope filter on the stream is covered by
 * server/src/api/project-scope.test.ts (A8).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Server } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { createHttpServer } from '../src/http/server.js'
import { mintToken } from '../src/auth/mint.js'
import { insertProject } from '../src/db/repositories/project.js'
import { _clearClients, getClientCount, broadcastCreated, HEARTBEAT_MS, END_GRACE_MS, MAX_UNSENT_BYTES } from '../src/api/stream.js'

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

describe('a stream client that has stopped reading', () => {
  // The stream's two timers run on a short clock in this test.
  const SHORT_HEARTBEAT_MS = 30
  const SHORT_GRACE_MS = 400

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('revoking its token stops its heartbeat and closes its connection after the grace period', async () => {
    const realSetInterval = globalThis.setInterval
    const realClearInterval = globalThis.clearInterval
    const realSetTimeout = globalThis.setTimeout
    const sleep = (ms: number): Promise<void> => new Promise((r) => realSetTimeout(r, ms))

    const heartbeats = new Set<unknown>()
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
      const timer = realSetInterval(fn, ms === HEARTBEAT_MS ? SHORT_HEARTBEAT_MS : ms)
      if (ms === HEARTBEAT_MS) heartbeats.add(timer)
      return timer
    }) as unknown as typeof setInterval)
    vi.spyOn(globalThis, 'clearInterval').mockImplementation(((timer: Parameters<typeof clearInterval>[0]) => {
      heartbeats.delete(timer)
      realClearInterval(timer)
    }) as typeof clearInterval)
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) =>
      realSetTimeout(fn, ms === END_GRACE_MS ? SHORT_GRACE_MS : ms)) as unknown as typeof setTimeout)

    const serverSockets: Socket[] = []
    const onConnection = (socket: Socket): void => {
      serverSockets.push(socket)
    }
    server.on('connection', onConnection)

    const agent = mintToken(db, 'implementer', 'stalled-agent')
    const port = (server.address() as AddressInfo).port
    const client = connect(port, '127.0.0.1')
    client.on('error', () => {}) // the server closing the connection is the expected ending
    try {
      await new Promise<void>((resolve) => client.once('connect', resolve))
      client.pause() // this client never reads a byte
      client.write(`GET /api/stream HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${agent.secret}\r\n\r\n`)
      await waitFor(() => getClientCount() === 1)
      const serverSide = serverSockets.find((socket) => socket.remotePort === client.localPort)!
      expect(serverSide).toBeDefined()
      expect(heartbeats.size).toBe(1)

      // Queue events until some are waiting on the server, so the stream cannot
      // be flushed — but stay under the unsent-data limit, so the client is
      // still connected when its token is revoked.
      const title = 'x'.repeat(16 * 1024)
      for (let i = 0; i < 8000 && serverSide.writableLength < 256 * 1024; i++) {
        broadcastCreated({ task_id: `t${i}`, project_id: 'proj_stream', project: 'stream-proj', key: `BIG-${i}`, title, at: '2026-01-01T00:00:00Z' })
        await new Promise((r) => setImmediate(r))
      }
      expect(serverSide.writableLength).toBeGreaterThanOrEqual(256 * 1024)
      expect(serverSide.writableLength).toBeLessThan(MAX_UNSENT_BYTES)
      expect(getClientCount()).toBe(1)

      const revoked = await fetch(`${baseUrl}/api/tokens/${agent.tokenId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${human.secret}` },
      })
      expect(revoked.status).toBe(200)

      // The client is forgotten at once, and its heartbeat is stopped with it.
      expect(getClientCount()).toBe(0)
      expect(heartbeats.size).toBe(0)

      // It stays stopped: several heartbeat periods pass without a new one.
      await sleep(SHORT_HEARTBEAT_MS * 5)
      expect(heartbeats.size).toBe(0)

      // The end could not be flushed, so the connection is closed once the grace period is over.
      await waitFor(() => serverSide.destroyed, 5000)
      await sleep(SHORT_HEARTBEAT_MS * 3)
    } finally {
      server.off('connection', onConnection)
      client.destroy()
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
