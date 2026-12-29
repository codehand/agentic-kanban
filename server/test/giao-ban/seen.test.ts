/**
 * seen.test.ts — the reports the owner has seen; and the guards of the two
 * doors that write, /api/mark and /api/answer (what an answer is, is in answers.test.ts).
 *
 *  - the file: its path, its mode, what is in it and what is not; written whole
 *    and put in place; a broken or unreadable one is left as it is, nothing is
 *    saved until it is usable, and the board goes on; still there after a
 *    restart;
 *  - the board: a press makes a report done from that moment on, for 24 hours,
 *    in every number; it does not come back by itself; it does when its bot
 *    asks something, when it is no report any more, and when it is opened
 *    again after Orca closed it;
 *  - entries go only for cards that were really read: never after a failed or
 *    a partial round, never for a machine that is away;
 *  - GET /api/seen, exactly in the form the bots read;
 *  - POST /api/mark and /api/answer: only from the board's own page, only in
 *    their shape; and /api/mark only for a report on the board. Everything
 *    else is refused and writes nothing;
 *  - no GET and no HEAD ever changes the file.
 *
 * The board, the list and the server are the real ones; the bots and their
 * cards are a made-up source. All names and titles are invented.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { answersFileOf, createAnswers } from '../../src/giao-ban/answers.js'
import { createBoard, type Board, type BoardItem } from '../../src/giao-ban/board.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import type { FileProblem } from '../../src/giao-ban/kept-file.js'
import { createSeen, seenFileOf, type Seen } from '../../src/giao-ban/seen.js'
import { SourceError, type BoardSource, type SourceBot, type SourceItem } from '../../src/giao-ban/source.js'

const WEB_DIR = fileURLToPath(new URL('../../../giao-ban', import.meta.url))
const HOUR = 60 * 60 * 1000
const NOW = 1_800_000_000_000
const OTHER = { name: 'Máy phụ', on: 'may-phu-1' }
const MAI: SourceBot = { id: 'bot-1', name: 'Mai', machine: null }
const SEN: SourceBot = { id: 'bot-2', name: 'Sen', machine: null }
const LAN: SourceBot = { id: 'bot-3', name: 'Lan Anh', machine: OTHER }
const KEY = { mai: '["","bot-1"]', sen: '["","bot-2"]', lan: '["may-phu-1","bot-3"]' }

/** A report nobody has seen, or with `over` anything else. */
function card(id: string, over: Partial<SourceItem> = {}): SourceItem {
  return {
    id, number: 141, title: `Việc ${id}`, status: 'needs_you', line: null, project: null, repos: [], workers: [],
    note: null, wakes: [], report: true, ask: null, updatedAt: NOW - HOUR, closedAt: null, ...over,
  }
}
const asking = (id: string) => card(id, {
  report: false, line: 'Làm tiếp chứ?',
  ask: { id: 'e7', questions: [{ prompt: 'Làm tiếp chứ?', options: [{ label: 'Có', detail: null }, { label: 'Không', detail: null }], recommended: 0 }] },
})
const closed = (id: string, closedAt: number) => card(id, { status: 'done', report: false, closedAt, updatedAt: closedAt })

let dir: string
let file: string
let answersFile: string
let clock: number
let bots: SourceBot[]
/** What Orca holds, by the id of the bot; an error is a read that fails. */
let cards: Record<string, SourceItem[] | Error>
let rosterFails: boolean
let reads: number // whole rounds are counted by the reads of the last bot
let seen: Seen
let board: Board
let server: Server | null
let problems: (FileProblem | null)[]

const source: BoardSource = {
  async listBots() {
    if (rosterFails) throw new SourceError('failed', 'made up')
    return { bots, away: [] }
  },
  async listItems(bot) {
    reads += 1
    const mine = cards[bot.id] ?? []
    if (mine instanceof Error) throw mine
    return mine
  },
}

