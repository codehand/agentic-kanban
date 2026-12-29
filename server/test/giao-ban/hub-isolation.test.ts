/**
 * hub-isolation.test.ts — what the Giao ban board reads must never leave
 * through the Task Hub.
 *
 * The hub answers on the network. Its share links (GET /api/share/:token,
 * /s/:token) need no login, and its event stream (GET /api/stream) pushes to
 * every signed-in client. The board shows private work items and is for this
 * Mac only, so its data must not reach either.
 *
 *  1. By construction: the board is a set of modules of its own. It imports
 *     nothing of the hub but the logger and the request guard (so no
 *     database, no stream, no share code), and no hub module imports it.
 *  2. In a running process: with a hub up, a share link open and a client on
 *     the stream, a board that reads and serves items marked with a sentinel
 *     leaves no trace of it in the stream, on the event bus, in the share
 *     answer or in any hub page — and the hub has no route for the board.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { openMemoryDb, type Db } from '../../src/db/connection.js'
import { runMigrations } from '../../src/db/migrate.js'
import { createHttpServer } from '../../src/http/server.js'
import { mintToken } from '../../src/auth/mint.js'
import { insertProject } from '../../src/db/repositories/project.js'
import { insertTask } from '../../src/db/repositories/task.js'
import { _clearClients, broadcastCreated, sseBus } from '../../src/api/stream.js'
import { createBoard, type Board } from '../../src/giao-ban/board.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import { createProjects } from '../../src/giao-ban/projects.js'
import type { BoardSource } from '../../src/giao-ban/source.js'

const SRC = fileURLToPath(new URL('../../src', import.meta.url))
const ROOT = resolve(SRC, '../..')

/** Every .ts file under a directory. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : []
  })
}

/** What a file imports, as written: 'node:fs', './board.js', 'better-sqlite3'… (type-only imports too). */
function imports(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  return [...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!)
}

/** A relative import of a source file → that file's path under server/src (with '/' separators). */
function target(file: string, specifier: string): string {
  return relative(SRC, resolve(dirname(file), specifier)).replace(/\\/g, '/').replace(/\.js$/, '.ts')
}

describe('the board is built apart from the hub', () => {
  const boardFiles = sources(join(SRC, 'giao-ban'))
  const hubFiles = sources(SRC).filter((file) => !boardFiles.includes(file))

  it('imports only Node itself, its own files, the logger and the request guard', () => {
    expect(boardFiles.length).toBeGreaterThanOrEqual(5)
    for (const file of boardFiles) {
      for (const specifier of imports(file)) {
        if (specifier.startsWith('node:')) continue
        expect(specifier.startsWith('.'), `${file} imports the package ${specifier}`).toBe(true)
        const to = target(file, specifier)
        expect(
          to.startsWith('giao-ban/') || to === 'logger.ts' || to === 'http/guard.ts',
          `${file} imports ${to}`,
        ).toBe(true)
      }
    }
  })

  it('so nothing it loads is the database, the stream or the share code', () => {
    // Follow every import from the entry point, through the two hub files too.
    const seen = new Set<string>()
    const packages = new Set<string>()
    const walk = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      for (const specifier of imports(join(SRC, file))) {
        if (specifier.startsWith('.')) walk(target(join(SRC, file), specifier))
        else if (!specifier.startsWith('node:')) packages.add(specifier)
      }
    }
    walk('giao-ban/main.ts')
    expect([...seen].filter((file) => !file.startsWith('giao-ban/')).sort()).toEqual(['http/guard.ts', 'logger.ts'])
    expect([...packages]).toEqual(['pino']) // not better-sqlite3: the board runs where that cannot be built
  })

  it('and no hub module imports the board', () => {
    expect(hubFiles.length).toBeGreaterThan(30)
    for (const file of hubFiles) {
      for (const specifier of imports(file)) {
        expect(specifier.includes('giao-ban'), `${file} imports ${specifier}`).toBe(false)
      }
    }
    // The hub serves design-system/ to anyone who can reach it: the board's page is not in there.
    expect(readdirSync(join(ROOT, 'design-system')).filter((name) => /giao-ban|^board\./.test(name))).toEqual([])
  })
})

