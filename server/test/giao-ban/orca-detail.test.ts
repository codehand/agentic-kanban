/**
 * orca-detail.test.ts — reading what is inside one item through the Orca
 * command line, against the made-up `orca` command (fake-orca.mjs).
 *
 *  - the three commands and their arguments: one argument each, the other
 *    machine named only for its own items and workers, no ORCA_* variable,
 *    and nothing that could be taken for a flag;
 *  - the history: every page is read, in order; one that does not end is cut;
 *  - what is taken out of an item, its history, a worker and a worker's log:
 *    exactly the fields of the allow-list. The command text and every other
 *    tool input, tool results, the worker's thinking, its assignment and
 *    mail, paths, and the ids of chats and worktrees are not in it;
 *  - free text is masked on its way out;
 *  - failures: refused (with Orca's word for it), an answer about something
 *    else, broken JSON, a command that hangs;
 *  - only a few of these commands run at one time per machine, and the
 *    board's own reads do not wait for them.
 *
 * All names, titles and tokens are invented.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createOrcaSource, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import { MASK } from '../../src/giao-ban/mask.js'
import { SourceError, type SourceBot } from '../../src/giao-ban/source.js'
import { makeFakeOrca, item, entry, workerLink, message, toolUse, words, type FakeOrca, type Scenario } from './fake-orca.js'
import { token, PRIVATE_KEY } from './made-up-tokens.js'

const OTHER = { name: 'Máy phụ', on: 'May Phu' }
const MAI: SourceBot = { id: 'bot-1', name: 'Mai', machine: null }
const LAN: SourceBot = { id: 'bot-2', name: 'Lan Anh', machine: OTHER }
const BOTS = [
  { id: 'bot-1', name: 'Mai' },
  { id: 'bot-2', name: 'Lan Anh', server: OTHER },
]

/** What must never leave the server, each with a mark of its own to look for. */
const NEVER = {
  command: `curl -H "x-khoa: ${token('lenh')}" example.invalid/khong-bao-gio-gui-lenh`,
  result: `ket-qua-khong-bao-gio-gui ${token('ketqua')}`,
  reasoning: `suy-nghi-khong-bao-gio-gui ${token('nghi')}`,
  assignment: `nhiem-vu-khong-bao-gio-gui ${token('giao')}`,
  input: `dau-vao-khong-bao-gio-gui ${token('dauvao')}`,
  notice: `thong-bao-khong-bao-gio-gui ${token('baotin')}`,
  spec: 'mo-ta-nhiem-vu-khong-bao-gio-gui',
  report: 'bao-cao-khong-bao-gio-gui',
  home: '/Users/chu-may-khong-bao-gio-gui',
  chat: 'chat-khong-bao-gio-gui',
  worktree: 'worktree-khong-bao-gio-gui',
  device: 'thiet-bi-khong-bao-gio-gui',
  terminal: 'terminal-khong-bao-gio-gui',
  session: 'phien-khong-bao-gio-gui',
}
/** The marks to look for: the whole string, and the token inside it. */
const MARKS = Object.values(NEVER).flatMap((value) => [value, ...(value.match(/ghp_\w+/) ?? [])])

let fake: FakeOrca
let source: OrcaSource | undefined
let mark = 0

beforeAll(() => {
  fake = makeFakeOrca({ bots: BOTS })
})
afterAll(() => fake.remove())
afterEach(() => source?.stop())

function start(scenario: Partial<Scenario>, opts: Parameters<typeof createOrcaSource>[0] = {}): OrcaSource {
  source?.stop()
  fake.set({ bots: BOTS, ...scenario })
  mark = fake.calls().length
  source = createOrcaSource({ bin: fake.bin, detailTimeoutMs: 5000, ...opts })
  return source
}

/** The commands run since `start`. */
const calls = () => fake.calls().slice(mark)

async function failure(promise: Promise<unknown>): Promise<SourceError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(SourceError)
  return err as SourceError
}

