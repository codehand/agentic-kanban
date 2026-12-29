/**
 * detail.test.ts — the rules of what is read and given for a card that is open.
 *
 *  - only an item that is on the board now, and of workers only those in its
 *    own links: for anything else the source is not even asked;
 *  - the page gets keys made by the server, never a handle of the source;
 *  - equal requests share one read, and an answer that is fresh is given
 *    again without a read;
 *  - a failed read keeps the last good answer and says why; of the failure
 *    only its kind is reported, never what the source said;
 *  - the answer for the page: the history newest first with the names of the
 *    bots, the question that is open, each pull request once, and of the
 *    times a bot looks again the soonest that is still ahead;
 *  - a worker's steps: newest first, a page at a time, and what was seen
 *    while the card is open stays, though the source gives the newest part only;
 *  - a worker that has ended is not read again and again;
 *  - what nobody asks for any more is forgotten;
 *  - the runs of a tool on another machine: a card gets its own, an address
 *    that belongs to one of them is not given as a link as well, and without
 *    such runs nothing changes.
 *
 * The source here is made up in memory; orca-detail.test.ts reads the real
 * command line shape. All names are invented.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { createDetail, STEPS_PAGE, type DetailService } from '../../src/giao-ban/detail.js'
import { createRuns } from '../../src/giao-ban/runs.js'
import { checkAnswer } from '../../src/giao-ban/runs-source.js'
import {
  SourceError,
  type DetailSource,
  type SourceBot,
  type SourceDetail,
  type SourceEvent,
  type SourceFailure,
  type SourceStep,
  type SourceWorker,
  type SourceWorkerLog,
  type SourceWorkerState,
} from '../../src/giao-ban/source.js'
import { answer as runsAnswer, ms, run, runUrl, taskLink } from './made-up-runs.js'

const OTHER = { name: 'Máy phụ', on: 'May Phu' }
const MAI: SourceBot = { id: 'bot-1', name: 'Mai', machine: null }
const LAN: SourceBot = { id: 'bot-2', name: 'Lan Anh', machine: OTHER }
const KEY = { mai: '["","bot-1"]', lan: '["May Phu","bot-2"]' }

function detailOf(over: Partial<SourceDetail> = {}): SourceDetail {
  return {
    doneMeans: 'Xong khi có kết quả',
    description: null,
    asks: false,
    report: null,
    questionLine: null,
    wait: null,
    wakes: [],
    prs: [],
    urls: [],
    files: [],
    cards: [],
    workers: [],
    events: [],
    eventsCut: false,
    ...over,
  }
}

function worker(ref: string, over: Partial<SourceWorker> = {}): SourceWorker {
  return { ref, ctx: ref, agent: 'claude', state: 'completed', startedAt: 1000, settledAt: 2000, pr: null, ...over }
}

let eventSerial = 0
function event(kind: string, over: Partial<SourceEvent> = {}): SourceEvent {
  const number = ++eventSerial
  return {
    id: `e${number}`,
    at: number * 1000,
    kind,
    actor: { kind: 'bot', botId: 'bot-1' },
    from: null,
    to: null,
    text: null,
    ask: null,
    answers: null,
    images: 0,
    links: [],
    wait: null,
    fields: [],
    ...over,
  }
}

/** Steps `from`..`to` of a made-up log, oldest first. */
function steps(from: number, to: number): SourceStep[] {
  return Array.from({ length: to - from + 1 }, (_, n) => ({
    key: `step-${from + n}`,
    at: (from + n) * 1000,
    kind: 'say' as const,
    tool: null,
    state: null,
    text: `Bước ${from + n}`,
  }))
}

/** A source in memory: what it holds, every read it was asked for, and a way to hold its answers back. */
function makeSource() {
  const items = new Map<string, SourceDetail | Error>()
  const states = new Map<string, SourceWorkerState | Error>()
  const logs = new Map<string, SourceWorkerLog | Error>()
  const calls: string[] = []
  let gate: Promise<void> = Promise.resolve()
  let open: () => void = () => {}
  const read = async <T>(what: string, from: Map<string, T | Error>, key: string): Promise<T> => {
    calls.push(what)
    await gate
    const value = from.get(key) ?? new SourceError('failed', 'made-up: not known', 'dispatch_not_found')
    if (value instanceof Error) throw value
    return value
  }
  const source: DetailSource = {
    showItem: (bot, id) => read(`item ${bot.machine?.on ?? ''}|${id}`, items, id),
    showNumbered: async () => null,
    showWorker: (machine, ctx) => read(`state ${machine?.on ?? ''}|${ctx}`, states, ctx),
    readWorker: (machine, ctx) => read(`log ${machine?.on ?? ''}|${ctx}`, logs, ctx),
  }
  return {
    source,
    items,
    states,
    logs,
    calls,
    /** Answers wait from now on, until the function this returns is called. */
    hold() {
      gate = new Promise((done) => (open = done))
      return () => open()
    },
  }
}

