/**
 * runs-source.test.ts — reading the numbers of the runs from another machine,
 * against a made-up one (a small server of this test).
 *
 *  - the address: none set, a good one, and everything that is refused, with
 *    a message that says why and does not repeat the address;
 *  - one read is one GET to exactly that address, with nothing of this Mac
 *    in it; a redirect is not followed; the time limit holds for an answer
 *    that never comes and for one that never ends; the size limit counts
 *    while the answer is read;
 *  - an answer that is not JSON, not version 1 or not in the shape is a
 *    failed read;
 *  - what is taken out of an answer: exactly the fields of the allow-list,
 *    free text cut and masked, an address http or https only, a value
 *    outside the lists as 'unknown', a run without an id of its own left
 *    out, and the others untouched by it;
 *  - checking what the check gave changes nothing.
 *
 * All names, titles and tokens are invented.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { MASK } from '../../src/giao-ban/mask.js'
import { checkAnswer, parseRunsUrl, readRuns, RUNS_MAX_BYTES, RUNS_TIMEOUT_MS, type RunsAnswer } from '../../src/giao-ban/runs-source.js'
import { SourceError } from '../../src/giao-ban/source.js'
import { answer, at, ms, round, run, runId, runUrl, taskId, type Row } from './made-up-runs.js'
import { token } from './made-up-tokens.js'

const iso = (minute: number) => new Date(ms(minute)).toISOString()

async function failure(promise: Promise<unknown>): Promise<SourceError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(SourceError)
  return err as SourceError
}

/** A made-up other machine: a server on 127.0.0.1 that answers the way a test says, and notes every request. */
const machines: Server[] = []
async function machine(handle: (req: IncomingMessage, res: ServerResponse) => void) {
  const requests: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body }))
    handle(req, res)
  })
  machines.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { address, url: new URL(`${address}/runs.json`), requests }
}
const json = (body: unknown) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

afterEach(async () => {
  for (const server of machines.splice(0)) {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  }
})

describe('the address', () => {
  it('none is set: none is read', () => {
    for (const value of [undefined, '', '   ']) expect(parseRunsUrl(value)).toBeNull()
  })

  it('an http or https address is taken as it is', () => {
    for (const value of ['http://may-xuong/runs.json', 'https://may-xuong.example:8443/so-lieu/runs.json', ' http://127.0.0.1:1234/runs.json ']) {
      expect(parseRunsUrl(value)!.href).toBe(value.trim())
    }
  })

  it('anything else stops the board, with a message that says why and does not repeat the address', () => {
    const refused: [string, RegExp][] = [
      ['may-xuong/runs.json', /is not an address/],
      ['runs.json', /is not an address/],
      ['ftp://may-xuong/runs.json', /must be an http or https address/],
      ['file:///tmp/runs.json', /must be an http or https address/],
      ['javascript:alert(1)', /must be an http or https address/],
      ['http://ten:mat-khau@may-xuong/runs.json', /must not hold a name or a password/],
      ['http://ten@may-xuong/runs.json', /must not hold a name or a password/],
      ['http://may-xuong/runs.json?khoa=bi-mat', /must not hold a "\?" or a "#"/],
      ['http://may-xuong/runs.json#doan', /must not hold a "\?" or a "#"/],
    ]
    for (const [value, why] of refused) {
      let message = ''
      try {
        parseRunsUrl(value)
      } catch (err) {
        message = (err as Error).message
      }
      expect([value, message]).toEqual([value, expect.stringMatching(why)])
      expect(message).toMatch(/^GIAO_BAN_RUNS_URL /)
      for (const part of ['may-xuong', 'mat-khau', 'bi-mat', 'alert']) expect(message).not.toContain(part)
    }
  })
})