describe('a board at work next to a running hub', () => {
  const SENTINEL = `sentinel-${randomBytes(8).toString('hex')}`
  const source: BoardSource = {
    listBots: async () => ({
      bots: [{ id: 'bot-1', name: `Mai ${SENTINEL}`, machine: { name: `Máy ${SENTINEL}`, on: 'May Phu' } }],
      away: [`Máy xa ${SENTINEL}`],
    }),
    listItems: async () => [
      {
        id: `item-${SENTINEL}`,
        number: 54,
        title: `Việc riêng ${SENTINEL}`,
        status: 'needs_you',
        line: `Câu hỏi ${SENTINEL}?`,
        project: `du-an-${SENTINEL}`,
        repos: [`kho-${SENTINEL}`], // the project of the view by project is made of it
        workers: [],
        note: `Đợi ${SENTINEL} 3/1`,
        wakes: [],
        report: false,
        ask: null,
        updatedAt: Date.now(),
        closedAt: null,
      },
    ],
  }

  let db: Db
  let hub: Server
  let hubUrl: string
  let boardServer: Server
  let boardUrl: string
  let board: Board
  let secret: string
  const shareToken = randomBytes(16).toString('base64url')
  const busEvents: unknown[] = []
  const onBus = (event: unknown) => busEvents.push(event)
  const stream = { text: '', stop: () => {} }

  beforeAll(async () => {
    _clearClients()
    db = openMemoryDb()
    runMigrations(db)
    insertProject(db, { id: 'proj_hub', slug: 'hub-proj', name: 'Hub project' })
    insertTask(db, { id: 'task_H1', project_id: 'proj_hub', key: 'H-1', title: 'A hub task', body_md: 'Hub spec' })
    secret = mintToken(db, 'human', 'human').secret
    hub = createHttpServer(db)
    await new Promise<void>((done) => hub.listen(0, '127.0.0.1', done))
    hubUrl = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`

    // A share link without login, and a signed-in client on the event stream.
    const shared = await fetch(`${hubUrl}/api/tasks/H-1/shares?project=hub-proj`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ token: shareToken, ttl: 300 }),
    })
    expect(shared.status).toBe(201)
    for (const name of ['created', 'transition', 'removed']) sseBus.on(name, onBus)
    const abort = new AbortController()
    stream.stop = () => abort.abort()
    const res = await fetch(`${hubUrl}/api/stream`, { headers: { Authorization: `Bearer ${secret}` }, signal: abort.signal })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    void (async () => {
      const decoder = new TextDecoder()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          stream.text += decoder.decode(value, { stream: true })
        }
      } catch {
        // ended by the test
      }
    })()

    board = createBoard({ source, projects: createProjects({ source: { workerPlace: async () => null } }), pollMs: 10 })
    boardServer = await startBoardServer({ port: 0, webDir: join(ROOT, 'giao-ban'), snapshot: board.snapshot })
    boardUrl = `http://127.0.0.1:${(boardServer.address() as AddressInfo).port}`
    board.start()
  })

  afterAll(async () => {
    board.stop()
    stream.stop()
    for (const name of ['created', 'transition', 'removed']) sseBus.off(name, onBus)
    for (const server of [boardServer, hub]) {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
    db.close()
  })

  it('keeps what it reads out of the stream, the event bus, the share link and the hub pages', async () => {
    // The board has read the marked items several times over, and serves them itself.
    await expect
      .poll(async () => (await (await fetch(`${boardUrl}/api/board`)).text()).split(SENTINEL).length - 1, { timeout: 5000 })
      .toBeGreaterThanOrEqual(9) // its project among them, on the item and as a section
    await new Promise((done) => setTimeout(done, 100))

    // The stream is alive: an event of the hub itself comes through…
    broadcastCreated({ task_id: 'task_H2', project_id: 'proj_hub', project: 'hub-proj', key: 'H-2', title: 'A second hub task', at: '2026-01-01T00:00:00Z' })
    await expect.poll(() => stream.text, { timeout: 5000 }).toContain('"key":"H-2"')
    // …and it is the only thing that was pushed.
    expect(stream.text).not.toContain(SENTINEL)
    expect(stream.text.match(/^event: .*$/gm)).toEqual(['event: connected', 'event: created'])
    expect(busEvents).toHaveLength(1)
    expect(JSON.stringify(busEvents)).not.toContain(SENTINEL)

    // The share link, which needs no login, still shows its own task and nothing of the board.
    for (const path of [`/api/share/${shareToken}`, `/s/${shareToken}`]) {
      const res = await fetch(hubUrl + path)
      expect([path, res.status]).toEqual([path, 200])
      const text = await res.text()
      expect(text).not.toContain(SENTINEL)
      expect(text).not.toMatch(/Giao ban|\/api\/board/)
    }
    expect(await (await fetch(`${hubUrl}/api/share/${shareToken}`)).text()).toContain('A hub task')
  })

  it('has no route of the board on the hub, with or without a login', async () => {
    for (const headers of [{}, { Authorization: `Bearer ${secret}` }]) {
      for (const path of ['/api/board', '/api/giao-ban', '/board.js', '/board.css', '/giao-ban/board.js']) {
        const res = await fetch(hubUrl + path, { headers })
        expect([path, res.status === 401 || res.status === 404]).toEqual([path, true])
        expect(await res.text()).not.toContain(SENTINEL)
      }
    }
    // Whatever page the hub serves at its root, it is its own, not the board's.
    const root = await (await fetch(hubUrl + '/')).text()
    expect(root).not.toMatch(/Giao ban|\/api\/board/)
    expect(root).not.toContain(SENTINEL)
  })
})