let src: ReturnType<typeof makeSource>
let onBoard: Map<string, SourceBot>
let clock: number
let reported: unknown[][]
let detail: DetailService

beforeEach(() => {
  src = makeSource()
  onBoard = new Map([
    [`${KEY.mai}|item-a`, MAI],
    [`${KEY.lan}|item-b`, LAN],
  ])
  clock = 1_000_000
  reported = []
  detail = createDetail({
    board: {
      find: (botKey, itemId) => {
        const bot = onBoard.get(`${botKey}|${itemId}`)
        return bot ? { bot, names: new Map([['bot-1', 'Mai'], ['bot-3', 'Sen']]), open: true } : null
      },
      lookup: () => null,
    },
    source: src.source,
    freshMs: 8_000,
    endedFreshMs: 60_000,
    keepMs: 300_000,
    now: () => clock,
    onChange: (...args) => reported.push(args),
  })
})

describe('only what is on the board', () => {
  it('an item that is not on the board: nothing, and the source is not asked', async () => {
    src.items.set('item-x', detailOf())
    src.items.set('item-a', detailOf())
    const asks = [
      detail.item(KEY.mai, 'item-x'),
      detail.item(KEY.lan, 'item-a'), // on the board, but of another bot
      detail.item('', 'item-a'),
      detail.item('["","bot-1"] ', 'item-a'),
      detail.item(KEY.mai, 'item-a/../item-b'),
      detail.item(KEY.mai, '--help'),
      detail.worker(KEY.mai, 'item-x', 'abc'),
      detail.worker(KEY.lan, 'item-a', 'abc'),
    ]
    expect(await Promise.all(asks)).toEqual(asks.map(() => null))
    expect(src.calls).toEqual([])
  })

  it('a worker that is not in the links of the item: nothing, and no worker is read', async () => {
    src.items.set('item-a', detailOf({ workers: [worker('ctx_mine')] }))
    src.items.set('item-b', detailOf({ workers: [worker('ctx_theirs')] }))
    src.logs.set('ctx_mine', { steps: steps(1, 3), omitted: false, live: false })
    src.logs.set('ctx_theirs', { steps: steps(1, 3), omitted: false, live: false })
    const mine = (await detail.item(KEY.mai, 'item-a'))!.detail!.workers[0]!.key
    const theirs = (await detail.item(KEY.lan, 'item-b'))!.detail!.workers[0]!.key
    src.calls.length = 0

    // The handle itself, the key of another item's worker, anything else: not this item's worker.
    for (const key of ['ctx_mine', 'ctx_theirs', theirs, '', '0', '__proto__', `${mine}x`]) {
      expect(await detail.worker(KEY.mai, 'item-a', key)).toBeNull()
    }
    expect(src.calls).toEqual([])
    expect((await detail.worker(KEY.mai, 'item-a', mine))!.steps).toHaveLength(3)
    expect((await detail.worker(KEY.lan, 'item-b', theirs))!.steps).toHaveLength(3)
    expect(src.calls).toEqual(['state |ctx_mine', 'log |ctx_mine', 'state May Phu|ctx_theirs', 'log May Phu|ctx_theirs'])
  })

  it('an item that leaves the board is not read any more', async () => {
    src.items.set('item-a', detailOf({ workers: [worker('ctx_mine')] }))
    const key = (await detail.item(KEY.mai, 'item-a'))!.detail!.workers[0]!.key
    onBoard.delete(`${KEY.mai}|item-a`)
    clock += 60_000
    src.calls.length = 0
    expect(await detail.item(KEY.mai, 'item-a')).toBeNull()
    expect(await detail.worker(KEY.mai, 'item-a', key)).toBeNull()
    expect(src.calls).toEqual([])
  })
})