describe('one read', () => {
  it('is one GET to exactly the address, with nothing of this Mac in it', async () => {
    const there = await machine(json(answer([run(1)])))
    const read = await readRuns(there.url)
    expect(read.runs.map((r) => r.id)).toEqual([runId(1)])
    expect(there.requests).toHaveLength(1)
    const [request] = there.requests
    expect([request!.method, request!.url, request!.body]).toEqual(['GET', '/runs.json', ''])
    // What the request says about itself: where it goes and what it takes. No cookie, no login, no name of a program.
    expect(Object.keys(request!.headers).sort()).toEqual(['accept', 'connection', 'host'])
    expect(request!.headers.accept).toBe('application/json')
  })

  it('a redirect is not followed: the read fails, and the other address is never asked', async () => {
    const elsewhere = await machine(json(answer([run(2)])))
    for (const status of [301, 302, 303, 307, 308]) {
      const there = await machine((_req, res) => {
        res.writeHead(status, { Location: elsewhere.url.href })
        res.end()
      })
      expect((await failure(readRuns(there.url))).reason).toBe('failed')
    }
    expect(elsewhere.requests).toEqual([])
  })

  it('any answer but 200 is a failed read, whatever comes with it', async () => {
    for (const status of [204, 401, 404, 500]) {
      const there = await machine((_req, res) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(status === 204 ? undefined : JSON.stringify(answer([run(1)])))
      })
      expect((await failure(readRuns(there.url))).reason).toBe('failed')
    }
  })

  it('a machine that is not there is a failed read', async () => {
    const there = await machine(json(answer([])))
    const closed = there.url
    await new Promise((done) => machines.pop()!.close(done))
    expect((await failure(readRuns(closed))).reason).toBe('failed')
  })

  it('an answer that is cut off before its end is a failed read', async () => {
    const there = await machine((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"version":1,"name":"lò rèn","runs":[', () => req.socket.destroy())
    })
    expect((await failure(readRuns(there.url))).reason).toBe('failed')
  })

  it('an answer that never comes: timeout at the limit', async () => {
    const there = await machine(() => {}) // the request is taken and never answered
    const started = Date.now()
    expect((await failure(readRuns(there.url, { timeoutMs: 300 }))).reason).toBe('timeout')
    const took = Date.now() - started
    expect(took).toBeGreaterThanOrEqual(290)
    expect(took).toBeLessThan(3000)
    expect(RUNS_TIMEOUT_MS).toBe(10_000)
  })

  it('an answer that comes in drops and never ends: the limit is for the whole of it', async () => {
    let sent = 0
    const there = await machine((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      const drop = setInterval(() => {
        sent++
        res.write(' ')
      }, 40)
      res.on('close', () => clearInterval(drop))
    })
    const started = Date.now()
    expect((await failure(readRuns(there.url, { timeoutMs: 400 }))).reason).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(3000)
    expect(sent).toBeGreaterThan(2) // it was arriving all the while
  })

  it('an answer larger than the limit is given up while it is read, however it is sent', async () => {
    expect(RUNS_MAX_BYTES).toBe(1024 * 1024)
    const piece = ' '.repeat(64 * 1024)
    for (const withLength of [true, false]) {
      let written = 0
      let closedEarly = false
      const there = await machine((_req, res) => {
        // Valid JSON of 64 MB, were it read to its end. Without a length the size is not known before.
        res.writeHead(200, withLength ? { 'Content-Length': String(piece.length * 1024) } : {})
        const more = () => {
          if (written >= 1024) return void res.end()
          written++
          if (res.write(piece)) setImmediate(more)
          else res.once('drain', more)
        }
        res.on('close', () => (closedEarly = written < 1024))
        more()
      })
      expect((await failure(readRuns(there.url))).reason).toBe('bad-output')
      await expect.poll(() => closedEarly).toBe(true)
      expect(written * piece.length).toBeLessThan(16 * 1024 * 1024) // far from all of it
    }
    // Just under the limit is read.
    const big = answer([run(1, { title: 'x' })], { extra: 'y'.repeat(1000 * 1024) })
    expect(JSON.stringify(big).length).toBeLessThan(RUNS_MAX_BYTES)
    expect((await readRuns((await machine(json(big))).url)).runs).toHaveLength(1)
    // And the limit can be set.
    expect((await failure(readRuns((await machine(json(big))).url, { maxBytes: 1000 }))).reason).toBe('bad-output')
  })

  it('what is not JSON, not version 1 or not in the shape is a failed read', async () => {
    const good = answer([run(1)])
    const bad: unknown[] = [
      'not JSON at all',
      '{"version":1,"name":"lò rèn","runs":[',
      null,
      [],
      [good],
      'văn bản',
      { ...good, version: 2 },
      { ...good, version: '1' },
      { ...good, version: undefined },
      { ...good, name: '' },
      { ...good, name: 7 },
      { ...good, where: null },
      { ...good, runs: {} },
      { ...good, runs: undefined },
      { ...good, readAt: 'hôm qua' },
      { ...good, readAt: 1_767_319_200_000 },
    ]
    for (const body of bad) {
      const there = await machine((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(typeof body === 'string' && !body.startsWith('văn') ? body : JSON.stringify(body))
      })
      expect([JSON.stringify(body)?.slice(0, 40), (await failure(readRuns(there.url))).reason]).toEqual([JSON.stringify(body)?.slice(0, 40), 'bad-output'])
    }
  })
})

