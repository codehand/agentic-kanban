/**
 * board.test.ts — what the Giao ban board holds, read through a made-up `orca`
 * command (fake-orca.mjs) that is really started as a process on every read.
 *
 *  - every status in its place, cancelled items left out, closed items only
 *    for 24 hours after `closedAt`;
 *  - a bot that fails (refused, broken JSON, a command that hangs) keeps its
 *    last items, is marked as not read, and hides no other bot; a bot that
 *    was never read is not the same as a bot without items;
 *  - when nothing can be read the board keeps the last data and says it is
 *    old, and recovers by itself — also when Orca was not there at the start;
 *  - a new bot shows up by itself, a removed one goes;
 *  - bots of another machine: read apart from this Mac's, kept as old when
 *    that machine hangs, fails or drops out of the bot list;
 *  - titles with HTML in them stay plain strings;
 *  - an item is found only while it is on the board, under its own bot;
 *  - the number of every item, in /api/board, and what stands before it: '#'
 *    on this Mac, letters of its name for another machine. Two machines never
 *    get the same letters, and a machine that is away changes nobody's;
 *  - the project of every item, for the view by project: in /api/board with
 *    the sections in their order, from the links, from where the workers run
 *    (asked of Orca after a round, a few at a time, on the machine of the
 *    item, with the newest handle of the worker), and from the title with
 *    the owner's table, which is read again when its file changes; a worker
 *    that does not answer holds no round back; what Orca calls a worker and
 *    where it runs never leave the server;
 *  - what a waiting item waits for: in two groups, each in its order, with
 *    its next date and its due date. The automations are read after a round,
 *    on the machine of the item; a read that is slow, fails or is broken
 *    holds nothing back and changes nothing, and no word of an automation
 *    reaches the answer or the log.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBoard, machineMarks, type Board, type BoardBot, type BoardSnapshot } from '../../src/giao-ban/board.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import { createOrcaSource, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import { createProjects } from '../../src/giao-ban/projects.js'
import type { BoardSource, SourceBot } from '../../src/giao-ban/source.js'
import { makeFakeOrca, automation, automationLink, item, workerLink, type FakeOrca, type Scenario } from './fake-orca.js'

const HOUR = 60 * 60 * 1000
// Every read starts a process. A calm pace keeps this file from taking the
// processor away from the timing tests that run next to it.
const POLL_MS = 250
const OTHER = { name: 'Máy phụ', on: 'May Phu' }

const MAI = { id: 'bot-1', name: 'Mai' }
const SEN = { id: 'bot-2', name: 'Sen' }
const CUC = { id: 'bot-3', name: 'Cúc' }
const LAN = { id: 'bot-4', name: 'Lan Anh', server: OTHER }
const VY = { id: 'bot-5', name: 'Vy', server: OTHER }

let fake: FakeOrca
let source: OrcaSource
let board: Board
let clock: number | null = null // a fixed time for the board, or null for the real one

/**
 * Start a board on the made-up command. Unless a test is about it, a bot only
 * counts as old when a read of it failed — not when a busy machine makes a
 * round slow (`staleAfterMs`).
 */
function start(scenario: Scenario, opts: { timeoutMs?: number; staleAfterMs?: number } = {}): void {
  fake = makeFakeOrca(scenario)
  source = createOrcaSource({ bin: fake.bin, timeoutMs: opts.timeoutMs ?? 4000 })
  board = createBoard({
    source,
    pollMs: POLL_MS,
    staleAfterMs: 'staleAfterMs' in opts ? opts.staleAfterMs : 60_000,
    now: () => clock ?? Date.now(),
  })
  board.start()
}

afterEach(() => {
  board?.stop()
  source?.stop()
  fake?.remove()
  clock = null
})