describe('what the page gets', () => {
  it('keys of the server for workers, never a handle of the source', async () => {
    src.items.set('item-a', detailOf({ workers: [worker('ctx_first', { ctx: 'ctx_second' }), worker('ctx_other')] }))
    src.states.set('ctx_second', { model: 'mo-hinh-thu-5', live: false, idleMs: null })
    src.logs.set('ctx_second', { steps: steps(1, 2), omitted: false, live: false })
    const answer = (await detail.item(KEY.mai, 'item-a'))!
    const keys = answer.detail!.workers.map((w) => w.key)
    expect(keys[0]).toMatch(/^[0-9a-f]{16}$/)
    expect(new Set(keys).size).toBe(2)
    const log = (await detail.worker(KEY.mai, 'item-a', keys[0]!))!
    expect(JSON.stringify([answer, log])).not.toMatch(/ctx_|"ref"|"ctx"/)
    // The worker is read by its newest handle, and keeps its key when that changes.
    expect(src.calls).toContain('log |ctx_second')
    src.items.set('item-a', detailOf({ workers: [worker('ctx_first', { ctx: 'ctx_third' }), worker('ctx_other')] }))
    clock += 10_000
    expect((await detail.item(KEY.mai, 'item-a'))!.detail!.workers.map((w) => w.key)).toEqual(keys)
  })

  it('the history newest first, with who did it by name', async () => {
    const history = [
      event('made', { to: 'planned' }),
      event('status', { from: 'planned', to: 'in_progress', actor: { kind: 'bot', botId: 'bot-3' } }),
      event('commented', { text: 'Ghi chú của chủ', actor: { kind: 'owner', botId: null } }),
      event('status', { from: 'in_progress', to: 'waiting', actor: { kind: 'bot', botId: 'bot-9' } }),
      event('wait_ended', { actor: { kind: 'orca', botId: null }, wait: { name: 'Hẹn', ending: 'deadline' } }),
    ]
    src.items.set('item-a', detailOf({ events: history }))
    const answer = (await detail.item(KEY.mai, 'item-a'))!
    expect(answer.detail!.events.map((e) => [e.at, e.who])).toEqual([
      [history[4]!.at, { kind: 'orca', name: null }],
      [history[3]!.at, { kind: 'bot', name: null }], // a bot the board does not list
      [history[2]!.at, { kind: 'owner', name: null }],
      [history[1]!.at, { kind: 'bot', name: 'Sen' }],
      [history[0]!.at, { kind: 'bot', name: 'Mai' }],
    ])
    // Each entry has a key of the server's, the same at the next read; Orca's own ids stay behind.
    const keys = answer.detail!.events.map((e) => e.key)
    expect(keys.every((key) => /^[0-9a-f]{16}$/.test(key))).toBe(true)
    expect(new Set(keys).size).toBe(5)
    expect(JSON.stringify(answer)).not.toMatch(/bot-\d|botId|actor|"id"|"e\d+"/)
    expect(answer.now).toBe(clock)
    expect(answer.readAt).toBe(clock)
    expect(answer.error).toBeNull()
    clock += 10_000
    expect((await detail.item(KEY.mai, 'item-a'))!.detail!.events.map((e) => e.key)).toEqual(keys)
  })

  it('the question that is open: the newest one without an answer, with its options', async () => {
    const ask = (prompt: string) => ({ context: `Bối cảnh của: ${prompt}`, questions: [{ prompt, options: [{ label: 'Có', detail: null }], recommended: 0 }] })
    const first = event('commented', { ask: ask('Câu hỏi cũ?') })
    const second = event('commented', { ask: ask('Câu hỏi mới?') })
    const answered = [first, event('commented', { answers: first.id, actor: { kind: 'owner', botId: null } })]

    src.items.set('item-a', detailOf({ asks: true, questionLine: 'Tóm tắt', events: [...answered, second] }))
    let got = (await detail.item(KEY.mai, 'item-a'))!.detail!
    expect(got.question).toEqual({ id: 'e7', ...ask('Câu hỏi mới?') })
    expect(got.events.map((e) => [e.asks, e.answers])).toEqual([[true, false], [false, true], [true, false]])

    // Every question in the history has its answer: what the item says it asks, without options.
    src.items.set('item-a', detailOf({ asks: true, questionLine: 'Tóm tắt', events: answered }))
    clock += 10_000
    got = (await detail.item(KEY.mai, 'item-a'))!.detail!
    expect(got.question).toEqual({ id: null, context: 'Tóm tắt', questions: [] })

    // An item that asks nothing has no question, whatever its history holds.
    src.items.set('item-a', detailOf({ asks: false, events: [second] }))
    clock += 10_000
    expect((await detail.item(KEY.mai, 'item-a'))!.detail!.question).toBeNull()
  })

  it('the text of a report is given once: not again as the entry that brought it, nor beside a description that says the same', async () => {
    const report = 'Đã đo xong sáu luống.\n\nLuống 4 còn khô.'
    const of = async (over: Partial<SourceDetail>) => {
      src.items.set('item-a', detailOf({ report, events: [event('commented', { text: 'Đã đo xong sáu luống.' }), event('commented', { text: report })], ...over }))
      clock += 10_000
      return (await detail.item(KEY.mai, 'item-a'))!.detail!
    }
    const alone = await of({})
    expect([alone.report, alone.description, alone.question]).toEqual([report, null, null])
    // Another comment stays as it is, also one that says a part of it.
    expect(alone.events.map((e) => [e.text, e.isReport, e.asks])).toEqual([[null, true, false], ['Đã đo xong sáu luống.', false, false]])
    const both = await of({ description: 'Đo độ ẩm mỗi tuần.' })
    expect([both.report, both.description]).toEqual([report, 'Đo độ ẩm mỗi tuần.'])
    // The one that says more is shown, whichever it is, however the lines are broken.
    for (const same of ['Đã đo xong sáu luống. Luống 4 còn khô.', 'Luống 4 còn khô.']) {
      const got = await of({ description: same })
      expect([same, got.report, got.description]).toEqual([same, report, null])
    }
    const longer = `Kết quả tuần này.\n${report}\nHết.`
    const more = await of({ description: longer })
    expect([more.report, more.description, more.events[0]!.isReport]).toEqual([null, longer, true])
    // Without a report nothing of this happens.
    const none = await of({ report: null, description: report })
    expect([none.description, none.events[0]!.text, none.events[0]!.isReport]).toEqual([report, report, false])
  })

  it('each pull request once: those of the item and those its workers opened', async () => {
    const pr = (number: number) => ({ repo: 'ban-be/so-tay', number, url: `https://example.org/pr/${number}`, title: null, state: 'open', checks: null, review: null })
    src.items.set('item-a', detailOf({ prs: [pr(12)], workers: [worker('ctx_1', { pr: pr(12) }), worker('ctx_2', { pr: pr(13) })] }))
    const got = (await detail.item(KEY.mai, 'item-a'))!.detail!
    expect(got.prs.map((p) => p.number)).toEqual([12, 13])
    expect(got.workers.every((w) => !('pr' in w))).toBe(true)
  })

  it('when the bot looks again: the soonest time that is still ahead, chosen when the page asks', async () => {
    // Orca keeps a timer that has run as on, with its old time: here one of an hour ago.
    const [ran, soon, later] = [clock - 3_600_000, clock + 60_000, clock + 240_000]
    src.items.set('item-a', detailOf({ wakes: [later, ran, soon] }))
    const readAt = clock
    expect((await detail.item(KEY.mai, 'item-a'))!.detail!.wakesAt).toBe(soon)

    // From here on Orca does not answer. What was read stays, and a time in it is not given once it has passed.
    src.items.set('item-a', new SourceError('timeout', 'made-up'))
    for (const [at, shown] of [[soon - 1, soon], [soon, later], [later - 1, later], [later, null], [later + 240_000, null]] as const) {
      clock = at
      const answer = (await detail.item(KEY.mai, 'item-a'))!
      expect([answer.error, answer.readAt, answer.detail!.wakesAt]).toEqual(['timeout', readAt, shown])
    }

    // No timer that is on: nothing to say.
    src.items.set('item-a', detailOf())
    clock += 10_000
    expect((await detail.item(KEY.mai, 'item-a'))!.detail!.wakesAt).toBeNull()
  })

  it('whether a worker runs is asked only for one that has not ended', async () => {
    src.items.set('item-b', detailOf({ workers: [worker('ctx_done'), worker('ctx_run', { state: 'working', settledAt: null }), worker('ctx_lost', { state: 'working', settledAt: null })] }))
    src.states.set('ctx_run', { model: 'mo-hinh-thu-5', live: true, idleMs: 120_000 })
    const got = (await detail.item(KEY.lan, 'item-b'))!.detail!
    expect(src.calls.sort()).toEqual(['item May Phu|item-b', 'state May Phu|ctx_lost', 'state May Phu|ctx_run'])
    expect(got.workers.map((w) => [w.state, w.settledAt, w.live, w.lastStepAt])).toEqual([
      ['completed', 2000, null, null],
      ['working', null, true, clock - 120_000],
      ['working', null, null, null], // Orca does not know it any more: the item's own link is all there is
    ])
  })
})