describe('what is taken out of an answer', () => {
  /** A mark for everything the contract does not list: none of it may come out. */
  const NEVER = 'khong-bao-gio-giu'

  it('exactly the fields of the allow-list, and nothing of the rest', () => {
    const raw = answer(
      [
        run(1, { [NEVER]: NEVER, branch: `nhanh-${NEVER}`, log: [{ at: at(59), kind: 'merged', [NEVER]: NEVER, branch: NEVER }, round(1, 47, { notes: NEVER })] }),
        run(2, { state: 'running', merge: null, step: 'code', round: 1, startedAt: at(50), finishedAt: null, mergedAt: null, costUsd: 0.03, criteria: null, log: [{ at: at(50), kind: 'started' }] }),
      ],
      { [NEVER]: NEVER, token: NEVER },
    )
    const checked = checkAnswer(raw)
    const entry = { by: null, round: null, stopped: null, criteria: null, findings: null, next: null }
    expect(checked).toEqual({
      version: 1,
      name: 'lò rèn',
      where: 'Máy xưởng',
      readAt: iso(60),
      problem: null,
      runs: [
        {
          id: runId(1),
          task: taskId(1),
          title: 'Today the demo prints the total twice',
          state: 'done',
          merge: 'merged',
          step: null,
          round: 2,
          startedAt: iso(40),
          finishedAt: iso(58),
          costUsd: 1.25,
          criteria: { pass: 3, total: 3 },
          reason: null,
          url: runUrl(1),
          log: [
            { ...entry, at: iso(59), kind: 'merged' },
            { ...entry, at: iso(47), kind: 'round', round: 1, stopped: 'review', criteria: { pass: 3, total: 3 }, findings: 2, next: 'code' },
          ],
        },
        {
          id: runId(2),
          task: taskId(2),
          title: 'Today the demo prints the total twice',
          state: 'running',
          merge: null,
          step: 'code',
          round: 1,
          startedAt: iso(50),
          finishedAt: null,
          costUsd: 0.03,
          criteria: null,
          reason: null,
          url: runUrl(2),
          log: [{ ...entry, at: iso(50), kind: 'started' }],
        },
      ],
    })
    // Not the project, not when it was merged: the board shows neither. And nothing that is not in the contract.
    const kept = JSON.stringify(checked)
    for (const never of [NEVER, 'demo"', 'mergedAt', 'project', 'branch', 'token']) expect(kept).not.toContain(never)
  })

  it('every value the contract lists is taken as it is', () => {
    const lists: [string, (string | null)[]][] = [
      ['state', ['queued', 'running', 'waiting', 'done', 'failed', 'cancelled']],
      ['merge', [null, 'pending', 'merged', 'failed']],
      ['step', [null, 'plan', 'code', 'build', 'test', 'judge', 'review', 'approval', 'merge']],
      ['reason', [null, 'cancelled', 'expired', 'coding_failed', 'unverified', 'baseline_moved', 'merge_conflict', 'gate_red', 'error']],
    ]
    for (const [field, values] of lists) {
      const checked = checkAnswer(answer(values.map((value, n) => run(n + 1, { [field]: value }))))
      expect(checked.runs.map((r) => (r as unknown as Row)[field])).toEqual(values)
    }
    const inLog: [string, (string | null)[]][] = [
      ['kind', ['started', 'round', 'approved', 'rejected', 'merged', 'merge_failed', 'failed', 'cancelled']],
      ['stopped', [null, 'code', 'build', 'test', 'judge', 'review']],
      ['next', [null, 'code', 'approval', 'end']],
    ]
    for (const [field, values] of inLog) {
      const checked = checkAnswer(answer([run(1, { log: values.map((value) => ({ at: at(41), kind: 'round', [field]: value })) })]))
      expect(checked.runs[0]!.log.map((entry) => (entry as unknown as Row)[field])).toEqual(values)
    }
    for (const problem of [null, 'unreachable', 'refused']) expect(checkAnswer(answer([], { problem })).problem).toBe(problem)
    // Never read over there: no time and no runs, and it is still an answer.
    expect(checkAnswer(answer([], { readAt: null, problem: 'unreachable' }))).toMatchObject({ readAt: null, runs: [], problem: 'unreachable' })
  })

  it("a value outside the lists becomes 'unknown', and nothing else in the run changes for it", () => {
    const good = checkAnswer(answer([run(1)])).runs[0]!
    const strange: [string, unknown[]][] = [
      ['state', ['paused', '', 7, undefined, null, {}]],
      ['merge', ['squashed', '', 7, []]],
      ['step', ['deploy', '', 0]],
      ['round', ['2', -1, 1.5, null, undefined, 2_000_000, Infinity]],
      ['startedAt', ['hôm qua', '2026-01-02 02:40:00', '2026-01-02T02:40:00', '2026-13-45T99:99:99Z', 1_767_319_200_000, {}]],
      ['finishedAt', ['sớm', '02:58', 5]],
      ['costUsd', ['1.25', -1, NaN, Infinity, {}, 2e9]],
      ['criteria', [{ pass: 4, total: 3 }, { pass: '3', total: 3 }, { pass: 3 }, 3, '3/3', []]],
      ['reason', ['because', 'Một câu văn dài kể lý do', 7]],
    ]
    for (const [field, values] of strange) {
      for (const value of values) {
        const [checked] = checkAnswer(answer([run(1, { [field]: value })])).runs
        expect([field, value, checked]).toEqual([field, value, { ...good, [field]: 'unknown' }])
      }
    }
    // A field that is not there: 'unknown' where the contract always has a value, null where it may have none.
    const bare = checkAnswer(answer([{ id: runId(1) }])).runs[0]!
    expect(bare).toEqual({
      id: runId(1), task: null, title: null, state: 'unknown', merge: null, step: null, round: 'unknown',
      startedAt: null, finishedAt: null, costUsd: null, criteria: null, reason: null, url: null, log: [],
    })
    expect(checkAnswer(answer([], { problem: 'on fire' })).problem).toBe('unknown')
  })

  it('in the log too, and an entry that is no entry is left out', () => {
    const log = [
      { at: at(59), kind: 'deployed' },
      'not an entry',
      null,
      ['merged'],
      { kind: 'merged' },
      { at: 'sớm', kind: 'merged' },
      round(3, 50, { round: '3', stopped: 'lint', criteria: { pass: 9, total: 3 }, findings: -2, next: 'again' }),
      round(2, 45, { stopped: 'code', criteria: null, findings: null, next: 'end' }),
    ]
    const entry = { by: null, round: null, stopped: null, criteria: null, findings: null, next: null }
    expect(checkAnswer(answer([run(1, { log })])).runs[0]!.log).toEqual([
      { ...entry, at: iso(59), kind: 'unknown' },
      { ...entry, at: 'unknown', kind: 'merged' },
      { ...entry, at: 'unknown', kind: 'merged' },
      { ...entry, at: iso(50), kind: 'round', round: 'unknown', stopped: 'unknown', criteria: 'unknown', findings: 'unknown', next: 'unknown' },
      { ...entry, at: iso(45), kind: 'round', round: 2, stopped: 'code', next: 'end' },
    ])
    // A log that is no list is an empty one, and one that is very long is cut.
    expect(checkAnswer(answer([run(1, { log: 'started' })])).runs[0]!.log).toEqual([])
    const long = Array.from({ length: 500 }, (_, n) => round(n + 1, n))
    expect(checkAnswer(answer([run(1, { log: long })])).runs[0]!.log).toHaveLength(200)
  })

  it('a run without an id of its own is left out, and the others stay as they are', () => {
    const good = checkAnswer(answer([run(1), run(2)])).runs
    const broken: unknown[] = [
      run(3, { id: '' }),
      run(3, { id: null }),
      run(3, { id: undefined }),
      run(3, { id: 7 }),
      run(3, { id: '11111111' }),
      run(3, { id: runId(3).slice(0, 35) }),
      run(3, { id: `${runId(3)}0` }),
      run(3, { id: `x${runId(3)}` }),
      run(3, { id: runId(3).replace(/-/g, '') }),
      run(3, { id: runId(3).replace('1111-4111', 'zzzz-4111') }),
      'a run',
      null,
      7,
      [run(3)],
    ]
    for (const row of broken) {
      expect(checkAnswer(answer([run(1), row as Row, run(2)])).runs).toEqual(good)
    }
    // The same id twice is one run, the first of the two; capitals in an id are the same id.
    const twice = checkAnswer(answer([run(1, { title: 'mới' }), run(1, { title: 'cũ' }), run(2, { id: runId(2).toUpperCase() })])).runs
    expect(twice.map((r) => [r.id, r.title])).toEqual([[runId(1), 'mới'], [runId(2), 'Today the demo prints the total twice']])
    // A task that is no whole UUID is no task: the run stands by itself.
    for (const task of ['', '2222', `${taskId(1)}-x`, 7, null]) expect(checkAnswer(answer([run(1, { task })])).runs[0]!.task).toBeNull()
    // More runs than the contract gives are cut.
    expect(checkAnswer(answer(Array.from({ length: 300 }, (_, n) => run(n + 1)))).runs).toHaveLength(200)
  })

  it('free text is trimmed, masked and cut, and is never more than text', () => {
    const secret = token('luot')
    const checked = checkAnswer(
      answer(
        [
          run(1, { title: `  Dùng khoá ${secret} để đẩy mã từ /Users/chu-may/kho  `, log: [{ at: at(58), kind: 'approved', by: ` ana ${secret} ` }] }),
          run(2, { title: 'dài '.repeat(200), log: [{ at: at(58), kind: 'rejected', by: 'tên '.repeat(50) }] }),
          run(3, { title: '<img src=x onerror=alert(1)> [bấm](https://example.org) `mã` http://localhost:3000/x' }),
          run(4, { title: 7, log: [{ at: at(58), kind: 'approved', by: { name: 'ana' } }] }),
          run(5, { title: '   ' }),
        ],
        { name: ` lò rèn ${secret} `, where: `Máy ${'xưởng '.repeat(20)}` },
      ),
    )
    expect(JSON.stringify(checked)).not.toContain(secret)
    expect([checked.name, checked.where.length, checked.where.endsWith('…')]).toEqual([`lò rèn ${MASK}`, 61, true])
    expect(checked.runs[0]!.title).toBe(`Dùng khoá ${MASK} để đẩy mã từ ~/kho`)
    expect(checked.runs[0]!.log[0]!.by).toBe(`ana ${MASK}`)
    expect([checked.runs[1]!.title!.length, checked.runs[1]!.title!.endsWith('…')]).toEqual([301, true])
    expect(checked.runs[1]!.log[0]!.by).toHaveLength(61)
    // Text with marks and addresses in it stays the text it is: what is done with it is the page's part.
    expect(checked.runs[2]!.title).toBe('<img src=x onerror=alert(1)> [bấm](https://example.org) `mã` http://localhost:3000/x')
    expect([checked.runs[3]!.title, checked.runs[3]!.log[0]!.by, checked.runs[4]!.title]).toEqual([null, null, null])
  })

  it('the address of a run is http or https, without a login, and not one with a key in it', () => {
    const urls: [unknown, string | null][] = [
      ['http://localhost:1234/executions/1', 'http://localhost:1234/executions/1'],
      ['https://may-xuong.example/x?y=1#z', 'https://may-xuong.example/x?y=1#z'],
      ['https://ten:mat-khau@may-xuong.example/x', 'https://may-xuong.example/x'],
      ['javascript:alert(1)', null],
      ['data:text/html,<script>alert(1)</script>', null],
      ['file:///etc/passwd', null],
      ['//may-xuong.example/x', null],
      ['localhost:1234/x', null],
      [`https://may-xuong.example/x?token=${token('diachi')}`, null],
      [`https://may-xuong.example/${'x'.repeat(2000)}`, null],
      [7, null],
      [null, null],
    ]
    for (const [url, kept] of urls) expect([url, checkAnswer(answer([run(1, { url })])).runs[0]!.url]).toEqual([url, kept])
  })

  it('checking what the check gave changes nothing', () => {
    const secret = token('hailan')
    const raw = answer(
      [
        run(1, { title: `khoá ${secret} và ${'dài '.repeat(200)}`, url: 'https://ten:mat-khau@may-xuong.example/x' }),
        run(2, { state: 'paused', merge: 'x', step: 'y', round: -1, startedAt: 'z', costUsd: 'w', criteria: 3, reason: 'v', task: 'u' }),
        run(3, { log: [{ at: 'z', kind: 'x', by: ` ana ${secret}`, round: 1.5, stopped: 'q', criteria: [], findings: 'n', next: 'm' }, round(1, 47)] }),
        run(4, { state: 'queued', merge: null, round: 0, startedAt: null, finishedAt: null, costUsd: null, criteria: null, log: [] }),
      ],
      { name: `lò rèn ${secret}`, where: 'Máy '.repeat(40), problem: 'on fire' },
    )
    const once: RunsAnswer = checkAnswer(raw)
    expect(checkAnswer(JSON.parse(JSON.stringify(once)))).toEqual(once)
    const never = checkAnswer(answer([], { readAt: null, problem: 'refused' }))
    expect(checkAnswer(JSON.parse(JSON.stringify(never)))).toEqual(never)
  })
})
