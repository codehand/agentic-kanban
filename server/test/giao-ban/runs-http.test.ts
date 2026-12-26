/**
 * runs-http.test.ts — the numbers of the runs, from a made-up other machine
 * through the real reader, keeper, detail and HTTP server of the board, with
 * the made-up `orca` command giving the links of the cards.
 *
 *  - a card gets its own runs with `GET /api/item`, and its links to them are
 *    not given as links as well;
 *  - the page is never given the list: a run of another card, or of no card,
 *    is in no byte the server answers; an item that is not on the board gets
 *    `404`, with or without runs;
 *  - nothing secret leaves the server: a string in a token shape in a title,
 *    a name or an address of the other machine is masked or left out, and
 *    the address the numbers are read at is in no answer and in no log;
 *  - the board's doors are as they were: the same policy for the page, GET
 *    and HEAD only, and the other machine is asked by the server alone;
 *  - when that machine stops answering, the card keeps its numbers and says
 *    so.
 *
 * All names, titles and tokens are invented.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { createBoard, type Board } from '../../src/giao-ban/board.js'
import { createDetail, type ItemAnswer } from '../../src/giao-ban/detail.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import { MASK } from '../../src/giao-ban/mask.js'
import { createOrcaSource, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import { createRuns, type Runs } from '../../src/giao-ban/runs.js'
import { readRuns } from '../../src/giao-ban/runs-source.js'
import { makeFakeOrca, item, entry, type FakeOrca } from './fake-orca.js'
import { answer, at, run, running, runId, runUrl, taskId, taskLink, type Row } from './made-up-runs.js'
import { token } from './made-up-tokens.js'

const WEB_DIR = fileURLToPath(new URL('../../../giao-ban', import.meta.url))
const MAI = '["","bot-1"]'
const SECRET = { title: token('tieude'), by: token('nguoiduyet'), name: token('tenphan'), url: token('diachi') }
/** A run of no card, and one of a card that is not on the board: neither may ever be sent. */
const NOT_SENT = ['Lượt của thẻ khác', 'Lượt không thuộc thẻ nào', 'Lượt của việc đã huỷ']

let fake: FakeOrca
let source: OrcaSource
let board: Board
let runs: Runs
let server: Server
let machine: Server
let port: number
const machineAsked: string[] = []
let machineAnswers: Row | null
const logged: string[] = []

const get = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init)
const itemOf = async (id: string): Promise<ItemAnswer> => (await get(`/api/item?${new URLSearchParams({ bot: MAI, id })}`)).json()

beforeAll(async () => {
  machineAnswers = answer(
    [
      run(5, { title: NOT_SENT[2] }),
      run(4, { title: NOT_SENT[1] }),
      run(3, { title: NOT_SENT[0] }),
      running(2, 'test', 50, { title: `Chạy với khoá ${SECRET.title}`, url: `http://localhost:1234/executions/${runId(2)}?token=${SECRET.url}` }),
      run(1, { title: 'Lượt một', log: [{ at: at(58), kind: 'approved', by: `ana ${SECRET.by}` }, { at: at(40), kind: 'started' }] }),
    ],
    { name: `lò rèn ${SECRET.name}` },
  )
  machine = createServer((req, res) => {
    machineAsked.push(`${req.method} ${req.url}`)
    if (machineAnswers === null) return void req.socket.destroy()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(machineAnswers))
  })
  await new Promise<void>((done) => machine.listen(0, '127.0.0.1', done))

  const link = (address: string) => ({ kind: 'url', ref: address })
  fake = makeFakeOrca({
    bots: [{ id: 'bot-1', name: 'Mai' }],
    items: {
      '|Mai': [
        item({ uid: 'item-a', title: 'Việc có hai lượt', links: [link(taskLink(1)), link('https://example.org/so-tay/ban-ve'), link(runUrl(2))] }),
        item({ uid: 'item-b', title: 'Việc có một lượt', links: [link(taskLink(3))] }),
        item({ uid: 'item-plain', title: 'Việc không có lượt nào', links: [link('https://example.org/so-tay/ban-ve')] }),
        item({ uid: 'item-off', title: 'Việc đã huỷ', status: 'canceled', links: [link(taskLink(5))] }),
      ],
    },
    events: {
      '|item-a': [
        entry('made', { title: 'x', status: 'planned', doneMeans: 'y', links: ['url:https://example.org/so-tay/ban-ve'] }),
        entry('linked', { links: [`url:${taskLink(1)}`, `url:${runUrl(2)}`] }),
      ],
    },
  })
  source = createOrcaSource({ bin: fake.bin, detailTimeoutMs: 5000 })
  board = createBoard({ source, pollMs: 3_600_000 })
  runs = createRuns({
    read: () => readRuns(new URL(`http://127.0.0.1:${(machine.address() as AddressInfo).port}/runs.json`), { timeoutMs: 2000 }),
    pollMs: 150, // a test waits for the next read; the board itself asks every 30 s
    now: () => Date.parse(at(60)) + 5_000,
    onChange: (reason) => logged.push(JSON.stringify({ what: 'numbers of runs', reason })),
  })
  const detail = createDetail({ board, source, runs, freshMs: 0, onChange: (what, failure) => logged.push(JSON.stringify({ what, ...failure })) })
  server = await startBoardServer({ port: 0, webDir: WEB_DIR, snapshot: board.snapshot, detail })
  port = (server.address() as AddressInfo).port
  board.start()
  runs.start()
  while (board.snapshot().bots.filter((bot) => bot.readAt !== null).length < 1 || machineAsked.length === 0) {
    await new Promise((done) => setTimeout(done, 20))
  }
})