describe('equal requests', () => {
  it('that come while a read runs share it; three pages on one card cost one read', async () => {
    src.items.set('item-a', detailOf({ workers: [worker('ctx_1', { state: 'working', settledAt: null })] }))
    src.states.set('ctx_1', { model: null, live: true, idleMs: 0 })
    src.logs.set('ctx_1', { steps: steps(1, 5), omitted: false, live: true })
    const release = src.hold()
    const asked = [detail.item(KEY.mai, 'item-a'), detail.item(KEY.mai, 'item-a'), detail.item(KEY.mai, 'item-a')]
    await Promise.resolve()
    release()
    const answers = await Promise.all(asked)
    expect(answers[1]).toEqual(answers[0])
    expect(src.calls).toEqual(['item |item-a', 'state |ctx_1'])

    const key = answers[0]!.detail!.workers[0]!.key
    const logs = await Promise.all([1, 2, 3].map(() => detail.worker(KEY.mai, 'item-a', key)))
    expect(logs.map((log) => log!.steps.length)).toEqual([5, 5, 5])
    expect(src.calls).toEqual(['item |item-a', 'state |ctx_1', 'log |ctx_1'])
  })

  it('an answer that is fresh is given again; an older one is read again', async () => {
    src.items.set('item-a', detailOf())
    await detail.item(KEY.mai, 'item-a')
    clock += 7_999
    await detail.item(KEY.mai, 'item-a')
    expect(src.calls).toHaveLength(1)
    clock += 1
    const again = await detail.item(KEY.mai, 'item-a')
    expect(src.calls).toHaveLength(2)
    expect(again!.readAt).toBe(clock)
  })

  it('with nobody asking, nothing is read', async () => {
    src.items.set('item-a', detailOf())
    await detail.item(KEY.mai, 'item-a')
    clock += 3_600_000
    await new Promise((done) => setTimeout(done, 20))
    expect(src.calls).toHaveLength(1)
  })
})

