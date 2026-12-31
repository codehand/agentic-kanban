/**
 * workflow-guards.test.ts — rules of the task lifecycle and of bearer tokens,
 * checked through the real HTTP and MCP routes on a temporary database.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { request, type Server } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { mintToken, type Role } from '../src/auth/mint.js'
import { bootstrapAdminToken } from '../src/auth/bootstrap.js'
import { insertTask } from '../src/db/repositories/task.js'
import { insertEvidence } from '../src/db/repositories/evidence.js'
import { createHttpServer } from '../src/http/server.js'
import { listenLocal } from './listen-local.js'

const PROJECT = 'guards'
const PROJECT_ID = 'proj_guards'

let db: Db
let server: Server
let baseUrl: string
let human: Agent
let implementer: Agent
let otherImplementer: Agent
let selfCheck: Agent
let judge: Agent
let runner: Agent

interface Agent {
  id: string
  secret: string
  client: Client
  transport: StreamableHTTPClientTransport
}

async function agent(role: Role): Promise<Agent> {
  const { tokenId, secret } = mintToken(db, role, `test-${role}`)
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${secret}` } },
  })
  const client = new Client({ name: 'guards-test', version: '0.0.1' })
  await client.connect(transport)
  return { id: tokenId, secret, client, transport }
}

async function call(who: Agent, tool: string, args: Record<string, unknown>): Promise<{ error: boolean; text: string }> {
  const res = await who.client.callTool({ name: tool, arguments: { project: PROJECT, ...args } })
  const text = (res.content as Array<{ text: string }>).map((c) => c.text).join(' ')
  return { error: res.isError === true, text }
}

async function ok(who: Agent, tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await call(who, tool, args)
  expect(res.error, `${tool}: ${res.text}`).toBe(false)
  return res.text
}

function api(who: { secret: string }, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${who.secret}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function taskRow(key: string): { id: string; state: string; assignee_token_id: string | null } {
  return db.prepare(`SELECT id, state, assignee_token_id FROM task WHERE key = ?`).get(key) as never
}

const move = (who: Agent, key: string, from: string, to: string) => call(who, 'task.transition', { key, from, to })

const gitref = (who: Agent, key: string, head: string, extra: Record<string, unknown> = {}) =>
  call(who, 'gitref.set', { key, repo: 'main', branch: 'fix/x', base_sha: 'base', head_sha: head, ...extra })

const submit = (key: string, exit: number) =>
  ok(runner, 'evidence.submit', { key, build_exit: exit, test_exit: exit, ac_exit: exit, manifest_json: '{"files":{}}' })

const verdictPass = (key: string) => ok(judge, 'comment.add', { key, kind: 'verdict', verdict: 'PASS' })

/** TODO (or IN_PROGRESS) → IMPLEMENTED with the given commit. */
async function implement(key: string, head: string): Promise<void> {
  if (taskRow(key).state === 'TODO') {
    await ok(implementer, 'task.claim', { key })
    expect((await move(implementer, key, 'TODO', 'IN_PROGRESS')).error).toBe(false)
  }
  expect((await gitref(implementer, key, head)).error).toBe(false)
  expect((await move(implementer, key, 'IN_PROGRESS', 'IMPLEMENTED')).error).toBe(false)
}

/**
 * Send a POST with only half of its body, and wait until the server has
 * accepted the token. `finish` sends the rest and resolves with the status.
 */
