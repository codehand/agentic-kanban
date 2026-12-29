/**
 * answers.test.ts — questions that the owner answers on the board.
 *
 *  - which question has buttons: only one whose bot wrote the mark into its
 *    context, in the shape the real command gives; the mark is never shown;
 *  - a press: the card is at work until Orca says something else of it, the
 *    bots are given the answer after 15 seconds, and the card needs its owner
 *    again when the same question is still open after 20 minutes;
 *  - an answer belongs to one question: a new one never takes an old answer;
 *  - what is refused, and that nothing is written then;
 *  - the file: what is in it, every press for 90 days, and every fault of it.
 *
 * The guards of the door itself (Origin, Host, shape…) are in seen.test.ts,
 * for both doors. All names, titles and questions are invented.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { answersFileOf, createAnswers } from '../../src/giao-ban/answers.js'
import { createBoard, type Board, type BoardItem } from '../../src/giao-ban/board.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import type { FileProblem } from '../../src/giao-ban/kept-file.js'
import { createOrcaSource } from '../../src/giao-ban/orca-source.js'
import { SourceError, type ItemAsk, type SourceBot, type SourceItem } from '../../src/giao-ban/source.js'
import { entry, item, makeFakeOrca } from './fake-orca.js'

const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE
const NOW = 1_800_000_000_000
const MAI: SourceBot = { id: 'bot-1', name: 'Mai', machine: null }
const LAN: SourceBot = { id: 'bot-3', name: 'Lan Anh', machine: { name: 'Máy phụ', on: 'may-phu-1' } }
const KEY = { mai: '["","bot-1"]', lan: '["may-phu-1","bot-3"]' }

describe('which question has buttons', () => {
  const MARK = 'Bấm được trên board.'
  const reply = (label: string, recommended = false, detail?: string) => ({ label, recommended, ...(detail ? { detail } : {}) })
  const PHO = { question: 'Dùng ảnh nào cho bìa?', replies: [reply('Tô phở', true, 'ảnh sáng hơn'), reply('Mâm cơm')] }
  const SEND = { question: 'Gửi bản in thử hôm nay?', replies: [reply('Gửi'), reply('Đợi', true), reply('Bỏ')] }

  /** A comment that asks, as Orca writes it: the context, then the questions with their choices. */
  function textOf(context: string, decisions: typeof PHO[]): string {
    const many = decisions.length > 1
    const asks = decisions.map(({ question, replies }, n) =>
      `${many ? `${n + 1}. ` : ''}${question}\n${replies.map((one) => `   - ${one.label}${one.recommended ? ' (recommended)' : ''}`).join('\n')}`)
    return [context, ...asks].filter(Boolean).join('\n\n')
  }
  const asks = (context: string, decisions: unknown[] = [PHO], over: Record<string, unknown> = {}, row: Record<string, unknown> = {}) =>
    item({ status: 'needs_you', question: { eventId: 'e2289', text: textOf(context, decisions as typeof PHO[]), gist: 'Tóm tắt.', decisions, ...over }, ...row })

  async function read(rows: Record<string, unknown>[]): Promise<SourceItem[]> {
    const orca = makeFakeOrca({ bots: [{ id: 'bot-1', name: 'Mai' }], items: { '|Mai': rows } })
    try {
      const items = await createOrcaSource({ bin: orca.bin }).listItems(MAI, 0)
      return rows.map((row) => items.find((one) => one.id === row.uid)!)
    } finally {
      orca.remove()
    }
  }

  it('one with the mark as a line of its own in its context: at the beginning, in the middle, at the end, with and without the full stop', async () => {
    const contexts = [
      `Có hai ảnh.\n\n${MARK}`, `${MARK}\nCó hai ảnh.`, `Có hai ảnh.\n${MARK}\nẢnh nào cũng được.`, MARK,
      'Có hai ảnh.\n\nBấm được trên board', `Có hai ảnh.\r\n${MARK}\r\n`, `Có hai ảnh.\n${MARK}  `, `Có hai ảnh.\n${MARK.normalize('NFD')}`,
    ]
    for (const [n, one] of (await read(contexts.map((context) => asks(context)))).entries()) {
      expect([contexts[n], one.ask]).toEqual([contexts[n], {
        id: 'e2289',
        questions: [{ prompt: PHO.question, options: [{ label: 'Tô phở', detail: 'ảnh sáng hơn' }, { label: 'Mâm cơm', detail: null }], recommended: 0 }],
      }])
    }
    const [two] = await read([asks(`Hai việc.\n\n${MARK}`, [PHO, SEND])])
    expect(two!.ask!.questions.map((one) => [one.prompt, one.options.length, one.recommended])).toEqual([[PHO.question, 2, 0], [SEND.question, 3, 1]])
  })

  it('none without it, inside another line, in other words, or outside the context', async () => {
    const without: Record<string, Record<string, unknown>> = {
      'no mark': asks('Có hai ảnh.'),
      'no context': asks(''),
      'inside a line': asks(`Có hai ảnh. ${MARK}`),
      'with words after it': asks(`${MARK} Có hai ảnh.`),
      'in bold': asks(`**${MARK}**`),
      'an item of a list': asks(`- ${MARK}`),
      quoted: asks(`> ${MARK}`),
      indented: asks(`    ${MARK}`),
      'other letters': asks('bấm được trên board.'),
      'two full stops': asks(`${MARK}.`),
      'the question itself': asks('Có hai ảnh.', [{ ...PHO, question: MARK }]),
      'after the question': asks('Có hai ảnh.', [PHO], { text: `Có hai ảnh.\n\n${PHO.question}\n   - Tô phở\n   - Mâm cơm\n${MARK}` }),
      'in the text of a second question': asks('Hai việc.', [PHO, SEND], { text: `Hai việc.\n\n1. ${PHO.question}\n   - Tô phở\n\n${MARK}\n2. ${SEND.question}` }),
      'only in the summary': asks('Có hai ảnh.', [PHO], { gist: MARK }),
      'only in the description': asks('Có hai ảnh.', [PHO], {}, { description: MARK }),
      'a question that is not in the text': asks('', [PHO], { text: MARK }),
    }
    const got = await read(Object.values(without))
    expect(Object.keys(without).filter((_what, n) => got[n]!.ask !== null)).toEqual([])
  })

  it('none for a question that takes several choices, or has none, also when it is one of several; and none in a shape that is not known', async () => {
    const wrong: Record<string, Record<string, unknown>> = {
      multi: asks(MARK, [{ ...PHO, multi: true }]),
      'multi, one of two': asks(MARK, [PHO, { ...SEND, multi: true }]),
      'multi in another shape': asks(MARK, [{ ...PHO, multi: 'yes' }]),
      'no choices': asks(MARK, [{ ...PHO, replies: [] }]),
      'no choices, one of two': asks(MARK, [PHO, { ...SEND, replies: [] }]),
      'no list of choices': asks(MARK, [PHO], { decisions: [{ question: PHO.question }], text: `${MARK}\n\n${PHO.question}` }),
      'a choice without words': asks(MARK, [{ ...PHO, replies: [reply(' '), reply('Mâm cơm')] }]),
      'no questions': asks(MARK, []),
      'answered in part': asks(MARK, [PHO, SEND], { partiallyAnswered: true }),
      'no id': asks(MARK, [PHO], { eventId: undefined }),
      'another id': asks(MARK, [PHO], { eventId: 'đọc thêm' }),
      'not open': asks(MARK, [PHO], {}, { status: 'in_progress' }),
    }
    const got = await read(Object.values(wrong))
    expect(Object.keys(wrong).filter((_what, n) => got[n]!.ask !== null)).toEqual([])
  })

  it('the line of the mark is shown nowhere: not on the card, not in the question, not in the history, not in a report', async () => {
    const question = { eventId: 'e5', text: `Bìa mới.\n\n${MARK}\n\nCó hai ảnh.`, gist: `Bìa mới. ${MARK} Có hai ảnh.` }
    const rows = [
      item({ uid: 'asks', status: 'needs_you', question: { ...question, text: textOf(question.text, [PHO]), decisions: [PHO] } }),
      item({ uid: 'plain', status: 'needs_you', question: { ...question, text: `${MARK}\nChọn giúp một ảnh.` } }),
      item({ uid: 'told', status: 'needs_you', doneMeans: 'Chủ bấm Đã xem', question }),
    ]
    const options = PHO.replies.map(({ label, detail }) => ({ label, detail }))
    const orca = makeFakeOrca({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: { '|Mai': rows },
      events: { '|asks': [entry('commented', { text: textOf(question.text, [PHO]), ask: { context: question.text, questions: [{ prompt: PHO.question, options, recommended: 0 }] } }, { id: 'e5' })] },
    })
    try {
      const source = createOrcaSource({ bin: orca.bin })
      const items = await source.listItems(MAI, 0)
      expect(items.map((one) => [one.id, one.line]).sort()).toEqual([['asks', PHO.question], ['plain', 'Chọn giúp một ảnh.'], ['told', 'Bìa mới.']])
      const details = await Promise.all(['asks', 'plain', 'told'].map((id) => source.showItem(MAI, id)))
      expect(details[0]!.events[0]!.ask!.context).toBe('Bìa mới.\n\nCó hai ảnh.')
      expect(details[0]!.events[0]!.text).toContain('Bìa mới.\n\nCó hai ảnh.\n\nDùng ảnh nào')
      expect(details[1]!.questionLine).toBe('Chọn giúp một ảnh.')
      expect(details[2]!.report).toBe('Bìa mới.\n\nCó hai ảnh.')
      expect(JSON.stringify([items.map(({ line, ask }) => [line, ask]), details])).not.toContain('Bấm được')
    } finally {
      orca.remove()
    }
  })
})

