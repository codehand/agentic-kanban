/**
 * stream-limit.test.ts — the server bounds the data it keeps queued for one
 * live-update client (MAX_UNSENT_BYTES in api/stream.ts).
 *
 * Real node:http server and real sockets:
 *   - a client that never reads is disconnected once its unsent data passes
 *     the limit — on the next event, or on the next heartbeat when no event
 *     comes — and the server stops queuing for it;
 *   - a client that reads normally stays connected through far more data than
 *     the limit, including one event that is itself larger than the limit;
 *   - a slow client whose unsent data stays under the limit stays connected
 *     and receives everything once it reads again.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import type { Server } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { createHttpServer } from '../src/http/server.js'
import { mintToken } from '../src/auth/mint.js'
import { _clearClients, getClientCount, broadcastCreated, HEARTBEAT_MS, MAX_UNSENT_BYTES } from '../src/api/stream.js'

const KB = 1024
const SHORT_HEARTBEAT_MS = 40

let server: Server
let db: Db
let port: number
let secret: string
const serverSockets: Socket[] = []
const realSetInterval = globalThis.setInterval
const realSetTimeout = globalThis.setTimeout

const sleep = (ms: number): Promise<void> => new Promise((r) => realSetTimeout(r, ms))
const turn = (): Promise<void> => new Promise((r) => setImmediate(r))

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('timeout waiting for condition')
    await sleep(10)
  }
}

beforeAll(async () => {
  db = openMemoryDb()
  runMigrations(db)
  secret = mintToken(db, 'implementer', 'limit-agent').secret
  server = createHttpServer(db)
  server.on('connection', (socket: Socket) => serverSockets.push(socket))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  db.close()
})

beforeEach(() => {
  _clearClients()
  // Run the heartbeat on a short clock.
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) =>
    realSetInterval(fn, ms === HEARTBEAT_MS ? SHORT_HEARTBEAT_MS : ms)) as unknown as typeof setInterval)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * Take the heartbeat off the clock for one test. The functions the server
 * gives to setInterval as heartbeats are returned, for the test to call; the
 * timer itself keeps its real period, which no test reaches. For a test in
 * which a heartbeat at the wrong moment changes the result: the limit is
 * checked before every frame, a heartbeat too, so one that comes while a
 * large event is still unsent disconnects the client.
 */
function heartbeatsByHand(): (() => void)[] {
  const heartbeats: (() => void)[] = []
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
    if (ms === HEARTBEAT_MS) heartbeats.push(fn)
    return realSetInterval(fn, ms)
  }) as unknown as typeof setInterval)
  return heartbeats
}

interface StreamClient {
  socket: Socket
  /** The server's end of this client's connection. */
  serverSide: Socket
  /** Everything the client has read so far. */
  received: () => string
}

/** Open the stream with a raw socket. `read: false` = a client that never reads. */
async function openStream(read: boolean): Promise<StreamClient> {
  const socket = connect(port, '127.0.0.1')
  socket.on('error', () => {}) // the server closing the connection is an expected ending
  await new Promise<void>((resolve) => socket.once('connect', resolve))
  let buf = ''
  socket.on('data', (chunk: Buffer) => {
    buf += chunk.toString('latin1')
  })
  if (!read) socket.pause()
  const before = getClientCount()
  socket.write(`GET /api/stream HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${secret}\r\n\r\n`)
  await waitFor(() => getClientCount() === before + 1)
  const serverSide = serverSockets.find((s) => s.remotePort === socket.localPort)!
  expect(serverSide).toBeDefined()
  return { socket, serverSide, received: () => buf }
}

let seq = 0
function emit(titleBytes: number, key = `E-${++seq}`): void {
  broadcastCreated({
    task_id: `t_${key}`,
    project_id: 'proj_limit',
    project: 'limit-proj',
    key,
    title: 'x'.repeat(titleBytes),
    at: '2026-01-01T00:00:00Z',
  })
}