describe('how the commands are called', () => {
  const ORCA_VARS = ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_CLI_COMMAND']

  it('an item, a worker and its log: each one read, with the handle as one argument', async () => {
    for (const name of ORCA_VARS) process.env[name] = '/made/up/other-context'
    try {
      const src = start({
        items: { '|Mai': [item({ uid: 'item-a' })] },
        workers: { '|ctx_a1': { live: false } },
      })
      await src.showItem(MAI, 'item-a')
      await src.showWorker(null, 'ctx_a1')
      await src.readWorker(null, 'ctx_a1')
      expect(calls().map((call) => call.args)).toEqual([
        ['bot', 'item', 'show', 'item-a', '--json'],
        ['orchestration', 'worker-show', '--dispatch', 'ctx_a1', '--json'],
        ['orchestration', 'worker-read', '--dispatch', 'ctx_a1', '--source', 'transcript', '--limit', '50', '--json'],
      ])
      // None of the caller's ORCA_* variables reaches the command.
      expect(calls().map((call) => call.orcaEnv)).toEqual([[], [], []])
    } finally {
      for (const name of ORCA_VARS) delete process.env[name]
    }
  })

  it('names the other machine for its own items and workers, and only for those', async () => {
    const src = start({
      items: { '|Mai': [item({ uid: 'item-a' })], 'May Phu|Lan Anh': [item({ uid: 'item-b' })] },
      workers: { 'May Phu|ctx_b1': { live: true } },
    })
    await src.showItem(MAI, 'item-a')
    await src.showItem(LAN, 'item-b')
    await src.showWorker(OTHER, 'ctx_b1')
    await src.readWorker(OTHER, 'ctx_b1')
    const [local, ...remote] = calls().map((call) => call.args)
    expect(local).not.toContain('--environment')
    for (const args of remote) expect(args.slice(-2)).toEqual(['--environment', 'May Phu'])
    // The item of the other machine is not known to this one, and the other way round.
    expect((await failure(src.showItem(MAI, 'item-b'))).code).toBe('not_found')
    expect((await failure(src.showWorker(null, 'ctx_b1'))).code).toBe('dispatch_not_found')
  })

  it('refuses a handle that could be taken for a flag or is no handle at all, before any command runs', async () => {
    const src = start({ items: { '|Mai': [item({ uid: 'item-a' })] } })
    const bad = ['--help', '-x', '', 'a b', 'a;b', '$(id)', '../x', 'a\nb', `x${'y'.repeat(200)}`]
    for (const handle of bad) {
      expect((await failure(src.showItem(MAI, handle))).reason).toBe('failed')
      expect((await failure(src.showWorker(null, handle))).reason).toBe('failed')
      expect((await failure(src.readWorker(null, handle))).reason).toBe('failed')
    }
    expect(calls()).toEqual([])
  })
})

describe('the history of an item', () => {
  it('is read page after page, each from the entry Orca named, and comes out whole and in order', async () => {
    const history = Array.from({ length: 120 }, (_, n) => entry('commented', { text: `Ghi chú ${n + 1}` }))
    const src = start({ items: { '|Mai': [item({ uid: 'item-a' })] }, events: { '|item-a': history } })
    const detail = await src.showItem(MAI, 'item-a')
    expect(detail.events.map((event) => event.text)).toEqual(history.map((_, n) => `Ghi chú ${n + 1}`))
    expect(detail.events.map((event) => event.id)).toEqual(history.map((event) => event.id))
    expect(detail.eventsCut).toBe(false)
    expect(calls().map((call) => call.args.slice(4))).toEqual([
      ['--json'],
      ['--json', '--after', history[49]!.id],
      ['--json', '--after', history[99]!.id],
    ])
  })

  it('a history that is longer than twenty pages is cut there, and says so', async () => {
    const history = Array.from({ length: 1001 }, () => entry('status', { from: 'waiting', to: 'waiting' }))
    const src = start({ items: { '|Mai': [item({ uid: 'item-a' })] }, events: { '|item-a': history } })
    const detail = await src.showItem(MAI, 'item-a')
    expect(detail.events).toHaveLength(1000)
    expect(detail.eventsCut).toBe(true)
    expect(calls()).toHaveLength(20)
  })

  it('an entry Orca names that is no handle ends the read as failed', async () => {
    const history = Array.from({ length: 60 }, () => entry('commented', { text: 'x' }))
    history[49]!.id = '--help'
    const src = start({ items: { '|Mai': [item({ uid: 'item-a' })] }, events: { '|item-a': history } })
    expect((await failure(src.showItem(MAI, 'item-a'))).reason).toBe('bad-output')
    expect(calls()).toHaveLength(1)
  })
})