// ---- the board, its file and its two addresses ----

const one = (id = 'e10'): ItemAsk => ({
  id, questions: [{ prompt: 'Dùng ảnh nào?', options: [{ label: 'Tô phở', detail: 'ảnh sáng hơn' }, { label: 'Mâm cơm', detail: null }], recommended: 0 }],
})
const two = (id = 'e20'): ItemAsk => ({
  id, questions: [...one().questions, { prompt: 'Gửi hôm nay?', options: ['Gửi', 'Đợi', 'Bỏ'].map((label) => ({ label, detail: null })), recommended: null }],
})
function card(id: string, over: Partial<SourceItem> = {}): SourceItem {
  return {
    id, number: 41, title: `Việc ${id}`, status: 'needs_you', line: 'Dùng ảnh nào?', project: null, repos: [], workers: [],
    note: null, wakes: [], report: false, ask: one(), updatedAt: NOW - 60 * MINUTE, closedAt: null, ...over,
  }
}

let dir: string
let file: string
let clock: number
let cards: Record<string, SourceItem[] | Error>
let reads: number
let problems: (FileProblem | null)[]
let board: Board
let server: Server | null
let url: string

function boot(): void {
  problems = []
  const source = {
    listBots: async () => ({ bots: [MAI, LAN], away: [] }),
    listItems: async (bot: SourceBot) => {
      reads += 1
      const mine = cards[bot.id] ?? []
      if (mine instanceof Error) throw mine
      return mine
    },
  }
  board = createBoard({ source, answers: createAnswers({ file, onChange: (problem) => problems.push(problem) }), pollMs: 3, staleAfterMs: 400 * DAY, now: () => clock })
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
  await until(() => reads >= from + 16)
}
/** So much later, and everything read again. */
async function later(ms: number): Promise<void> {
  clock += ms
  await rounds()
}
async function start(): Promise<void> {
  boot()
  await until(() => board.snapshot().state === 'ok')
}
async function serve(): Promise<void> {
  await start()
  server = await startBoardServer({ port: 0, webDir: dir, snapshot: board.snapshot, answers: { given: board.givenAnswers, answer: board.answer } })
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const shown = (id: string): BoardItem | undefined => board.snapshot().bots.flatMap((bot) => bot.items).find((found) => found.id === id)
const inFile = (): Record<string, unknown>[] => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).answers : [])
const press = (choices: number[][] | null = [[0]], { bot = KEY.mai, id = 'a', ask = 'e10', device = null as string | null } = {}) => board.answer(bot, id, ask, choices, device)
const given = () => board.givenAnswers().map(({ uid, ask, choices }) => [uid, ask, choices])

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'giao-ban-answers-'))
  file = answersFileOf(dir, 4999)
  clock = NOW
  cards = { 'bot-1': [card('a'), card('b', { ask: two() }), card('c', { ask: null })], 'bot-3': [card('x', { number: 7 })] }
  reads = 0
  server = null
})
afterEach(async () => {
  board?.stop()
  if (server) {
    server.closeAllConnections()
    await new Promise<void>((done) => server!.close(() => done()))
  }
  if (existsSync(join(file, '..'))) chmodSync(join(file, '..'), 0o700)
  rmSync(dir, { recursive: true, force: true })
})