/** Wait until the board's data satisfies `check`, and return it. */
async function until(check: (snapshot: BoardSnapshot) => boolean, ms = 10_000): Promise<BoardSnapshot> {
  const deadline = Date.now() + ms
  for (;;) {
    const snapshot = board.snapshot()
    if (check(snapshot)) return snapshot
    if (Date.now() > deadline) throw new Error(`the board never got there: ${JSON.stringify(snapshot)}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const bot = (snapshot: BoardSnapshot, name: string): BoardBot => {
  const found = snapshot.bots.filter((b) => b.name === name)
  expect(found).toHaveLength(1)
  return found[0]!
}
const titles = (b: BoardBot) => b.items.map((i) => i.title)
const everyBotRead = (snapshot: BoardSnapshot) =>
  snapshot.bots.length > 0 && snapshot.bots.every((b) => b.readAt !== null && !b.stale)

describe('statuses and the 24 hour limit', () => {
  it('puts each status in its place, leaves cancelled items out, and keeps closed items for 24 hours', async () => {
    const now = 1_800_000_000_000
    clock = now
    const closed = (uid: string, ago: number, over = {}) =>
      item({ uid, title: uid, status: 'done', closedAt: now - ago, updatedAt: now - ago, ...over })
    start({
      bots: [MAI],
      items: {
        '|Mai': [
          item({ uid: 'p', status: 'planned', updatedAt: now - 5 }),
          item({ uid: 'i', status: 'in_progress', updatedAt: now - 4 }),
          item({ uid: 'w', status: 'waiting', wait: { text: 'Đợi bản dựng', at: now }, updatedAt: now - 3 }),
          item({ uid: 'n', status: 'needs_you', question: { text: 'x', decisions: [{ question: 'Làm tiếp chứ?' }] }, updatedAt: now - 2 }),
          closed('done-1h', HOUR),
          closed('done-23h59', 24 * HOUR - 60_000),
          closed('done-24h', 24 * HOUR),
          // closed long ago, commented on just now: the limit goes by closedAt
          closed('done-25h', 25 * HOUR, { updatedAt: now - 1, lastActivityAt: now - 1 }),
          item({ uid: 'c', status: 'canceled', closedAt: now - HOUR, updatedAt: now - HOUR }),
          item({ uid: 'x', status: 'a_status_of_tomorrow', updatedAt: now - 6 }),
        ],
      },
    })
    const snapshot = await until(everyBotRead)
    const mai = bot(snapshot, 'Mai')
    expect(Object.fromEntries(mai.items.map((i) => [i.id, i.status]))).toEqual({
      p: 'planned',
      i: 'in_progress',
      w: 'waiting',
      n: 'needs_you',
      'done-1h': 'done',
      'done-23h59': 'done',
    })
    expect(mai.items.find((i) => i.id === 'w')!.line).toBe('Đợi bản dựng')
    expect(mai.items.find((i) => i.id === 'n')!.line).toBe('Làm tiếp chứ?')
    expect(mai.items.find((i) => i.id === 'done-1h')!.at).toBe(now - HOUR)
    // The unknown status is counted, the cancelled item is not.
    expect(snapshot.unknownStatus).toBe(1)

    // Two minutes later the item closed 23 h 59 min ago has passed the limit.
    clock = now + 2 * 60_000
    const later = bot(board.snapshot(), 'Mai')
    expect(later.items.filter((i) => i.status === 'done').map((i) => i.id)).toEqual(['done-1h'])
  })
})

describe('a bot that cannot be read', () => {
  it('is named as not read, keeps the others, and never looks like a bot without work', async () => {
    start({
      bots: [MAI, SEN, CUC],
      items: { '|Mai': [item({ title: 'việc của Mai' })], '|Sen': [item({ title: 'việc của Sen' })], '|Cúc': [] },
      modes: { '|Sen': 'fail' },
    })
    const snapshot = await until((s) => s.bots.length === 3 && s.bots.every((b) => b.readAt !== null || b.error !== null))
    expect(snapshot.state).toBe('partial')
    expect(titles(bot(snapshot, 'Mai'))).toEqual(['việc của Mai'])
    expect(bot(snapshot, 'Mai')).toMatchObject({ stale: false, error: null })

    // Sen was never read; Cúc was read and has nothing: the data tells them apart.
    expect(bot(snapshot, 'Sen')).toMatchObject({ readAt: null, stale: true, error: 'failed', items: [] })
    expect(bot(snapshot, 'Cúc')).toMatchObject({ stale: false, error: null, items: [] })
    expect(bot(snapshot, 'Cúc').readAt).not.toBeNull()
  })

  it('broken JSON: the bot keeps the items of its last good read, marked old, until it is read again', async () => {
    const scenario: Scenario = {
      bots: [MAI, SEN],
      items: { '|Mai': [item({ title: 'trước khi hỏng' })], '|Sen': [item({ title: 'việc của Sen' })] },
    }
    start(scenario)
    const good = bot(await until(everyBotRead), 'Mai')

    fake.set({ ...scenario, modes: { '|Mai': 'garbage' } })
    const broken = await until((s) => bot(s, 'Mai').error !== null)
    expect(bot(broken, 'Mai')).toMatchObject({ stale: true, error: 'bad-output', readAt: good.readAt })
    expect(titles(bot(broken, 'Mai'))).toEqual(['trước khi hỏng'])
    expect(bot(broken, 'Sen')).toMatchObject({ stale: false, error: null })
    expect(broken.state).toBe('partial')

    fake.set({ ...scenario, items: { ...scenario.items, '|Mai': [item({ title: 'sau khi đọc lại' })] } })
    const again = await until((s) => !bot(s, 'Mai').stale)
    expect(titles(bot(again, 'Mai'))).toEqual(['sau khi đọc lại'])
    expect(again.state).toBe('ok')
  })

  it('a command that hangs: stopped at the time limit, the bot is not read, the next bot still is', async () => {
    start(
      {
        bots: [SEN, MAI],
        items: { '|Mai': [item({ title: 'việc của Mai' })] },
        modes: { '|Sen': 'hang' },
      },
      { timeoutMs: 300 },
    )
    const snapshot = await until((s) => s.bots.length === 2 && bot(s, 'Sen').error !== null && bot(s, 'Mai').readAt !== null)
    expect(bot(snapshot, 'Sen')).toMatchObject({ readAt: null, stale: true, error: 'timeout' })
    expect(bot(snapshot, 'Mai')).toMatchObject({ stale: false, error: null })
    expect(titles(bot(snapshot, 'Mai'))).toEqual(['việc của Mai'])
  })

  it('a read that is still going on after three rounds shows the bot as old before it fails', async () => {
    const now = 1_800_000_000_000
    clock = now
    const scenario: Scenario = { bots: [MAI], items: { '|Mai': [item({ title: 'việc của Mai' })] } }
    start(scenario, { staleAfterMs: undefined }) // the board's own limit: three rounds
    await until(everyBotRead)

    fake.set({ ...scenario, modes: { '|Mai': 'hang' } })
    await until(() => existsSync(join(fake.dir, 'hang.pids'))) // the read that hangs has begun
    clock = now + 3 * POLL_MS + 1
    const snapshot = board.snapshot()
    expect(bot(snapshot, 'Mai')).toMatchObject({ stale: true, error: null, readAt: now })
    expect(snapshot.state).toBe('old')
  })
})

describe('stale data and recovery', () => {
  it('keeps the last data when Orca cannot be read, says it is old, and recovers by itself', async () => {
    const scenario: Scenario = {
      bots: [MAI, SEN],
      items: { '|Mai': [item({ title: 'việc cũ của Mai' })], '|Sen': [item({ title: 'việc của Sen' })] },
    }
    start(scenario)
    const good = await until(everyBotRead)
    expect(good.state).toBe('ok')

    // Orca goes away: the bot list and every item list fail.
    fake.set({ ...scenario, list: 'fail', machines: { '': 'fail' } })
    const old = await until((s) => s.state === 'old')
    expect(old.roster.error).toBe('failed')
    expect(old.bots.map((b) => [b.name, b.stale, b.error])).toEqual([
      ['Mai', true, 'failed'],
      ['Sen', true, 'failed'],
    ])
    expect(titles(bot(old, 'Mai'))).toEqual(['việc cũ của Mai'])
    // The time of the last good read does not move while nothing is read.
    const lastGood = old.lastGoodAt
    expect(lastGood).toBe(Math.max(bot(old, 'Mai').readAt!, bot(old, 'Sen').readAt!))
    await new Promise((resolve) => setTimeout(resolve, 2 * POLL_MS))
    expect(board.snapshot().lastGoodAt).toBe(lastGood)

    // Orca is back, with a change made meanwhile.
    fake.set({ ...scenario, items: { ...scenario.items, '|Mai': [item({ title: 'việc mới của Mai' })] } })
    const back = await until((s) => s.state === 'ok')
    expect(titles(bot(back, 'Mai'))).toEqual(['việc mới của Mai'])
    expect(back.lastGoodAt!).toBeGreaterThan(lastGood!)
    expect(back.roster.error).toBeNull()
  })

  it('started before Orca runs: says nothing was read yet, then fills in by itself', async () => {
    const scenario: Scenario = { bots: [MAI], items: { '|Mai': [item({ title: 'việc của Mai' })] } }
    start({ ...scenario, list: 'fail' })
    const before = await until((s) => s.roster.error !== null)
    expect(before).toMatchObject({ state: 'never', lastGoodAt: null, bots: [], roster: { readAt: null, error: 'failed' } })

    fake.set(scenario)
    const after = await until(everyBotRead)
    expect(after.state).toBe('ok')
    expect(titles(bot(after, 'Mai'))).toEqual(['việc của Mai'])
  })
})

describe('the bots change', () => {
  it('a new bot shows up by itself, with its items; a removed bot goes', async () => {
    const scenario: Scenario = { bots: [MAI], items: { '|Mai': [item({ title: 'việc của Mai' })] } }
    start(scenario)
    await until(everyBotRead)

    fake.set({ bots: [MAI, CUC], items: { ...scenario.items, '|Cúc': [item({ title: 'việc đầu của Cúc' })] } })
    const more = await until((s) => s.bots.length === 2 && everyBotRead(s))
    expect(more.bots.map((b) => b.name)).toEqual(['Mai', 'Cúc'])
    expect(titles(bot(more, 'Cúc'))).toEqual(['việc đầu của Cúc'])

    fake.set({ bots: [CUC], items: { '|Cúc': [item({ title: 'việc đầu của Cúc' })] } })
    const fewer = await until((s) => s.bots.length === 1)
    expect(fewer.bots.map((b) => b.name)).toEqual(['Cúc'])
  })

  it('does not make a new bot wait for the next round of its machine', async () => {
    // A stub source with a slow bot list, so that the machine's round has just
    // begun when the list comes back with the new bot. Without a nudge the bot
    // would be read a whole round later.
    const ROUND = 600
    let bots: SourceBot[] = [{ id: 'bot-1', name: 'Mai', machine: null }]
    let listedAt = 0
    let readAt = 0
    const stub: BoardSource = {
      listBots: async () => {
        const answer = { bots, away: [] }
        await new Promise((resolve) => setTimeout(resolve, 50))
        if (answer.bots.length === 2 && listedAt === 0) listedAt = Date.now()
        return answer
      },
      listItems: async (b) => {
        if (b.name === 'Cúc' && readAt === 0) readAt = Date.now()
        return []
      },
    }
    board = createBoard({ source: stub, pollMs: ROUND })
    board.start()
    await until(everyBotRead)
    bots = [...bots, { id: 'bot-3', name: 'Cúc', machine: null }]
    await until((s) => s.bots.length === 2 && everyBotRead(s))
    expect(readAt - listedAt).toBeLessThan(ROUND / 2)
  })
})

describe('bots of another machine', () => {
  const scenario: Scenario = {
    bots: [MAI, LAN, VY],
    items: {
      '|Mai': [item({ title: 'việc ở máy này' })],
      'May Phu|Lan Anh': [item({ title: 'việc của Lan Anh' })],
      'May Phu|Vy': [],
    },
  }

  it('are read with the name of their machine; the same name on two machines is two bots', async () => {
    const twin = { id: 'bot-1', name: 'Mai', server: OTHER } // same name and even the same id, other machine
    start({ bots: [MAI, twin], items: { '|Mai': [item({ title: 'ở máy này' })], 'May Phu|Mai': [item({ title: 'ở máy phụ' })] } })
    const snapshot = await until((s) => s.bots.length === 2 && everyBotRead(s))
    expect(snapshot.bots.map((b) => [b.name, b.machine, titles(b)])).toEqual([
      ['Mai', null, ['ở máy này']],
      ['Mai', 'Máy phụ', ['ở máy phụ']],
    ])
    expect(new Set(snapshot.bots.map((b) => b.key)).size).toBe(2)
  })

  it('a machine that hangs: only its bots are old, and this Mac is read as often as before', async () => {
    start(scenario, { timeoutMs: 2000 })
    await until((s) => s.bots.length === 3 && everyBotRead(s))

    fake.set({
      ...scenario,
      items: { ...scenario.items, '|Mai': [item({ title: 'việc mới ở máy này' })] },
      machines: { 'May Phu': 'hang' },
    })
    // While one read of the other machine runs into its 2 s limit, this Mac is read many times.
    const localReads = new Set<number>()
    const snapshot = await until((s) => {
      localReads.add(bot(s, 'Mai').readAt!)
      return bot(s, 'Lan Anh').error !== null
    })
    expect(localReads.size).toBeGreaterThanOrEqual(4)

    expect(bot(snapshot, 'Lan Anh')).toMatchObject({ stale: true, error: 'timeout', machine: 'Máy phụ' })
    expect(titles(bot(snapshot, 'Lan Anh'))).toEqual(['việc của Lan Anh'])
    expect(bot(snapshot, 'Mai')).toMatchObject({ stale: false, error: null })
    expect(titles(bot(snapshot, 'Mai'))).toEqual(['việc mới ở máy này'])
    expect(snapshot.state).toBe('partial')

    // Vy has no items: not read is still not the same as no work.
    const both = await until((s) => bot(s, 'Vy').error !== null)
    expect(bot(both, 'Vy')).toMatchObject({ stale: true, error: 'timeout', items: [] })

    // The machine is back: its bots are read again.
    fake.set(scenario)
    const back = await until((s) => s.state === 'ok')
    expect(back.bots.every((b) => !b.stale)).toBe(true)
  }, 20_000) // two reads run into their time limit

  it('a machine that is away and left out of the bot list: its bots stay, as old', async () => {
    start(scenario)
    await until((s) => s.bots.length === 3 && everyBotRead(s))

    fake.set({ ...scenario, bots: [MAI], unreachable: [{ name: 'Máy phụ' }], machines: { 'May Phu': 'fail' } })
    const away = await until((s) => s.away.length > 0 && bot(s, 'Lan Anh').error !== null && bot(s, 'Vy').error !== null)
    expect(away.away).toEqual(['Máy phụ'])
    expect(away.bots.map((b) => [b.name, b.stale])).toEqual([
      ['Mai', false],
      ['Lan Anh', true],
      ['Vy', true],
    ])
    expect(titles(bot(away, 'Lan Anh'))).toEqual(['việc của Lan Anh'])
    expect(away.state).toBe('partial')

    fake.set(scenario)
    const back = await until((s) => s.state === 'ok')
    expect(back.away).toEqual([])
    expect(back.bots.map((b) => b.name)).toEqual(['Mai', 'Lan Anh', 'Vy'])
  })

  it('a bot list that hangs: bots seen before stay, and this Mac is still read', async () => {
    start(scenario, { timeoutMs: 400 })
    await until((s) => s.bots.length === 3 && everyBotRead(s))

    fake.set({
      ...scenario,
      list: 'hang',
      items: { ...scenario.items, '|Mai': [item({ title: 'đổi trong lúc danh sách treo' })] },
      machines: { 'May Phu': 'hang' },
    })
    const snapshot = await until(
      (s) => s.roster.error !== null && bot(s, 'Lan Anh').error !== null && titles(bot(s, 'Mai'))[0] !== 'việc ở máy này',
    )
    expect(snapshot.roster.error).toBe('timeout')
    expect(snapshot.bots.map((b) => [b.name, b.stale])).toEqual([
      ['Mai', false],
      ['Lan Anh', true],
      ['Vy', expect.any(Boolean)],
    ])
    expect(titles(bot(snapshot, 'Mai'))).toEqual(['đổi trong lúc danh sách treo'])
    expect(titles(bot(snapshot, 'Lan Anh'))).toEqual(['việc của Lan Anh'])
    expect(snapshot.state).toBe('partial')
  })

  it('a bot that is gone while its machine still lists another is removed', async () => {
    start(scenario)
    await until((s) => s.bots.length === 3 && everyBotRead(s))
    fake.set({ ...scenario, bots: [MAI, VY] })
    const snapshot = await until((s) => s.bots.length === 2)
    expect(snapshot.bots.map((b) => b.name)).toEqual(['Mai', 'Vy'])
  })
})

describe('the numbers of the items', () => {
  const FAR = { name: 'Máy xa', on: 'May Xa' }
  const HOA = { id: 'bot-6', name: 'Hoa', server: FAR }
  const DAO = { id: 'bot-7', name: 'Đào', server: { name: 'Kho ảnh', on: 'Kho Anh' } }
  const marks = (snapshot: BoardSnapshot) => Object.fromEntries(snapshot.bots.map((b) => [b.name, b.mark]))

  it('/api/board gives every item its number and every bot what stands before it: # here, a letter of the machine there', async () => {
    const missing = item({ title: 'không có số', updatedAt: 1 })
    delete missing.number
    start({
      bots: [MAI, LAN],
      items: {
        '|Mai': [item({ title: 'ở máy này', number: 54, updatedAt: 3 }), item({ title: 'số sai', number: '54', updatedAt: 2 }), missing],
        'May Phu|Lan Anh': [
          item({ title: 'ở máy phụ', number: 54, updatedAt: 2 }),
          item({ title: 'việc khác ở máy phụ', number: 127, updatedAt: 1 }),
        ],
      },
    })
    await until((s) => s.bots.length === 2 && everyBotRead(s))

    const server = await startBoardServer({
      port: 0,
      webDir: fileURLToPath(new URL('../../../giao-ban', import.meta.url)),
      snapshot: board.snapshot,
    })
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`)
      const answer = (await res.json()) as BoardSnapshot
      expect(answer.bots.map((b) => [b.name, b.mark, b.items.map((i) => [i.title, i.number])])).toEqual([
        // A missing or wrong number is none, and the item is there all the same.
        ['Mai', '#', [['ở máy này', 54], ['số sai', null], ['không có số', null]]],
        // The other machine counts on its own: its 54 is another item, and its letter says so.
        ['Lan Anh', 'M', [['ở máy phụ', 54], ['việc khác ở máy phụ', 127]]],
      ])
      expect(answer.state).toBe('ok')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
  })

  it('two other machines with the same first letter take more letters, and keep them while one of them is away', async () => {
    const scenario: Scenario = {
      bots: [MAI, LAN, HOA, DAO],
      items: { 'May Phu|Lan Anh': [item({ number: 7 })], 'May Xa|Hoa': [item({ number: 7 })] },
    }
    const letters = { Mai: '#', 'Lan Anh': 'MÁYP', Hoa: 'MÁYX', Đào: 'K' }
    start(scenario)
    expect(marks(await until((s) => s.bots.length === 4 && everyBotRead(s)))).toEqual(letters)

    // 'Máy xa' does not answer, and is still in the bot list.
    fake.set({ ...scenario, machines: { 'May Xa': 'fail' } })
    expect(marks(await until((s) => bot(s, 'Hoa').error !== null))).toEqual(letters)

    // Then it is left out of the bot list and named as away: its bot stays, and nobody's letters change.
    fake.set({ ...scenario, bots: [MAI, LAN, DAO], unreachable: [{ name: 'Máy xa' }], machines: { 'May Xa': 'fail' } })
    const away = await until((s) => s.away.length > 0)
    expect(marks(away)).toEqual(letters)
    expect(bot(away, 'Hoa')).toMatchObject({ stale: true, items: [{ number: 7 }] })

    fake.set(scenario)
    expect(marks(await until((s) => s.state === 'ok' && s.away.length === 0))).toEqual(letters)
  })

  it('a board that starts while a machine is away knows it by its name: the letters are the same once it is back', async () => {
    start({ bots: [MAI, LAN], unreachable: [{ name: 'Máy xa' }] })
    expect(marks(await until((s) => s.bots.length === 2 && everyBotRead(s)))).toEqual({ Mai: '#', 'Lan Anh': 'MÁYP' })

    fake.set({ bots: [MAI, LAN, HOA] })
    expect(marks(await until((s) => s.bots.length === 3 && everyBotRead(s)))).toEqual({ Mai: '#', 'Lan Anh': 'MÁYP', Hoa: 'MÁYX' })
  })
})