describe('what is taken out of an item', () => {
  const asked = entry('commented', {
    text: 'Tôi cần bạn chọn màu cho nút lọc.',
    ask: {
      context: 'Hai màu đều hợp với trang.',
      questions: [
        {
          prompt: 'Nút lọc màu gì?',
          options: [
            { label: 'Xanh lá', detail: 'Hợp với món chay' },
            { label: 'Cam', detail: '' },
          ],
          recommended: 0,
        },
        { prompt: 'Có cần chữ trên nút không?', options: [] },
      ],
    },
    images: [
      { path: `${NEVER.home}/anh/nut-xanh.png`, name: 'nut-xanh.png', bytes: 1200 },
      { path: `${NEVER.home}/anh/nut-cam.png`, name: 'nut-cam.png', bytes: 1300 },
    ],
  })
  const history = [
    entry('made', {
      title: 'Thêm bộ lọc món chay',
      status: 'planned',
      doneMeans: 'Xong khi lọc được món chay.',
      links: ['url:https://example.org/so-tay/ban-ve'],
    }),
    entry('linked', {
      links: [
        'dispatch:ctx_aaa',
        'automation:11111111-aaaa',
        'pr:ban-be/so-tay#12',
        'url:javascript:alert(1)',
        `file:${NEVER.home}/ghi-chu.md`,
      ],
      automations: [{ id: '11111111-aaaa', name: 'Xem lại bản dựng' }],
    }),
    entry('status', { from: 'planned', to: 'in_progress' }),
    entry('status', { from: 'in_progress', to: 'waiting', note: 'Đợi bản dựng đêm nay', actsFor: [{ kind: 'owner' }] }),
    entry(
      'wait_ended',
      { id: '11111111-aaaa', name: 'Xem lại bản dựng', ending: { kind: 'deadline', at: 1 }, chatId: NEVER.chat, runId: 'run-1' },
      { actor: { kind: 'orca', why: 'wait' } },
    ),
    asked,
    entry('status', { from: 'waiting', to: 'needs_you' }, { actor: { kind: 'bot', botId: 'bot-2', chatId: NEVER.chat } }),
    entry('commented', { text: 'Xanh lá', answers: asked.id, requestId: 'req-1' }, { actor: { kind: 'owner', device: NEVER.device } }),
    entry('edited', {
      fields: { doneMeans: { from: 'Xong khi lọc được.', to: 'Xong khi lọc được món chay trên điện thoại.' }, 'not a field': { to: 'x' } },
    }),
    entry('la_lung', { text: 'một kiểu mục bảng chưa biết', path: `${NEVER.home}/x` }),
  ]
  const full = item({
    uid: 'item-day-du',
    title: 'Thêm bộ lọc món chay',
    description: 'Bộ lọc ở đầu trang công thức.',
    doneMeans: 'Xong khi lọc được món chay trên điện thoại.',
    status: 'needs_you',
    chat: { id: NEVER.chat, kind: 'chat', title: 'Trò chuyện riêng' },
    question: { text: '**Chọn** màu nút', gist: 'Chọn màu nút lọc', decisions: [{ question: 'Nút lọc màu gì?' }] },
    wait: { text: 'Đợi bản dựng đêm nay', at: 1_700_000_100_000 },
    lastEventId: 'e999',
    links: [
      { kind: 'url', ref: 'https://example.org/so-tay/ban-ve' },
      { kind: 'url', ref: 'javascript:alert(1)' },
      { kind: 'url', ref: 'data:text/html,<script>alert(1)</script>' },
      { kind: 'url', ref: 'https://nguoi:mat-khau@example.org/rieng' },
      { kind: 'file', ref: `${NEVER.home}/ghi-chu.md` },
      {
        kind: 'pr',
        ref: 'ban-be/so-tay#12',
        pr: {
          shown: true,
          ref: 'ban-be/so-tay#12',
          number: 12,
          url: 'https://example.org/ban-be/so-tay/pull/12',
          state: 'open',
          checks: 'success',
          review: null,
          title: 'Thêm bộ lọc món chay',
          checkedAt: 1_700_000_200_000,
          worktreeId: NEVER.worktree,
        },
      },
      { kind: 'pr', ref: 'ban-be/so-tay#13', pr: null },
      { kind: 'automation', ref: '11111111-aaaa', name: 'Xem lại bản dựng', active: true, wakesAt: 1_700_000_900_000 },
      { kind: 'automation', ref: '22222222-bbbb', name: 'Hẹn sớm hơn nhưng đã tắt', active: false, wakesAt: 1_700_000_300_000 },
      // Orca keeps a timer that has run as on, with its old time; and one may have no time at all.
      { kind: 'automation', ref: '33333333-cccc', name: 'Hẹn đã chạy xong', active: true, wakesAt: 1_700_000_200_000 },
      { kind: 'automation', ref: '44444444-dddd', name: 'Hẹn chưa có giờ', active: true, wakesAt: null },
      { kind: 'automation', ref: '55555555-eeee', name: 'Hẹn có giờ lạ', active: true, wakesAt: `${NEVER.chat}` },
      workerLink('ctx_aaa', {
        latest: 'ctx_bbb',
        state: 'working',
        settledAt: null,
        title: NEVER.spec,
        report: { subject: 'Xong', body: NEVER.report },
        host: NEVER.device,
        pr: { ref: 'ban-be/so-tay#14', number: 14, url: 'javascript:alert(2)', state: 'merged', checks: 'failure', review: 'approved', title: 'Sửa nút', worktreeId: NEVER.worktree },
      }),
      workerLink('ctx_ccc', { agent: `la ${NEVER.terminal}; rm -rf`, state: 'Not A Word' }),
      workerLink('--help'),
    ],
  })

  it('exactly the fields of the allow-list, and nothing of the rest', async () => {
    const src = start({ items: { '|Mai': [full] }, events: { '|item-day-du': history } })
    const detail = await src.showItem(MAI, 'item-day-du')
    const blank = { from: null, to: null, text: null, ask: null, answers: null, images: 0, links: [], wait: null, fields: [] }
    const at = (n: number) => history[n]!.at
    const bot = { kind: 'bot', botId: 'bot-1' }

    expect(detail).toEqual({
      doneMeans: 'Xong khi lọc được món chay trên điện thoại.',
      description: 'Bộ lọc ở đầu trang công thức.',
      asks: true,
      questionLine: 'Nút lọc màu gì?',
      report: null,
      wait: { text: 'Đợi bản dựng đêm nay', at: 1_700_000_100_000 },
      // Every timer that is on, in the order of the links; which one is shown is chosen when the page asks.
      wakes: [1_700_000_900_000, 1_700_000_200_000],
      prs: [
        {
          repo: 'ban-be/so-tay',
          number: 12,
          url: 'https://example.org/ban-be/so-tay/pull/12',
          title: 'Thêm bộ lọc món chay',
          state: 'open',
          checks: 'success',
          review: null,
        },
        { repo: 'ban-be/so-tay', number: 13, url: null, title: null, state: null, checks: null, review: null },
      ],
      // http and https only, and without the login that was in one of them.
      urls: ['https://example.org/so-tay/ban-ve', 'https://example.org/rieng'],
      workers: [
        {
          ref: 'ctx_aaa',
          ctx: 'ctx_bbb',
          agent: 'claude',
          state: 'working',
          startedAt: 1_700_000_000_000,
          settledAt: null,
          pr: { repo: 'ban-be/so-tay', number: 14, url: null, title: 'Sửa nút', state: 'merged', checks: 'failure', review: 'approved' },
        },
        { ref: 'ctx_ccc', ctx: 'ctx_ccc', agent: null, state: null, startedAt: 1_700_000_000_000, settledAt: 1_700_000_600_000, pr: null },
      ],
      events: [
        { ...blank, id: history[0]!.id, at: at(0), kind: 'made', actor: bot, to: 'planned', links: [{ kind: 'url', text: 'https://example.org/so-tay/ban-ve' }] },
        {
          ...blank,
          id: history[1]!.id,
          at: at(1),
          kind: 'linked',
          actor: bot,
          links: [
            { kind: 'worker', text: null },
            { kind: 'timer', text: 'Xem lại bản dựng' },
            { kind: 'pr', text: 'ban-be/so-tay#12' },
            { kind: 'url', text: null },
            { kind: 'other', text: null },
          ],
        },
        { ...blank, id: history[2]!.id, at: at(2), kind: 'status', actor: bot, from: 'planned', to: 'in_progress' },
        { ...blank, id: history[3]!.id, at: at(3), kind: 'status', actor: bot, from: 'in_progress', to: 'waiting', text: 'Đợi bản dựng đêm nay' },
        {
          ...blank,
          id: history[4]!.id,
          at: at(4),
          kind: 'wait_ended',
          actor: { kind: 'orca', botId: null },
          wait: { name: 'Xem lại bản dựng', ending: 'deadline' },
        },
        {
          ...blank,
          id: history[5]!.id,
          at: at(5),
          kind: 'commented',
          actor: bot,
          text: 'Tôi cần bạn chọn màu cho nút lọc.',
          ask: {
            context: 'Hai màu đều hợp với trang.',
            questions: [
              {
                prompt: 'Nút lọc màu gì?',
                options: [
                  { label: 'Xanh lá', detail: 'Hợp với món chay' },
                  { label: 'Cam', detail: null },
                ],
                recommended: 0,
              },
              { prompt: 'Có cần chữ trên nút không?', options: [], recommended: null },
            ],
          },
          images: 2, // how many pictures, and nothing else about them
        },
        { ...blank, id: history[6]!.id, at: at(6), kind: 'status', actor: { kind: 'bot', botId: 'bot-2' }, from: 'waiting', to: 'needs_you' },
        { ...blank, id: history[7]!.id, at: at(7), kind: 'commented', actor: { kind: 'owner', botId: null }, text: 'Xanh lá', answers: asked.id },
        {
          ...blank,
          id: history[8]!.id,
          at: at(8),
          kind: 'edited',
          actor: bot,
          fields: [{ name: 'doneMeans', to: 'Xong khi lọc được món chay trên điện thoại.' }],
        },
        // A kind of entry the board does not know: that it happened, and nothing of what is in it.
        { ...blank, id: history[9]!.id, at: at(9), kind: 'la_lung', actor: bot },
      ],
      // Where they are is for the server alone: detail.ts gives the page only the names (named-and-files.test.ts).
      cards: [],
      files: [
        { name: 'nut-xanh.png', path: `${NEVER.home}/anh/nut-xanh.png`, at: at(5) },
        { name: 'nut-cam.png', path: `${NEVER.home}/anh/nut-cam.png`, at: at(5) },
        { name: 'ghi-chu.md', path: `${NEVER.home}/ghi-chu.md`, at: null },
      ],
      eventsCut: false,
    })

    const sent = JSON.stringify({ ...detail, files: [] })
    for (const never of [...MARKS, 'javascript:', 'data:text', 'mat-khau', 'nut-xanh.png', 'Trò chuyện riêng', 'req-1', 'run-1']) {
      expect(sent).not.toContain(never)
    }
  })

  it('a report in the comment is given whole and is no question; a card that asks has none', async () => {
    const body = `# Kết quả\n${'Luống này đủ ẩm. '.repeat(200)}\nHết, khoá ${token('baocao')}`
    const report = (uid: string, over: Record<string, unknown> = {}) =>
      item({ uid, status: 'needs_you', doneMeans: 'Chủ bấm Đã xem', question: { eventId: 'e1', text: body, gist: 'Kết quả', ...over } })
    const src = start({ items: { '|Mai': [report('a'), report('b', { decisions: [{ question: 'Đo tiếp chứ?', replies: [] }] }), report('c', { text: '' })] } })
    const [a, b, c] = await Promise.all(['a', 'b', 'c'].map((uid) => src.showItem(MAI, uid)))
    expect(a!.asks).toBe(false)
    expect(a!.report).toMatch(/^# Kết quả\nLuống này[^]*Hết, khoá \[đã che\]$/)
    expect([b!.asks, b!.report]).toEqual([true, null])
    expect([c!.asks, c!.report]).toEqual([false, null])
  })

  it('a plain item: no question, no wait, no links, no history', async () => {
    const src = start({ items: { '|Mai': [item({ uid: 'item-a', description: '  ', doneMeans: 'Xong khi có kết quả' })] } })
    expect(await src.showItem(MAI, 'item-a')).toEqual({
      doneMeans: 'Xong khi có kết quả',
      description: null,
      asks: false,
      questionLine: null,
      report: null,
      wait: null,
      wakes: [],
      prs: [],
      urls: [],
      files: [],
      cards: [],
      workers: [],
      events: [],
      eventsCut: false,
    })
  })

  it('free text is masked on its way out: the description, the wait, a note, a comment, an option, a title', async () => {
    const secret = token('ghichu')
    const key = `${PRIVATE_KEY.begin}\n${PRIVATE_KEY.body}\n${PRIVATE_KEY.end}`
    const src = start({
      items: {
        '|Mai': [
          item({
            uid: 'item-a',
            title: `Tiêu đề có ${secret}`,
            description: `Mô tả có ${secret} và ${NEVER.home}/kho`,
            doneMeans: `Xong khi ${secret}`,
            question: { gist: `Dùng ${secret} chứ?` },
            wait: { text: `Đợi ${secret}`, at: 1 },
            links: [
              { kind: 'url', ref: `https://example.org/tai?token=${secret}` },
              { kind: 'pr', ref: 'ban-be/so-tay#12', pr: { title: `PR có ${secret}`, url: `https://example.org/pr/12?k=${secret}` } },
            ],
          }),
        ],
      },
      events: {
        '|item-a': [
          entry('status', { from: 'planned', to: 'waiting', note: `Ghi ${secret}` }),
          entry('commented', {
            text: `Khoá:\n${key}\nhết`,
            ask: { context: `Bối cảnh ${secret}`, questions: [{ prompt: `Hỏi ${secret}`, options: [{ label: `Chọn ${secret}`, detail: `Vì ${secret}` }] }] },
          }),
          entry('linked', { links: ['automation:t1', `url:https://example.org/x?k=${secret}`, `pr:ban-be/${secret}#1`], automations: [{ id: 't1', name: `Hẹn ${secret}` }] }),
          entry('wait_ended', { name: `Hẹn ${secret}`, ending: { kind: 'cancelled' } }),
          entry('edited', { fields: { title: { to: `Mới ${secret}` } } }),
        ],
      },
    })
    const detail = await src.showItem(MAI, 'item-a')
    const sent = JSON.stringify(detail)
    expect(sent).not.toContain(secret)
    expect(sent).not.toContain(PRIVATE_KEY.body.slice(0, 20))
    expect(sent).not.toContain(NEVER.home)
    expect(detail.description).toBe(`Mô tả có ${MASK} và ~/kho`)
    expect(detail.wait?.text).toBe(`Đợi ${MASK}`)
    expect(detail.questionLine).toBe(`Dùng ${MASK} chứ?`)
    expect(detail.events[0]!.text).toBe(`Ghi ${MASK}`)
    expect(detail.events[1]!.text).toBe(`Khoá:\n${MASK}\nhết`)
    // The board's own card is masked the same way.
    const [card] = await src.listItems(MAI, 0)
    expect([card!.title, card!.line]).toEqual([`Tiêu đề có ${MASK}`, `Dùng ${MASK} chứ?`])
  })

  it('a very long text is cut', async () => {
    const src = start({ items: { '|Mai': [item({ uid: 'item-a', description: 'dài '.repeat(10_000) })] } })
    const detail = await src.showItem(MAI, 'item-a')
    expect(detail.description).toHaveLength(20_001)
    expect(detail.description!.endsWith('…')).toBe(true)
  })
})

describe('what is taken out of a worker', () => {
  it('its model, whether it runs and how long ago its last step was; nothing of where it runs', async () => {
    const show = {
      taskId: 'task_made_up',
      runId: 'run_made_up',
      state: 'ready',
      stage: 'input_accepted',
      settings: { configured: { model: 'mo-hinh-dat-truoc' }, runtime: { source: 'admitted', model: 'mo-hinh-thu-5', effort: 'high' } },
      terminal: NEVER.terminal,
      terminalState: 'active',
      workspace: `kho::${NEVER.home}/kho/so-tay`,
      waitingOnHuman: 'unknown',
      activity: 'working',
      lastActivity: '3m ago',
    }
    const src = start({
      workers: {
        '|ctx_live': { live: true, show },
        '|ctx_now': { live: true, show: { ...show, lastActivity: 'just now' } },
        '|ctx_hours': { live: true, show: { ...show, lastActivity: '2h ago' } },
        '|ctx_done': { live: false, show: { state: 'succeeded', settings: { configured: { model: 'mo-hinh-dat-truoc' } } } },
        '|ctx_odd': { live: true, show: { liveness: 'something else', lastActivity: `a while ${NEVER.terminal}`, settings: { runtime: { model: `x ${NEVER.command}` } } } },
      },
    })
    expect(await src.showWorker(null, 'ctx_live')).toEqual({ model: 'mo-hinh-thu-5', live: true, idleMs: 180_000 })
    expect(await src.showWorker(null, 'ctx_now')).toEqual({ model: 'mo-hinh-thu-5', live: true, idleMs: 0 })
    expect(await src.showWorker(null, 'ctx_hours')).toEqual({ model: 'mo-hinh-thu-5', live: true, idleMs: 7_200_000 })
    expect(await src.showWorker(null, 'ctx_done')).toEqual({ model: 'mo-hinh-dat-truoc', live: false, idleMs: null })
    // Words that are not the ones Orca uses say nothing, rather than being passed on.
    expect(await src.showWorker(null, 'ctx_odd')).toEqual({ model: null, live: null, idleMs: null })
    // Nor is a name with a space in it, or one in the shape of a token.
    for (const model of ['mo hinh co dau cach', token('mohinh'), `mo-hinh/${token('mohinh')}`]) {
      fake.set({ bots: BOTS, workers: { '|ctx_live': { live: true, show: { settings: { runtime: { model } } } } } })
      expect((await src.showWorker(null, 'ctx_live')).model).toBeNull()
    }
  })
})

describe("what is taken out of a worker's log", () => {
  const log = [
    message('user', words(`Nhiệm vụ của bạn: ${NEVER.assignment}`), {
      from: { kind: 'agent', senders: [{ party: { address: NEVER.session, orcaSessionId: NEVER.session }, name: 'Điều phối' }] },
    }),
    message('reasoning', words(`Tôi nghĩ: ${NEVER.reasoning}`), { state: 'completed' }),
    message('assistant', toolUse('Bash', { command: NEVER.command, description: 'Chạy bộ kiểm thử của bộ lọc', timeout: 60_000 }, NEVER.result)),
    message('assistant', toolUse('Bash', { command: NEVER.command }, NEVER.result, 'failed')),
    message('assistant', toolUse('Read', { file_path: `${NEVER.home}/kho/so-tay/loc.ts`, limit: 20, offset: 1 }, NEVER.result)),
    message('assistant', toolUse('Edit', { file_path: `${NEVER.home}/kho/so-tay/loc.test.ts`, old_string: NEVER.input, new_string: NEVER.input, replace_all: false })),
    message('assistant', toolUse('Write', { file_path: 'C:\\kho\\so-tay\\ghi-chu.md', content: NEVER.input })),
    // A tool the board does not know: its name, and nothing of its input, whatever the fields are called.
    message('assistant', toolUse('CongCuLa', { description: NEVER.input, file_path: `${NEVER.home}/x`, command: NEVER.command, query: NEVER.input }, NEVER.result)),
    message('assistant', toolUse('mcp__kho__tim_kiem', { query: NEVER.input })),
    message('assistant', words('Bộ lọc chạy được trên điện thoại.\nCòn thiếu ảnh cho nút.')),
    message('system', [
      { type: 'text', text: NEVER.notice, presentation: 'pull-request-event', tone: 'success' },
      { type: 'background-task', kind: 'command', label: NEVER.command, state: 'completed', summary: NEVER.result },
    ]),
    message('nguoi-la', words(NEVER.notice)),
    message('assistant', [
      { type: 'thinking', text: NEVER.reasoning },
      { type: 'tool-result', callId: 'x', output: NEVER.result },
      { type: 'image', path: `${NEVER.home}/anh.png` },
    ]),
    message('assistant', toolUse('Bash', { command: NEVER.command, description: 'Đợi bản dựng' }, '', 'running').slice(0, 1)),
  ]

  it('only the steps of the worker itself: a tool with its description or the base name of its file, and what it said', async () => {
    const src = start({ workers: { '|ctx_a1': { live: true, messages: log, read: { sourceIdentity: NEVER.session, projection: { workspace: { id: NEVER.worktree } } } } } })
    const read = await src.readWorker(null, 'ctx_a1')
    const step = (n: number) => ({ at: log[n]!.timestamp, key: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(read).toEqual({
      steps: [
        { ...step(2), kind: 'tool', tool: 'Bash', state: 'completed', text: 'Chạy bộ kiểm thử của bộ lọc' },
        { ...step(3), kind: 'tool', tool: 'Bash', state: 'failed', text: null },
        { ...step(4), kind: 'tool', tool: 'Read', state: 'completed', text: 'loc.ts' },
        { ...step(5), kind: 'tool', tool: 'Edit', state: 'completed', text: 'loc.test.ts' },
        { ...step(6), kind: 'tool', tool: 'Write', state: 'completed', text: 'ghi-chu.md' },
        { ...step(7), kind: 'tool', tool: 'CongCuLa', state: 'completed', text: null },
        { ...step(8), kind: 'tool', tool: 'mcp__kho__tim_kiem', state: 'completed', text: null },
        { ...step(9), kind: 'say', tool: null, state: null, text: 'Bộ lọc chạy được trên điện thoại.\nCòn thiếu ảnh cho nút.' },
        { ...step(13), kind: 'tool', tool: 'Bash', state: 'running', text: 'Đợi bản dựng' },
      ],
      omitted: false,
      live: true,
    })
    expect(new Set(read.steps.map((s) => s.key)).size).toBe(read.steps.length)

    const sent = JSON.stringify(read)
    for (const never of [...MARKS, 'made-up-session', 'call-', 'made-up-cursor']) expect(sent).not.toContain(never)
  })

  it('what the worker said and a description are masked; a tool name that is no name is left out', async () => {
    const secret = token('noi')
    const src = start({
      workers: {
        '|ctx_a1': {
          live: false,
          messages: [
            message('assistant', words(`Khoá thử là ${secret}, tôi để trong ${NEVER.home}/kho/.env`)),
            message('assistant', toolUse('Bash', { command: 'x', description: `Gọi máy chủ với Bearer ${secret}` })),
            message('assistant', toolUse('Read', { file_path: `/kho/${secret}` })),
            message('assistant', toolUse(`Tên lạ ${secret}`, { description: 'x' })),
            message('assistant', toolUse(secret, { description: 'x' }, 'xong', secret)),
            message('assistant', words('   ')),
          ],
        },
      },
    })
    const read = await src.readWorker(null, 'ctx_a1')
    expect(read.steps.map((s) => [s.tool, s.text])).toEqual([
      [null, `Khoá thử là ${MASK}, tôi để trong ~/kho/.env`],
      ['Bash', `Gọi máy chủ với Bearer ${MASK}`],
      ['Read', MASK],
      [null, null],
      [null, null], // a name and a state in the shape of a token: both left out
    ])
    expect(read.steps.at(-1)!.state).toBeNull()
    expect(read.live).toBe(false)
    expect(JSON.stringify(read)).not.toContain(secret)
  })

  it('gives the newest fifty entries, and says that the log goes back further', async () => {
    const long = Array.from({ length: 70 }, (_, n) => message('assistant', words(`Bước ${n + 1}`)))
    const src = start({ workers: { '|ctx_a1': { live: true, messages: long } } })
    const read = await src.readWorker(null, 'ctx_a1')
    expect(read.steps.map((s) => s.text)).toEqual(long.slice(20).map((_, n) => `Bước ${n + 21}`))
    expect(read.omitted).toBe(true)
    // The same entry has the same key in the next read: the page can tell what is new.
    fake.set({ bots: BOTS, workers: { '|ctx_a1': { live: true, messages: [...long, message('assistant', words('Bước 71'))] } } })
    const next = await src.readWorker(null, 'ctx_a1')
    expect(next.steps.slice(0, 49).map((s) => s.key)).toEqual(read.steps.slice(1).map((s) => s.key))
  })
})

describe('a read that fails', () => {
  it("refused by Orca: failed, with Orca's word for it", async () => {
    const src = start({
      items: { '|Mai': [item({ uid: 'item-a' }), item({ uid: 'item-b' })] },
      shows: { '|item-a': 'gone', '|item-b': 'fail-stderr' },
      workers: { '|ctx_a1': { mode: 'gone' }, '|ctx_a2': { mode: 'fail' } },
    })
    expect([(await failure(src.showItem(MAI, 'item-a'))).reason, (await failure(src.showItem(MAI, 'item-a'))).code]).toEqual(['failed', 'not_found'])
    expect((await failure(src.showItem(MAI, 'item-b'))).code).toBe('invalid_argument')
    const reads = [() => src.showWorker(null, 'ctx_a1'), () => src.readWorker(null, 'ctx_a1'), () => src.readWorker(null, 'ctx_unknown')]
    for (const read of reads) {
      const err = await failure(read())
      expect([err.reason, err.code]).toEqual(['failed', 'dispatch_not_found'])
    }
    expect((await failure(src.readWorker(null, 'ctx_a2'))).code).toBe('invalid_argument')
  })

  it('an answer about another item, or broken JSON: bad output', async () => {
    const src = start({
      items: { '|Mai': [item({ uid: 'item-a' }), item({ uid: 'item-b' })] },
      shows: { '|item-a': 'other-item', '|item-b': 'garbage' },
      workers: { '|ctx_a1': { mode: 'garbage' }, '|ctx_a2': { read: { transcript: 'not a log' } } },
    })
    expect((await failure(src.showItem(MAI, 'item-a'))).reason).toBe('bad-output')
    expect((await failure(src.showItem(MAI, 'item-b'))).reason).toBe('bad-output')
    expect((await failure(src.showWorker(null, 'ctx_a1'))).reason).toBe('bad-output')
    expect((await failure(src.readWorker(null, 'ctx_a2'))).reason).toBe('bad-output')
  })

  it('a history entry or a log entry without what the board needs: bad output', async () => {
    const src = start({
      items: { '|Mai': [item({ uid: 'item-a' })] },
      events: { '|item-a': [{ kind: 'commented', data: { text: 'thiếu id và giờ' } }] },
      workers: { '|ctx_a1': { messages: [{ role: 'assistant', blocks: words('thiếu id và giờ') }] } },
    })
    expect((await failure(src.showItem(MAI, 'item-a'))).reason).toBe('bad-output')
    expect((await failure(src.readWorker(null, 'ctx_a1'))).reason).toBe('bad-output')
  })

  it('a machine that does not answer: timeout at the short limit of these reads, and the command is killed', async () => {
    const src = start({ items: { 'May Phu|Lan Anh': [item({ uid: 'item-b' })] }, machines: { 'May Phu': 'hang' } }, { detailTimeoutMs: 1500 })
    const started = Date.now()
    expect((await failure(src.showItem(LAN, 'item-b'))).reason).toBe('timeout')
    const took = Date.now() - started
    expect(took).toBeGreaterThanOrEqual(1400)
    expect(took).toBeLessThan(4000)

    const pids = readFileSync(join(fake.dir, 'hang.pids'), 'utf8').trim().split(' ').map(Number)
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    await expect.poll(() => pids.filter(alive), { timeout: 3000 }).toEqual([])
  })
})

describe('how many run at one time', () => {
  /** The most reads that ran at the same moment, from when each started and ended. */
  function mostAtOnce(spans: { start: number; end: number }[]): number {
    return Math.max(0, ...spans.map((span) => spans.filter((other) => other.start <= span.start && span.start < other.end).length))
  }

  it('two per machine, the others wait their turn; another machine does not wait for them', async () => {
    const workers: Scenario['workers'] = { 'May Phu|ctx_other': { live: false } }
    for (let n = 0; n < 6; n++) workers[`|ctx_m${n}`] = { live: false }
    const src = start({ workers, slowMs: 400 })
    const before = fake.spans().length
    const started = Date.now()
    let otherTook = 0
    await Promise.all([
      ...Array.from({ length: 6 }, (_, n) => src.showWorker(null, `ctx_m${n}`)),
      src.showWorker(OTHER, 'ctx_other').then(() => {
        otherTook = Date.now() - started
      }),
    ])
    const took = Date.now() - started
    const spans = fake.spans().slice(before)
    expect(spans).toHaveLength(7)
    // Six reads of this Mac, two at a time: three rounds of 0.4 s. All at once would take one.
    expect(took).toBeGreaterThanOrEqual(1200)
    // The read of the other machine ran beside the first two, and was not behind the six.
    expect(otherTook).toBeLessThan(took - 300)
    expect(mostAtOnce(spans)).toBeLessThanOrEqual(3) // two of this Mac and the one of the other machine
  })

  it("the board's own reads do not wait for them", async () => {
    const workers = Object.fromEntries(Array.from({ length: 4 }, (_, n) => [`|ctx_m${n}`, { live: false, mode: 'hang' as const }]))
    const src = start({ workers, items: { '|Mai': [item({ uid: 'item-a' })] } }, { detailTimeoutMs: 3000 })
    const hung = Array.from({ length: 4 }, (_, n) => src.showWorker(null, `ctx_m${n}`).catch((err: unknown) => err))
    await expect.poll(() => existsSync(join(fake.dir, 'hang.pids')), { timeout: 3000 }).toBe(true)

    const started = Date.now()
    expect((await src.listBots()).bots).toHaveLength(2)
    expect(await src.listItems(MAI, 0)).toHaveLength(1)
    expect(Date.now() - started).toBeLessThan(2000) // while all four detail reads hang or wait
    // Two of the four were started; the other two wait for a place.
    expect(calls().filter((call) => call.args[1] === 'worker-show')).toHaveLength(2)

    src.stop()
    for (const err of await Promise.all(hung)) expect(err).toBeInstanceOf(SourceError)
    // Stopping let nothing new start.
    expect(calls().filter((call) => call.args[1] === 'worker-show')).toHaveLength(2)
  })
})