describe('a press', () => {
  it('puts the card with what is at work, with the words of the choice, once it is on the disk', async () => {
    await start()
    expect(shown('a')).toMatchObject({ status: 'needs_you', ask: one(), answered: null })
    expect(shown('c')).toMatchObject({ status: 'needs_you', ask: null, answered: null })
    expect(press([[1]])).toBe('saved')
    expect(shown('a')).toMatchObject({ status: 'in_progress', ask: null, at: NOW, answered: { ask: 'e10', choices: [[1]], labels: ['Mâm cơm'], at: NOW, missed: false } })
    expect(press([[0], [2]], { id: 'b', ask: 'e20' })).toBe('saved')
    expect(shown('b')!.answered!.labels).toEqual(['Tô phở', 'Bỏ'])
    expect(board.find(KEY.mai, 'a')!.open).toBe(true)
  })

  it('can be taken back for 15 seconds, and only after them the bots are given it', async () => {
    await start()
    press()
    clock = NOW + 14 * SECOND
    expect(given()).toEqual([])
    expect(press(null)).toBe('saved')
    expect(shown('a')).toMatchObject({ status: 'needs_you', ask: one(), answered: null })
    await later(30 * MINUTE)
    expect(given()).toEqual([]) // never: it was taken back
    expect(shown('a')!.answered).toBeNull()

    const again = clock
    press([[1]])
    clock = again + 15 * SECOND - 1
    expect(given()).toEqual([])
    clock = again + 15 * SECOND
    expect(given()).toEqual([['a', 'e10', [[1]]]])
    expect(press(null)).toBe('refused')
    clock = again + 16 * SECOND
    expect(press(null)).toBe('refused')
    expect(shown('a')!.status).toBe('in_progress')
    expect(inFile().map((row) => row.undone)).toEqual([true, undefined])
  })

  it('is over as soon as Orca says something else of the card: at work, closed, or a new question', async () => {
    await start()
    press()
    clock += MINUTE
    expect(given()).toHaveLength(1)
    cards['bot-1'] = [card('a', { status: 'in_progress', ask: null, line: null })] // the bot took it, or the owner answered in Orca
    await until(() => shown('a')?.answered === null)
    expect(shown('a')!.status).toBe('in_progress')
    expect(given()).toEqual([])
    cards['bot-1'] = [card('a', { status: 'done', ask: null, closedAt: clock })]
    await until(() => shown('a')?.status === 'done')
  })

  it('a new question of the same card never takes the old answer, also after a restart, and is answered by itself', async () => {
    await start()
    press([[1]])
    clock += MINUTE
    cards['bot-1'] = [card('a', { ask: one('e11') })]
    await until(() => shown('a')?.status === 'needs_you')
    expect(shown('a')).toMatchObject({ ask: one('e11'), answered: null })
    expect(given()).toEqual([])
    board.stop()
    await start()
    expect(shown('a')).toMatchObject({ status: 'needs_you', answered: null })
    expect(press([[0]])).toBe('refused') // a page that still shows the old question
    expect(press(null)).toBe('refused')
    expect(press([[0]], { ask: 'e11' })).toBe('saved')
    clock += MINUTE
    expect(given()).toEqual([['a', 'e11', [[0]]]])
  })

  it('that no bot took within 20 minutes: the card needs its owner again, says so, and can be pressed again', async () => {
    await start()
    press([[1]])
    await later(20 * MINUTE)
    expect(shown('a')).toMatchObject({ status: 'in_progress' })
    await later(1)
    expect(shown('a')).toMatchObject({ status: 'needs_you', ask: one(), at: NOW - 60 * MINUTE, answered: { labels: ['Mâm cơm'], at: NOW, missed: true } })
    expect(given()).toEqual([['a', 'e10', [[1]]]]) // the bot may still come for it
    const again = clock
    expect(press([[0]])).toBe('saved')
    expect(shown('a')).toMatchObject({ status: 'in_progress', answered: { labels: ['Tô phở'], at: again, missed: false } })
    expect(given()).toEqual([]) // the last press counts, and it can still be taken back
    clock += 15 * SECOND
    expect(given()).toEqual([['a', 'e10', [[0]]]])
    await later(21 * MINUTE)
    press([[1]])
    expect(press(null)).toBe('saved') // taken back: no answer at all, not the one before
    expect(shown('a')).toMatchObject({ status: 'needs_you', answered: null })
    await later(MINUTE)
    expect(given()).toEqual([])
    expect(inFile()).toHaveLength(3)
  })

  it('holds over a restart of the board: the way back, the bots, the 20 minutes', async () => {
    await start()
    press()
    board.stop()
    clock += 10 * SECOND
    await start()
    expect(shown('a')).toMatchObject({ status: 'in_progress', answered: { at: NOW } })
    expect(press(null)).toBe('saved')
    press([[1]])
    const at = clock
    board.stop()
    clock += MINUTE
    cards['bot-1'] = new SourceError('failed', 'made up')
    boot()
    await until(() => shown('x') !== undefined)
    expect(given()).toEqual([]) // not read since the start: Orca may have an answer by now
    cards['bot-1'] = [card('a')]
    await until(() => given().length === 1)
    board.stop()
    clock = at + 20 * MINUTE + 1
    await start()
    expect(shown('a')).toMatchObject({ status: 'needs_you', answered: { at, missed: true } })
  })

  it('of a machine that cannot be read stays as it is: nothing says that its question is still open', async () => {
    await start()
    press([[0]], { bot: KEY.lan, id: 'x' })
    clock += MINUTE
    await rounds()
    cards['bot-3'] = new SourceError('timeout', 'made up')
    await later(60 * MINUTE)
    expect(shown('x')).toMatchObject({ status: 'in_progress', answered: { missed: false } })
    await later(80 * DAY)
    expect(inFile()).toHaveLength(1)
    cards['bot-3'] = [card('x', { number: 7 })]
    await until(() => shown('x')?.status === 'needs_you')
    expect(shown('x')!.answered!.missed).toBe(true)
  })

  it('without the file of answers every question is answered in Orca', async () => {
    board = createBoard({ source: { listBots: async () => ({ bots: [MAI], away: [] }), listItems: async () => [card('a')] }, pollMs: 3, now: () => clock })
    board.start()
    await until(() => board.snapshot().state === 'ok')
    expect(shown('a')).toMatchObject({ status: 'needs_you', ask: null, answered: null })
    expect(press()).toBe('unknown')
  })
})

