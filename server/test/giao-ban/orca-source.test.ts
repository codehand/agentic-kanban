/**
 * orca-source.test.ts — reading Orca through its command line, against a
 * made-up `orca` command (fake-orca.mjs) that is really started as a process.
 *
 *  - the bot list: bots of this Mac, bots of another machine, machines away;
 *  - arguments go to the command as they are (spaces, quotes, `$()`), the
 *    other machine is named only for its own bots, and no ORCA_* variable of
 *    the caller reaches the command;
 *  - paging: every page is read; reading stops early only when the rest
 *    cannot hold an open item or one closed inside the window;
 *  - the line of an item (question, else what it waits for) and its project
 *    (only from a repository in its links);
 *  - the number of an item: a positive whole number, else none, and the item
 *    is read all the same;
 *  - failures: refused (the reason is read from stdout or from stderr),
 *    broken JSON, a command that hangs (killed, with what it started), a
 *    missing command, an answer for another bot.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createOrcaSource, projectFromLinks, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import { SourceError, type SourceBot } from '../../src/giao-ban/source.js'
import { makeFakeOrca, item, type FakeOrca } from './fake-orca.js'

const MAI: SourceBot = { id: 'bot-1', name: 'Mai', machine: null }
const OTHER = { name: 'Máy phụ', on: 'May Phu' }
const DAY = 24 * 60 * 60 * 1000

let fake: FakeOrca
let source: OrcaSource

function start(scenario: Parameters<typeof makeFakeOrca>[0], timeoutMs = 5000): void {
  fake = makeFakeOrca(scenario)
  source = createOrcaSource({ bin: fake.bin, timeoutMs })
}

afterEach(() => {
  source?.stop()
  fake?.remove()
})

/** The real clock, also while a test holds the clock of the source's time limit. */
const realSetTimeout = setTimeout

/**
 * The pids the made-up command writes once it hangs: its own and that of the
 * child it started. Waits until both are there, however long the command
 * takes to start.
 */
async function hangPids(): Promise<number[]> {
  const file = join(fake.dir, 'hang.pids')
  for (let waited = 0; waited < 30_000; waited += 20) {
    const pids = existsSync(file) ? readFileSync(file, 'utf8').trim().split(' ').filter(Boolean).map(Number) : []
    if (pids.length === 2) return pids
    await new Promise((done) => realSetTimeout(done, 20))
  }
  throw new Error('the made-up command did not start')
}

async function failure(promise: Promise<unknown>): Promise<SourceError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(SourceError)
  return err as SourceError
}

describe('the bot list', () => {
  it('gives the bots of this Mac and of another machine, and the machines that are away', async () => {
    start({
      bots: [
        { id: 'bot-1', name: 'Mai' },
        { id: 'bot-2', name: 'Lan Anh', server: OTHER },
      ],
      unreachable: [{ name: 'Máy xa' }],
    })
    expect(await source.listBots()).toEqual({
      bots: [
        { id: 'bot-1', name: 'Mai', machine: null },
        { id: 'bot-2', name: 'Lan Anh', machine: OTHER },
      ],
      away: ['Máy xa'],
    })
    expect(fake.calls().map((call) => call.args)).toEqual([['bot', 'list', '--json']])
  })
})