describe('the letters of a machine', () => {
  /** The marks of machines with these names, in the order given; each has an address of its own, in that order. */
  const of = (...names: string[]): (string | undefined)[] => {
    const machines = names.map((name, at) => ({ name, on: `may-${at}` }))
    const marks = machineMarks(machines)
    return machines.map((machine) => marks.get(machine.on))
  }

  it('one letter, in upper case; more letters only for machines that share them, whatever the case', () => {
    expect(of('máy phụ')).toEqual(['M'])
    expect(of('máy phụ', 'Kho ảnh')).toEqual(['M', 'K'])
    expect(of('Máy phụ', 'Máy xa', 'Kho ảnh')).toEqual(['MÁYP', 'MÁYX', 'K'])
    expect(of('xoài', 'XOAN', 'Xuân')).toEqual(['XOÀ', 'XOA', 'XU'])
  })

  it('only letters count: digits, spaces and signs are left out, so no mark of letters ends in a digit', () => {
    expect(of('M1 Tím', 'M2 Xanh')).toEqual(['MT', 'MX'])
    expect(of('3 cây', '3-con')).toEqual(['CÂ', 'CO'])
    // A letter outside the first 65,536 characters is one letter, not two halves.
    expect(of('\u{10428}a', '\u{20000}a')).toEqual(['\u{10400}', '\u{20000}'])
    // A letter written as a letter and its marks apart is the same letter, not the bare one.
    expect(of('Mận'.normalize('NFD'), 'Man')).toEqual(['MẬ', 'MA'])
  })

  it('a name that is the start of another is taken whole', () => {
    expect(of('Sen', 'Sen đá')).toEqual(['SEN', 'SENĐ'])
    expect(of('Sen đá', 'sen', 'Sen đỏ')).toEqual(['SENĐÁ', 'SEN', 'SENĐỎ'])
  })

  it('machines with the same letters share them and are told apart by their place: by name, then by address', () => {
    expect(of('Máy phụ', 'Máy phụ')).toEqual(['M1-', 'M2-'])
    // The address decides, not the order they are listed in.
    const same = machineMarks([{ name: 'Máy phụ', on: 'b' }, { name: 'Máy phụ', on: 'a' }])
    expect([same.get('a'), same.get('b')]).toEqual(['M1-', 'M2-'])
    // Equal but for case, digits and signs: the name decides.
    expect(of('may-phu 2', 'Máy xa', 'May Phu 1')).toEqual(['MA2-', 'MÁ', 'MA1-'])
    expect(of('Sen 2', 'Sen 1', 'Sen đá')).toEqual(['SEN2-', 'SEN1-', 'SENĐ'])
  })

  it('a name without a letter counts as "Máy"', () => {
    expect(of('2024', 'Kho ảnh')).toEqual(['M', 'K'])
    expect(of('2024', 'Mận')).toEqual(['MÁ', 'MẬ'])
    expect(of('', '2024', '---')).toEqual(['M1-', 'M3-', 'M2-'])
    expect(of('2024', 'Máy')).toEqual(['M1-', 'M2-'])
  })

  it('no two machines get the same mark, in whatever order they are given', () => {
    const names = ['Máy phụ', 'Máy xa', 'máy', 'MÁY', 'May', 'Mận', 'Sen', 'Sen đá', 'Sen 1', 'Sen 2', '2024', '', 'Kho ảnh', 'kho', 'Xoài']
    const machines = names.map((name, at) => ({ name, on: `may-${at}` }))
    const marks = machineMarks(machines)
    expect(marks.size).toBe(names.length)
    expect(new Set(marks.values()).size).toBe(names.length)
    // Letters, and for machines with the same letters a place and a dash: a number after it reads in one way only.
    for (const mark of marks.values()) expect(mark).toMatch(/^\p{L}+(\d+-)?$/u)
    expect(machineMarks([...machines].reverse())).toEqual(marks)
  })

  it('a machine known by its name only gets no mark, and the others keep clear of it', () => {
    const known = [{ name: 'Máy phụ', on: 'May Phu' }]
    expect([...machineMarks(known, ['Máy xa'])]).toEqual([['May Phu', 'MÁYP']])
    // A name of a machine that is known is that machine, however often it is named.
    expect([...machineMarks(known, ['Máy phụ', 'Máy phụ'])]).toEqual([['May Phu', 'M']])
    expect([...machineMarks([], ['Máy xa', 'Máy xa'])]).toEqual([])
  })
})

