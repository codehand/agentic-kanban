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
 *    get the same letters, and a machine that is away changes nobody's.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBoard, machineMarks, type Board, type BoardBot, type BoardSnapshot } from '../../src/giao-ban/board.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import { createOrcaSource, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import type { BoardSource, SourceBot } from '../../src/giao-ban/source.js'
import { makeFakeOrca, item, type FakeOrca, type Scenario } from './fake-orca.js'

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
