/**
 * What the JSON API and /mcp take as a request body: its size, its shape, and
 * the verdict of a verdict comment.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { request, type Server } from 'node:http'
import { openMemoryDb } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { createHttpServer } from '../src/http/server.js'
import { mintToken } from '../src/auth/mint.js'
import { insertProject } from '../src/db/repositories/project.js'
import { insertTask } from '../src/db/repositories/task.js'
import { listenLocal } from './listen-local.js'

const LIMIT = 5 * 1024 * 1024

let server: Server
let baseUrl: string
let human: string
let judge: string

const COMMENTS = '/api/tasks/TASK-IN-1/comments?project=input-proj'
const TASK = '/api/tasks/TASK-IN-1?project=input-proj'

beforeAll(async () => {
  const db = openMemoryDb()
  runMigrations(db)
  insertProject(db, { id: 'proj_in', slug: 'input-proj', name: 'Input' })
  insertTask(db, { id: 'task_in_1', project_id: 'proj_in', key: 'TASK-IN-1', title: 't', body_md: '', state: 'SELF_CHECK_PASSED' })
  human = mintToken(db, 'human', 'in-human').secret
  judge = mintToken(db, 'judge', 'in-judge').secret
  server = createHttpServer(db)
  baseUrl = await listenLocal(server)
})

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
})

function headers(secret: string): Record<string, string> {
  return {
    Authorization: `Bearer ${secret}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
}

function send(method: string, path: string, body: string, secret = human) {
  return fetch(`${baseUrl}${path}`, { method, headers: headers(secret), body })
}

/** A JSON object of exactly `bytes` bytes. */
function sized(bytes: number, fields: Record<string, unknown>): string {
  const empty = JSON.stringify({ ...fields, body_md: '' })
  return JSON.stringify({ ...fields, body_md: 'a'.repeat(bytes - empty.length) })
}

/** Sends `body` without ending the request, and returns the status answered meanwhile. */
function statusBeforeEnd(path: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(`${baseUrl}${path}`, { method: 'POST', headers: headers(human) }, (res) => {
      resolve(res.statusCode!)
      req.destroy()
    })
    req.on('error', reject)
    req.write(body)
  })
}

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } },
}

describe('size of a request body', () => {
  it('JSON API: a body of the limit is taken, one byte more is answered 413', async () => {
    expect((await send('POST', COMMENTS, sized(LIMIT, {}))).status).toBe(201)
    expect((await send('POST', COMMENTS, sized(LIMIT + 1, {}))).status).toBe(413)
  })

  it('/mcp: a body of the limit is taken, one byte more is answered 413', async () => {
    const atLimit = JSON.stringify(INITIALIZE).padEnd(LIMIT, ' ')
    const taken = await send('POST', '/mcp', atLimit)
    expect(taken.status).toBe(200)
    await taken.body?.cancel()
    expect((await send('POST', '/mcp', `${atLimit} `)).status).toBe(413)
  })

  it.each([COMMENTS, '/mcp'])('%s: the 413 does not wait for the rest of the body', async (path) => {
    expect(await statusBeforeEnd(path, 'a'.repeat(LIMIT + 1))).toBe(413)
  })
})

describe('shape of a JSON API request body', () => {
  it.each(['7', '"text"', 'true', '[]'])('a body of %s is answered 400', async (body) => {
    expect((await send('PATCH', TASK, body)).status).toBe(400)
    for (const path of [COMMENTS, '/api/tasks', '/api/projects', '/api/tokens']) {
      expect((await send('POST', path, body)).status, path).toBe(400)
    }
  })
})

describe('verdict of a verdict comment', () => {
  it.each(['MAYBE', 'pass', '', null, 1])('%j is answered 400', async (verdict) => {
    const res = await send('POST', COMMENTS, JSON.stringify({ kind: 'verdict', verdict, body_md: 'v' }), judge)
    expect(res.status).toBe(400)
  })

  it.each(['PASS', 'REJECT'])('%s is stored', async (verdict) => {
    const res = await send('POST', COMMENTS, JSON.stringify({ kind: 'verdict', verdict, body_md: 'v' }), judge)
    expect(res.status).toBe(201)
    expect(((await res.json()) as { comment: { verdict: string } }).comment.verdict).toBe(verdict)
  })
})