afterAll(async () => {
  runs.stop()
  board.stop()
  source.stop()
  for (const one of [server, machine]) {
    one.closeAllConnections()
    await new Promise((done) => one.close(done))
  }
  fake.remove()
})

describe('a card and its runs', () => {
  it('gets its own, newest piece of work first, with its links to them taken out', async () => {
    const { detail } = await itemOf('item-a')
    expect(detail!.runs).toMatchObject({ name: `lò rèn ${MASK}`, where: 'Máy xưởng', readAt: Date.parse(at(60)), old: null })
    expect(detail!.runs!.jobs.map((job) => [job.number, job.runs.map((r) => [r.title, r.state, r.step, r.minutes])])).toEqual([
      [2, [[`Chạy với khoá ${MASK}`, 'running', 'test', 10]]],
      [1, [['Lượt một', 'done', null, 18]]],
    ])
    expect(detail!.urls).toEqual(['https://example.org/so-tay/ban-ve'])
    expect(detail!.events.map((e) => [e.kind, e.links])).toEqual([['made', [{ kind: 'url', text: 'https://example.org/so-tay/ban-ve' }]]])
    expect(detail!.runsNeverRead).toBe(false)
  })

  it('a card without runs is as it was', async () => {
    const { detail } = await itemOf('item-plain')
    expect([detail!.runs, detail!.runsNeverRead, detail!.urls]).toEqual([null, false, ['https://example.org/so-tay/ban-ve']])
  })

  it('an item that is not on the board gets 404, runs or not, and so does every other way to ask for runs', async () => {
    for (const id of ['item-off', 'item-x', runId(5), taskId(5)]) {
      expect((await get(`/api/item?${new URLSearchParams({ bot: MAI, id })}`)).status).toBe(404)
    }
    for (const path of ['/runs.json', '/api/runs', '/api/runs.json', `/api/run?id=${runId(1)}`, `/api/item?runs=1`]) {
      expect([path, (await get(path)).status]).toEqual([path, 404])
    }
  })
})

describe('what never leaves the server', () => {
  it('the list, a run of another card, a secret of the other machine, and the address the numbers are read at', async () => {
    const sent: string[] = []
    const paths = ['/', '/board.js', '/board.css', '/api/board', '/healthz', '/runs.json', '/api/item', '/api/runs']
    for (const id of ['item-a', 'item-b', 'item-plain', 'item-off', 'item-x']) paths.push(`/api/item?${new URLSearchParams({ bot: MAI, id })}`)
    for (const path of paths) {
      for (const method of ['GET', 'HEAD', 'POST']) {
        const res = await get(path, { method })
        sent.push(JSON.stringify([...res.headers]), await res.text())
      }
    }
    const all = sent.join('\n')
    expect(all).toContain('Lượt một') // the search does see what is sent
    expect(all).toContain(NOT_SENT[0]) // and the card of that run does get it
    for (const secret of Object.values(SECRET)) expect(all).not.toContain(secret)
    // The id of a task is never sent, and the id of a run only inside its own address, where there is one to show.
    for (const never of [NOT_SENT[1]!, NOT_SENT[2]!, taskId(1), taskId(3), runId(2), runId(4), `:${(machine.address() as AddressInfo).port}`, 'runs.json?']) {
      expect([never, all.includes(never)]).toEqual([never, false])
    }
    // The run of card b is in the answer for card b alone.
    const forA = JSON.stringify(await itemOf('item-a'))
    expect(forA).not.toContain(NOT_SENT[0])
    // The address of a run that held a key is not given at all, and the other is given whole.
    const [newest, oldest] = (await itemOf('item-a')).detail!.runs!.jobs.map((job) => job.runs[0]!)
    expect([newest!.url, oldest!.url]).toEqual([null, runUrl(1)])
    expect(oldest!.log[0]).toMatchObject({ kind: 'approved', by: `ana ${MASK}` })
    expect(logged.join('\n')).not.toMatch(/127\.0\.0\.1|runs\.json|lò rèn/)
  })

  it('the doors of the board are as they were', async () => {
    const res = await get(`/api/item?${new URLSearchParams({ bot: MAI, id: 'item-a' })}`)
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    )
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      expect((await get(`/api/item?${new URLSearchParams({ bot: MAI, id: 'item-a' })}`, { method })).status).toBe(405)
    }
    // The other machine was only ever asked one thing, in one way.
    expect([...new Set(machineAsked)]).toEqual(['GET /runs.json'])
  })
})

describe('when the other machine stops answering', () => {
  it('the card keeps its numbers and says that they are the last ones; and has them of now again when it is back', async () => {
    const before = (await itemOf('item-a')).detail!.runs!
    const good = machineAnswers
    machineAnswers = null
    await expect.poll(async () => (await itemOf('item-a')).detail!.runs!.old, { timeout: 5000 }).toBe('failed')
    expect((await itemOf('item-a')).detail!.runs).toEqual({ ...before, old: 'failed' })
    expect(logged).toContain(JSON.stringify({ what: 'numbers of runs', reason: 'failed' }))

    machineAnswers = { ...good!, readAt: at(60), problem: 'unreachable' }
    await expect.poll(async () => (await itemOf('item-a')).detail!.runs!.old, { timeout: 5000 }).toBe('unreachable')
    machineAnswers = good
    await expect.poll(async () => (await itemOf('item-a')).detail!.runs!.old, { timeout: 5000 }).toBeNull()
    expect(logged.at(-1)).toBe(JSON.stringify({ what: 'numbers of runs', reason: null }))
  })
})