describe('a client that never reads', () => {
  it('is disconnected once its unsent data passes the limit, and nothing more is queued for it', async () => {
    const client = await openStream(false)
    try {
      const EVENT = 64 * KB
      let maxUnsent = 0
      let sentWhileWaiting = 0
      // Up to 128 MB of events; the loop turns between events like separate
      // requests would. The connection's own buffers fill first (how much they
      // take depends on the platform); only then does data wait on the server.
      for (let i = 0; i < 2000 && getClientCount() === 1; i++) {
        const waiting = client.serverSide.writableLength // left unsent by the earlier events
        emit(EVENT)
        if (waiting > 0) sentWhileWaiting += EVENT
        maxUnsent = Math.max(maxUnsent, client.serverSide.writableLength)
        await turn()
      }

      expect(getClientCount()).toBe(0)
      await waitFor(() => client.serverSide.destroyed)
      // The queue never grew past the limit by more than the event that crossed it…
      expect(maxUnsent).toBeGreaterThan(MAX_UNSENT_BYTES)
      expect(maxUnsent).toBeLessThanOrEqual(MAX_UNSENT_BYTES + 2 * EVENT)
      // …and the server stopped as soon as it was passed.
      expect(sentWhileWaiting).toBeLessThanOrEqual(MAX_UNSENT_BYTES + 2 * EVENT)
      // Later events are not queued for the dropped client.
      const afterDrop = client.serverSide.writableLength
      emit(EVENT)
      await turn()
      expect(client.serverSide.writableLength).toBe(afterDrop)
    } finally {
      client.socket.destroy()
    }
  })

  it('is disconnected at the next heartbeat when it is past the limit and no further event comes', async () => {
    // On a clock, a heartbeat could come between the oversized event and the
    // check that the client is still connected after it.
    const heartbeats = heartbeatsByHand()
    const client = await openStream(false)
    try {
      expect(heartbeats).toHaveLength(1)
      // Fill the connection's own buffers until data starts to wait on the server…
      for (let i = 0; i < 8000 && client.serverSide.writableLength === 0; i++) {
        emit(16 * KB)
        await turn()
      }
      expect(client.serverSide.writableLength).toBeGreaterThan(0)
      expect(client.serverSide.writableLength).toBeLessThan(MAX_UNSENT_BYTES)
      // …then one event larger than the limit: it is written (the client was
      // under the limit before it) and then sits in the queue. No event follows.
      emit(2 * MAX_UNSENT_BYTES)
      await turn()
      expect(client.serverSide.writableLength).toBeGreaterThan(MAX_UNSENT_BYTES)
      expect(getClientCount()).toBe(1)

      heartbeats[0]()
      expect(getClientCount()).toBe(0)
      await waitFor(() => client.serverSide.destroyed)
    } finally {
      client.socket.destroy()
    }
  })
})

describe('clients that keep up stay connected', () => {
  it('a normal client receives far more than the limit, including one event larger than the limit', async () => {
    // On a clock, a heartbeat could come while the large event is still unsent.
    const heartbeats = heartbeatsByHand()
    const client = await openStream(true)
    try {
      expect(heartbeats).toHaveLength(1)
      // 4 MB in 32 KB events, a few per loop turn, and a heartbeat among them.
      for (let i = 0; i < 128; i++) {
        emit(32 * KB)
        if (i % 4 === 3) await sleep(2)
        if (i === 63) heartbeats[0]()
      }
      // One single event of 1.5 x the limit. The client takes it; then
      // heartbeats, and normal traffic again.
      emit(MAX_UNSENT_BYTES + MAX_UNSENT_BYTES / 2, 'BIG-ONE')
      expect(getClientCount()).toBe(1)
      await waitFor(() => client.serverSide.writableLength === 0)
      heartbeats[0]()
      heartbeats[0]()
      for (let i = 0; i < 20; i++) {
        emit(200)
        await turn()
      }
      emit(200, 'LAST-NORMAL')

      await waitFor(() => client.received().includes('"key":"LAST-NORMAL"'))
      expect(client.received()).toContain('"key":"BIG-ONE"')
      expect(client.received().split(':heartbeat').length - 1).toBe(3)
      expect(getClientCount()).toBe(1)
      expect(client.serverSide.destroyed).toBe(false)
    } finally {
      client.socket.destroy()
    }
  })

  it('a slow client whose unsent data stays under the limit is kept, and gets everything when it reads again', async () => {
    const client = await openStream(false) // not reading for now
    try {
      // Queue events until some data is waiting on the server, but well under the limit.
      const TARGET = 256 * KB
      for (let i = 0; i < 8000 && client.serverSide.writableLength < TARGET; i++) {
        emit(16 * KB)
        await turn()
      }
      const unsent = client.serverSide.writableLength
      expect(unsent).toBeGreaterThanOrEqual(TARGET)
      expect(unsent).toBeLessThan(MAX_UNSENT_BYTES / 2)

      // Heartbeats and ordinary events keep flowing to it; it is not dropped.
      await sleep(SHORT_HEARTBEAT_MS * 6)
      for (let i = 0; i < 20; i++) {
        emit(200)
        await turn()
      }
      emit(200, 'LAST-SLOW')
      expect(getClientCount()).toBe(1)
      expect(client.serverSide.destroyed).toBe(false)

      // It starts reading again and receives the whole backlog.
      client.socket.resume()
      await waitFor(() => client.received().includes('"key":"LAST-SLOW"'))
      expect(client.received()).toContain(':heartbeat')
      expect(getClientCount()).toBe(1)
      await waitFor(() => client.serverSide.writableLength === 0)
    } finally {
      client.socket.destroy()
    }
  })
})
