/**
 * selfcheck-required.test.ts — task.selfcheck over MCP when config.yml requires
 * lint and coverage.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { Server } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { mintToken } from '../src/auth/mint.js'
import { insertTask } from '../src/db/repositories/task.js'
import { insertEvidence } from '../src/db/repositories/evidence.js'
import { validateAndChecksumManifest } from '../src/domain/checksum.js'
import { createHttpServer } from '../src/http/server.js'
import { listenLocal } from './listen-local.js'

// The MCP tools read config.yml when loaded: give them one from a temporary folder.
vi.mock('../src/config/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config/index.js')>()
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'selfcheck-config-'))
  const file = join(dir, 'config.yml')
  writeFileSync(file, 'checks:\n  lint:\n    mode: required\n  coverage:\n    mode: required\n    threshold: 70\n')
  const config = actual.loadConfig(file)
  rmSync(dir, { recursive: true })
  return { ...actual, loadConfig: () => config }
})

let db: Db
let server: Server
let client: Client
let runnerId: string

beforeAll(async () => {
  db = openMemoryDb()
  runMigrations(db)
  db.prepare(`INSERT INTO project (id, slug, name) VALUES ('proj_req', 'req', 'Required')`).run()
  runnerId = mintToken(db, 'runner', 'test-runner').tokenId
  const { secret } = mintToken(db, 'self-check', 'test-self-check')
  server = createHttpServer(db)
  const baseUrl = await listenLocal(server)
  client = new Client({ name: 'selfcheck-test', version: '0.0.1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${secret}` } },
    }),
  )
})

afterAll(async () => {
  await client.close().catch(() => {})
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

async function selfcheck(key: string, results: { lint_exit?: number; coverage_pct?: number }) {
  insertTask(db, { id: `task_${key}`, project_id: 'proj_req', key, title: key, body_md: '', state: 'IMPLEMENTED' })
  const manifest_json = '{"files":{}}'
  insertEvidence(db, {
    id: `ev_${key}`, task_id: `task_${key}`, submitted_by_token_id: runnerId,
    build_exit: 0, test_exit: 0, ac_exit: 0, manifest_json,
    manifest_checksum: validateAndChecksumManifest(manifest_json), ...results,
  })
  const res = await client.callTool({ name: 'task.selfcheck', arguments: { project: 'req', key } })
  const { state } = db.prepare(`SELECT state FROM task WHERE id = ?`).get(`task_${key}`) as { state: string }
  return { ...(JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as { success: boolean; reason: string }), state }
}

describe('task.selfcheck with lint and coverage required', () => {
  it.each([
    { name: 'red lint', key: 'L1', results: { lint_exit: 1, coverage_pct: 90 }, reason: /Lint failed/ },
    { name: 'missing lint', key: 'L2', results: { coverage_pct: 90 }, reason: /no lint result/ },
    { name: 'low coverage', key: 'C1', results: { lint_exit: 0, coverage_pct: 69 }, reason: /below required threshold 70%/ },
    { name: 'missing coverage', key: 'C2', results: { lint_exit: 0 }, reason: /no coverage data/ },
  ])('fails on $name', async ({ key, results, reason }) => {
    const res = await selfcheck(key, results)
    expect(res.reason).toMatch(reason)
    expect(res.success).toBe(false)
    expect(res.state).toBe('SELF_CHECK_FAILED')
  })

  it('passes with green lint and enough coverage', async () => {
    const res = await selfcheck('OK', { lint_exit: 0, coverage_pct: 70 })
    expect(res.state).toBe('SELF_CHECK_PASSED')
  })
})