function boot(): void {
  problems = []
  seen = createSeen({ file, onChange: (problem) => problems.push(problem) })
  board = createBoard({ source, seen, answers: createAnswers({ file: answersFile }), pollMs: 3, staleAfterMs: 60_000, now: () => clock })
  board.start()
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`never got there: ${JSON.stringify(board.snapshot())}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}
/** Let the board read everything several times over. */
async function rounds(): Promise<void> {
  const from = reads
  await until(() => reads >= from + 12 * bots.length)
}
const shown = (id: string): BoardItem | undefined => board.snapshot().bots.flatMap((bot) => bot.items).find((one) => one.id === id)
const statusOf = (id: string) => shown(id)?.status ?? null
const inFile = (): Record<string, unknown>[] => JSON.parse(readFileSync(file, 'utf8')).seen

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'giao-ban-seen-'))
  file = seenFileOf(dir, 4999)
  answersFile = answersFileOf(dir, 4999)
  clock = NOW
  bots = [MAI, LAN]
  cards = { 'bot-1': [card('a'), card('b'), asking('q')], 'bot-3': [card('x', { number: 7 })] }
  rosterFails = false
  reads = 0
  server = null
})

afterEach(async () => {
  board?.stop()
  if (server) {
    server.closeAllConnections()
    await new Promise<void>((done) => server!.close(() => done()))
  }
  chmodSync(dir, 0o700)
  rmSync(dir, { recursive: true, force: true })
})

async function start(): Promise<void> {
  boot()
  await until(() => board.snapshot().state === 'ok')
}
async function restart(): Promise<void> {
  board.stop()
  await start()
}

describe('the file', () => {
  it('stands beside the numbers of runs, one per port, for the user alone, and holds the id, the machine and the time', async () => {
    expect(seenFileOf('/Users/ai-do', 4780)).toBe('/Users/ai-do/Library/Application Support/giao-ban/seen-4780.json')
    await start()
    expect(existsSync(file)).toBe(false) // nothing is written before the first press
    expect(board.mark(KEY.mai, 'a', true)).toBe('saved')
    expect(board.mark(KEY.lan, 'x', true)).toBe('saved')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      seen: [{ uid: 'a', machine: null, at: NOW }, { uid: 'x', machine: 'may-phu-1', at: NOW }],
    })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(join(file, '..'))).toEqual(['seen-4999.json']) // no half file is left
  })

  it('a file others could read is for the user alone after the next press', async () => {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '{"version":1,"seen":[]}', { mode: 0o644 })
    await start()
    board.mark(KEY.mai, 'a', true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('is replaced whole: a reader has the old one or the new one, and a write that fails leaves the old one', async () => {
    await start()
    board.mark(KEY.mai, 'a', true)
    const [before, inode] = [readFileSync(file, 'utf8'), statSync(file).ino]
    chmodSync(join(file, '..'), 0o500) // nothing can be put into the folder
    expect(board.mark(KEY.mai, 'b', true)).toBe('not-saved')
    expect(statusOf('b')).toBe('needs_you') // never seen before it is on the disk
    expect(board.snapshot().seenProblem).toBe('unwritable')
    expect(readFileSync(file, 'utf8')).toBe(before)
    chmodSync(join(file, '..'), 0o700)
    expect(board.mark(KEY.mai, 'b', true)).toBe('saved')
    expect(board.snapshot().seenProblem).toBeNull()
    expect(statSync(file).ino).not.toBe(inode) // another file in its place, not the old one written over
  })

  it('a broken file is left as it is: the board runs, says so, saves nothing, and goes on when the file is usable again', async () => {
    const wrong = [
      'không phải JSON', '', '[]', 'null', '{"version":2,"seen":[]}', '{"version":1}', '{"version":1,"seen":[{"uid":"a"}]}',
      '{"version":1,"seen":[{"uid":"a","machine":null,"at":"hôm qua"}]}', '{"version":1,"seen":[{"uid":"a","machine":null,"at":1,"title":"x"}]}',
    ]
    mkdirSync(join(file, '..'), { recursive: true })
    for (const text of wrong) {
      writeFileSync(file, text)
      await start()
      expect([text, board.snapshot().seenProblem]).toEqual([text, 'unreadable'])
      expect(statusOf('a')).toBe('needs_you')
      expect(board.mark(KEY.mai, 'a', true)).toBe('not-saved')
      await rounds()
      expect(readFileSync(file, 'utf8')).toBe(text)
      board.stop()
    }
    writeFileSync(file, JSON.stringify({ version: 1, seen: [{ uid: 'a', machine: null, at: NOW - HOUR }] }))
    boot()
    await until(() => statusOf('a') === 'done')
    // Broken while the board runs: what is known stays, and the file is not written over.
    writeFileSync(file, '{"version":1,')
    await until(() => board.snapshot().seenProblem === 'unreadable')
    expect(statusOf('a')).toBe('done')
    expect(board.mark(KEY.mai, 'b', true)).toBe('not-saved')
    expect(readFileSync(file, 'utf8')).toBe('{"version":1,')
    rmSync(file) // the owner gives it up: the board starts a new one
    await until(() => board.snapshot().seenProblem === null)
    expect(board.mark(KEY.mai, 'b', true)).toBe('saved')
    expect(problems).toEqual(['unreadable', null])
  })

  it('a file that may not be read is broken too', async () => {
    await start()
    board.mark(KEY.mai, 'a', true)
    chmodSync(file, 0o000)
    await until(() => board.snapshot().seenProblem === 'unreadable')
    expect(board.mark(KEY.mai, 'b', true)).toBe('not-saved')
    chmodSync(file, 0o600)
    await until(() => board.snapshot().seenProblem === null)
    expect(inFile().map((entry) => entry.uid)).toEqual(['a'])
  })

  it('what a round finds out while the file cannot be written holds at once, and is written later', async () => {
    await start()
    board.mark(KEY.mai, 'a', true)
    chmodSync(join(file, '..'), 0o500)
    cards['bot-1'] = [asking('a'), card('b')]
    await until(() => statusOf('a') === 'needs_you')
    cards['bot-1'] = [card('a'), card('b')] // answered meanwhile: that does not make it seen again
    await rounds()
    expect(statusOf('a')).toBe('needs_you')
    expect(inFile()).toHaveLength(1)
    chmodSync(join(file, '..'), 0o700)
    await until(() => inFile().length === 0)
    expect(statusOf('a')).toBe('needs_you')
  })

  it('after a restart the cards are still seen, since when they were', async () => {
    await start()
    board.mark(KEY.mai, 'a', true)
    clock += HOUR
    await restart()
    expect(shown('a')).toMatchObject({ status: 'done', at: NOW, seen: { undo: true }, report: false })
    expect(statusOf('b')).toBe('needs_you')
  })
})

describe('a report that was seen', () => {
  it('is done from the press on, and the way back makes it a report again', async () => {
    await start()
    expect(shown('a')).toMatchObject({ status: 'needs_you', report: true, seen: null })
    expect(shown('q')).toMatchObject({ status: 'needs_you', report: false, seen: null })
    clock += 5 * 60_000
    expect(board.mark(KEY.mai, 'a', true)).toBe('saved')
    expect(shown('a')).toMatchObject({ status: 'done', report: false, seen: { undo: true }, at: clock, waitsFor: null, next: null, due: null })
    // A second press, on this device or another, changes nothing: the first time stays.
    clock += 60_000
    expect(board.mark(KEY.mai, 'a', true)).toBe('saved')
    expect(shown('a')!.at).toBe(NOW + 5 * 60_000)
    expect(board.mark(KEY.mai, 'a', false)).toBe('saved')
    expect(shown('a')).toMatchObject({ status: 'needs_you', report: true, seen: null })
    expect(inFile()).toEqual([])
    expect(board.mark(KEY.mai, 'a', false)).toBe('refused') // the second of two that take it back
  })

  it('leaves the board after 24 hours and does not come back, also when Orca closes it days later', async () => {
    await start()
    board.mark(KEY.mai, 'a', true)
    clock = NOW + 24 * HOUR - 1
    expect(statusOf('a')).toBe('done')
    clock = NOW + 24 * HOUR
    await rounds()
    expect(shown('a')).toBeUndefined()
    expect(board.find(KEY.mai, 'a')).toBeNull()
    expect(board.seenCards().map(({ uid }) => uid)).toEqual(['a']) // the bots still have to close it
    clock = NOW + 72 * HOUR
    cards['bot-1'] = [closed('a', clock), card('b')]
    await rounds()
    expect(shown('a')).toBeUndefined()
    expect(board.seenCards()).toEqual([])
    clock += 24 * HOUR
    await until(() => inFile().length === 0) // closed for 24 hours: nothing is left to remember
  })

  it('without the list of seen reports a report is a card like any other that needs its owner', async () => {
    board = createBoard({ source, pollMs: 3, now: () => clock })
    board.start()
    await until(() => board.snapshot().state === 'ok')
    expect(shown('a')).toMatchObject({ status: 'needs_you', report: false, seen: null })
    expect(board.mark(KEY.mai, 'a', true)).toBe('unknown')
  })
})

describe('what its bot does later', () => {
  it('asks something: the card is where Orca has it, and an answered question does not make it seen again', async () => {
    await start()
    board.mark(KEY.mai, 'a', true)
    cards['bot-1'] = [asking('a'), card('b')]
    await until(() => statusOf('a') === 'needs_you')
    expect(shown('a')!.report).toBe(false)
    await until(() => inFile().length === 0)
    cards['bot-1'] = [card('a'), card('b')]
    await rounds()
    expect(shown('a')).toMatchObject({ status: 'needs_you', report: true, seen: null })
  })

  it('works on it again, or takes the report away: the card is where Orca has it', async () => {
    for (const next of [card('a', { status: 'in_progress', report: false }), card('a', { status: 'canceled', report: false })]) {
      cards['bot-1'] = [card('a')]
      await start()
      board.mark(KEY.mai, 'a', true)
      cards['bot-1'] = [next]
      await until(() => inFile().length === 0)
      expect(statusOf('a')).toBe(next.status === 'canceled' ? null : next.status)
      board.stop()
    }
  })

  it('closes it: it stays as seen at that time, cannot be taken back, and stands in "Cần bạn" when it is opened again', async () => {
    await start()
    board.mark(KEY.mai, 'a', true)
    clock += HOUR
    cards['bot-1'] = [closed('a', clock), card('b')]
    await until(() => shown('a')?.seen?.undo === false)
    expect(shown('a')).toMatchObject({ status: 'done', at: NOW })
    expect(inFile()).toEqual([{ uid: 'a', machine: null, at: NOW, closed: true }])
    expect(board.seenCards()).toEqual([])
    expect(board.mark(KEY.mai, 'a', false)).toBe('refused')
    await restart()
    expect(shown('a')).toMatchObject({ status: 'done', at: NOW, seen: { undo: false } })
    cards['bot-1'] = [card('a'), card('b')]
    await until(() => statusOf('a') === 'needs_you')
    expect(shown('a')!.report).toBe(true)
    expect(inFile()).toEqual([])
  })
})

describe('entries are removed only for cards that were really read', () => {
  it('a machine that cannot be read, a list of bots that cannot be read, a bot that is missing once: nothing is removed', async () => {
    bots = [MAI, SEN, LAN]
    cards['bot-2'] = [card('s')]
    await start()
    for (const [key, id] of [[KEY.mai, 'a'], [KEY.sen, 's'], [KEY.lan, 'x']] as const) expect(board.mark(key, id, true)).toBe('saved')
    const all = readFileSync(file, 'utf8')
    // The other machine sleeps, for many rounds.
    cards['bot-3'] = new SourceError('timeout', 'made up')
    await rounds()
    expect(readFileSync(file, 'utf8')).toBe(all)
    // One of two bots of this Mac is not read, and the card of the other is not in what was: it may have moved there.
    cards['bot-1'] = new SourceError('bad-output', 'made up')
    cards['bot-2'] = []
    await rounds()
    expect(readFileSync(file, 'utf8')).toBe(all)
    // Everything is read, but the list of the bots is not: there may be one more.
    rosterFails = true
    await until(() => board.snapshot().roster.error !== null)
    cards['bot-1'] = []
    await rounds()
    expect(readFileSync(file, 'utf8')).toBe(all)
    // The same after a restart with the machine still away.
    rosterFails = false
    cards['bot-1'] = [card('a')]
    cards['bot-2'] = [card('s')]
    board.stop()
    boot()
    await until(() => statusOf('a') === 'done')
    await rounds()
    expect(readFileSync(file, 'utf8')).toBe(all)
    cards['bot-3'] = [card('x', { number: 7 })]
    await until(() => statusOf('x') === 'done')
  })

  it('one reading without the card removes nothing; one more with a new list of bots does', () => {
    const list = createSeen({ file })
    list.mark(null, 'a', NOW)
    list.mark('may-phu-1', 'a', NOW)
    list.endRound(null, new Set(['b']), 1)
    list.endRound(null, new Set(['b']), 1) // the same list of bots: no second opinion
    expect(list.get(null, 'a')).toBeDefined()
    list.endRound(null, null, 2) // not everything was read: it starts again
    list.endRound(null, new Set(['b']), 3)
    list.endRound(null, new Set(['a']), 4) // there again
    list.endRound(null, new Set(['b']), 5)
    expect(list.get(null, 'a')).toBeDefined()
    list.endRound(null, new Set(['b']), 6)
    expect(list.get(null, 'a')).toBeUndefined()
    expect(inFile()).toEqual([{ uid: 'a', machine: 'may-phu-1', at: NOW }]) // the same id on another machine is another card
  })

  it('a card that is gone from Orca is forgotten, so the file does not grow', async () => {
    await start()
    for (let n = 0; n < 40; n++) {
      cards['bot-1'] = [card(`r${n}`)]
      await until(() => shown(`r${n}`) !== undefined)
      expect(board.mark(KEY.mai, `r${n}`, true)).toBe('saved')
    }
    cards['bot-1'] = []
    await until(() => inFile().length === 0)
  })

  it('a card that goes to another bot of the same machine stays seen', async () => {
    bots = [MAI, SEN]
    cards['bot-2'] = []
    await start()
    board.mark(KEY.mai, 'a', true)
    cards = { 'bot-1': [], 'bot-2': [card('a')] }
    await until(() => board.snapshot().bots[1]!.items.length === 1)
    await rounds()
    expect(statusOf('a')).toBe('done')
  })
})

// ---- over HTTP ----

interface Answer {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}
const SHORT = 'may-ban'
const FULL = 'may-ban.example.ts.net'
let port: number

async function serve(): Promise<void> {
  await start()
  server = await startBoardServer({
    port: 0, webDir: WEB_DIR, snapshot: board.snapshot, extraHosts: [SHORT, FULL], seen: { cards: board.seenCards, mark: board.mark },
    answers: { given: board.givenAnswers, answer: board.answer },
  })
  port = (server.address() as AddressInfo).port
}

function send(path: string, opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Answer> {
  const length = opts.body === undefined || opts.headers?.['Transfer-Encoding'] ? {} : { 'Content-Length': String(Buffer.byteLength(opts.body)) }
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: { ...length, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => done({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', fail)
    req.end(opts.body)
  })
}

const PRESS = { bot: KEY.mai, id: 'a', seen: true }
/** A press as the board's own page sends it; an entry of `headers` that is undefined is left out. */
function press(over: { body?: unknown; raw?: string | Buffer; headers?: Record<string, string | undefined>; path?: string; method?: string } = {}): Promise<Answer> {
  const own = { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', ...over.headers }
  const headers = Object.fromEntries(Object.entries(own).filter((pair): pair is [string, string] => pair[1] !== undefined))
  return send(over.path ?? '/api/mark', { method: over.method ?? 'POST', headers, body: over.raw ?? JSON.stringify(over.body ?? PRESS) })
}
/** Refused with this status, and nothing written: no file at all. */
async function refused(status: number, what: string, answer: Promise<Answer>): Promise<void> {
  const { status: got, headers } = await answer
  expect([what, got, existsSync(file), existsSync(answersFile)]).toEqual([what, status, false, false])
  for (const name of Object.keys(headers)) expect(name).not.toMatch(/^access-control-/)
}

describe('GET /api/seen', () => {
  it('gives exactly the form the bots read, with the older ones and without those Orca has closed', async () => {
    cards['bot-1'] = [card('old', { number: 12 }), card('a'), card('b', { number: null })]
    await serve()
    expect((await send('/api/seen')).body).toBe('{"version":1,"seen":[]}')
    board.mark(KEY.mai, 'old', true)
    clock += 30 * HOUR
    board.mark(KEY.mai, 'a', true)
    board.mark(KEY.lan, 'x', true)
    const answer = await send('/api/seen')
    expect([answer.status, answer.headers['content-type']]).toEqual([200, 'application/json; charset=utf-8'])
    expect(answer.body).toBe(JSON.stringify({
      version: 1,
      seen: [
        { uid: 'old', number: 12, machine: null, at: NOW },
        { uid: 'a', number: 141, machine: null, at: clock },
        { uid: 'x', number: 7, machine: 'Máy phụ', at: clock },
      ],
    }))
    cards['bot-1'] = [closed('a', clock), card('old', { number: 12 })]
    await until(() => shown('a')?.seen?.undo === false)
    expect(JSON.parse((await send('/api/seen')).body).seen.map((one: { uid: string }) => one.uid)).toEqual(['old', 'x'])
  })

  it('leaves a card out until it was read again after a restart: Orca may have closed it meanwhile', async () => {
    await start()
    board.mark(KEY.lan, 'x', true)
    board.stop()
    cards['bot-3'] = new SourceError('timeout', 'made up')
    boot()
    await until(() => statusOf('a') === 'needs_you')
    await rounds()
    expect(board.seenCards()).toEqual([])
    expect(inFile()).toHaveLength(1)
    cards['bot-3'] = [card('x', { number: 7 })]
    await until(() => board.seenCards().length === 1)
  })

  it('has the same Host check as the other addresses, and gives nothing through Funnel', async () => {
    await serve()
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, SHORT, FULL]) expect([host, (await send('/api/seen', { headers: { Host: host } })).status]).toEqual([host, 200])
    for (const host of ['evil.example', `${SHORT}:${port}`, `127.0.0.1:${port + 1}`]) expect([host, (await send('/api/seen', { headers: { Host: host } })).status]).toEqual([host, 403])
    expect((await send('/api/seen', { headers: { Host: SHORT, 'Tailscale-Funnel-Request': '?1' } })).status).toBe(403)
  })
})

/** The two doors, each with a press that it takes, and bodies that are not in its shape. */
const ANSWER = { bot: KEY.mai, id: 'q', ask: 'e7', choices: [[1]] }
const DOORS: [string, Record<string, unknown>, unknown[]][] = [
  ['/api/mark', PRESS, [{ bot: KEY.mai, id: 'a' }, { ...PRESS, seen: 'true' }, { ...PRESS, seen: 1 }, { ...PRESS, seen: null }, ANSWER]],
  ['/api/answer', ANSWER, [
    { bot: KEY.mai, id: 'q', ask: 'e7' }, { bot: KEY.mai, id: 'q', choices: [[1]] }, PRESS, { ...ANSWER, seen: true }, { ...ANSWER, text: 'Có' }, { ...ANSWER, from: '10.0.0.7' },
    ...[7, null, '', 'e', '7', 'e7 ', 'e-7', 'E7', 'e7\n', 'Có', `e${'7'.repeat(16)}`, ['e7']].map((ask) => ({ ...ANSWER, ask })),
    ...['Có', 1, true, {}, [1], ['1'], [['1']], [[1.5]], [[-1]], [[null]], [[[1]]], [{ 0: 1 }], [[1e300]], [['Có']]].map((choices) => ({ ...ANSWER, choices })),
  ]],
]

describe.each(DOORS)('POST %s, like the other door', (path, good, wrong) => {
  it('refuses every Origin but its own, a missing one too, and writes nothing', async () => {
    await serve()
    const own = `127.0.0.1:${port}`
    const origins = [
      undefined, 'null', '', 'http://evil.example', `http://127.0.0.1:${port + 1}`, 'http://127.0.0.1', `https://${own}`, `http://localhost:${port}`,
      `http://${own}/`, `http://${own}.evil.example`, `http://evil.example/${own}`, own, `http://${SHORT}`, `http://${own}, http://${own}`, `HTTP://${own}`,
    ]
    const sent = (headers: Record<string, string | undefined>) => press({ path, body: good, headers })
    for (const origin of origins) await refused(403, String(origin), sent({ Origin: origin }))
    // Another name of the board is not the name this request came under.
    await refused(403, 'another name', sent({ Host: SHORT, Origin: `http://${FULL}` }))
    // DNS rebinding: the page's own name as Host, with an Origin that agrees with it.
    for (const host of ['evil.example', `evil.example:${port}`]) await refused(403, host, sent({ Host: host, Origin: `http://${host}` }))
    await refused(403, 'through Funnel', sent({ 'Tailscale-Funnel-Request': '?1' }))
    // A browser that says where the request comes from must say that it is the page itself.
    for (const site of ['cross-site', 'same-site', 'none', '']) await refused(403, site, sent({ 'Sec-Fetch-Site': site }))
    expect((await sent({ 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200) // the press itself is a good one
  })

  it('takes POST only, and answers the question of a browser (OPTIONS) with no', async () => {
    await serve()
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      await refused(405, method, press({ path, body: good, method, headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } }))
    }
    const head = await press({ path, body: good, method: 'HEAD' })
    expect([head.status, head.headers.allow, existsSync(file), existsSync(answersFile)]).toEqual([405, 'POST', false, false])
    for (const other of ['/api/seen', '/api/answers', '/api/board', `${path}/`, '/']) await refused(405, other, press({ path: other, body: good }))
  })

  it('takes JSON of exactly its shape, and little of it', async () => {
    await serve()
    for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain;application/json', 'application/json; charset=latin1', 'application/jsonx', 'application/json, text/plain']) {
      await refused(415, String(type), press({ path, body: good, headers: { 'Content-Type': type } }))
    }
    const bodies: unknown[] = [
      [], [good], 'x', 1, null, {}, { ...good, more: 1 }, { ...good, id: 5 }, { ...good, id: ['a'] }, { ...good, bot: null }, { ...good, at: NOW }, ...wrong,
    ]
    for (const body of bodies) await refused(400, JSON.stringify(body), press({ path, raw: JSON.stringify(body) }))
    const text = JSON.stringify(good)
    for (const raw of ['', '{', `${text}x`, Buffer.from([0x7b, 0xff, 0x7d])]) await refused(400, String(raw), press({ path, raw }))
    await refused(413, 'large', press({ path, raw: text + ' '.repeat(1024) }))
    await refused(413, 'large, without its length', press({ path, raw: text + ' '.repeat(200_000), headers: { 'Transfer-Encoding': 'chunked' } }))
    // One that is cut off before its end.
    await new Promise<void>((done) => {
      const socket = connect({ host: '127.0.0.1', port })
      socket.on('connect', () => {
        socket.write(`POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${text.length + 1}\r\n\r\n${text}`)
        setTimeout(() => socket.destroy(), 30)
      })
      socket.on('close', () => setTimeout(done, 30))
    })
    expect([existsSync(file), existsSync(answersFile)]).toEqual([false, false])
  })
})