describe('reads never overlap', () => {
  it('one read of the bot list and one read per machine at a time, machines side by side', async () => {
    const running = new Map<string, number>()
    const most = new Map<string, number>()
    let sideBySide = false
    const enter = async (what: string) => {
      running.set(what, (running.get(what) ?? 0) + 1)
      most.set(what, Math.max(most.get(what) ?? 0, running.get(what)!))
      if ((running.get('') ?? 0) > 0 && (running.get('May Phu') ?? 0) > 0) sideBySide = true
      await new Promise((resolve) => setTimeout(resolve, 15))
      running.set(what, running.get(what)! - 1)
    }
    const stub: BoardSource = {
      listBots: async () => {
        await enter('list')
        return {
          bots: [
            { id: 'bot-1', name: 'Mai', machine: null },
            { id: 'bot-2', name: 'Sen', machine: null },
            { id: 'bot-4', name: 'Lan Anh', machine: OTHER },
            { id: 'bot-5', name: 'Vy', machine: OTHER },
          ],
          away: [],
        }
      },
      listItems: async (b) => {
        await enter(b.machine?.on ?? '')
        return []
      },
    }
    board = createBoard({ source: stub, pollMs: 5 })
    board.start()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(Object.fromEntries(most)).toEqual({ list: 1, '': 1, 'May Phu': 1 })
    expect(sideBySide).toBe(true)
  })
})

