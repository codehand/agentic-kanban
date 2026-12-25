/**
 * task-remove.test.ts — Remove is a soft delete.
 *
 * Real node:http server + in-memory DB, driven through both transports
 * (JSON API and an MCP SDK client).
 *
 *  (a) a task WITH history (transitions, evidence, comments, gitref) can be
 *      removed, and none of that history is touched;
 *  (b) a removed task is hidden from every list and lookup, in REST and MCP,
 *      including task.next;
 *  (c) its share links stop working;
 *  (d) dependencies: tasks that depended on it are no longer blocked by it,
 *      and it can no longer be chosen as a dependency;
 *  (e) its key stays reserved and cannot be reused;
 *  (f) task payload shapes are unchanged (no new field leaks out);
 *  (g) the migration upgrades an existing database file in place.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { openDatabase, openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { createHttpServer } from '../src/http/server.js'
import { mintToken } from '../src/auth/mint.js'
import { insertProject } from '../src/db/repositories/project.js'
import { insertTransition } from '../src/db/repositories/transition.js'
import { insertEvidence } from '../src/db/repositories/evidence.js'
import { insertComment } from '../src/db/repositories/comment.js'
import { insertGitRef } from '../src/db/repositories/gitref.js'
import { sseBus } from '../src/api/stream.js'

const PROJECT = 'remove-project'
const PROJECT_ID = 'proj_remove'
const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src/db/migrations')

let db: Db
let server: Server
let baseUrl: string
let human: { tokenId: string; secret: string }
let impl: { tokenId: string; secret: string }
let runner: { tokenId: string; secret: string }
let selfCheck: { tokenId: string; secret: string }

beforeAll(async () => {
  db = openMemoryDb()
  runMigrations(db)
  insertProject(db, { id: PROJECT_ID, slug: PROJECT, name: 'Remove project' })
  human = mintToken(db, 'human', 'remove-human')
  impl = mintToken(db, 'implementer', 'remove-impl')
  runner = mintToken(db, 'runner', 'remove-runner')
  selfCheck = mintToken(db, 'self-check', 'remove-self-check')
  server = createHttpServer(db)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  db.close()
})

// Each test works in its own key namespace (history is append-only, so tasks
// cannot be wiped between tests).
let testN = 0
let prefix = ''
const k = (name: string): string => `${prefix}-${name}`
beforeEach(() => {
  testN += 1
  prefix = `R${testN}`
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function api(method: string, path: string, body?: unknown, secret: string = human.secret): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function createTask(name: string, extra: Record<string, unknown> = {}): Promise<{ id: string; key: string }> {
  const res = await api('POST', '/api/tasks', { project: PROJECT, key: k(name), title: `task ${name}`, ...extra })
  expect(res.status).toBe(201)
  const body = (await res.json()) as { task: { id: string; key: string } }
  return body.task
}

/** Give a task the kinds of rows a task that has been worked on accumulates. */
function addHistory(taskId: string): void {
  const n = `${taskId}_${Math.random().toString(36).slice(2, 8)}`
  insertTransition(db, { id: `tr_${n}`, task_id: taskId, from_state: 'TODO', to_state: 'IN_PROGRESS', actor_role: 'implementer', actor_token_id: impl.tokenId })
  insertEvidence(db, { id: `ev_${n}`, task_id: taskId, submitted_by_token_id: runner.tokenId, build_exit: 0, test_exit: 0, ac_exit: 0 })
  insertComment(db, { id: `cm_${n}`, task_id: taskId, author_role: 'implementer', author_token_id: impl.tokenId, kind: 'narrative', body_md: 'worked on it' })
  insertGitRef(db, { id: `ref_${n}`, task_id: taskId, repo: '.', branch: 'fix/x', base_sha: 'a', head_sha: 'b' })
  db.prepare(`UPDATE task SET state = 'IN_PROGRESS' WHERE id = ?`).run(taskId)
}

function historyCounts(taskId: string): Record<string, number> {
  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE task_id = ?`).get(taskId) as { n: number }).n
  return { transition: count('transition'), evidence: count('evidence'), comment: count('comment'), gitref: count('gitref') }
}

function remove(name: string): Promise<Response> {
  return api('POST', `/api/tasks/${k(name)}/remove?project=${PROJECT}`)
}

async function listKeys(query = ''): Promise<string[]> {
  const res = await api('GET', `/api/tasks?project=${PROJECT}${query}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { tasks: Array<{ key: string }> }).tasks.map((t) => t.key)
}

interface ToolResult {
  isError: boolean
  text: string
}