describe('what is refused, and writes nothing', () => {
  const send = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/answer`, { method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ bot: KEY.mai, id: 'a', ask: 'e10', choices: [[0]], ...body }) })

  it('409 for a card that is not in "Cần bạn", another question, no mark, and choices that do not fit', async () => {
    cards['bot-1'] = [
      ...(cards['bot-1'] as SourceItem[]), card('work', { status: 'in_progress', ask: null }), card('done', { status: 'done', ask: null, closedAt: NOW - MINUTE }),
      card('old', { status: 'done', ask: null, closedAt: NOW - 3 * DAY }), card('off', { status: 'canceled', ask: null, closedAt: NOW }), card('told', { report: true, ask: null }),
    ]
    await serve()
    const wrong: Record<string, Record<string, unknown>> = {
      'at work': { id: 'work' }, done: { id: 'done' }, 'done long ago': { id: 'old' }, canceled: { id: 'off' }, 'a report': { id: 'told' }, 'no mark': { id: 'c' },
      'another question': { ask: 'e9' }, 'a later question': { ask: 'e11' },
      'no question answered': { choices: [] }, 'one question too many': { choices: [[0], [0]] }, 'one of two': { id: 'b', ask: 'e20', choices: [[0]] },
      'no such choice': { choices: [[2]] }, 'no such choice in the second': { id: 'b', ask: 'e20', choices: [[0], [3]] },
      'no choice': { choices: [[]] }, 'two choices': { choices: [[0, 1]] }, 'the same twice': { choices: [[0, 0]] }, 'none for the second': { id: 'b', ask: 'e20', choices: [[0], []] },
      'nothing to take back': { choices: null },
    }
    for (const [what, body] of Object.entries(wrong)) expect([what, (await send(body)).status, existsSync(file)]).toEqual([what, 409, false])
    for (const body of [{ id: 'nope' }, { bot: 'nope' }, { bot: KEY.lan }, { id: '__proto__' }]) expect([body, (await send(body)).status, existsSync(file)]).toEqual([body, 404, false])
    // The press itself is a good one. After it the card is not in "Cần bạn" any more, and after 15 seconds there is no way back.
    expect((await send({})).status).toBe(200)
    const kept = readFileSync(file, 'utf8')
    for (const choices of [[[0]], [[1]]]) expect((await send({ choices })).status).toBe(409)
    clock += 16 * SECOND
    expect((await send({ choices: null })).status).toBe(409)
    expect(readFileSync(file, 'utf8')).toBe(kept)
  })

  it('two devices at once with two choices: the first press counts, the other is told that it does not', async () => {
    await serve()
    const both = await Promise.all([send({ choices: [[0]] }), send({ choices: [[1]] })])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])
    const first = both.findIndex(({ status }) => status === 200)
    expect(inFile().map((row) => row.choices)).toEqual([[[first]]])
    expect((await both[first]!.json()).bots[0].items.find((found: BoardItem) => found.id === 'a').answered.choices).toEqual([[first]]) // the board as it is then
  })

  it('503 when it is not on the disk: the card stays, and nothing is given', async () => {
    await serve()
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, 'hỏng')
    expect((await send({})).status).toBe(503)
    expect([shown('a')!.status, readFileSync(file, 'utf8')]).toEqual(['needs_you', 'hỏng'])
    clock += MINUTE
    expect(given()).toEqual([])
  })

  it('keeps one well-formed address that tailscale serve named, and null for anything else', async () => {
    await serve()
    const named: [string | null, string | null][] = [
      ['100.64.0.7', '100.64.0.7'], ['fd7a:115c:a1e0::7', 'fd7a:115c:a1e0::7'], [' 10.0.0.1 , 100.64.0.8 ', '100.64.0.8'], [null, null], ['', null],
      ['may-ban', null], ['100.64.0.7:443', null], ['100.64.0.777', null], ['<b>', null], ['100.64.0.7, nobody', null], [`fe80::1%${'a'.repeat(60)}`, null],
    ]
    for (const [header, kept] of named) {
      expect((await send({}, header === null ? {} : { 'X-Forwarded-For': header })).status).toBe(200)
      expect([header, inFile().at(-1)!.device]).toEqual([header, kept])
      expect((await send({ choices: null })).status).toBe(200) // whoever takes it back
    }
    // Nobody is told of it.
    await send({}, { 'X-Forwarded-For': '100.64.0.7' })
    clock += MINUTE
    for (const path of ['/api/board', '/api/answers']) expect(await (await fetch(url + path)).text()).not.toMatch(/100\.64|device/)
  })
})

describe('GET /api/answers', () => {
  it('gives exactly the form the bots read, on both machines', async () => {
    await serve()
    const text = async () => (await fetch(`${url}/api/answers`)).text()
    expect(await text()).toBe('{"version":1,"answers":[]}')
    press([[1], [2]], { id: 'b', ask: 'e20', device: '100.64.0.7' })
    clock += SECOND
    press([[0]], { bot: KEY.lan, id: 'x' })
    clock += 14 * SECOND
    expect(JSON.parse(await text()).answers).toHaveLength(1)
    clock += SECOND
    expect(await text()).toBe(JSON.stringify({
      version: 1,
      answers: [
        { uid: 'b', number: 41, machine: null, ask: 'e20', choices: [[1], [2]], at: NOW },
        { uid: 'x', number: 7, machine: 'Máy phụ', ask: 'e10', choices: [[0]], at: NOW + SECOND },
      ],
    }))
    expect((await fetch(`${url}/api/answers`, { headers: { 'Tailscale-Funnel-Request': '?1' } })).status).toBe(403)
  })
})

describe('the file', () => {
  it('stands beside the seen reports, one per port, for the user alone, and holds every press and no text', async () => {
    expect(answersFileOf('/Users/ai-do', 4780)).toBe('/Users/ai-do/Library/Application Support/giao-ban/answers-4780.json')
    await start()
    expect(existsSync(file)).toBe(false)
    press([[1]], { device: '100.64.0.7' })
    press(null)
    press([[0]])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      answers: [
        { uid: 'a', machine: null, ask: 'e10', choices: [[1]], at: NOW, device: '100.64.0.7', undone: true },
        { uid: 'a', machine: null, ask: 'e10', choices: [[0]], at: NOW, device: null },
      ],
    })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(join(file, '..'))).toEqual(['answers-4999.json'])
    press(null)
    expect(createAnswers({ file }).list()).toEqual([]) // the presses are kept, but none is an answer
  })

  it('keeps a press for 90 days, also when its card is long gone, and then lets it go', async () => {
    await start()
    press()
    cards['bot-1'] = []
    await later(90 * DAY - 1)
    expect(inFile()).toHaveLength(1)
    clock += 1
    await until(() => inFile().length === 0)
  })

  it('one that cannot be read is left as it is; the board says so, and goes on when it is usable again or gone', async () => {
    mkdirSync(join(file, '..'), { recursive: true })
    const row = { uid: 'a', machine: null, ask: 'e10', choices: [[0]], at: NOW, device: null }
    const wrong = [
      'không phải JSON', '', 'null', '{"version":2,"answers":[]}', '{"version":1}',
      ...[{ ...row, choices: [0] }, { ...row, choices: [['0']] }, { ...row, at: 'hôm qua' }, { ...row, device: 7 }, { ...row, title: 'x' }, { ...row, ask: undefined }].map((bad) => JSON.stringify({ version: 1, answers: [bad] })),
    ]
    for (const text of wrong) {
      writeFileSync(file, text)
      await start()
      expect([text, board.snapshot().answersProblem, press()]).toEqual([text, 'unreadable', 'not-saved'])
      await rounds()
      expect([shown('a')!.status, readFileSync(file, 'utf8')]).toEqual(['needs_you', text])
      board.stop()
    }
    writeFileSync(file, JSON.stringify({ version: 1, answers: [row] }))
    await start()
    expect(shown('a')!.status).toBe('in_progress')
    chmodSync(file, 0o000) // broken while the board runs: what is known stays
    await until(() => board.snapshot().answersProblem === 'unreadable')
    expect([shown('a')!.status, press(null)]).toEqual(['in_progress', 'not-saved'])
    chmodSync(file, 0o600)
    await until(() => board.snapshot().answersProblem === null)
    rmSync(file) // the owner gives it up
    await until(() => shown('a')?.status === 'needs_you')
    expect(press()).toBe('saved')
    expect(problems).toEqual(['unreadable', null])
  })

  it('one that cannot be written: nothing counts before it is on the disk, and the old one stays whole', async () => {
    await start()
    press([[0], [0]], { id: 'b', ask: 'e20' })
    const before = readFileSync(file, 'utf8')
    chmodSync(join(file, '..'), 0o500)
    expect(press()).toBe('not-saved')
    expect(press(null, { id: 'b', ask: 'e20' })).toBe('not-saved')
    expect([shown('a')!.status, shown('b')!.status, board.snapshot().answersProblem, readFileSync(file, 'utf8')]).toEqual(['needs_you', 'in_progress', 'unwritable', before])
    chmodSync(join(file, '..'), 0o700)
    expect(press()).toBe('saved')
    expect(board.snapshot().answersProblem).toBeNull()
  })

  it('an entry that does not fit its question is no answer', async () => {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, answers: [{ uid: 'a', machine: null, ask: 'e10', choices: [[9]], at: NOW - MINUTE, device: null }] }))
    await start()
    expect(shown('a')).toMatchObject({ status: 'needs_you', answered: null })
    expect(given()).toEqual([])
  })
})