describe('how the command is called', () => {
  const ORCA_VARS = ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_CLI_COMMAND']

  beforeEach(() => {
    for (const name of ORCA_VARS) process.env[name] = '/made/up/other-context'
  })
  afterEach(() => {
    for (const name of ORCA_VARS) delete process.env[name]
  })

  it('passes a name with spaces, quotes and shell characters as one argument', async () => {
    const name = 'Bot "Hai" $(touch pwned); `id`'
    start({ bots: [{ id: 'bot-9', name }], items: { [`|${name}`]: [item({ title: 'một việc' })] } })
    const items = await source.listItems({ id: 'bot-9', name, machine: null }, 0)
    expect(items.map((i) => i.title)).toEqual(['một việc'])
    expect(fake.calls()[0]!.args).toEqual(['bot', 'item', 'list', '--bot', name, '--all', '--limit', '100', '--json'])
    expect(existsSync(join(fake.dir, 'pwned'))).toBe(false)
  })

  it('names the other machine for its bots only, and never for a bot of this Mac', async () => {
    start({
      bots: [
        { id: 'bot-1', name: 'Mai' },
        { id: 'bot-2', name: 'Mai', server: OTHER },
      ],
      items: { '|Mai': [item({ title: 'ở máy này' })], 'May Phu|Mai': [item({ title: 'ở máy phụ' })] },
    })
    expect((await source.listItems(MAI, 0)).map((i) => i.title)).toEqual(['ở máy này'])
    expect((await source.listItems({ id: 'bot-2', name: 'Mai', machine: OTHER }, 0)).map((i) => i.title)).toEqual([
      'ở máy phụ',
    ])
    const [local, remote] = fake.calls().map((call) => call.args)
    expect(local).not.toContain('--environment')
    expect(remote!.slice(-2)).toEqual(['--environment', 'May Phu'])
  })

  it("does not hand the caller's ORCA_* variables to the command", async () => {
    start({ bots: [{ id: 'bot-1', name: 'Mai' }] })
    await source.listBots()
    await source.listItems(MAI, 0)
    expect(fake.calls().map((call) => call.orcaEnv)).toEqual([[], []])
  })
})

describe('paging', () => {
  it('reads every page, 100 rows at a time, with the cursor of the page before', async () => {
    const all = Array.from({ length: 250 }, () => item({ status: 'planned' }))
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], items: { '|Mai': all } })
    const items = await source.listItems(MAI, 0)
    expect(items).toHaveLength(250)
    expect(new Set(items.map((i) => i.id)).size).toBe(250)
    const cursors = fake.calls().map(({ args }) => (args.includes('--cursor') ? args[args.indexOf('--cursor') + 1] : null))
    expect(cursors).toEqual([null, '100', '200'])
  })

  it('stops once only items closed before the window can follow', async () => {
    const now = 1_800_000_000_000
    const recent = [
      item({ status: 'in_progress', updatedAt: now - 1000 }),
      item({ status: 'done', updatedAt: now - 2000, closedAt: now - 2000 }),
    ]
    const old = Array.from({ length: 300 }, (_, n) => {
      const at = now - 2 * DAY - n
      return item({ status: 'done', updatedAt: at, lastActivityAt: at, closedAt: at })
    })
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], items: { '|Mai': [...old, ...recent] } })
    const items = await source.listItems(MAI, now - DAY)
    expect(fake.calls()).toHaveLength(1)
    // Everything the board can show is in what was read.
    expect(items.filter((i) => i.status !== 'done' || i.closedAt! >= now - DAY).map((i) => i.id)).toEqual(
      recent.map((i) => i.uid),
    )
  })

  it('keeps reading while an open item that has not changed for long is still to come', async () => {
    const now = 1_800_000_000_000
    const old = Array.from({ length: 220 }, (_, n) => {
      const at = now - 2 * DAY - n
      return item({ status: 'done', updatedAt: at, lastActivityAt: at, closedAt: at })
    })
    const forgotten = item({ status: 'waiting', updatedAt: now - 30 * DAY, lastActivityAt: now - 30 * DAY })
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], items: { '|Mai': [...old, forgotten] } })
    const items = await source.listItems(MAI, now - DAY)
    expect(fake.calls()).toHaveLength(3)
    expect(items.map((i) => i.id)).toContain(forgotten.uid)
  })
})