describe('a read that fails', () => {
  const secret = 'điều Orca nói, không bao giờ được gửi hay ghi lại'

  it('with no answer before it: why, and no detail', async () => {
    src.items.set('item-a', new SourceError('timeout', secret))
    const answer = (await detail.item(KEY.mai, 'item-a'))!
    expect(answer).toEqual({ now: clock, readAt: null, error: 'timeout', detail: null })
    expect(reported).toEqual([['detail of an item', { reason: 'timeout', code: null }]])
  })

  it('after a good one: the last good answer stays, with why the newest read failed and when the good one was', async () => {
    src.items.set('item-a', detailOf({ description: 'Bản đọc được' }))
    const good = (await detail.item(KEY.mai, 'item-a'))!
    const readAt = clock

    const failures: [Error, SourceFailure, string | null][] = [
      [new SourceError('failed', secret, 'not_found'), 'failed', 'not_found'],
      [new SourceError('bad-output', secret), 'bad-output', null],
      [new TypeError(secret), 'failed', null], // not an error of the source: still only its kind
    ]
    for (const [error, reason, code] of failures) {
      src.items.set('item-a', error)
      clock += 10_000
      const answer = (await detail.item(KEY.mai, 'item-a'))!
      expect(answer).toEqual({ ...good, now: clock, error: reason })
      expect(answer.readAt).toBe(readAt)
      expect(reported.at(-1)).toEqual(['detail of an item', { reason, code }])
    }
    // The same failure again is not reported again.
    clock += 10_000
    await detail.item(KEY.mai, 'item-a')
    expect(reported).toHaveLength(3)

    // Read again: the new answer, and that is reported once.
    src.items.set('item-a', detailOf({ description: 'Bản mới' }))
    clock += 10_000
    const back = (await detail.item(KEY.mai, 'item-a'))!
    expect([back.error, back.readAt, back.detail!.description]).toEqual([null, clock, 'Bản mới'])
    expect(reported.at(-1)).toEqual(['detail of an item', null])
    // What the source said about a failure is in no answer and in no report.
    expect(JSON.stringify(reported)).not.toContain(secret)
  })

  it('is not tried again at once: the failure stands for as long as a good answer would', async () => {
    src.items.set('item-a', new SourceError('timeout', secret))
    await detail.item(KEY.mai, 'item-a')
    clock += 7_000
    await detail.item(KEY.mai, 'item-a')
    expect(src.calls).toHaveLength(1)
    clock += 1_000
    await detail.item(KEY.mai, 'item-a')
    expect(src.calls).toHaveLength(2)
  })

  it("a worker's log: the steps of the last good read stay; a worker Orca does not know any more is called gone", async () => {
    src.items.set('item-a', detailOf({ workers: [worker('ctx_1', { state: 'working', settledAt: null }), worker('ctx_gone')] }))
    src.states.set('ctx_1', { model: 'mo-hinh-thu-5', live: true, idleMs: 0 })
    src.logs.set('ctx_1', { steps: steps(1, 3), omitted: false, live: true })
    const [running, gone] = (await detail.item(KEY.mai, 'item-a'))!.detail!.workers.map((w) => w.key)
    const good = (await detail.worker(KEY.mai, 'item-a', running!))!
    expect([good.error, good.gone, good.model, good.live, good.steps.length]).toEqual([null, false, 'mo-hinh-thu-5', true, 3])
    const readAt = clock

    src.logs.set('ctx_1', new SourceError('timeout', secret))
    clock += 10_000
    const old = (await detail.worker(KEY.mai, 'item-a', running!))!
    expect(old).toEqual({ ...good, now: clock, readAt, error: 'timeout' })

    expect(await detail.worker(KEY.mai, 'item-a', gone!)).toEqual({
      now: clock, readAt: null, error: null, gone: true, model: null, live: null, steps: [], more: false, omitted: false,
    })
    expect(JSON.stringify([old, reported])).not.toContain(secret)
  })

  it('the item itself was never read: its workers cannot be named, and the answer says why', async () => {
    src.items.set('item-a', new SourceError('timeout', secret))
    const answer = (await detail.worker(KEY.mai, 'item-a', 'abc'))!
    expect([answer.error, answer.steps, answer.readAt]).toEqual(['timeout', [], null])
    expect(src.calls).toEqual(['item |item-a'])
  })
})

