/**
 * runs.test.ts — keeping the numbers of the runs, and saying which runs
 * belong to a card.
 *
 *  - the other machine is asked at the start and then never sooner than
 *    30 s after its last answer, also after a read that failed;
 *  - a read that fails keeps the numbers; so does an answer in which that
 *    machine never read its tool. A card says then that its numbers are the
 *    last ones, and why; also when that machine names a problem, and when
 *    its own read is long ago;
 *  - which run belongs to a card: one whose id or task stands in an address
 *    of the card as a whole UUID. A piece of a longer word does not count,
 *    and no id, however short or empty, matches every address;
 *  - two runs of one task are one piece of work; the pieces are numbered by
 *    when they started, one that has not started last; the newest comes
 *    first, each run with its own numbers;
 *  - minutes: to the end of the run, else to the time the numbers were read;
 *  - the last answer with numbers is kept in a file of the user's own and is
 *    there after a restart, checked again.
 *
 * All names and titles are invented.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRuns, keepFileOf, keptFrom, RUNS_OLD_MS, RUNS_POLL_MS, type CardRun, type Runs } from '../../src/giao-ban/runs.js'
import { checkAnswer, type RunsAnswer } from '../../src/giao-ban/runs-source.js'
import { SourceError } from '../../src/giao-ban/source.js'
import { answer, at, ms, queued, round, run, runId, running, runUrl, taskId, taskLink, type Row } from './made-up-runs.js'
import { token } from './made-up-tokens.js'

/** What the made-up machine answers next: an answer as it would send it, or the failure of the read. */
let next: Row | Error
let reads: number
let clock: number
let reported: unknown[]
let runs: Runs

const read = async (): Promise<RunsAnswer> => {
  reads++
  if (next instanceof Error) throw next
  return checkAnswer(next)
}

/** A service on the made-up machine, started, with its first read done. */
async function started(over: Partial<Parameters<typeof createRuns>[0]> = {}): Promise<Runs> {
  runs = createRuns({ read, pollMs: 3_600_000, now: () => clock, onChange: (failure) => reported.push(failure), ...over })
  runs.start()
  await vi.waitFor(() => expect(reads).toBeGreaterThan(0))
  await new Promise((done) => setImmediate(done))
  return runs
}

/** Read once more, as the loop would at its next turn. */
async function readAgain(): Promise<void> {
  runs.stop()
  const before = reads
  runs.start()
  await vi.waitFor(() => expect(reads).toBeGreaterThan(before))
  await new Promise((done) => setImmediate(done))
}

beforeEach(() => {
  next = answer([run(1)])
  reads = 0
  clock = ms(60) + 5_000 // five seconds after the made-up machine read its tool
  reported = []
})
afterEach(() => runs?.stop())

/** The runs of a card that links to these addresses, as a flat list in the order they are shown. */
const shown = (addresses: string[]): CardRun[] => (runs.forCard(addresses).runs?.jobs ?? []).flatMap((job) => job.runs)
const titles = (addresses: string[]) => shown(addresses).map((r) => r.title)