describe('what an item says', () => {
  it('shows the questions for the owner, else the summary of the comment, else what it waits for', async () => {
    const asked = {
      eventId: 'e7',
      text: 'Đã xong **phần một**.\nCần bạn chọn cách làm tiếp.',
      gist: 'Đã xong phần một. Cần bạn chọn cách làm tiếp.',
      decisions: [
        { question: 'Gộp ngay hay đợi thứ Hai?', replies: [{ label: 'Gộp ngay', recommended: true }] },
        { question: 'Có báo cho nhóm không?', replies: [] },
      ],
    }
    start({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: {
        '|Mai': [
          item({ uid: 'asks', status: 'needs_you', question: asked, wait: { text: 'không hiện', at: 1 }, updatedAt: 5 }),
          item({ uid: 'comment', status: 'needs_you', question: { ...asked, decisions: [] }, updatedAt: 4 }),
          item({ uid: 'waits', status: 'waiting', wait: { text: ' Đợi kiểm thử trên máy chủ \n', at: 1 }, updatedAt: 3 }),
          item({ uid: 'plain', status: 'in_progress', updatedAt: 2 }),
        ],
      },
    })
    const lines = Object.fromEntries((await source.listItems(MAI, 0)).map((i) => [i.id, i.line]))
    expect(lines).toEqual({
      asks: 'Gộp ngay hay đợi thứ Hai? Có báo cho nhóm không?',
      comment: 'Đã xong phần một. Cần bạn chọn cách làm tiếp.',
      waits: 'Đợi kiểm thử trên máy chủ',
      plain: null,
    })
  })

  it('takes the project from a repository in the links, and from nothing else', () => {
    const pr = (ref: string) => ({ kind: 'pr', ref, pr: { ref, url: 'https://github.com/x/y/pull/1' } })
    expect(projectFromLinks([pr('acme/bang-viec#12')])).toBe('bang-viec')
    expect(projectFromLinks([{ kind: 'url', ref: 'https://github.com/acme/bang-viec' }])).toBe('bang-viec')
    expect(projectFromLinks([{ kind: 'url', ref: 'https://github.com/acme/bang-viec/issues/4' }])).toBe('bang-viec')
    expect(projectFromLinks([{ kind: 'url', ref: 'https://gitlab.com/nhom/con/kho-so-lieu/-/merge_requests/3' }])).toBe(
      'kho-so-lieu',
    )
    expect(projectFromLinks([{ kind: 'file', ref: 'url:https://github.com/acme/bang-viec/pull/5' }])).toBe('bang-viec')
    expect(
      projectFromLinks([{ kind: 'dispatch', ref: 'ctx_1', title: 'một lượt làm', pr: { ref: 'acme/tro-choi#7' } }]),
    ).toBe('tro-choi')

    // The same repository twice is one project; two repositories are both named.
    expect(
      projectFromLinks([
        { kind: 'url', ref: 'https://github.com/acme/bang-viec' },
        pr('acme/bang-viec#12'),
        { kind: 'url', ref: 'https://gitlab.com/nhom/kho-so-lieu' },
      ]),
    ).toBe('bang-viec, kho-so-lieu')

    // Nothing sure: no project, rather than a guess.
    expect(projectFromLinks([])).toBeNull()
    expect(projectFromLinks(undefined)).toBeNull()
    expect(projectFromLinks([{ kind: 'url', ref: 'https://example.com/acme/bang-viec' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'url', ref: 'https://github.com/acme' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'url', ref: 'https://github.com/orgs/acme/projects/2' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'url', ref: 'https://gitlab.com/groups/nhom' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'url', ref: 'https://gitlab.com/users/sign_in' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'url', ref: 'https://gitlab.com/nhom' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'url', ref: 'not a url' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'file', ref: '/made/up/path/bang-viec/README.md' }])).toBeNull()
    expect(projectFromLinks([{ kind: 'automation', ref: 'a-1', name: 'bang-viec', active: true }])).toBeNull()
    expect(projectFromLinks([{ kind: 'dispatch', ref: 'ctx_2', title: 'sửa bang-viec', pr: null }])).toBeNull()
  })

  it('reads the number of each item; a missing or wrong one is no number, and the item is still read', async () => {
    const missing = item({ uid: 'missing', updatedAt: 9 })
    delete missing.number
    start({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: {
        '|Mai': [
          item({ uid: 'plain', number: 54, updatedAt: 11 }),
          item({ uid: 'largest', number: Number.MAX_SAFE_INTEGER, updatedAt: 10 }),
          missing,
          item({ uid: 'null', number: null, updatedAt: 8 }),
          item({ uid: 'text', number: '54', updatedAt: 7 }),
          item({ uid: 'fraction', number: 54.5, updatedAt: 6 }),
          item({ uid: 'zero', number: 0, updatedAt: 5 }),
          item({ uid: 'negative', number: -54, updatedAt: 4 }),
          item({ uid: 'too-large', number: 2 ** 53, updatedAt: 3 }),
          item({ uid: 'yes', number: true, updatedAt: 2 }),
          item({ uid: 'list', number: [54], updatedAt: 1 }),
        ],
      },
    })
    const items = await source.listItems(MAI, 0)
    expect(Object.fromEntries(items.map((i) => [i.id, i.number]))).toEqual({
      plain: 54,
      largest: 9007199254740991,
      missing: null,
      null: null,
      text: null,
      fraction: null,
      zero: null,
      negative: null,
      'too-large': null,
      yes: null,
      list: null,
    })
    // Nothing else of such an item is lost.
    expect(items.every((i) => i.title !== '' && i.status === 'planned')).toBe(true)
  })

  it('reads the project of each item from its links', async () => {
    start({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: {
        '|Mai': [
          item({ uid: 'linked', links: [{ kind: 'url', ref: 'https://github.com/acme/bang-viec' }], updatedAt: 2 }),
          item({ uid: 'unlinked', title: 'Sửa bang-viec', updatedAt: 1 }),
        ],
      },
    })
    const projects = Object.fromEntries((await source.listItems(MAI, 0)).map((i) => [i.id, i.project]))
    expect(projects).toEqual({ linked: 'bang-viec', unlinked: null })
  })
})