describe("a worker's steps", () => {
  let key: string
  const texts = (answer: { steps: SourceStep[] } | null) => answer!.steps.map((s) => s.text)
  const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, n) => `Bước ${from - n}`)

  beforeEach(async () => {
    src.items.set('item-a', detailOf({ workers: [worker('ctx_1', { state: 'working', settledAt: null })] }))
    src.states.set('ctx_1', { model: null, live: true, idleMs: 0 })
    src.logs.set('ctx_1', { steps: steps(11, 60), omitted: true, live: true })
    key = (await detail.item(KEY.mai, 'item-a'))!.detail!.workers[0]!.key
  })

  it('newest first, a page at a time, down to the earliest step the source gave', async () => {
    const first = (await detail.worker(KEY.mai, 'item-a', key))!
    expect(texts(first)).toEqual(range(60, 41))
    expect(STEPS_PAGE).toBe(20)
    expect([first.more, first.omitted]).toEqual([true, true])

    // The same steps again (a refresh), named by the last one the page shows.
    const same = (await detail.worker(KEY.mai, 'item-a', key, first.steps.at(-1)!.key))!
    expect(texts(same)).toEqual(range(60, 41))
    // 'Xem các bước trước': a page beyond it.
    const second = (await detail.worker(KEY.mai, 'item-a', key, first.steps.at(-1)!.key, true))!
    expect(texts(second)).toEqual(range(60, 21))
    expect(second.more).toBe(true)
    const third = (await detail.worker(KEY.mai, 'item-a', key, second.steps.at(-1)!.key, true))!
    expect(texts(third)).toEqual(range(60, 11))
    // Nothing earlier is held, and the source said there was more before it.
    expect([third.more, third.omitted]).toEqual([false, true])
    expect(src.calls.filter((call) => call.startsWith('log'))).toHaveLength(1)
  })

  it('a step the server does not hold, or anything else as the step to start from: the first page', async () => {
    for (const from of ['step-999', '', 'constructor', '0']) {
      expect(texts(await detail.worker(KEY.mai, 'item-a', key, from, true))).toEqual(range(60, 41))
    }
  })

  it('what was seen while the card is open stays, though the source moves on', async () => {
    const first = (await detail.worker(KEY.mai, 'item-a', key))!
    const loaded = (await detail.worker(KEY.mai, 'item-a', key, first.steps.at(-1)!.key, true))!
    expect(texts(loaded)).toEqual(range(60, 21))

    // Five new steps: the source now gives 16..65. Step 61 has changed since it was first seen.
    const moved = steps(16, 65)
    src.logs.set('ctx_1', { steps: moved, omitted: true, live: true })
    clock += 10_000
    const next = (await detail.worker(KEY.mai, 'item-a', key, loaded.steps.at(-1)!.key))!
    // The new ones on top, and everything the page had loaded is still there.
    expect(texts(next)).toEqual(range(65, 21))
    const all = (await detail.worker(KEY.mai, 'item-a', key, next.steps.at(-1)!.key, true))!
    expect(texts(all)).toEqual(range(65, 11)) // 11..15 are no longer given by the source, and are kept
    expect([all.more, all.omitted]).toEqual([false, true])

    // A step that was running and has ended is shown as it is now, in its old place.
    src.logs.set('ctx_1', { steps: moved.map((s) => (s.key === 'step-65' ? { ...s, text: 'Bước 65 đã xong' } : s)), omitted: true, live: true })
    clock += 10_000
    const changed = (await detail.worker(KEY.mai, 'item-a', key))!
    expect(texts(changed).slice(0, 2)).toEqual(['Bước 65 đã xong', 'Bước 64'])
  })

  it('a log read whole from its start has nothing before it, also after the source moved on', async () => {
    src.items.set('item-b', detailOf({ workers: [worker('ctx_2', { state: 'working', settledAt: null })] }))
    src.states.set('ctx_2', { model: null, live: true, idleMs: 0 })
    src.logs.set('ctx_2', { steps: steps(1, 10), omitted: false, live: true })
    const other = (await detail.item(KEY.lan, 'item-b'))!.detail!.workers[0]!.key
    expect((await detail.worker(KEY.lan, 'item-b', other))!.omitted).toBe(false)
    src.logs.set('ctx_2', { steps: steps(5, 54), omitted: true, live: true })
    clock += 10_000
    const next = (await detail.worker(KEY.lan, 'item-b', other, 'step-1'))!
    expect(texts(next)).toEqual(range(54, 1))
    expect([next.more, next.omitted]).toEqual([false, false])
  })

  it('steps missed between two reads: the list starts again from what the source gives now', async () => {
    await detail.worker(KEY.mai, 'item-a', key)
    src.logs.set('ctx_1', { steps: steps(200, 249), omitted: true, live: true }) // nothing in common with 11..60
    clock += 10_000
    const all = (await detail.worker(KEY.mai, 'item-a', key, 'step-41', true))!
    expect(texts(all)).toEqual(range(249, 230))
    const rest = (await detail.worker(KEY.mai, 'item-a', key, 'step-200', true))!
    expect(texts(rest)).toEqual(range(249, 200))
    expect([rest.more, rest.omitted]).toEqual([false, true])
  })

  it('a worker that has ended is read once a minute at most; one that runs, with every refresh', async () => {
    const reads = () => src.calls.filter((call) => call.startsWith('log') || call.startsWith('state')).length
    await detail.worker(KEY.mai, 'item-a', key)
    expect(reads()).toBe(2) // its state was read with the item and is shared; now its log
    clock += 10_000
    await detail.worker(KEY.mai, 'item-a', key)
    expect(reads()).toBe(4)

    src.states.set('ctx_1', { model: null, live: false, idleMs: null })
    src.logs.set('ctx_1', { steps: steps(11, 62), omitted: true, live: false })
    clock += 10_000
    expect((await detail.worker(KEY.mai, 'item-a', key))!.live).toBe(false)
    expect(reads()).toBe(6)
    for (let n = 0; n < 5; n++) {
      clock += 10_000
      expect(texts(await detail.worker(KEY.mai, 'item-a', key))[0]).toBe('Bước 62')
    }
    expect(reads()).toBe(6)
    clock += 10_000 // a minute after that read
    await detail.worker(KEY.mai, 'item-a', key)
    expect(reads()).toBe(8)
  })

  it('is forgotten when nobody has asked for five minutes: the next page that opens the card starts anew', async () => {
    const first = (await detail.worker(KEY.mai, 'item-a', key))!
    await detail.worker(KEY.mai, 'item-a', key, first.steps.at(-1)!.key, true)
    // What Orca gives now joins what was seen (11..60): kept, the two would be one list from 11 to 90.
    src.logs.set('ctx_1', { steps: steps(41, 90), omitted: true, live: true })

    clock += 300_001
    // Any request makes room; here one for another card.
    src.items.set('item-b', detailOf())
    await detail.item(KEY.lan, 'item-b')
    src.calls.length = 0
    // Step 21 is not held any more: the first page of what Orca gives now, and nothing from before.
    const anew = (await detail.worker(KEY.mai, 'item-a', key, 'step-21', true))!
    expect(texts(anew)).toEqual(range(90, 71))
    const rest = (await detail.worker(KEY.mai, 'item-a', key, 'step-41', true))!
    expect(texts(rest)).toEqual(range(90, 41))
    expect(rest.more).toBe(false)
    expect(src.calls).toEqual(['item |item-a', 'state |ctx_1', 'log |ctx_1'])
  })
})