async function halfSent(
  who: { id: string; secret: string },
  path: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<{ finish: () => Promise<number> }> {
  db.prepare(`UPDATE token SET last_used_at = NULL WHERE id = ?`).run(who.id)
  const req = request(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${who.secret}`,
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)),
      ...headers,
    },
  })
  const status = new Promise<number>((resolve, reject) => {
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode!)
    })
    req.on('error', reject)
  })
  req.write(body.slice(0, 2))
  await expect
    .poll(() => (db.prepare(`SELECT last_used_at FROM token WHERE id = ?`).get(who.id) as { last_used_at: string | null }).last_used_at)
    .not.toBeNull()
  return {
    finish: () => {
      req.end(body.slice(2))
      return status
    },
  }
}

function seed(key: string, state: string): void {
  insertTask(db, { id: `task_${key}`, project_id: PROJECT_ID, key, title: key, body_md: '', state })
}

beforeAll(async () => {
  db = openMemoryDb()
  runMigrations(db)
  db.prepare(`INSERT INTO project (id, slug, name) VALUES (?, ?, 'Guards')`).run(PROJECT_ID, PROJECT)
  server = createHttpServer(db)
  baseUrl = await listenLocal(server)
  human = await agent('human')
  implementer = await agent('implementer')
  otherImplementer = await agent('implementer')
  selfCheck = await agent('self-check')
  judge = await agent('judge')
  runner = await agent('runner')
})

afterAll(async () => {
  for (const a of [human, implementer, otherImplementer, selfCheck, judge, runner]) {
    await a.client.close().catch(() => {})
  }
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('evidence and verdicts', () => {
  it('leaves the self-check decision to task.selfcheck', async () => {
    await ok(human, 'task.create', { key: 'SC', title: 'SC' })
    await implement('SC', 'h1')
    await submit('SC', 1)
    for (const to of ['SELF_CHECK_PASSED', 'SELF_CHECK_FAILED']) {
      const res = await move(selfCheck, 'SC', 'IMPLEMENTED', to)
      expect(res.text).toMatch(/task\.selfcheck/)
    }
    expect(taskRow('SC').state).toBe('IMPLEMENTED')
  })

  it('compares the stored manifest checksum at the judge step', async () => {
    await ok(human, 'task.create', { key: 'SUM', title: 'SUM' })
    await implement('SUM', 'h1')
    await submit('SUM', 0)
    await ok(selfCheck, 'task.selfcheck', { key: 'SUM' })
    insertEvidence(db, {
      id: 'ev_other_sum', task_id: taskRow('SUM').id, submitted_by_token_id: runner.id,
      build_exit: 0, test_exit: 0, ac_exit: 0, manifest_json: '{"files":{}}', manifest_checksum: 'not-its-sum',
    })
    await verdictPass('SUM')
    const res = await move(judge, 'SUM', 'SELF_CHECK_PASSED', 'JUDGE_PASSED')
    expect(res.text).toMatch(/checksum/i)
    expect(taskRow('SUM').state).toBe('SELF_CHECK_PASSED')
  })

  it('counts only evidence and verdicts of the current round after rework', async () => {
    await ok(human, 'task.create', { key: 'RW', title: 'RW' })
    await implement('RW', 'h1')
    await submit('RW', 0)
    await ok(selfCheck, 'task.selfcheck', { key: 'RW' })
    await verdictPass('RW')
    expect((await move(judge, 'RW', 'SELF_CHECK_PASSED', 'JUDGE_PASSED')).error).toBe(false)
    expect((await api(human, 'POST', `/api/tasks/RW/reject?project=${PROJECT}`, { note: 'again' })).status).toBe(200)
    // Stored times have a resolution of one second.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    expect((await move(implementer, 'RW', 'JUDGE_REJECTED', 'IN_PROGRESS')).error).toBe(false)
    await implement('RW', 'h2')

    expect(await ok(selfCheck, 'task.selfcheck', { key: 'RW' })).toMatch(/No evidence/)
    expect(taskRow('RW').state).toBe('IMPLEMENTED')

    await submit('RW', 0)
    await ok(selfCheck, 'task.selfcheck', { key: 'RW' })
    const early = await move(judge, 'RW', 'SELF_CHECK_PASSED', 'JUDGE_PASSED')
    expect(early.text).toMatch(/verdict/)
    await verdictPass('RW')
    expect((await move(judge, 'RW', 'SELF_CHECK_PASSED', 'JUDGE_PASSED')).error).toBe(false)
  })
})

describe('gitref.set', () => {
  it('takes head_sha only in IN_PROGRESS from the lease holder', async () => {
    await ok(human, 'task.create', { key: 'REF', title: 'REF' })
    await ok(implementer, 'task.claim', { key: 'REF' })
    expect((await gitref(implementer, 'REF', 'h1')).error).toBe(true) // still TODO
    await move(implementer, 'REF', 'TODO', 'IN_PROGRESS')
    expect((await gitref(otherImplementer, 'REF', 'h1')).error).toBe(true)
    await implement('REF', 'h1')

    expect((await gitref(implementer, 'REF', 'h2')).error).toBe(true)
    expect((await gitref(implementer, 'REF', 'h2', { repo: 'second' })).error).toBe(true)
    // The merge request may still be recorded, the judged commit unchanged.
    const res = await gitref(implementer, 'REF', 'h1', { mr_url: 'https://git.example.com/pr/1', mr_state: 'open' })
    expect(res.error).toBe(false)
    expect(db.prepare(`SELECT head_sha, mr_state FROM gitref WHERE task_id = ?`).all(taskRow('REF').id))
      .toEqual([{ head_sha: 'h1', mr_state: 'open' }])
  })
})

describe('task.selfcheck', () => {
  it('passes with red lint and no coverage under the default optional checks', async () => {
    await ok(human, 'task.create', { key: 'OPT', title: 'OPT' })
    await implement('OPT', 'h1')
    await ok(runner, 'evidence.submit', {
      key: 'OPT', build_exit: 0, test_exit: 0, ac_exit: 0, lint_exit: 1, manifest_json: '{"files":{}}',
    })
    await ok(selfCheck, 'task.selfcheck', { key: 'OPT' })
    expect(taskRow('OPT').state).toBe('SELF_CHECK_PASSED')
  })

  it('leaves a task with an unmet dependency IMPLEMENTED', async () => {
    await ok(human, 'task.create', { key: 'DEP', title: 'DEP' })
    seed('WAIT', 'IMPLEMENTED')
    await ok(human, 'task.update', { key: 'WAIT', depends_on: ['DEP'] })
    await submit('WAIT', 0)
    const res = await call(selfCheck, 'task.selfcheck', { key: 'WAIT' })
    expect(res.text).toMatch(/Task WAIT is blocked by unmet dependencies: DEP/)
    expect(res.error).toBe(true)
    expect(taskRow('WAIT').state).toBe('IMPLEMENTED')
  })
})

describe('depends_on', () => {
  it('lets only the human role remove entries', async () => {
    await ok(human, 'task.create', { key: 'D1', title: 'D1' })
    await ok(human, 'task.create', { key: 'D2', title: 'D2' })
    await ok(human, 'task.create', { key: 'D3', title: 'D3', depends_on: ['D1'] })
    const path = `/api/tasks/D3?project=${PROJECT}`
    const list = async () =>
      ((await (await api(human, 'GET', path)).json()) as { task: { depends_on: string[] } }).task.depends_on.sort()

    expect((await call(implementer, 'task.update', { key: 'D3', depends_on: [] })).error).toBe(true)
    expect((await api(implementer, 'PATCH', path, { depends_on: ['D2'] })).status).toBe(403)
    expect(await list()).toEqual(['D1'])

    await ok(implementer, 'task.update', { key: 'D3', depends_on: ['D1', 'D2'] })
    // A removed task is no longer listed, so a later update may leave it out.
    expect((await api(human, 'POST', `/api/tasks/D1/remove?project=${PROJECT}`)).status).toBe(200)
    expect((await api(implementer, 'PATCH', path, { depends_on: ['D2'] })).status).toBe(200)
    await ok(human, 'task.update', { key: 'D3', depends_on: [] })
    expect(await list()).toEqual([])
  })
})

describe('tokens and request bodies', () => {
  it('keeps a revoked admin token revoked across a restart', async () => {
    const secret = 'bootstrap-secret-for-this-test'
    const { tokenId } = bootstrapAdminToken(db, secret)
    expect((await api({ secret }, 'GET', '/api/projects')).status).toBe(200)
    expect((await api(human, 'DELETE', `/api/tokens/${tokenId}`)).status).toBe(200)

    expect(bootstrapAdminToken(db, secret).created).toBe(false)
    expect((await api({ secret }, 'GET', '/api/projects')).status).toBe(401)
  })

  it('authenticates a JSON API request after its body has arrived', async () => {
    seed('BODY1', 'JUDGE_PASSED')
    const { tokenId: id, secret } = mintToken(db, 'human', 'short-lived')
    const pending = await halfSent({ id, secret }, `/api/tasks/BODY1/approve?project=${PROJECT}`, '{"note":"ok"}')
    expect((await api(human, 'DELETE', `/api/tokens/${id}`)).status).toBe(200)

    expect(await pending.finish()).toBe(401)
    expect(taskRow('BODY1').state).toBe('JUDGE_PASSED')
  })

  it('authenticates an MCP request after its body has arrived', async () => {
    seed('BODY2', 'TODO')
    const who = await agent('implementer')
    const message = JSON.stringify({
      jsonrpc: '2.0', id: 99, method: 'tools/call',
      params: { name: 'task.claim', arguments: { project: PROJECT, key: 'BODY2' } },
    })
    const pending = await halfSent(who, '/mcp', message, {
      Accept: 'application/json, text/event-stream',
      'Mcp-Session-Id': who.transport.sessionId!,
    })
    expect((await api(human, 'DELETE', `/api/tokens/${who.id}`)).status).toBe(200)

    expect(await pending.finish()).toBe(401)
    expect(taskRow('BODY2').assignee_token_id).toBeNull()
  })

  it.each([
    { slow: 'approve', first: 'reject', result: 'JUDGE_REJECTED' },
    { slow: 'reject', first: 'approve', result: 'DONE' },
  ])('decides $slow on the task state after its body has arrived', async ({ slow, first, result }) => {
    const key = `LATE-${slow}`
    seed(key, 'JUDGE_PASSED')
    const pending = await halfSent(human, `/api/tasks/${key}/${slow}?project=${PROJECT}`, '{"note":"late"}')
    expect((await api(human, 'POST', `/api/tasks/${key}/${first}?project=${PROJECT}`, { note: 'first' })).status).toBe(200)

    expect(await pending.finish()).toBe(409)
    expect(taskRow(key).state).toBe(result)
  })
})