describe('finding an item', () => {
  it('finds what the snapshot shows, under its own bot, and nothing else', async () => {
    const now = 1_800_000_000_000
    clock = now
    start({
      bots: [MAI, SEN, LAN, { id: 'bot-1', name: 'Mai ở máy phụ', server: OTHER }],
      items: {
        '|Mai': [
          item({ uid: 'open', status: 'in_progress', updatedAt: now }),
          item({ uid: 'done-23h59', status: 'done', closedAt: now - 24 * HOUR + 60_000, updatedAt: now - 1 }),
          item({ uid: 'done-25h', status: 'done', closedAt: now - 25 * HOUR, updatedAt: now - 2 }),
          item({ uid: 'cancelled', status: 'canceled', closedAt: now, updatedAt: now - 3 }),
          item({ uid: 'unknown', status: 'a_status_of_tomorrow', updatedAt: now - 4 }),
        ],
        '|Sen': [item({ uid: 'of-sen', updatedAt: now })],
        'May Phu|Lan Anh': [item({ uid: 'of-lan', updatedAt: now })],
      },
    })
    const snapshot = await until(everyBotRead)
    const key = (name: string) => bot(snapshot, name).key

    const found = board.find(key('Mai'), 'open')!
    expect(found.bot).toEqual({ id: 'bot-1', name: 'Mai', machine: null })
    // The names of the bots of the same machine, by id: the two machines both have a 'bot-1'.
    expect([...found.names]).toEqual([['bot-1', 'Mai'], ['bot-2', 'Sen']])
    const remote = board.find(key('Lan Anh'), 'of-lan')!
    expect(remote.bot.machine).toEqual(OTHER)
    expect([...remote.names]).toEqual([['bot-4', 'Lan Anh'], ['bot-1', 'Mai ở máy phụ']])
    expect(board.find(key('Mai'), 'done-23h59')).not.toBeNull()

    // Not on the board: closed too long ago, cancelled, a status the board does not know.
    for (const id of ['done-25h', 'cancelled', 'unknown', 'no-such-item', '']) expect(board.find(key('Mai'), id)).toBeNull()
    // On the board, but not of this bot; and keys that are no bot's.
    expect(board.find(key('Mai'), 'of-sen')).toBeNull()
    expect(board.find(key('Mai'), 'of-lan')).toBeNull()
    expect(board.find(key('Mai ở máy phụ'), 'open')).toBeNull()
    for (const botKey of ['', 'Mai', 'bot-1', '["","bot-9"]', '__proto__']) expect(board.find(botKey, 'open')).toBeNull()

    // Two minutes later the closed item has left the board, and is not found any more.
    clock = now + 2 * 60_000
    expect(board.find(key('Mai'), 'done-23h59')).toBeNull()
    expect(board.find(key('Mai'), 'open')).not.toBeNull()
  })
})

describe('titles with HTML in them', () => {
  it('stay the plain strings they are', async () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script> & "quotes"'
    start({
      bots: [{ id: 'bot-1', name: '<b>Mai</b>' }],
      items: { '|<b>Mai</b>': [item({ title: hostile, status: 'waiting', wait: { text: '<i>đợi</i>', at: 1 } })] },
    })
    const snapshot = await until(everyBotRead)
    expect(snapshot.bots[0]!.name).toBe('<b>Mai</b>')
    expect(snapshot.bots[0]!.items[0]).toMatchObject({ title: hostile, line: '<i>đợi</i>' })
  })
})