async function withMcp<T>(secret: string, fn: (call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>) => Promise<T>): Promise<T> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${secret}` } },
  })
  const client = new Client({ name: 'remove-test', version: '0.0.1' })
  await client.connect(transport)
  try {
    return await fn(async (name, args) => {
      const res = (await client.callTool({ name, arguments: args })) as { isError?: unknown; content?: unknown }
      const content = Array.isArray(res.content) ? (res.content as Array<{ text?: string }>) : []
      return { isError: res.isError === true, text: content.map((c) => c.text ?? '').join(' ') }
    })
  } finally {
    await client.close()
  }
}

// ---------------------------------------------------------------------------
// (a) history
// ---------------------------------------------------------------------------

describe('(a) removing a task that has history', () => {
  it('succeeds, announces the removal, and leaves every history row in place', async () => {
    const task = await createTask('A')
    addHistory(task.id)
    const before = historyCounts(task.id)
    expect(before).toEqual({ transition: 1, evidence: 1, comment: 1, gitref: 1 })

    const announced = new Promise<{ task_id: string; key: string; project: string }>((resolve) => sseBus.once('removed', resolve))
    const res = await remove('A')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ removed: true, key: k('A') })
    expect(await announced).toMatchObject({ task_id: task.id, key: k('A'), project: PROJECT })

    // The row is kept and marked; nothing that references it was deleted.
    const row = db.prepare(`SELECT state, removed_at FROM task WHERE id = ?`).get(task.id) as { state: string; removed_at: string | null }
    expect(row.state).toBe('IN_PROGRESS')
    expect(row.removed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    expect(historyCounts(task.id)).toEqual(before)
  })

  it('a task without history is removed the same way (row kept, not deleted)', async () => {
    const task = await createTask('A')
    expect((await remove('A')).status).toBe(200)
    const row = db.prepare(`SELECT removed_at FROM task WHERE id = ?`).get(task.id) as { removed_at: string | null } | undefined
    expect(row?.removed_at).toBeTruthy()
  })

  it('removing it a second time → 404 (it is no longer there to remove)', async () => {
    const task = await createTask('A')
    addHistory(task.id)
    expect((await remove('A')).status).toBe(200)
    expect((await remove('A')).status).toBe(404)
  })

  it('still human-only', async () => {
    await createTask('A')
    const res = await api('POST', `/api/tasks/${k('A')}/remove?project=${PROJECT}`, undefined, impl.secret)
    expect(res.status).toBe(403)
    expect(await listKeys()).toContain(k('A'))
  })
})

// ---------------------------------------------------------------------------
// (b) hidden everywhere
// ---------------------------------------------------------------------------

describe('(b) a removed task is hidden from every list and lookup', () => {
  it('JSON API: lists, detail, evidence and every per-task action', async () => {
    const task = await createTask('A')
    await createTask('B')
    addHistory(task.id)
    expect((await remove('A')).status).toBe(200)

    expect(await listKeys()).not.toContain(k('A'))
    expect(await listKeys()).toContain(k('B'))
    expect(await listKeys('&state=IN_PROGRESS')).not.toContain(k('A'))

    const q = `?project=${PROJECT}`
    const gone: Array<[string, string, unknown?]> = [
      ['GET', `/api/tasks/${k('A')}${q}`],
      ['GET', `/api/evidence/${k('A')}${q}`],
      ['PATCH', `/api/tasks/${k('A')}${q}`, { priority: 'P1' }],
      ['POST', `/api/tasks/${k('A')}/approve${q}`, {}],
      ['POST', `/api/tasks/${k('A')}/reject${q}`, { note: 'x' }],
      ['POST', `/api/tasks/${k('A')}/reset${q}`],
      ['POST', `/api/tasks/${k('A')}/comments${q}`, { body_md: 'x' }],
      ['POST', `/api/tasks/${k('A')}/shares${q}`, { token: 'B'.repeat(22), ttl: null }],
    ]
    for (const [method, path, body] of gone) {
      const res = await api(method, path, body)
      expect(`${method} ${path} → ${res.status}`).toBe(`${method} ${path} → 404`)
    }
  })

  it('MCP: task.list, task.get, comment.list, evidence.get, gitref.list and every write tool', async () => {
    const task = await createTask('A')
    await createTask('B')
    addHistory(task.id)
    expect((await remove('A')).status).toBe(200)

    await withMcp(human.secret, async (call) => {
      const list = await call('task.list', { project: PROJECT })
      const keys = (JSON.parse(list.text) as Array<{ key: string }>).map((t) => t.key)
      expect(keys).not.toContain(k('A'))
      expect(keys).toContain(k('B'))

      for (const tool of ['task.get', 'comment.list', 'evidence.get', 'gitref.list', 'task.approve']) {
        const res = await call(tool, { project: PROJECT, key: k('A') })
        expect(`${tool}: ${res.isError}`).toBe(`${tool}: true`)
        expect(res.text).toMatch(/Task not found/)
      }
      const update = await call('task.update', { project: PROJECT, key: k('A'), priority: 'P1' })
      expect(update.isError).toBe(true)
      expect(update.text).toMatch(/Task not found/)
    })

    await withMcp(impl.secret, async (call) => {
      for (const [tool, extra] of [
        ['task.claim', {}],
        ['task.heartbeat', {}],
        ['task.release', {}],
        ['task.transition', { from: 'IN_PROGRESS', to: 'IMPLEMENTED' }],
        ['gitref.set', { repo: '.', branch: 'b', base_sha: 'a', head_sha: 'c' }],
        ['comment.add', { kind: 'narrative', body_md: 'x' }],
      ] as Array<[string, Record<string, unknown>]>) {
        const res = await call(tool, { project: PROJECT, key: k('A'), ...extra })
        expect(`${tool}: ${res.isError}`).toBe(`${tool}: true`)
        expect(res.text).toMatch(/Task not found/)
      }
    })

    await withMcp(runner.secret, async (call) => {
      const res = await call('evidence.submit', { project: PROJECT, key: k('A'), build_exit: 0, test_exit: 0, ac_exit: 0, manifest_json: '{}' })
      expect(res.isError).toBe(true)
      expect(res.text).toMatch(/Task not found/)
    })

    await withMcp(selfCheck.secret, async (call) => {
      const res = await call('task.selfcheck', { project: PROJECT, key: k('A') })
      expect(res.isError).toBe(true)
      expect(res.text).toMatch(/Task not found/)
    })
  })

  it('MCP task.next never offers a removed task', async () => {
    // Fresh project so this test controls which TODO task is the oldest.
    const slug = `${PROJECT}-next-${testN}`
    expect((await api('POST', '/api/projects', { slug, name: slug })).status).toBe(201)
    const mk = async (key: string): Promise<void> => {
      expect((await api('POST', '/api/tasks', { project: slug, key, title: key })).status).toBe(201)
    }
    await mk('NEXT-OLD')
    await new Promise((r) => setTimeout(r, 1100)) // created_at has 1 s resolution
    await mk('NEXT-NEW')

    await withMcp(impl.secret, async (call) => {
      const before = JSON.parse((await call('task.next', { project: slug })).text) as { next: { key: string } | null }
      expect(before.next?.key).toBe('NEXT-OLD')

      expect((await api('POST', `/api/tasks/NEXT-OLD/remove?project=${slug}`)).status).toBe(200)
      const after = JSON.parse((await call('task.next', { project: slug })).text) as { next: { key: string } | null }
      expect(after.next?.key).toBe('NEXT-NEW')

      expect((await api('POST', `/api/tasks/NEXT-NEW/remove?project=${slug}`)).status).toBe(200)
      const none = JSON.parse((await call('task.next', { project: slug })).text) as { next: unknown }
      expect(none.next).toBeNull()
    })
  })
})

// ---------------------------------------------------------------------------
// (c) share links
// ---------------------------------------------------------------------------

describe('(c) share links of a removed task stop working', () => {
  it('the link answers 404 exactly like an unknown link, and its row is gone', async () => {
    const task = await createTask('A')
    addHistory(task.id)
    const token = `${'S'.repeat(20)}${String(testN).padStart(2, '0')}`
    expect((await api('POST', `/api/tasks/${k('A')}/shares?project=${PROJECT}`, { token, ttl: null })).status).toBe(201)
    expect((await fetch(`${baseUrl}/api/share/${token}`)).status).toBe(200) // positive control

    expect((await remove('A')).status).toBe(200)

    const removed = await fetch(`${baseUrl}/api/share/${token}`)
    const unknown = await fetch(`${baseUrl}/api/share/${'U'.repeat(22)}`)
    expect(removed.status).toBe(404)
    expect(await removed.text()).toBe(await unknown.text())
    expect(db.prepare(`SELECT COUNT(*) AS n FROM task_share WHERE task_id = ?`).get(task.id)).toEqual({ n: 0 })
  })
})

// ---------------------------------------------------------------------------
// (d) dependencies
// ---------------------------------------------------------------------------

describe('(d) dependencies of and on a removed task', () => {
  it('a task that depended on the removed task is no longer blocked by it', async () => {
    const dep = await createTask('DEP')
    addHistory(dep.id)
    await createTask('X', { depends_on: [k('DEP')] })

    await withMcp(impl.secret, async (call) => {
      const blocked = await call('task.claim', { project: PROJECT, key: k('X') })
      expect(blocked.isError).toBe(true)
      expect(blocked.text).toMatch(/unmet dependencies/)

      expect((await remove('DEP')).status).toBe(200)

      const detail = (await (await api('GET', `/api/tasks/${k('X')}?project=${PROJECT}`)).json()) as { task: { depends_on: string[] } }
      expect(detail.task.depends_on).toEqual([])
      const viaMcp = JSON.parse((await call('task.get', { project: PROJECT, key: k('X') })).text) as { depends_on: string[] }
      expect(viaMcp.depends_on).toEqual([])

      const claimed = await call('task.claim', { project: PROJECT, key: k('X') })
      expect(claimed.isError).toBe(false)
    })
  })

  it('the removed task\'s own dependency edges are dropped too', async () => {
    await createTask('BASE')
    const mid = await createTask('MID', { depends_on: [k('BASE')] })
    addHistory(mid.id)
    expect((await remove('MID')).status).toBe(200)
    const edges = db
      .prepare(`SELECT COUNT(*) AS n FROM task_dependency WHERE task_id = ? OR depends_on_task_id = ?`)
      .get(mid.id, mid.id)
    expect(edges).toEqual({ n: 0 })
  })

  it('a removed task cannot be chosen as a dependency (create, PATCH, MCP task.update)', async () => {
    const gone = await createTask('GONE')
    addHistory(gone.id)
    await createTask('Y')
    expect((await remove('GONE')).status).toBe(200)

    const create = await api('POST', '/api/tasks', { project: PROJECT, key: k('Z'), title: 'z', depends_on: [k('GONE')] })
    expect(create.status).toBe(400)
    expect(((await create.json()) as { error: string }).error).toMatch(/Dependency not found/)
    expect(await listKeys()).not.toContain(k('Z'))

    const patch = await api('PATCH', `/api/tasks/${k('Y')}?project=${PROJECT}`, { depends_on: [k('GONE')] })
    expect(patch.status).toBe(400)

    await withMcp(human.secret, async (call) => {
      const res = await call('task.update', { project: PROJECT, key: k('Y'), depends_on: [k('GONE')] })
      expect(res.isError).toBe(true)
      expect(res.text).toMatch(/Dependency not found/)
    })
  })
})

// ---------------------------------------------------------------------------
// (e) key reuse
// ---------------------------------------------------------------------------

describe('(e) the key of a removed task stays reserved', () => {
  it('JSON API: creating a task with that key → 409 with a clear reason', async () => {
    const old = await createTask('A')
    addHistory(old.id)
    expect((await remove('A')).status).toBe(200)

    const res = await api('POST', '/api/tasks', { project: PROJECT, key: k('A'), title: 'again' })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toMatch(/removed task.*cannot be reused/)
    expect(await listKeys()).not.toContain(k('A'))
    // The old task's history is still attached to the old row.
    expect(historyCounts(old.id).transition).toBe(1)
  })

  it('MCP task.create: same refusal', async () => {
    await createTask('A')
    expect((await remove('A')).status).toBe(200)
    await withMcp(human.secret, async (call) => {
      const res = await call('task.create', { project: PROJECT, key: k('A'), title: 'again' })
      expect(res.isError).toBe(true)
      expect(res.text).toMatch(/removed task.*cannot be reused/)
    })
  })

  it('the same key in another project is unaffected', async () => {
    await createTask('A')
    expect((await remove('A')).status).toBe(200)
    const slug = `${PROJECT}-other-${testN}`
    expect((await api('POST', '/api/projects', { slug, name: slug })).status).toBe(201)
    expect((await api('POST', '/api/tasks', { project: slug, key: k('A'), title: 'elsewhere' })).status).toBe(201)
  })
})

// ---------------------------------------------------------------------------
// (f) payload shapes
// ---------------------------------------------------------------------------

describe('(f) task payloads do not gain a field', () => {
  it('REST and MCP task objects carry no removal marker', async () => {
    await createTask('A')
    const detail = (await (await api('GET', `/api/tasks/${k('A')}?project=${PROJECT}`)).json()) as { task: Record<string, unknown> }
    expect(Object.keys(detail.task)).not.toContain('removed_at')

    await withMcp(human.secret, async (call) => {
      const created = JSON.parse((await call('task.create', { project: PROJECT, key: k('B'), title: 'b' })).text) as Record<string, unknown>
      expect(Object.keys(created)).toEqual([
        'id', 'project_id', 'key', 'title', 'body_md', 'state', 'allow_no_code_change', 'assignee_token_id',
        'lease_until', 'created_at', 'updated_at', 'priority', 'complexity', 'estimate_hours', 'tags',
        'link_document', 'pr_url',
      ])
      const updated = JSON.parse((await call('task.update', { project: PROJECT, key: k('B'), priority: 'P2' })).text) as Record<string, unknown>
      expect(Object.keys(updated)).not.toContain('removed_at')
      const got = JSON.parse((await call('task.get', { project: PROJECT, key: k('B') })).text) as Record<string, unknown>
      expect(Object.keys(got)).not.toContain('removed_at')
    })
  })
})

// ---------------------------------------------------------------------------
// (g) migration
// ---------------------------------------------------------------------------

describe('(g) the migration upgrades an existing database file', () => {
  /** Build a database file as the previous release left it (migrations up to `last`). */
  function buildOldDatabase(file: string, last: string): void {
    const old = openDatabase(file)
    old.exec(`CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`)
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql') && f <= last).sort()
    for (const f of files) {
      old.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
      old.prepare(`INSERT INTO _migrations (name) VALUES (?)`).run(f)
    }
    old.prepare(`INSERT INTO project (id, slug, name) VALUES ('p_old', 'old', 'Old')`).run()
    old.prepare(`INSERT INTO task (id, project_id, key, title, state) VALUES ('t_old1', 'p_old', 'OLD-1', 'worked on', 'IN_PROGRESS')`).run()
    old.prepare(`INSERT INTO task (id, project_id, key, title) VALUES ('t_old2', 'p_old', 'OLD-2', 'untouched')`).run()
    old.prepare(`INSERT INTO transition (id, task_id, from_state, to_state, actor_role, actor_token_id) VALUES ('tr_old', 't_old1', 'TODO', 'IN_PROGRESS', 'implementer', 'tk_x')`).run()
    old.prepare(`INSERT INTO evidence (id, task_id, submitted_by_token_id, build_exit, test_exit, ac_exit) VALUES ('ev_old', 't_old1', 'tk_x', 0, 0, 0)`).run()
    old.close()
  }

  it('existing rows survive, become "not removed", and soft delete works on the upgraded file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aka-upgrade-'))
    const file = join(dir, 'tasks.db')
    try {
      buildOldDatabase(file, '0007_add_task_share.sql')

      const upgraded = openDatabase(file)
      try {
        const columnsBefore = (upgraded.prepare(`PRAGMA table_info(task)`).all() as Array<{ name: string }>).map((c) => c.name)
        expect(columnsBefore).not.toContain('removed_at')

        runMigrations(upgraded)
        runMigrations(upgraded) // idempotent

        const applied = (upgraded.prepare(`SELECT name FROM _migrations ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name)
        expect(applied).toHaveLength(readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).length)
        expect(applied.at(-1)).toBe('0008_add_task_removed_at.sql')

        const rows = upgraded.prepare(`SELECT key, state, removed_at FROM task ORDER BY key`).all()
        expect(rows).toEqual([
          { key: 'OLD-1', state: 'IN_PROGRESS', removed_at: null },
          { key: 'OLD-2', state: 'TODO', removed_at: null },
        ])
        expect(upgraded.prepare(`SELECT COUNT(*) AS n FROM transition`).get()).toEqual({ n: 1 })
        expect(upgraded.prepare(`SELECT COUNT(*) AS n FROM evidence`).get()).toEqual({ n: 1 })

        // Serve the upgraded file and remove the task that has history.
        const secret = mintToken(upgraded, 'human', 'upgrade-human').secret
        const s = createHttpServer(upgraded)
        await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
        const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
        try {
          const headers = { Authorization: `Bearer ${secret}` }
          const res = await fetch(`${url}/api/tasks/OLD-1/remove?project=old`, { method: 'POST', headers })
          expect(res.status).toBe(200)
          const list = (await (await fetch(`${url}/api/tasks?project=old`, { headers })).json()) as { tasks: Array<{ key: string }> }
          expect(list.tasks.map((t) => t.key)).toEqual(['OLD-2'])
        } finally {
          s.closeAllConnections()
          await new Promise<void>((resolve) => s.close(() => resolve()))
        }
        expect(upgraded.prepare(`SELECT COUNT(*) AS n FROM transition`).get()).toEqual({ n: 1 })
        expect(upgraded.prepare(`SELECT COUNT(*) AS n FROM evidence`).get()).toEqual({ n: 1 })
      } finally {
        upgraded.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