describe('the runs of a tool on another machine', () => {
  const tasks = (n: number) => ({ kind: 'url' as const, text: taskLink(n) })
  const other = { kind: 'url' as const, text: 'https://example.org/so-tay/ban-ve' }

  /** The detail with numbers of runs read from a made-up machine: what it answers, or the failure of the read. */
  async function withRuns(made: Parameters<typeof runsAnswer>[0] | Error): Promise<DetailService> {
    const runs = createRuns({
      read: async () => {
        if (made instanceof Error) throw made
        return checkAnswer(runsAnswer(made))
      },
      pollMs: 3_600_000,
      now: () => ms(60) + 5_000,
    })
    runs.start()
    await new Promise((done) => setImmediate(done))
    runs.stop()
    return createDetail({ board: { find: (botKey, itemId) => (onBoard.has(`${botKey}|${itemId}`) ? { bot: MAI, names: new Map([['bot-1', 'Mai']]), open: true } : null), lookup: () => null }, source: src.source, runs, now: () => clock })
  }

  beforeEach(() => {
    src.items.set('item-a', detailOf({
      urls: [taskLink(1), other.text, runUrl(2)],
      events: [
        event('made', { to: 'planned', links: [other, tasks(1)] }),
        event('linked', { links: [tasks(1), { kind: 'url', text: runUrl(2) }] }),
        event('linked', { links: [tasks(1), { kind: 'timer', text: 'Xem lại' }, { kind: 'url', text: null }] }),
        event('linked', { links: [{ kind: 'url', text: taskLink(7) }] }),
        event('commented', { text: `Xem ${taskLink(1)}` }),
      ],
    }))
    src.items.set('item-b', detailOf({ urls: [other.text], events: [event('linked', { links: [other] })] }))
  })

  it('a card gets its own runs; an address that belongs to one of them is no link under it or in its history', async () => {
    const withThem = await withRuns([run(3), run(2, { title: 'Lượt hai' }), run(1, { title: 'Lượt một' })])
    const got = (await withThem.item(KEY.mai, 'item-a'))!.detail!
    expect(got.runs).toMatchObject({ name: 'lò rèn', where: 'Máy xưởng', readAt: ms(60), old: null })
    expect(got.runs!.jobs.map((job) => [job.number, job.runs.map((r) => r.title)])).toEqual([[2, ['Lượt hai']], [1, ['Lượt một']]])
    expect(got.runsNeverRead).toBe(false)
    expect(got.urls).toEqual([other.text])
    // Newest first. The entry that linked runs and nothing else is gone; a link to a run that is not this card's stays.
    expect(got.events.map((e) => [e.kind, e.links])).toEqual([
      ['commented', []],
      ['linked', [{ kind: 'url', text: taskLink(7) }]],
      ['linked', [{ kind: 'timer', text: 'Xem lại' }, { kind: 'url', text: null }]],
      ['made', [other]],
    ])
    // What a bot wrote is its own text: an address in a note is not taken out.
    expect(got.events[0]!.text).toBe(`Xem ${taskLink(1)}`)
    // Nothing of a run that is not this card's; and a card without runs is as it always was.
    expect(JSON.stringify(got)).not.toContain('Today the demo')
    const plain = (await withThem.item(KEY.lan, 'item-b'))!.detail!
    expect([plain.runs, plain.runsNeverRead, plain.urls, plain.events.map((e) => e.links)]).toEqual([null, false, [other.text], [[other]]])
  })

  it('never read: the links stay as they are, and the card is told that no numbers were read', async () => {
    const never = await withRuns(new SourceError('timeout', 'made-up'))
    const got = (await never.item(KEY.mai, 'item-a'))!.detail!
    expect([got.runs, got.runsNeverRead]).toEqual([null, true])
    expect(got.urls).toEqual([taskLink(1), other.text, runUrl(2)])
    expect(got.events).toHaveLength(5)
    expect(got.events[3]!.links).toEqual([tasks(1), { kind: 'url', text: runUrl(2) }])
    // A card with no address that could be a run is told nothing.
    expect((await never.item(KEY.lan, 'item-b'))!.detail!.runsNeverRead).toBe(false)
  })

  it('no such tool is set: no runs, nothing said, every link as it is', async () => {
    const got = (await detail.item(KEY.mai, 'item-a'))!.detail!
    expect([got.runs, got.runsNeverRead]).toEqual([null, false])
    expect(got.urls).toEqual([taskLink(1), other.text, runUrl(2)])
    expect(got.events).toHaveLength(5)
  })

  it('an item that is not on the board gets nothing, runs or not', async () => {
    const withThem = await withRuns([run(1)])
    src.items.set('item-x', detailOf({ urls: [taskLink(1)] }))
    expect(await withThem.item(KEY.mai, 'item-x')).toBeNull()
    expect(src.calls).toEqual([])
  })
})