describe('when the other machine is asked', () => {
  afterEach(() => vi.useRealTimers())

  it('at the start, and then 30 s after each answer, not sooner', async () => {
    expect(RUNS_POLL_MS).toBe(30_000)
    vi.useFakeTimers()
    let answered: (value: RunsAnswer) => void = () => {}
    const slow = () => {
      reads++
      return new Promise<RunsAnswer>((done) => (answered = done))
    }
    runs = createRuns({ read: slow })
    runs.start()
    expect(reads).toBe(1)
    // The answer takes eight seconds: the 30 s count from when it came.
    await vi.advanceTimersByTimeAsync(8_000)
    expect(reads).toBe(1)
    answered(checkAnswer(answer([run(1)])))
    await vi.advanceTimersByTimeAsync(29_999)
    expect(reads).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toBe(2)
    // While that one is under way, nothing else is asked.
    await vi.advanceTimersByTimeAsync(300_000)
    expect(reads).toBe(2)
    runs.stop()
    answered(checkAnswer(answer([run(1)])))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(reads).toBe(2) // stopped: no further read
  })

  it('after a read that failed just the same: it is not tried again at once', async () => {
    vi.useFakeTimers()
    next = new SourceError('failed', 'made-up')
    runs = createRuns({ read })
    runs.start()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(reads).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toBe(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toBe(4)
  })

  it('starting twice is starting once', async () => {
    await started()
    runs.start()
    runs.start()
    await new Promise((done) => setTimeout(done, 20))
    expect(reads).toBe(1)
  })
})

describe('numbers that are not of now', () => {
  const card = [taskLink(1)]
  const old = () => runs.forCard(card).runs!.old

  it('of now: read here a moment after they were read there', async () => {
    await started()
    expect(runs.forCard(card).runs).toMatchObject({ name: 'lò rèn', where: 'Máy xưởng', readAt: ms(60), old: null })
    expect(reported).toEqual([])
  })

  it('a read that fails keeps the numbers, and says how it failed; a good one takes that away again', async () => {
    await started()
    const before = runs.forCard(card).runs!
    for (const [error, reason] of [
      [new SourceError('timeout', 'made-up'), 'timeout'],
      [new SourceError('failed', 'made-up'), 'failed'],
      [new SourceError('bad-output', 'made-up'), 'bad-output'],
      [new TypeError('made-up'), 'failed'], // not an error of the read itself: still only a kind
    ] as const) {
      next = error
      await readAgain()
      expect(runs.forCard(card).runs).toEqual({ ...before, old: reason })
    }
    // The same failure again is reported once; what is reported is its kind and no more.
    expect(reported).toEqual(['timeout', 'failed', 'bad-output', 'failed'])
    await readAgain()
    expect(reported).toHaveLength(4)

    next = answer([run(1, { title: 'Bản mới' })], { readAt: at(62) })
    clock = ms(62) + 5_000
    await readAgain()
    expect(runs.forCard(card).runs).toMatchObject({ readAt: ms(62), old: null })
    expect(titles(card)).toEqual(['Bản mới'])
    expect(reported.at(-1)).toBeNull()
  })

  it('a problem the other machine names: its answer is taken, with the numbers of its last good read', async () => {
    await started()
    for (const problem of ['unreachable', 'refused', 'something new']) {
      next = answer([run(1, { title: `Lúc ${problem}` })], { readAt: at(50), problem })
      await readAgain()
      expect(runs.forCard(card).runs).toMatchObject({ readAt: ms(50), old: problem === 'something new' ? 'unknown' : problem })
      expect(titles(card)).toEqual([`Lúc ${problem}`])
    }
    expect(reported).toEqual([]) // the read itself did not fail
  })

  it('an answer in which that machine has never read its tool does not replace the numbers held', async () => {
    await started()
    const before = runs.forCard(card).runs!
    next = answer([], { readAt: null, problem: 'unreachable' })
    await readAgain()
    expect(runs.forCard(card).runs).toEqual({ ...before, old: 'unreachable' })
    next = answer([], { readAt: null, problem: null }) // it does not even say why
    await readAgain()
    expect(runs.forCard(card).runs).toEqual({ ...before, old: 'unknown' })
  })

  it('numbers that came, but that the other machine read long ago: more than two minutes', async () => {
    expect(RUNS_OLD_MS).toBe(120_000)
    await started()
    clock = ms(60) + RUNS_OLD_MS
    expect(old()).toBeNull()
    clock += 1
    expect(old()).toBe('stale') // chosen when the card is asked for, without a new read
    expect(reads).toBe(1)
    // A failed read and a problem say more than that, and are said first.
    next = answer([run(1)], { problem: 'refused' })
    await readAgain()
    expect(old()).toBe('refused')
    next = new SourceError('timeout', 'made-up')
    await readAgain()
    expect(old()).toBe('timeout')
  })

  it('never read: no card has runs, and a card whose address may be a run is told so', async () => {
    for (const first of [new SourceError('failed', 'made-up'), answer([], { readAt: null, problem: 'unreachable' })]) {
      next = first
      reads = 0
      await started()
      expect(runs.forCard(card)).toMatchObject({ runs: null, neverRead: true })
      expect(runs.forCard(card).isRun(card[0]!)).toBe(false) // it stays a link
      expect(runs.forCard(['https://example.org/tai-lieu', 'https://example.org/pull/12'])).toMatchObject({ runs: null, neverRead: false })
      expect(runs.forCard([])).toMatchObject({ runs: null, neverRead: false })
      runs.stop()
    }
    // Read, and the card has no run: nothing is said.
    next = answer([run(1)])
    await started()
    expect(runs.forCard([taskLink(9)])).toMatchObject({ runs: null, neverRead: false })
  })
})

describe('which run belongs to a card', () => {
  /** An id with letters in it. The made-up machine writes the task of that run in capitals. */
  const LETTERS = 'abcdef12-1111-4abc-8def-11111111abcd'

  beforeEach(async () => {
    next = answer([
      run(3, { title: 'Ba' }),
      run(2, { title: 'Hai', task: null }),
      run(1, { title: 'Một' }),
      run(4, { title: 'Có chữ', id: LETTERS, task: LETTERS.replace('1111', '2222').toUpperCase(), startedAt: at(1) }),
    ])
    await started()
  })

  it('one whose id or whose task stands in an address of the card', () => {
    expect(titles([taskLink(1)])).toEqual(['Một'])
    expect(titles([runUrl(3)])).toEqual(['Ba'])
    expect(titles([`https://example.org/xem?luot=${runId(2)}&trang=2`])).toEqual(['Hai'])
    // Capitals are the same id, whichever side writes them.
    expect(titles([`http://localhost:1234/executions/${LETTERS.toUpperCase()}`])).toEqual(['Có chữ'])
    expect(titles([`http://localhost:1234/tasks/${LETTERS.replace('1111', '2222')}`])).toEqual(['Có chữ'])
    expect(titles(['https://example.org/tai-lieu', taskLink(3), runUrl(1), runUrl(1)])).toEqual(['Ba', 'Một'])
    expect(titles([`https://example.org/${runId(1)}/${taskId(3)}`])).toEqual(['Ba', 'Một']) // two in one address
    expect(titles([])).toEqual([])
    expect(titles(['https://example.org/tai-lieu', taskLink(9), runUrl(8)])).toEqual([])
  })

  it('as a whole UUID only: a piece of one, or one inside a longer word, is not it', () => {
    const [id, task] = [runId(1), taskId(1)]
    const not = [
      id.slice(0, 8),
      id.slice(0, 35),
      id.slice(1),
      `${id}0`,
      `0${id}`,
      `${id}a`,
      `x${id}`,
      `${id}-0000`,
      `0000-${id}`,
      `${id}_ban-sao`,
      `ban_sao_${id}`,
      id.replace(/-/g, ''),
      id.replace(/-/g, '/'),
      `${id.slice(0, 18)}${task.slice(18)}`, // half of one and half of the other
      '11111111-1111-4111-8111',
      '-1111-4111-8111-111111111111',
    ]
    for (const piece of not) expect([piece, titles([`https://example.org/xem/${piece}`])]).toEqual([piece, []])
    // What may stand around a whole one.
    for (const around of [`/${id}`, `/${id}/`, `?id=${id}`, `#${id}`, `/${id}.json`, `/a:${id},b`, `/(${task})`, `/a=${task}&b`]) {
      expect([around, titles([`https://example.org/xem${around}`])]).toEqual([around, ['Một']])
    }
  })

  it('no id, however short or empty, matches every address', async () => {
    // Such a run never passes the check; were one to get in all the same, it still belongs to no card.
    const forged = checkAnswer(answer([run(1), run(2)]))
    Object.assign(forged.runs[0]!, { id: '', task: '' })
    Object.assign(forged.runs[1]!, { id: '1', task: '-' })
    runs.stop()
    reads = 0
    await started({ read: async () => (reads++, forged) })
    for (const address of ['https://example.org/', 'https://example.org/1', 'https://example.org/-', '', '1', '-', taskLink(1), taskLink(2), runUrl(1)]) {
      expect([address, runs.forCard([address]).runs]).toEqual([address, null])
    }
  })

  it('an address of one of its runs is told apart from its other links', () => {
    const card = [taskLink(1), 'https://example.org/tai-lieu', runUrl(3)]
    const { isRun } = runs.forCard(card)
    expect(card.map(isRun)).toEqual([true, false, true])
    // The run of the task, by its own id: also one of the card's runs. A run of another card is not.
    expect([isRun(runUrl(1)), isRun(taskLink(3)), isRun(runUrl(2)), isRun(taskLink(9)), isRun('')]).toEqual([true, true, false, false, false])
  })

  it('the page gets a key in place of the ids, and nothing of a run that is not the card\'s', () => {
    const got = runs.forCard([taskLink(1)])
    const sent = JSON.stringify(got.runs)
    expect(got.runs!.jobs[0]!.runs[0]!.key).toMatch(/^[0-9a-f]{16}$/)
    expect(sent).not.toContain(taskId(1))
    expect(sent.split(runId(1))).toHaveLength(2) // once: in the address of the run, which is shown as a link
    for (const other of ['Ba', 'Hai', runId(2), runId(3), taskId(3)]) expect(sent).not.toContain(other)
    expect(Object.keys(got.runs!.jobs[0]!.runs[0]!).sort()).toEqual(
      ['costUsd', 'criteria', 'key', 'log', 'merge', 'minutes', 'reason', 'round', 'state', 'step', 'title', 'url'],
    )
  })
})

describe('pieces of work', () => {
  const card = [1, 2, 3, 4, 5].map(taskLink)
  const jobs = () => runs.forCard(card).runs!.jobs.map((job) => [job.number, job.runs.map((r) => r.title)])

  it('two runs of one task are one; numbered by when they started, the newest first, and in each its newest run first', async () => {
    next = answer([
      // As the other machine lists them: newest first.
      running(13, 'code', 58, { task: taskId(1), title: 'Việc A, lần ba' }),
      run(12, { task: taskId(2), title: 'Việc B', startedAt: at(30), finishedAt: at(45) }),
      run(11, { task: taskId(1), title: 'Việc A, lần hai', startedAt: at(20), finishedAt: at(28), state: 'failed', merge: null, reason: 'gate_red' }),
      run(10, { task: taskId(1), title: 'Việc A, lần đầu', startedAt: at(5), finishedAt: at(15), state: 'cancelled', merge: null, reason: 'cancelled' }),
      run(9, { task: null, title: 'Việc không thuộc task nào', startedAt: at(1), finishedAt: at(3) }),
    ])
    await started()
    expect(runs.forCard([...card, runUrl(9)]).runs!.jobs.map((job) => [job.number, job.runs.map((r) => r.title)])).toEqual([
      [3, ['Việc B']], // started at minute 30
      [2, ['Việc A, lần ba', 'Việc A, lần hai', 'Việc A, lần đầu']], // started at minute 5, with its first run
      [1, ['Việc không thuộc task nào']],
    ])
    // Each run has its own numbers; nothing is added up.
    expect(shown(card).map((r) => [r.minutes, r.costUsd, r.state])).toEqual([[15, 1.25, 'done'], [2, 0.03, 'running'], [8, 1.25, 'failed'], [10, 1.25, 'cancelled']])
  })

  it('a run that has not started is numbered last, and with several of them the older one first', async () => {
    next = answer([
      queued(24, { task: taskId(4), title: 'Xếp hàng sau' }),
      queued(23, { task: taskId(3), title: 'Xếp hàng trước' }),
      running(22, 'plan', 59, { task: taskId(2), title: 'Đang chạy' }),
      queued(21, { task: taskId(1), title: 'Chạy lại, đang xếp hàng' }),
      run(20, { task: taskId(1), title: 'Lần đầu', startedAt: at(10), finishedAt: at(20) }),
    ])
    await started()
    expect(jobs()).toEqual([
      [4, ['Xếp hàng sau']],
      [3, ['Xếp hàng trước']],
      [2, ['Đang chạy']],
      [1, ['Chạy lại, đang xếp hàng', 'Lần đầu']], // the task started at minute 10; its run in the queue is its newest
    ])
  })

  it('two that started at the same moment keep the order the other machine gives them', async () => {
    next = answer([run(31, { task: taskId(2), title: 'Mới hơn' }), run(30, { task: taskId(1), title: 'Cũ hơn' })])
    await started()
    expect(jobs()).toEqual([[2, ['Mới hơn']], [1, ['Cũ hơn']]])
  })
})

describe('the numbers of a run', () => {
  const card = [1, 2, 3, 4, 5, 6, 7, 8].map(taskLink)

  it('minutes: whole ones, to the end of the run, else to the time the numbers were read', async () => {
    const seconds = (minute: number, s: number) => new Date(ms(minute) + s * 1000).toISOString()
    next = answer(
      [
        queued(8),
        running(7, 'code', 59), // a minute before the numbers were read
        running(6, 'test', 0), // an hour
        run(5, { startedAt: seconds(10, 0), finishedAt: seconds(10, 59) }), // 59 s: no whole minute yet
        run(4, { startedAt: seconds(10, 30), finishedAt: seconds(12, 29) }), // 119 s
        run(3, { startedAt: at(10), finishedAt: at(9) }), // ends before it starts
        run(2, { startedAt: 'sớm', finishedAt: at(9) }),
        run(1, { startedAt: at(10), finishedAt: 'muộn' }),
      ],
      { readAt: at(60) },
    )
    await started()
    // By the number of the made-up run (the end of its address), each with its own.
    const of = Object.fromEntries(shown(card).map((r) => [Number(r.url!.slice(-36, -28)), r.minutes]))
    expect(of).toEqual({ 8: null, 7: 1, 6: 60, 5: 0, 4: 1, 3: 'unknown', 2: 'unknown', 1: 'unknown' })
    // A run that is at work does not grow with this Mac's clock: its minutes are of the time the numbers were read.
    clock += 3_600_000
    expect(runs.forCard([taskLink(7)]).runs!.jobs[0]!.runs[0]!.minutes).toBe(1)
  })

  it('everything else as the check gave it, the times of the log as numbers', async () => {
    next = answer([
      run(1, {
        log: [
          { at: at(59), kind: 'merged' },
          { at: at(58), kind: 'approved', by: 'ana' },
          round(2, 55, { stopped: null, findings: 0, next: 'approval' }),
          { at: 'sớm', kind: 'rejected', by: 'ana' },
          round(1, 47),
          { at: at(40), kind: 'started' },
        ],
      }),
    ])
    await started()
    const entry = { by: null, round: null, stopped: null, criteria: null, findings: null, next: null }
    expect(shown([taskLink(1)])).toEqual([
      {
        key: expect.stringMatching(/^[0-9a-f]{16}$/),
        title: 'Today the demo prints the total twice',
        state: 'done',
        merge: 'merged',
        step: null,
        round: 2,
        minutes: 18,
        costUsd: 1.25,
        criteria: { pass: 3, total: 3 },
        reason: null,
        url: runUrl(1),
        log: [
          { ...entry, at: ms(59), kind: 'merged' },
          { ...entry, at: ms(58), kind: 'approved', by: 'ana' },
          { ...entry, at: ms(55), kind: 'round', round: 2, criteria: { pass: 3, total: 3 }, findings: 0, next: 'approval' },
          { ...entry, at: 'unknown', kind: 'rejected', by: 'ana' },
          { ...entry, at: ms(47), kind: 'round', round: 1, stopped: 'review', criteria: { pass: 3, total: 3 }, findings: 2, next: 'code' },
          { ...entry, at: ms(40), kind: 'started' },
        ],
      },
    ])
  })
})

describe('the numbers kept in a file', () => {
  let dir: string
  let file: string
  const keep = () => ({ file, from: keptFrom(new URL('http://may-xuong/runs.json')) })
  const card = [taskLink(1)]

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'giao-ban-runs-'))
    file = join(dir, 'Library', 'Application Support', 'giao-ban', 'runs-4780.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('where: in the Library of the user, by the port of the board, and never in a checkout', () => {
    expect(keepFileOf(dir, 4780)).toBe(file)
    expect(keepFileOf('/Users/mai', 4791)).toBe('/Users/mai/Library/Application Support/giao-ban/runs-4791.json')
  })

  it('a good read is written for the user only, whole, with nothing but what the check let through', async () => {
    const secret = token('tep')
    next = answer([run(1, { title: `Khoá ${secret}`, 'khong-giu': 'khong-giu' })], { 'khong-giu': 'khong-giu' })
    await started({ keep: keep() })
    await vi.waitFor(() => expect(existsSync(file)).toBe(true))
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o700)
    expect(readdirSync(dirname(file))).toEqual(['runs-4780.json']) // nothing half-written is left beside it
    const text = readFileSync(file, 'utf8')
    for (const never of [secret, 'khong-giu', 'may-xuong']) expect(text).not.toContain(never)
    expect(JSON.parse(text)).toEqual({ version: 1, from: keep().from, answer: checkAnswer(next as Row) })

    // The next good read does not write into that file: a new one is written beside it and put in its place,
    // so that whoever reads it sees the old numbers whole or the new ones whole.
    const first = statSync(file).ino
    next = answer([run(1, { title: 'Lần sau' })])
    await readAgain()
    await vi.waitFor(() => expect(readFileSync(file, 'utf8')).toContain('Lần sau'))
    expect(statSync(file).ino).not.toBe(first)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(dirname(file))).toEqual(['runs-4780.json'])
    // The same numbers again are not written again.
    const second = statSync(file).ino
    await readAgain()
    await new Promise((done) => setTimeout(done, 50))
    expect(statSync(file).ino).toBe(second)
  })

  it('a board that starts again has the numbers at once, and calls them the last ones when they are old', async () => {
    await started({ keep: keep() })
    await vi.waitFor(() => expect(existsSync(file)).toBe(true))
    const before = runs.forCard(card).runs!
    runs.stop()

    // The board is started again an hour later, and the other machine does not answer.
    clock += 3_600_000
    next = new SourceError('timeout', 'made-up')
    let wait: () => void = () => {}
    const hanging = new Promise<RunsAnswer>((_, fail) => (wait = () => fail(next)))
    runs = createRuns({ read: () => hanging, keep: keep(), now: () => clock })
    runs.start()
    // Before the first read has ended, in whatever way: the numbers of the file, called old by their own time.
    expect(runs.forCard(card).runs).toEqual({ ...before, old: 'stale' })
    wait()
    await new Promise((done) => setImmediate(done))
    expect(runs.forCard(card).runs).toEqual({ ...before, old: 'timeout' })
  })

  it('the file is checked again when it is read', async () => {
    await started({ keep: keep() })
    await vi.waitFor(() => expect(existsSync(file)).toBe(true))
    runs.stop()
    const secret = token('tepsua')
    const kept = JSON.parse(readFileSync(file, 'utf8'))
    // Somebody wrote into it: a key, a field of their own, a run without an id, an address that is no web address.
    kept.answer.runs[0].title = `Khoá ${secret}`
    kept.answer.runs[0].url = 'javascript:alert(1)'
    kept.answer.runs[0].them = 'them-vao'
    kept.answer.runs.push({ ...kept.answer.runs[0], id: 'khong-phai-id', title: 'Lượt không có id' })
    writeFileSync(file, JSON.stringify(kept))

    next = new SourceError('failed', 'made-up')
    reads = 0
    await started({ keep: keep() })
    const sent = JSON.stringify(runs.forCard(card).runs)
    for (const never of [secret, 'javascript', 'them-vao', 'Lượt không có id']) expect(sent).not.toContain(never)
    expect(shown(card).map((r) => [r.title, r.url])).toEqual([['Khoá [đã che]', null]])
  })

  it('a file of another address, of another kind, or a broken one is not taken', async () => {
    await started({ keep: keep() })
    await vi.waitFor(() => expect(existsSync(file)).toBe(true))
    runs.stop()
    const good = readFileSync(file, 'utf8')
    const kept = JSON.parse(good)
    const others = [
      JSON.stringify({ ...kept, from: keptFrom(new URL('http://may-khac/runs.json')) }),
      JSON.stringify({ ...kept, version: 2 }),
      JSON.stringify({ ...kept, answer: { ...kept.answer, version: 2 } }),
      JSON.stringify({ ...kept, answer: { ...kept.answer, readAt: null } }),
      JSON.stringify(kept.answer),
      good.slice(0, 200),
      '',
      'null',
      '[]',
    ]
    next = new SourceError('failed', 'made-up')
    for (const text of others) {
      writeFileSync(file, text)
      reads = 0
      await started({ keep: keep() })
      expect([text.slice(0, 30), runs.forCard(card)]).toMatchObject([text.slice(0, 30), { runs: null, neverRead: true }])
      runs.stop()
    }
    // The address tells files apart by itself, whatever is in it.
    expect(keptFrom(new URL('http://may-xuong/runs.json'))).toMatch(/^[0-9a-f]{64}$/)
    expect(keptFrom(new URL('http://may-xuong/runs.json'))).not.toBe(keptFrom(new URL('http://may-xuong:80/runs2.json')))
  })

  it('an answer without numbers is not written; and a file that cannot be written does not stop the reading', async () => {
    next = answer([], { readAt: null, problem: 'unreachable' })
    await started({ keep: keep() })
    await new Promise((done) => setTimeout(done, 50))
    expect(existsSync(file)).toBe(false)
    runs.stop()

    // The folder of the file cannot be made: a plain file stands where it should be.
    writeFileSync(join(dir, 'Library'), 'not a folder')
    next = answer([run(1)])
    reads = 0
    await started({ keep: keep() })
    expect(titles(card)).toEqual(['Today the demo prints the total twice'])
    expect(reported).toEqual([])
    next = answer([run(1, { title: 'Lần sau' })])
    await readAgain()
    expect(titles(card)).toEqual(['Lần sau'])
  })

  it('without a place to keep them, nothing is written anywhere', async () => {
    await started()
    await new Promise((done) => setTimeout(done, 50))
    expect(readdirSync(dir)).toEqual([])
  })
})