describe('a read that fails', () => {
  // The real command puts a refusal on stdout (Orca not running, an unknown bot); stderr is read as well.
  for (const mode of ['fail', 'fail-stderr'] as const) {
    it(`refused by Orca, the answer on ${mode === 'fail' ? 'stdout' : 'stderr'}: failed, with what Orca said`, async () => {
      start({ bots: [{ id: 'bot-1', name: 'Mai' }], list: mode, modes: { '|Mai': mode } })
      const list = await failure(source.listBots())
      expect([list.reason, list.message]).toEqual(['failed', 'made-up failure'])
      const items = await failure(source.listItems(MAI, 0))
      expect([items.reason, items.message]).toEqual(['failed', 'made-up failure'])
    })
  }

  it('refused without a readable answer: failed, with the exit code', async () => {
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], list: 'crash' })
    const err = await failure(source.listBots())
    expect([err.reason, err.message]).toEqual(['failed', 'Orca exited with 3'])
  })

  it('a bot Orca does not know: failed', async () => {
    start({ bots: [] })
    const err = await failure(source.listItems(MAI, 0))
    expect([err.reason, err.message]).toEqual(['failed', 'No bot named Mai'])
  })

  it('broken JSON: bad output', async () => {
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], list: 'garbage', modes: { '|Mai': 'garbage' } })
    expect((await failure(source.listBots())).reason).toBe('bad-output')
    expect((await failure(source.listItems(MAI, 0))).reason).toBe('bad-output')
  })

  it('an item or a bot without the fields the board needs: bad output', async () => {
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], items: { '|Mai': [item(), { title: 'thiếu uid' }] } })
    expect((await failure(source.listItems(MAI, 0))).reason).toBe('bad-output')
    fake.set({ bots: [{ name: 'thiếu id' } as never] })
    expect((await failure(source.listBots())).reason).toBe('bad-output')
  })

  it('an answer for another bot of the same name: failed', async () => {
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], items: { '|Mai': [item()] }, modes: { '|Mai': 'other-bot' } })
    expect((await failure(source.listItems(MAI, 0))).reason).toBe('failed')
  })

  it('a command that hangs: timeout at the time limit, and the command and what it started are killed', async () => {
    // The limit runs on a clock that this test moves. On the real clock a busy machine let the
    // 400 ms pass before the made-up command was up, and then there was no pid to look for.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let pids: number[]
    try {
      start({ bots: [{ id: 'bot-1', name: 'Mai' }], list: 'hang' }, 400)
      let answered = false
      const reading = failure(source.listBots()).finally(() => (answered = true))
      pids = await hangPids() // the command is up, and so is what it started

      await vi.advanceTimersByTimeAsync(399)
      expect(answered).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      // At the limit, and at once: not when the killed command has closed its output.
      expect(answered).toBe(true)
      expect((await reading).reason).toBe('timeout')
    } finally {
      vi.useRealTimers()
    }

    expect(pids).toHaveLength(2)
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    await expect.poll(() => pids.filter(alive), { timeout: 3000 }).toEqual([])
  }, 40_000)

  it('a command that is not there: failed', async () => {
    source = createOrcaSource({ bin: '/made/up/no-such-orca', timeoutMs: 2000 })
    expect((await failure(source.listBots())).reason).toBe('failed')
  })
})
