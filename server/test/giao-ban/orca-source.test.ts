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
 *    missing command, an answer for another bot;
 *  - for the view by project: the repositories of an item's links as a list,
 *    its workers with the handle to ask them by and whether they have ended,
 *    and where a worker runs: of its workspace the name of the repository's
 *    folder and nothing else, read in the queue of the detail commands;
 *  - for what an item waits for: its whole note, its automations that are on,
 *    and of the list of automations the id and the schedule and nothing else.
 *    A failed read of that list says how it failed and no word of the answer.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createOrcaSource, projectFromLinks, repoOfWorkspace, reposFromLinks, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import { SourceError, type SourceBot } from '../../src/giao-ban/source.js'
import { makeFakeOrca, automation, automationLink, item, workerLink, type FakeOrca, type Scenario } from './fake-orca.js'
import { token } from './made-up-tokens.js'

const MAI: SourceBot = { id: 'bot-1', name: 'Mai', machine: null }
const OTHER = { name: 'Máy phụ', on: 'May Phu' }
const DAY = 24 * 60 * 60 * 1000

let fake: FakeOrca
let source: OrcaSource

function start(scenario: Parameters<typeof makeFakeOrca>[0], timeoutMs = 5000, detailTimeoutMs?: number): void {
  fake = makeFakeOrca(scenario)
  source = createOrcaSource({ bin: fake.bin, timeoutMs, detailTimeoutMs })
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

  it('shows no line of a table on a card, but the first line of words', async () => {
    const table = '| Luống | Độ ẩm |\n|---|---:|\n| 1 | 62% |'
    const waits = (uid: string, words: string) => item({ uid, status: 'waiting', wait: { text: words, at: 1 } })
    const asks = (uid: string, question: object) => item({ uid, status: 'needs_you', question })
    start({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: {
        '|Mai': [
          waits('after', `${table}\n\nĐợi đo lại`),
          waits('no edges', 'Luống | Độ ẩm\n--- | ---\n1 | 62%\nĐợi đo lại'),
          waits('before', `Đợi đo lại\n${table}`),
          waits('only', table),
          waits('a pipe', 'Chọn a | b\nrồi báo'),
          asks('text', { text: `${table}\n\nChọn luống nào?` }),
          asks('gist', { text: `${table}\n\nChọn luống nào?`, gist: '| Luống | Độ ẩm | |---|---:| | 1 | 62% | Chọn luống nào?' }),
          waits('a file', '@"~/kho rieng/agent-session-attachments/x/bao cao.html"\nĐợi đo lại'),
          asks('a cut path', { gist: 'Xem @"~/Library/kho rieng/agent-sess…' }),
          asks('gist of words', { text: `Đo xong.\n${table}`, gist: 'Đo xong. Luống | Độ ẩm --- | ---: 1 | 62%' }),
        ],
      },
    })
    const lines = Object.fromEntries((await source.listItems(MAI, 0)).map((i) => [i.id, i.line]))
    expect(lines).toEqual({
      after: 'Đợi đo lại', 'no edges': 'Đợi đo lại', before: 'Đợi đo lại', only: null, 'a pipe': 'Chọn a | b',
      text: 'Chọn luống nào?', gist: 'Chọn luống nào?', 'gist of words': 'Đo xong.',
      'a file': 'bao cao.html', 'a cut path': 'Xem tệp đính kèm',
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

describe('for the view by project', () => {
  const ID = '11111111-1111-4111-8111-111111111111'

  it('the repositories of the links as a list: each once, in the order of the links', () => {
    const pr = (ref: string) => ({ kind: 'pr', ref, pr: { ref } })
    expect(
      reposFromLinks([
        { kind: 'url', ref: 'https://gitlab.com/nhom/kho-so-lieu' },
        pr('acme/bang-viec#12'),
        { kind: 'url', ref: 'https://github.com/acme/bang-viec' },
        { kind: 'dispatch', ref: 'ctx_1', pr: { ref: 'acme/tro-choi#7' } },
        { kind: 'url', ref: 'https://example.com/acme/khong-phai-kho' },
      ]),
    ).toEqual(['kho-so-lieu', 'bang-viec', 'tro-choi'])
    expect(reposFromLinks([])).toEqual([])
    expect(reposFromLinks(undefined)).toEqual([])
    expect(reposFromLinks('https://github.com/acme/bang-viec')).toEqual([])
  })

  it('an item comes with the repositories of its links and with its workers: the newest handle, and whether it has ended', async () => {
    start({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: {
        '|Mai': [
          item({
            uid: 'both',
            links: [
              { kind: 'url', ref: 'https://github.com/acme/bang-viec/issues/4' },
              workerLink('ctx_first', { latest: 'ctx_newest', pr: { ref: 'acme/tro-choi#7' } }),
              workerLink('ctx_running', { state: 'working', settledAt: null }),
              { kind: 'automation', ref: 'ctx_timer', active: true, wakesAt: 1 },
              { kind: 'pr', ref: 'acme/bang-viec#12', pr: { ref: 'acme/bang-viec#12' } },
            ],
            updatedAt: 3,
          }),
          // A handle that could be taken for a flag, or is no handle at all: left out, the rest is read.
          item({
            uid: 'odd',
            links: [workerLink('--help'), workerLink('ctx 1'), workerLink(''), workerLink('ctx_ok', { latest: '-x' }), workerLink('x'.repeat(200)), { kind: 'dispatch' }, 'dispatch', null],
            updatedAt: 2,
          }),
          item({ uid: 'plain', updatedAt: 1 }),
        ],
      },
    })
    const items = Object.fromEntries((await source.listItems(MAI, 0)).map((i) => [i.id, i]))
    expect(items.both).toMatchObject({
      project: 'bang-viec, tro-choi', // as before
      repos: ['bang-viec', 'tro-choi'],
      workers: [{ ctx: 'ctx_newest', ended: true }, { ctx: 'ctx_running', ended: false }],
    })
    expect(items.odd).toMatchObject({ project: null, repos: [], workers: [{ ctx: 'ctx_ok', ended: true }] })
    expect(items.plain).toMatchObject({ project: null, repos: [], workers: [] })
  })

  it('of a workspace the name of the repository\'s folder, and nothing else of the path', () => {
    expect(repoOfWorkspace(`${ID}::/Users/nguoi-dung-bia/orca/workspaces/bang-viec/nhanh-thu`)).toBe('bang-viec')
    expect(repoOfWorkspace(`${ID}::/Users/nguoi-dung-bia/orca/projects/bang-viec`)).toBe('bang-viec')
    expect(repoOfWorkspace(`${ID}::/home/nguoi-dung-bia/orca/workspaces/Kho Số Liệu/nhanh thu`)).toBe('Kho Số Liệu')
    expect(repoOfWorkspace(`${ID}::/Users/nguoi-dung-bia/orca/projects/bang-viec/`)).toBe('bang-viec')
    expect(repoOfWorkspace(`${ID}::C:\\Users\\nguoi-dung-bia\\orca\\workspaces\\bang-viec\\nhanh-thu`)).toBe('bang-viec')
    // A repository that is itself called like one of Orca's folders.
    expect(repoOfWorkspace(`${ID}::/Users/nguoi-dung-bia/orca/workspaces/orca/projects`)).toBe('orca')
    expect(repoOfWorkspace(`${ID}::/Users/orca/orca/projects/workspaces`)).toBe('workspaces')

    // No repository: a plain folder, a path that is laid out in another way, nothing at all.
    for (const none of [
      `folder:${ID}`,
      'folder:/Users/nguoi-dung-bia/orca/workspaces/bang-viec/nhanh-thu',
      '/Users/nguoi-dung-bia/orca/workspaces/bang-viec/nhanh-thu', // without the id before it
      `${ID}::/Users/nguoi-dung-bia/viec/bang-viec`,
      `${ID}::/Users/nguoi-dung-bia/orca/workspaces`,
      `${ID}::/Users/nguoi-dung-bia/orca/workspaces/`,
      `${ID}::/Users/nguoi-dung-bia/orca/khac/bang-viec`,
      `${ID}::/Users/nguoi-dung-bia/xorca/projects/bang-viec`,
      `${ID}::`,
      '',
    ]) {
      expect([none, repoOfWorkspace(none)]).toEqual([none, null])
    }
    // A name that reads like a key, or is longer than a name is, is none.
    expect(repoOfWorkspace(`${ID}::/Users/nguoi-dung-bia/orca/projects/${token('kho1')}`)).toBeNull()
    expect(repoOfWorkspace(`${ID}::/Users/nguoi-dung-bia/orca/projects/${'k'.repeat(101)}`)).toBeNull()
    expect(repoOfWorkspace(`${ID}::/Users/nguoi-dung-bia/orca/projects/${'k'.repeat(100)}`)).toBe('k'.repeat(100))
  })

  it('where a worker runs: one read of the worker, on its machine; of the answer the repository and nothing else', async () => {
    start({
      bots: [],
      workers: {
        '|ctx_repo': { live: true, show: { workspace: `${ID}::/Users/nguoi-dung-bia/orca/workspaces/bang-viec/nhanh-thu`, cwd: '/Users/nguoi-dung-bia/bi-mat', title: 'không được gửi' } },
        'May Phu|ctx_repo': { live: false, show: { workspace: `${ID}::/home/nguoi-dung-bia/orca/projects/kho-so-lieu` } },
        '|ctx_folder': { live: false, show: { workspace: `folder:${ID}` } },
        '|ctx_none': { live: false, show: { workspace: null } },
        '|ctx_silent': { live: false },
        '|ctx_odd': { live: false, show: { workspace: { path: '/Users/nguoi-dung-bia/orca/projects/bang-viec' } } },
      },
    })
    expect(await source.workerPlace(null, 'ctx_repo')).toEqual({ repo: 'bang-viec' })
    expect(await source.workerPlace(OTHER, 'ctx_repo')).toEqual({ repo: 'kho-so-lieu' })
    // A workspace that is no repository: said as such. No workspace (yet): nothing is said.
    expect(await source.workerPlace(null, 'ctx_folder')).toEqual({ repo: null })
    expect(await source.workerPlace(null, 'ctx_none')).toBeNull()
    expect(await source.workerPlace(null, 'ctx_silent')).toBeNull()
    expect(await source.workerPlace(null, 'ctx_odd')).toBeNull()
    expect(fake.calls().map((call) => call.args).slice(0, 2)).toEqual([
      ['orchestration', 'worker-show', '--dispatch', 'ctx_repo', '--json'],
      ['orchestration', 'worker-show', '--dispatch', 'ctx_repo', '--json', '--environment', 'May Phu'],
    ])
    expect(fake.calls()).toHaveLength(6)
  })

  it('a handle that is none of Orca is refused before any command runs', async () => {
    start({ bots: [] })
    for (const ctx of ['--help', '-x', 'ctx 1', '', 'ctx_1\n--json', 'x'.repeat(200), '../ctx']) {
      expect([ctx, (await failure(source.workerPlace(null, ctx))).reason]).toEqual([ctx, 'failed'])
    }
    expect(fake.calls()).toEqual([])
  })

  it('a worker Orca does not know, an answer that cannot be read, a machine that does not answer: a failed read', async () => {
    start(
      { bots: [], workers: { '|ctx_broken': { mode: 'garbage' }, '|ctx_refused': { mode: 'fail' }, 'May Phu|ctx_hang': { mode: 'hang' } } },
      5000,
      400,
    )
    expect(await failure(source.workerPlace(null, 'ctx_unknown'))).toMatchObject({ reason: 'failed', code: 'dispatch_not_found' })
    expect((await failure(source.workerPlace(null, 'ctx_refused'))).reason).toBe('failed')
    expect((await failure(source.workerPlace(null, 'ctx_broken'))).reason).toBe('bad-output')
    // The short time limit of the detail commands, not that of the board's own reads.
    const started = Date.now()
    expect((await failure(source.workerPlace(OTHER, 'ctx_hang'))).reason).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(4000)
  })

  it('is read in the queue of the detail commands: two at a time per machine, together with what an open card reads', async () => {
    const workers: Scenario['workers'] = {}
    for (let n = 0; n < 4; n++) workers[`|ctx_m${n}`] = { live: false, show: { workspace: `${ID}::/Users/nguoi-dung-bia/orca/projects/bang-viec` } }
    start({ bots: [], workers, slowMs: 300 })
    const started = Date.now()
    const places = await Promise.all([
      source.workerPlace(null, 'ctx_m0'),
      source.showWorker(null, 'ctx_m1'), // what a card that is open reads
      source.workerPlace(null, 'ctx_m2'),
      source.workerPlace(null, 'ctx_m3'),
    ])
    expect(places[0]).toEqual({ repo: 'bang-viec' })
    // Four reads of 0.3 s, two at a time: two rounds. All at once would take one.
    expect(Date.now() - started).toBeGreaterThanOrEqual(600)
    const spans = fake.spans()
    expect(spans).toHaveLength(4)
    expect(Math.max(...spans.map((span) => spans.filter((other) => other.start <= span.start && span.start < other.end).length))).toBeLessThanOrEqual(2)
  })
})

describe('what an item waits for', () => {
  const SECRET = 'mat-khau-bia-dat-9317'

  it('an item comes with its whole note and with its automations that are on', async () => {
    start({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: {
        '|Mai': [
          item({
            uid: 'waits',
            wait: { text: 'Dòng một\nDòng hai 3/1', at: 5 },
            links: [
              automationLink('a-time', { wakesAt: 1_800_000_000_000 }),
              automationLink('a-event', { on: [{ kind: 'made-up' }], wakesAt: 7 }),
              automationLink('a-off', { active: false, wakesAt: 8 }),
              automationLink('a-odd', { wakesAt: 'mai' }),
              { kind: 'automation', active: true },
              workerLink('ctx_a'),
              null,
            ],
            updatedAt: 2,
          }),
          item({ uid: 'plain', links: null, updatedAt: 1 }),
        ],
      },
    })
    const [waits, plain] = await source.listItems(MAI, 0)
    expect(waits).toMatchObject({
      line: 'Dòng một',
      note: 'Dòng một\nDòng hai 3/1',
      wakes: [
        { ref: 'a-time', at: 1_800_000_000_000, onEvent: false },
        { ref: 'a-event', at: 7, onEvent: true },
        { ref: 'a-odd', at: null, onEvent: false },
      ],
    })
    expect(plain).toMatchObject({ note: null, wakes: [] })
  })

  it('the note is the one of its status: the whole question of an item that needs its owner, else what it waits for', async () => {
    const question = { text: 'Bạn làm giúp, 9:00 ngày 29/12.\nTới 12/02/2027 thì thôi', gist: 'Tóm tắt 5/1', decisions: [{ question: 'Làm chứ?' }] }
    const wait = { text: 'Đợi khách 3/1', at: 5 }
    const of = (uid: string, status: string, over: Record<string, unknown>) => item({ uid, status, ...over })
    start({
      bots: [{ id: 'bot-1', name: 'Mai' }],
      items: {
        '|Mai': [
          of('asks', 'needs_you', { question, wait: null }),
          of('asks, both', 'needs_you', { question, wait }),
          of('asks, no question', 'needs_you', { question: null, wait }),
          of('waits, both', 'waiting', { question, wait }),
          of('waits, no wait', 'waiting', { question, wait: null }),
          of('masked', 'needs_you', { question: { text: `Khoá ${token('hoi1')} dùng tới 3/1` } }),
          of('odd', 'needs_you', { question: { text: 7 }, wait: 'x' }),
        ],
      },
    })
    const notes = Object.fromEntries((await source.listItems(MAI, 0)).map((one) => [one.id, one.note]))
    expect(notes).toEqual({
      asks: question.text,
      'asks, both': question.text,
      'asks, no question': wait.text,
      'waits, both': wait.text,
      'waits, no wait': null,
      masked: 'Khoá [đã che] dùng tới 3/1',
      odd: null,
    })
  })

  it('a report: it needs its owner, is done when they press "Đã xem", and asks nothing', async () => {
    const TEXT = 'Đã đo xong sáu luống. Đợt sau ngày 3/1.'
    const said = { eventId: 'e-7', text: TEXT, gist: 'Đã đo xong sáu luống.' }
    const decision = { question: 'Đo tiếp chứ?', replies: [{ label: 'Có', recommended: true }] }
    const cases: [string, boolean, Record<string, unknown>][] = [
      // What stands in `question`.
      ['no question', true, { question: null }],
      ['a comment, no decisions', true, { question: said }],
      ['a comment, an empty list', true, { question: { ...said, decisions: [] } }],
      ['one decision', false, { question: { ...said, decisions: [decision] } }],
      ['a decision without replies', false, { question: { ...said, decisions: [{ question: 'Đo tiếp chứ?', replies: [] }] } }],
      ['decisions that are an object', false, { question: { ...said, decisions: {} } }],
      ['decisions that are null', false, { question: { ...said, decisions: null } }],
      ['decisions that are a text', false, { question: { ...said, decisions: '' } }],
      ['answered in part', false, { question: { ...said, partiallyAnswered: true } }],
      ['answered in part, an empty list', false, { question: { ...said, decisions: [], partiallyAnswered: true } }],
      ['a question that is a text', false, { question: TEXT }],
      ['a question that is a list', false, { question: [] }],
      ['the field is not there', false, { question: undefined }],
      // What "done" means: trimmed, without a last full stop, upper and lower case alike.
      ['with a full stop', true, { doneMeans: 'Chủ bấm Đã xem.' }],
      ['with spaces, other case', true, { doneMeans: '  CHỦ BẤM đã xem.\n' }],
      ['with more words', false, { doneMeans: 'Chủ bấm Đã xem và trả lời' }],
      ['two full stops', false, { doneMeans: 'Chủ bấm Đã xem..' }],
      ['without the marks', false, { doneMeans: 'Chu bam Da xem' }],
      ['two spaces inside', false, { doneMeans: 'Chủ bấm  Đã xem' }],
      ['none', false, { doneMeans: null }],
      // The status.
      ...['planned', 'in_progress', 'waiting', 'done', 'canceled'].map((status): [string, boolean, Record<string, unknown>] => [status, false, { status, closedAt: status === 'done' ? 5 : null }]),
    ]
    const rows = cases.map(([uid, , over]) => item({ uid, status: 'needs_you', doneMeans: 'Chủ bấm Đã xem', question: null, ...over }))
    start({ bots: [{ id: 'bot-1', name: 'Mai' }], items: { '|Mai': rows } })
    const got = await source.listItems(MAI, 0)
    expect(Object.fromEntries(got.map((one) => [one.id, one.report]))).toEqual(Object.fromEntries(cases.map(([uid, report]) => [uid, report])))
    // The dates a report tells of are no dates of the card; those of a question are.
    const note = (uid: string) => got.find((one) => one.id === uid)!.note
    expect([note('a comment, no decisions'), note('one decision')]).toEqual([null, TEXT])
    expect(got.find((one) => one.id === 'a comment, no decisions')!.line).toBe('Đã đo xong sáu luống.')
  })

  it('of an automation the id and when it runs, and nothing else', async () => {
    start({
      bots: [],
      automations: {
        '': [
          automation('a-1', { rrule: '*/10 * * * *', prompt: SECRET, name: SECRET }),
          automation('a-2', { once: { by: 1 }, prompt: SECRET }),
          automation('a-3', { rrule: { text: SECRET }, once: false }),
          { prompt: SECRET },
          SECRET,
        ],
        'May Phu': [automation('b-1', { rrule: '0 8 * * 1' })],
      },
    })
    expect(await source.listAutomations(null)).toEqual([
      { id: 'a-1', rrule: '*/10 * * * *', once: false },
      { id: 'a-2', rrule: null, once: true },
      { id: 'a-3', rrule: null, once: false },
    ])
    expect(await source.listAutomations(OTHER)).toEqual([{ id: 'b-1', rrule: '0 8 * * 1', once: false }])
    expect(fake.calls().map((call) => call.args)).toEqual([
      ['automations', 'list', '--json'],
      ['automations', 'list', '--json', '--environment', 'May Phu'],
    ])
  })

  it('a failed read says how it failed, and never a word of the answer', async () => {
    const automations = { '': [automation('a-1', { prompt: SECRET })] }
    const said: [string, unknown][] = []
    for (const mode of ['fail', 'fail-stderr', 'crash', 'garbage', 'cut'] as const) {
      start({ bots: [], automations, automationsMode: { '': mode }, says: SECRET })
      const err = await failure(source.listAutomations(null))
      said.push([mode, err.reason])
      expect([mode, err.message, err.code]).toEqual([mode, 'the automations could not be read', null])
      expect(`${err.stack} ${JSON.stringify(err)} ${String(err.cause)}`).not.toContain(SECRET)
      fake.remove()
    }
    expect(said).toEqual([['fail', 'failed'], ['fail-stderr', 'failed'], ['crash', 'failed'], ['garbage', 'bad-output'], ['cut', 'bad-output']])
    // An answer of another shape.
    start({ bots: [], automations: { '': { [SECRET]: SECRET } as unknown as unknown[] } })
    expect(await failure(source.listAutomations(null))).toMatchObject({ reason: 'bad-output', message: 'the automations could not be read' })
  })

  it('it waits in the queue of the detail commands, with their time limit', async () => {
    start({ bots: [], automationsMode: { '': 'hang' } }, 60_000, 400)
    expect((await failure(source.listAutomations(null))).reason).toBe('timeout')
    fake.set({ bots: [], slowMs: 150 })
    await Promise.all([1, 2, 3, 4].map(() => source.listAutomations(null).catch(() => null)))
    const spans = fake.spans()
    const atOnce = spans.map((one) => spans.filter((other) => other.start <= one.start && one.start < other.end).length)
    expect(Math.max(...atOnce)).toBeLessThanOrEqual(2)
  })
})