describe('POST /api/mark', () => {
  it('saves a press of the board\'s own page, under each of its names, and answers with the board as it is then', async () => {
    await serve()
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, SHORT, FULL]) {
      const headers = { Host: host, Origin: `http://${host}` }
      const pressed = await press({ headers })
      expect([host, pressed.status]).toEqual([host, 200])
      expect(JSON.parse(pressed.body)).toEqual(board.snapshot())
      expect(statusOf('a')).toBe('done')
      expect(inFile()).toHaveLength(1)
      expect((await press({ headers, body: { ...PRESS, seen: false } })).status).toBe(200)
      expect(inFile()).toHaveLength(0)
    }
    expect((await press({ headers: { 'Content-Type': 'application/json; charset=UTF-8', 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200)
  })

  it('takes only a report that is on the board; for the way back only one that is seen and not closed', async () => {
    cards['bot-1'] = [card('a'), asking('q'), card('p', { status: 'planned', report: false }), closed('d', NOW - HOUR), closed('d2', NOW - 30 * HOUR), card('c', { status: 'canceled', report: false })]
    await serve()
    const mark = (bot: string, id: string, wanted: boolean) => press({ body: { bot, id, seen: wanted } })
    for (const id of ['q', 'p', 'd', 'd2', 'c']) await refused(409, id, mark(KEY.mai, id, true))
    for (const [bot, id] of [[KEY.mai, 'x'], [KEY.lan, 'a'], [KEY.mai, 'nope'], ['nope', 'a'], ['', ''], [KEY.mai, '__proto__'], ['bot-1', 'a']] as const) {
      await refused(404, `${bot} ${id}`, mark(bot, id, true))
    }
    for (const id of ['a', 'q', 'd']) await refused(409, `back: ${id}`, mark(KEY.mai, id, false))
  })

  it('two devices at once end in one entry; a press and the way back end as the last one said', async () => {
    await serve()
    const both = await Promise.all([press(), press({ headers: { Host: SHORT, Origin: `http://${SHORT}` } })])
    expect(both.map(({ status }) => status)).toEqual([200, 200])
    expect(inFile()).toHaveLength(1)
    const back = await Promise.all([press({ body: { ...PRESS, seen: false } }), press({ body: { ...PRESS, seen: false } })])
    expect(back.map(({ status }) => status).sort()).toEqual([200, 409])
    expect(inFile()).toHaveLength(0)
  })

  it('says so when it could not be saved', async () => {
    await serve()
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, 'hỏng')
    expect((await press()).status).toBe(503)
    expect([statusOf('a'), readFileSync(file, 'utf8')]).toEqual(['needs_you', 'hỏng'])
  })
})

describe('nothing else writes', () => {
  it('no GET and no HEAD changes the file, whatever is asked', async () => {
    await serve()
    await press()
    const [text, { ino, mtimeMs }] = [readFileSync(file, 'utf8'), statSync(file)]
    const query = new URLSearchParams({ bot: KEY.mai, id: 'a', seen: 'false' })
    for (const method of ['GET', 'HEAD']) {
      for (const path of ['/', '/board.js', '/api/board', '/api/seen', `/api/seen?${query}`, `/api/mark?${query}`, '/api/answers', `/api/answer?${query}`, `/api/item?${query}`, '/healthz']) await send(path, { method })
    }
    await rounds()
    expect([readFileSync(file, 'utf8'), statSync(file).ino, statSync(file).mtimeMs]).toEqual([text, ino, mtimeMs])
  })
})