describe('the project of every item', () => {
  const TABLE = {
    projects: [
      { name: 'Vườn Xanh', repos: ['vuon-xanh'], words: ['nhà kính'] },
      { name: 'Thư viện sách', repos: ['thu-vien-sach'], words: ['mã vạch'] },
      { name: 'Sổ tay nấu ăn', repos: ['so-tay-nau-an'] },
    ],
  }
  const linkTo = (repo: string) => ({ kind: 'url', ref: `https://github.com/ban-be/${repo}/issues/1` })
  /** A workspace as Orca names it: an id, and the path of a checkout in the folder of its repository. */
  const workspaceOf = (repo: string) => `11111111-1111-4111-8111-111111111111::/Users/nguoi-dung-bia/orca/workspaces/${repo}/nhanh-thu`
  const runsIn = (repo: string, over: Record<string, unknown> = {}) => ({ live: false, show: { workspace: workspaceOf(repo) }, ...over })

  /** Start a board that places its items; `table` goes into a file beside the made-up command, and is the setting. */
  function startPlacing(
    scenario: Scenario,
    opts: { table?: unknown; detailTimeoutMs?: number; perRound?: number; retryMs?: number; endedTries?: number } = {},
  ): { tableFile: string } {
    fake = makeFakeOrca(scenario)
    const tableFile = join(fake.dir, 'projects.json')
    if (opts.table !== undefined) writeFileSync(tableFile, JSON.stringify(opts.table))
    source = createOrcaSource({ bin: fake.bin, timeoutMs: 4000, detailTimeoutMs: opts.detailTimeoutMs })
    const projects = createProjects({
      source,
      file: opts.table === undefined ? undefined : tableFile,
      checkMs: 0,
      perRound: opts.perRound,
      retryMs: opts.retryMs,
      endedTries: opts.endedTries,
    })
    board = createBoard({ source, projects, pollMs: POLL_MS, staleAfterMs: 60_000 })
    board.start()
    return { tableFile }
  }

  const placed = (snapshot: BoardSnapshot) => Object.fromEntries(snapshot.bots.flatMap((b) => b.items.map((i) => [i.title, i.belongsTo])))
  /** The reads of where a worker runs, as the made-up command saw them. */
  const shows = () => fake.calls().map((call) => call.args).filter((args) => args[1] === 'worker-show')
  const rounds = (name: string) => fake.calls().filter((call) => call.args[2] === 'list' && call.args.includes(name)).length
  /** These tests wait for several rounds, each of which starts a few processes: more time than the usual five seconds. */
  const LONG = 30_000

  it('/api/board gives every item its project and the sections in their order; the text of the other views stays', async () => {
    startPlacing(
      {
        bots: [MAI, LAN],
        items: {
          '|Mai': [
            item({ title: 'có liên kết', links: [linkTo('thu-vien-sach')], updatedAt: 9 }),
            item({ title: 'worker chạy trong kho', links: [workerLink('ctx_a1')], updatedAt: 8 }),
            item({ title: 'dựng nhà kính', updatedAt: 7 }),
            item({ title: 'kho không có trong bảng', links: [linkTo('kho-anh')], updatedAt: 6 }),
            item({ title: 'không có gì', updatedAt: 5 }),
            item({ title: 'hai kho', links: [linkTo('so-tay-nau-an'), linkTo('kho-anh')], updatedAt: 4 }),
          ],
          'May Phu|Lan Anh': [item({ title: 'ở máy phụ', links: [workerLink('ctx_a1')], updatedAt: 3 })],
        },
        workers: { '|ctx_a1': runsIn('vuon-xanh'), 'May Phu|ctx_a1': runsIn('an-pha') },
      },
      { table: TABLE },
    )
    const all = { 'có liên kết': 'Thư viện sách', 'worker chạy trong kho': 'Vườn Xanh', 'dựng nhà kính': 'Vườn Xanh', 'kho không có trong bảng': 'kho-anh', 'không có gì': null, 'hai kho': 'Sổ tay nấu ăn', 'ở máy phụ': 'an-pha' }
    await until((s) => s.bots.length === 2 && everyBotRead(s) && JSON.stringify(placed(s)) === JSON.stringify(all), LONG)

    const server = await startBoardServer({
      port: 0,
      webDir: fileURLToPath(new URL('../../../giao-ban', import.meta.url)),
      snapshot: board.snapshot,
    })
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`)
      const text = await res.text()
      const answer = JSON.parse(text) as BoardSnapshot
      expect(placed(answer)).toEqual(all)
      // The table's own order, then the others by name. No section for a project without an item.
      expect(answer.projects).toEqual({ names: ['Vườn Xanh', 'Thư viện sách', 'Sổ tay nấu ăn', 'an-pha', 'kho-anh'], unread: null })
      // What the cards of the other two views show is as it was: the repositories of the links, and nothing else.
      expect(Object.fromEntries(answer.bots.flatMap((b) => b.items.map((i) => [i.title, i.project])))).toEqual({
        'có liên kết': 'thu-vien-sach', 'worker chạy trong kho': null, 'dựng nhà kính': null, 'kho không có trong bảng': 'kho-anh',
        'không có gì': null, 'hai kho': 'so-tay-nau-an, kho-anh', 'ở máy phụ': null,
      })
      // Of an item exactly these fields, and of a worker nothing: not its handle, not where it runs.
      for (const one of answer.bots.flatMap((b) => b.items)) {
        expect(Object.keys(one).sort()).toEqual(['answered', 'ask', 'at', 'belongsTo', 'due', 'id', 'line', 'next', 'number', 'project', 'report', 'seen', 'status', 'title', 'waitsFor'])
      }
      for (const never of ['ctx_a1', 'nguoi-dung-bia', 'orca/workspaces', 'nhanh-thu', '11111111-1111']) expect(text).not.toContain(never)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }

    // Asked once per worker, on the machine of its item, and only where the links did not say it.
    // (The two machines are read side by side: which of them asked first is open.)
    expect(shows().sort((a, b) => a.length - b.length)).toEqual([
      ['orchestration', 'worker-show', '--dispatch', 'ctx_a1', '--json'],
      ['orchestration', 'worker-show', '--dispatch', 'ctx_a1', '--json', '--environment', 'May Phu'],
    ])
  }, LONG)

  it('the worker is asked by its newest handle; a handle that is none of Orca never becomes an argument', async () => {
    startPlacing({
      bots: [MAI],
      items: {
        '|Mai': [
          item({ title: 'chạy lại một lần', links: [workerLink('ctx_first', { latest: 'ctx_newest' })], updatedAt: 3 }),
          item({ title: 'tên lạ', links: [workerLink('--help'), workerLink('ctx a'), workerLink('ctx_ok', { latest: '--environment' }), workerLink('x'.repeat(200))], updatedAt: 2 }),
          item({ title: 'không phải worker', links: [{ kind: 'automation', ref: 'ctx_timer', active: true }], updatedAt: 1 }),
        ],
      },
      workers: { '|ctx_newest': runsIn('vuon-xanh'), '|ctx_first': runsIn('thu-vien-sach'), '|ctx_ok': runsIn('kho-anh') },
    })
    const snapshot = await until((s) => everyBotRead(s) && placed(s)['tên lạ'] === 'kho-anh' && placed(s)['chạy lại một lần'] === 'vuon-xanh')
    expect(placed(snapshot)).toEqual({ 'chạy lại một lần': 'vuon-xanh', 'tên lạ': 'kho-anh', 'không phải worker': null })
    expect(shows().map((args) => args[3]).sort()).toEqual(['ctx_newest', 'ctx_ok']) // two at a time: either may be first
  }, LONG)

  it('a table that changes is in use without a restart; one that breaks leaves the last good one in use, and says so', async () => {
    const { tableFile } = startPlacing(
      { bots: [MAI], items: { '|Mai': [item({ title: 'có liên kết', links: [linkTo('thu-vien-sach')] }), item({ title: 'dựng nhà kính' })] } },
      { table: TABLE },
    )
    expect((await until(everyBotRead)).projects).toEqual({ names: ['Vườn Xanh', 'Thư viện sách'], unread: null })

    writeFileSync(tableFile, JSON.stringify({ projects: [{ name: 'Sách', repos: ['thu-vien-sach'] }, { name: 'Vườn', words: ['nhà kính'] }] }))
    expect(board.snapshot().projects).toEqual({ names: ['Sách', 'Vườn'], unread: null })
    expect(placed(board.snapshot())).toEqual({ 'có liên kết': 'Sách', 'dựng nhà kính': 'Vườn' })

    writeFileSync(tableFile, '{ "projects": [ { "name": "Sách", ')
    expect(board.snapshot().projects).toEqual({ names: ['Sách', 'Vườn'], unread: 'last' })
    expect(board.snapshot().state).toBe('ok') // the board itself is as well as before
  })

  it('a board that places nothing: no item has a project, and there are no sections', async () => {
    start({ bots: [MAI], items: { '|Mai': [item({ title: 'có liên kết', links: [linkTo('thu-vien-sach'), workerLink('ctx_a1')] })] }, workers: { '|ctx_a1': runsIn('vuon-xanh') } })
    const snapshot = await until(everyBotRead)
    expect([placed(snapshot), snapshot.projects]).toEqual([{ 'có liên kết': null }, { names: [], unread: null }])
    expect(shows()).toEqual([])
  })

  it('a worker that does not answer holds no round back: the items are read as often, and the cards use what is known', async () => {
    startPlacing(
      {
        bots: [MAI],
        items: {
          '|Mai': [
            item({ title: 'worker không trả lời', links: [workerLink('ctx_hang')], updatedAt: 3 }),
            item({ title: 'worker trả lời', links: [workerLink('ctx_ok')], updatedAt: 2 }),
            item({ title: 'có liên kết', links: [linkTo('thu-vien-sach')], updatedAt: 1 }),
          ],
        },
        workers: { '|ctx_hang': { mode: 'hang' }, '|ctx_ok': runsIn('vuon-xanh') },
      },
      { detailTimeoutMs: 20_000 },
    )
    const started = Date.now()
    // Five more rounds while that read is still out: it has a time limit of 20 s.
    await until((s) => everyBotRead(s) && rounds('Mai') >= 6 && placed(s)['worker trả lời'] === 'vuon-xanh', LONG)
    expect(Date.now() - started).toBeLessThan(15_000)
    const snapshot = board.snapshot()
    expect(placed(snapshot)).toEqual({ 'worker không trả lời': null, 'worker trả lời': 'vuon-xanh', 'có liên kết': 'thu-vien-sach' })
    expect([snapshot.state, bot(snapshot, 'Mai').stale]).toEqual(['ok', false])
    // Asked once each: not again on every round.
    expect(shows().map((args) => args[3]).sort()).toEqual(['ctx_hang', 'ctx_ok'])
  }, LONG)

  it('a few workers per round, and each of them once', async () => {
    const workers: Scenario['workers'] = {}
    const items = Array.from({ length: 6 }, (_, n) => {
      workers[`|ctx_${n}`] = runsIn('vuon-xanh')
      return item({ title: `việc ${n}`, links: [workerLink(`ctx_${n}`)] })
    })
    startPlacing({ bots: [MAI], items: { '|Mai': items }, workers }, { perRound: 2 })
    // At every look: never more reads than two for each round that was started.
    const known = (s: BoardSnapshot) => Object.values(placed(s)).filter((name) => name !== null).length
    await until((s) => {
      expect(shows().length).toBeLessThanOrEqual(2 * rounds('Mai'))
      return known(s) === 6
    }, LONG)
    const needed = rounds('Mai')
    expect(needed).toBeGreaterThanOrEqual(3)
    // Two rounds later nothing was asked a second time.
    await until(() => rounds('Mai') >= needed + 2, LONG)
    expect(shows().map((args) => args[3]).sort()).toEqual(items.map((_, n) => `ctx_${n}`).sort())
  }, LONG)

  it('a read that fails is tried again later, and for a worker that has ended only a few times', async () => {
    startPlacing(
      {
        bots: [MAI],
        items: {
          '|Mai': [
            item({ title: 'đã xong', links: [workerLink('ctx_ended')], updatedAt: 2 }),
            item({ title: 'đang chạy', links: [workerLink('ctx_running', { state: 'working', settledAt: null })], updatedAt: 1 }),
          ],
        },
        workers: { '|ctx_ended': { mode: 'fail' }, '|ctx_running': { mode: 'fail' } },
      },
      { retryMs: 1, endedTries: 2 }, // "later" is the next round here
    )
    const times = (ctx: string) => shows().filter((args) => args[3] === ctx).length
    await until(() => times('ctx_running') >= 5, LONG)
    expect(times('ctx_ended')).toBe(2)
    const snapshot = board.snapshot()
    expect([placed(snapshot), snapshot.state]).toEqual([{ 'đã xong': null, 'đang chạy': null }, 'ok'])
  }, LONG)

  it('only for what is on the board, and not on a machine while it gives no answer', async () => {
    const now = Date.now()
    const scenario: Scenario = {
      bots: [MAI, LAN],
      items: {
        '|Mai': [
          item({ title: 'đang mở', links: [workerLink('ctx_open')], updatedAt: now }),
          item({ title: 'xong hôm qua', status: 'done', closedAt: now - HOUR, links: [workerLink('ctx_done')], updatedAt: now - HOUR }),
          item({ title: 'xong lâu rồi', status: 'done', closedAt: now - 30 * HOUR, links: [workerLink('ctx_old')], updatedAt: now - 30 * HOUR }),
          item({ title: 'đã huỷ', status: 'canceled', closedAt: now, links: [workerLink('ctx_cancelled')], updatedAt: now }),
        ],
        'May Phu|Lan Anh': [item({ title: 'ở máy phụ', links: [workerLink('ctx_far', { state: 'working', settledAt: null })], updatedAt: now })],
      },
      // The worker of the other machine has no workspace yet: it is asked again, here with every round.
      workers: { '|ctx_open': runsIn('vuon-xanh'), '|ctx_done': runsIn('vuon-xanh'), 'May Phu|ctx_far': { live: true, show: { workspace: null } } },
    }
    startPlacing(scenario, { retryMs: 1 })
    const far = () => shows().filter((args) => args[3] === 'ctx_far').length
    await until((s) => s.bots.length === 2 && far() >= 2 && placed(s)['xong hôm qua'] === 'vuon-xanh' && placed(s)['đang mở'] === 'vuon-xanh', LONG)
    expect(new Set(shows().map((args) => args[3]))).toEqual(new Set(['ctx_open', 'ctx_done', 'ctx_far']))

    // The machine stops answering: its items stay on the board, and it is not asked about their workers.
    fake.set({ ...scenario, machines: { 'May Phu': 'fail' } })
    await until((s) => bot(s, 'Lan Anh').stale, LONG)
    const failedAt = rounds('Lan Anh')
    await until(() => rounds('Lan Anh') >= failedAt + 1, LONG) // what an earlier round started has run by now
    const before = far()
    await until(() => rounds('Lan Anh') >= failedAt + 4, LONG)
    expect(far()).toBe(before)
    expect(placed(board.snapshot())['ở máy phụ']).toBeNull()

    // It answers again, and the worker has its workspace: asked, and placed.
    fake.set({ ...scenario, workers: { ...scenario.workers, 'May Phu|ctx_far': runsIn('vuon-xanh') } })
    const snapshot = await until((s) => placed(s)['ở máy phụ'] === 'vuon-xanh', LONG)
    expect(placed(snapshot)).toEqual({ 'đang mở': 'vuon-xanh', 'xong hôm qua': 'vuon-xanh', 'ở máy phụ': 'vuon-xanh' })
    expect(far()).toBeGreaterThan(before)
    // Never for an item that has left the board, and once for a worker whose repository was found.
    const asked = shows().map((args) => args[3])
    expect(asked.filter((ctx) => ctx !== 'ctx_far').sort()).toEqual(['ctx_done', 'ctx_open'])
  }, LONG)
})

describe('what waiting items wait for', () => {
  const SECRET = 'mat-khau-bia-dat-4821'
  const NOW = new Date(2026, 11, 28, 10).getTime()
  const TOMORROW = new Date(2026, 11, 29, 7, 15).getTime()
  const LONG = 30_000
  let logged: string[] = []

  function startWaiting(scenario: Scenario, detailTimeoutMs?: number): void {
    clock = NOW
    logged = []
    fake = makeFakeOrca(scenario)
    source = createOrcaSource({ bin: fake.bin, timeoutMs: 4000, detailTimeoutMs })
    board = createBoard({
      source,
      automations: source,
      pollMs: POLL_MS,
      staleAfterMs: 60_000,
      now: () => clock ?? Date.now(),
      onChange: (what, error) => logged.push(`${what}: ${error instanceof Error ? error.message : String(error)}`),
    })
    board.start()
  }
  const waiting = (title: string, ref: string, over: Record<string, unknown> = {}) =>
    item({ uid: title, title, status: 'waiting', links: [automationLink(ref, { wakesAt: TOMORROW })], ...over })
  const groups = (snapshot: BoardSnapshot) => ({
    somebody: snapshot.waiting.somebody.map((one) => one.id),
    day: snapshot.waiting.day.map((one) => one.id),
  })
  const reads = () => fake.calls().map((call) => call.args).filter((args) => args[0] === 'automations')
  const rounds = () => fake.calls().filter((call) => call.args[1] === 'item').length

  it('/api/board gives the two groups of all bots in their order, and the dates; nothing of an automation leaves', async () => {
    startWaiting({
      bots: [MAI, SEN, LAN],
      items: {
        '|Mai': [
          waiting('hẹn mai', 'a-once', { updatedAt: 1 }),
          waiting('trông chừng', 'a-watch', { updatedAt: 2 }),
          waiting('không có ngày', 'a-gone', { links: [], updatedAt: 3 }),
          item({ uid: 'cần bạn', title: 'cần bạn, hạn 5/1', status: 'needs_you', wait: { text: 'Trả lời 9:00 ngày 3/1', at: 1 }, updatedAt: 4 }),
        ],
        '|Sen': [
          waiting('sớm hơn', 'x', { links: [], wait: { text: 'Gọi 11:00 ngày 28/12', at: 1 }, updatedAt: 5 }),
          waiting('ngày trong ghi chú', 'x', { links: [], wait: { text: 'Đợi 3/1', at: 1 }, updatedAt: 6 }),
        ],
        // The same id is another automation on another machine.
        'May Phu|Lan Anh': [waiting('ở máy phụ', 'a-watch', { updatedAt: 7 }), waiting('trông ở máy phụ', 'a-once', { wait: { text: '12:00 ngày 30/12', at: 1 }, updatedAt: 8 })],
      },
      automations: {
        '': [automation('a-once', { once: { by: 1 }, prompt: SECRET }), automation('a-watch', { rrule: '*/10 * * * *', prompt: SECRET })],
        'May Phu': [automation('a-watch', { rrule: '0 8 * * 1', prompt: SECRET }), automation('a-once', { rrule: 'FREQ=HOURLY', prompt: SECRET })],
      },
    })
    const wanted = {
      somebody: ['trông ở máy phụ', 'không có ngày', 'trông chừng'],
      day: ['sớm hơn', 'ở máy phụ', 'hẹn mai', 'ngày trong ghi chú'],
    }
    await until((s) => everyBotRead(s) && JSON.stringify(groups(s)) === JSON.stringify(wanted), LONG)

    const server = await startBoardServer({ port: 0, webDir: fileURLToPath(new URL('../../../giao-ban', import.meta.url)), snapshot: board.snapshot })
    try {
      const text = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/board`)).text()
      const answer = JSON.parse(text) as BoardSnapshot
      expect(groups(answer)).toEqual(wanted)
      expect(answer.waiting.day[1]).toEqual({ bot: bot(answer, 'Lan Anh').key, id: 'ở máy phụ' })
      const mai = Object.fromEntries(bot(answer, 'Mai').items.map((one) => [one.id, one]))
      expect(mai['hẹn mai']).toMatchObject({ waitsFor: 'day', next: { at: TOMORROW, hasHour: true }, due: null })
      expect(mai['trông chừng']).toMatchObject({ waitsFor: 'somebody', next: null, due: null })
      expect(mai['cần bạn']).toMatchObject({
        waitsFor: null,
        next: { at: new Date(2027, 0, 3, 9).getTime(), hasHour: true },
        due: { at: new Date(2027, 0, 5).getTime(), hasHour: false },
      })
      for (const never of [SECRET, 'a-once', 'a-watch', 'Hẹn giờ', '*/10', 'FREQ=']) expect([never, text.includes(never)]).toEqual([never, false])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
    expect(new Set(reads().map((args) => args.join(' ')))).toEqual(new Set(['automations list --json', 'automations list --json --environment May Phu']))

    // The hour of 'sớm hơn' passes: no read is needed for that.
    clock = NOW + 2 * HOUR
    expect(groups(board.snapshot())).toEqual({ somebody: ['trông ở máy phụ', 'sớm hơn', 'không có ngày', 'trông chừng'], day: ['ở máy phụ', 'hẹn mai', 'ngày trong ghi chú'] })
  }, LONG)

  it('a card that needs its owner has the dates of its question, before a later wake-up', async () => {
    const wakesAt = new Date(2027, 1, 12, 9).getTime()
    const question = {
      text: 'Bạn làm việc này, 9:00–10:00 sáng thứ Ba 29/12. Gọi cho thợ trước 30/12. Tới 12/02/2027 bot xem lại.'.normalize('NFD'),
      gist: 'Bạn gọi cho thợ',
    }
    startWaiting({
      bots: [MAI],
      items: { '|Mai': [item({ uid: 'cần bạn', status: 'needs_you', wait: null, question, links: [automationLink('a-event', { on: [{ kind: 'made-up' }], wakesAt })] })] },
      automations: { '': [automation('a-event', { once: { by: 1 } })] },
    })
    await until(everyBotRead, LONG)
    await expect.poll(() => reads().length, { timeout: LONG }).toBeGreaterThan(1) // the first read of the automations is over
    expect(bot(board.snapshot(), 'Mai').items[0]).toMatchObject({
      waitsFor: null,
      next: { at: new Date(2026, 11, 29, 9).getTime(), hasHour: true },
      due: { at: new Date(2026, 11, 30).getTime(), hasHour: false },
    })
    clock = new Date(2026, 11, 29, 12).getTime()
    expect(bot(board.snapshot(), 'Mai').items[0]!.next).toEqual({ at: wakesAt, hasHour: true })
  }, LONG)

  it('a read that fails or is broken keeps the last answer, is told once, and says no word of it', async () => {
    const scenario: Scenario = {
      bots: [MAI],
      items: { '|Mai': [waiting('trông chừng', 'a-watch')] },
      automations: { '': [automation('a-watch', { rrule: '*/10 * * * *', prompt: SECRET })] },
      says: SECRET,
    }
    startWaiting(scenario)
    const watched = (s: BoardSnapshot) => s.waiting.somebody.length === 1
    await until(watched, LONG)
    for (const mode of ['fail', 'cut', 'crash', 'fail-stderr', 'garbage'] as const) {
      const before = reads().length
      fake.set({ ...scenario, automationsMode: { '': mode } })
      await expect.poll(() => reads().length, { timeout: LONG }).toBeGreaterThan(before + 2)
      const snapshot = board.snapshot()
      expect([mode, watched(snapshot), snapshot.state, bot(snapshot, 'Mai').error]).toEqual([mode, true, 'ok', null])
      expect(JSON.stringify(snapshot)).not.toContain(SECRET)
    }
    // 'failed' and 'bad-output' in turn: told when it changes, not on every round.
    expect(logged).toHaveLength(4)
    expect(new Set(logged)).toEqual(new Set(['automations of this Mac: the automations could not be read']))
    // Read again, with another schedule: it is taken over.
    fake.set({ ...scenario, automations: { '': [automation('a-watch', { rrule: '0 8 * * 1' })] } })
    await until((s) => s.waiting.day.length === 1, LONG)
    expect(logged.at(-1)).toBe('automations of this Mac: null')
    expect(logged.join('\n')).not.toContain(SECRET)
  }, 2 * LONG)

  it('one that never answers holds no round back, is not asked twice at a time, and leaves a wake-up a date', async () => {
    startWaiting({ bots: [MAI], items: { '|Mai': [waiting('hẹn mai', 'a-watch')] }, automationsMode: { '': 'hang' } }, 60_000)
    await expect.poll(rounds, { timeout: LONG }).toBeGreaterThan(4)
    expect(reads()).toHaveLength(1)
    const snapshot = board.snapshot()
    expect([snapshot.state, groups(snapshot)]).toEqual(['ok', { somebody: [], day: ['hẹn mai'] }])
    expect(logged).toEqual([])
  }, LONG)
})
