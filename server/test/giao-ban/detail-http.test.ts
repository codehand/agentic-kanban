/**
 * detail-http.test.ts — what is inside an item, from the made-up `orca`
 * command through the real source, board, detail and HTTP server.
 *
 *  - Nothing secret leaves the server. A string in a token shape is put into
 *    a command, a tool result, the worker's thinking, its assignment, the
 *    input of a tool the board does not know, what the worker said, and what
 *    Orca says when it refuses; none of them is in any byte the server
 *    answers — the data, the error answers, the headers — nor in what the
 *    board would write to its log.
 *  - Only items on the board, and only their own workers: anything else is
 *    404 and runs no command.
 *  - The two reads of an item obey the board's rules like every other
 *    address: GET and HEAD only, the right Host, nothing through Funnel, no
 *    cross-origin allowance.
 *  - Orca is not asked while nobody asks for a detail.
 *
 * All names, titles and tokens are invented.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { connect, type AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createBoard, type Board } from '../../src/giao-ban/board.js'
import { createDetail, type ItemAnswer, type WorkerAnswer } from '../../src/giao-ban/detail.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import { MASK } from '../../src/giao-ban/mask.js'
import { createOrcaSource, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import { makeFakeOrca, item, entry, workerLink, message, toolUse, words, type FakeOrca } from './fake-orca.js'
import { token } from './made-up-tokens.js'

const WEB_DIR = fileURLToPath(new URL('../../../giao-ban', import.meta.url))
const OTHER = { name: 'Máy phụ', on: 'May Phu' }
const KEY = { mai: '["","bot-1"]', lan: '["May Phu","bot-2"]' }

/** One made-up secret for each place a secret could come from. */
const SECRET = {
  command: token('lenh'),
  result: token('ketqua'),
  reasoning: token('nghi'),
  assignment: token('giao'),
  unknownTool: token('congcula'),
  said: token('noi'),
  note: token('ghichu'),
  refusal: token('tuchoi'),
  spec: token('mota'),
  report: token('baocao'),
}
/** Other things that are not for the page. */
const PRIVATE = ['/Users/chu-may', 'chat-rieng-1', 'worktree-rieng-1', 'thiet-bi-rieng', 'terminal-rieng-1', 'ctx_', 'phien-rieng-1']

const log = [
  message('user', words(`Nhiệm vụ: dùng khoá ${SECRET.assignment} để đẩy mã`), { from: { kind: 'agent', senders: [{ party: { orcaSessionId: 'phien-rieng-1' } }] } }),
  message('reasoning', words(`Tôi sẽ dùng ${SECRET.reasoning}`), { state: 'completed' }),
  message('assistant', toolUse('Bash', { command: `curl -H "Authorization: Bearer ${SECRET.command}" example.invalid`, description: 'Gọi máy chủ thử' }, `HTTP 200 ${SECRET.result}`)),
  message('assistant', toolUse('Bash', { command: `export KHOA=${SECRET.command}` }, SECRET.result, 'failed')),
  message('assistant', toolUse('Read', { file_path: '/Users/chu-may/kho/so-tay/.env' }, `KHOA=${SECRET.result}`)),
  message('assistant', toolUse('Write', { file_path: '/Users/chu-may/kho/so-tay/khoa.txt', content: SECRET.unknownTool })),
  message('assistant', toolUse('CongCuLa', { description: `mô tả ${SECRET.unknownTool}`, khoa: SECRET.unknownTool }, SECRET.result)),
  message('assistant', words(`Tôi đã lưu khoá ${SECRET.said} vào /Users/chu-may/kho/so-tay/.env và chạy xong.`)),
  message('system', words(`Thông báo ${SECRET.assignment}`)),
]

const asked = entry('commented', {
  text: 'Tôi cần bạn chọn.',
  ask: { context: 'Hai cách đều chạy được.', questions: [{ prompt: 'Đẩy mã hôm nay chứ?', options: [{ label: 'Có', detail: 'Đẩy ngay' }, { label: 'Chưa', detail: '' }], recommended: 1 }] },
  images: [{ path: '/Users/chu-may/anh/man-hinh.png', name: 'man-hinh.png', bytes: 10 }],
})

let fake: FakeOrca
let source: OrcaSource
let board: Board
let server: Server
let port: number
/** What main.ts would write to the log: one line for every report of the board and of the detail. */
const logged: string[] = []

beforeAll(async () => {
  fake = makeFakeOrca({
    bots: [
      { id: 'bot-1', name: 'Mai' },
      { id: 'bot-2', name: 'Lan Anh', server: OTHER },
    ],
    says: `Orca từ chối, khoá là ${SECRET.refusal}`,
    items: {
      '|Mai': [
        item({
          uid: 'item-a',
          title: 'Đẩy mã của bộ lọc',
          status: 'needs_you',
          description: `Ghi chú của bot có khoá ${SECRET.note}`,
          chat: { id: 'chat-rieng-1', kind: 'chat', title: 'Riêng' },
          question: { gist: 'Đẩy mã hôm nay chứ?' },
          links: [
            workerLink('ctx_a1', {
              latest: 'ctx_a2',
              state: 'working',
              settledAt: null,
              title: `Nhiệm vụ ${SECRET.spec}`,
              report: { subject: 'Xong', body: `Báo lại ${SECRET.report}` },
              pr: { ref: 'ban-be/so-tay#12', number: 12, url: 'https://example.org/ban-be/so-tay/pull/12', state: 'open', checks: 'success', review: null, title: 'Thêm bộ lọc', worktreeId: 'worktree-rieng-1' },
            }),
            workerLink('ctx_gone'),
          ],
        }),
        item({ uid: 'item-fails', title: 'Việc Orca không cho đọc' }),
        item({ uid: 'item-old', title: 'Việc xong từ lâu', status: 'done', closedAt: Date.now() - 3 * 24 * 60 * 60 * 1000 }),
        item({ uid: 'item-off', title: 'Việc đã huỷ', status: 'canceled' }),
      ],
      'May Phu|Lan Anh': [item({ uid: 'item-b', title: 'Việc ở máy phụ', links: [workerLink('ctx_b1')] })],
    },
    events: {
      '|item-a': [
        entry('made', { title: 'x', status: 'planned', doneMeans: 'y' }),
        entry('status', { from: 'planned', to: 'in_progress', note: `Bắt đầu, khoá ${SECRET.note}` }),
        asked,
        entry('status', { from: 'in_progress', to: 'needs_you' }, { actor: { kind: 'owner', device: 'thiet-bi-rieng' } }),
      ],
    },
    shows: { '|item-fails': 'fail' },
    workers: {
      '|ctx_a2': {
        live: true,
        messages: log,
        show: { settings: { runtime: { model: 'mo-hinh-thu-5' } }, terminal: 'terminal-rieng-1', workspace: 'kho::/Users/chu-may/kho/so-tay', lastActivity: '2m ago' },
      },
      '|ctx_a1': { live: false, messages: [message('assistant', words('Nhật ký của lượt chạy trước: không được đọc'))] },
      'May Phu|ctx_b1': { mode: 'fail' },
    },
  })
  source = createOrcaSource({ bin: fake.bin, detailTimeoutMs: 5000 })
  board = createBoard({ source, pollMs: 3_600_000, onChange: (what, error) => logged.push(`${what}: ${String(error)}`) })
  const detail = createDetail({ board, source, onChange: (what, failure) => logged.push(JSON.stringify({ what, ...failure })) })
  server = await startBoardServer({ port: 0, webDir: WEB_DIR, snapshot: board.snapshot, detail })
  port = (server.address() as AddressInfo).port
  board.start()
  // Until the board has read both bots.
  while (board.snapshot().bots.filter((bot) => bot.readAt !== null).length < 2) {
    await new Promise((done) => setTimeout(done, 20))
  }
}, 20_000)

afterAll(async () => {
  board.stop()
  source.stop()
  server.closeAllConnections()
  await new Promise<void>((done) => server.close(() => done()))
  fake.remove()
})

/** Everything the server answered in this file, byte for byte: status lines, headers and bodies. */
const answered: string[] = []

/** One request over a socket of its own; the whole answer as it came. */
function raw(path: string, opts: { method?: string; host?: string; headers?: string[] } = {}): Promise<string> {
  return new Promise((done, fail) => {
    const socket = connect({ host: '127.0.0.1', port })
    const chunks: Buffer[] = []
    socket.on('data', (chunk: Buffer) => chunks.push(chunk))
    socket.on('error', fail)
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      answered.push(text)
      done(text)
    })
    const lines = [`${opts.method ?? 'GET'} ${path} HTTP/1.1`, `Host: ${opts.host ?? `127.0.0.1:${port}`}`, 'Connection: close', ...(opts.headers ?? [])]
    socket.write(lines.join('\r\n') + '\r\n\r\n')
  })
}

async function get<T>(path: string): Promise<{ status: number; body: T }> {
  const text = await raw(path)
  const body = text.slice(text.indexOf('\r\n\r\n') + 4)
  return { status: Number(text.slice(9, 12)), body: (body.startsWith('{') ? JSON.parse(body) : body) as T }
}

const itemPath = (bot: string, id: string) => `/api/item?${new URLSearchParams({ bot, id })}`
const workerPath = (bot: string, id: string, worker: string, more: Record<string, string> = {}) =>
  `/api/worker?${new URLSearchParams({ bot, id, worker, ...more })}`
const commands = () => fake.calls().filter((call) => call.args.includes('show') || call.args[0] === 'orchestration')

describe('what is inside an item, over HTTP', () => {
  let workers: string[]

  it('nothing is read from Orca before somebody asks for a detail', async () => {
    await get('/api/board')
    await get('/')
    expect(commands()).toEqual([])
  })

  it('gives the item: what the page shows, built from the allow-list', async () => {
    const { status, body } = await get<ItemAnswer>(itemPath(KEY.mai, 'item-a'))
    expect(status).toBe(200)
    expect(body.error).toBeNull()
    const detail = body.detail!
    expect(detail.description).toBe(`Ghi chú của bot có khoá ${MASK}`)
    expect(detail.question).toEqual({
      id: asked.id,
      context: 'Hai cách đều chạy được.',
      questions: [{ prompt: 'Đẩy mã hôm nay chứ?', options: [{ label: 'Có', detail: 'Đẩy ngay' }, { label: 'Chưa', detail: null }], recommended: 1 }],
    })
    expect(detail.prs).toEqual([
      { repo: 'ban-be/so-tay', number: 12, url: 'https://example.org/ban-be/so-tay/pull/12', title: 'Thêm bộ lọc', state: 'open', checks: 'success', review: null },
    ])
    expect(detail.events.map((event) => [event.kind, event.who, event.text, event.images])).toEqual([
      ['status', { kind: 'owner', name: null }, null, 0],
      ['commented', { kind: 'bot', name: 'Mai' }, 'Tôi cần bạn chọn.', 1],
      ['status', { kind: 'bot', name: 'Mai' }, `Bắt đầu, khoá ${MASK}`, 0],
      ['made', { kind: 'bot', name: 'Mai' }, null, 0],
    ])
    expect(detail.workers.map((worker) => [worker.state, worker.live, worker.agent])).toEqual([
      ['working', true, 'claude'],
      ['completed', null, 'claude'],
    ])
    // A file by its name; it does not stand where Orca keeps files, so it cannot be opened.
    expect(detail.files).toEqual([{ key: expect.stringMatching(/^[0-9a-f]{16}$/), name: 'man-hinh.png', at: asked.at, opens: false }])
    workers = detail.workers.map((worker) => worker.key)
  })

  it("gives a worker's steps: the tool with its description or the base name of its file, and what it said", async () => {
    const { status, body } = await get<WorkerAnswer>(workerPath(KEY.mai, 'item-a', workers[0]!))
    expect(status).toBe(200)
    expect([body.error, body.gone, body.model, body.live, body.more]).toEqual([null, false, 'mo-hinh-thu-5', true, false])
    expect(body.steps.map((step) => [step.kind, step.tool, step.state, step.text])).toEqual([
      ['say', null, null, `Tôi đã lưu khoá ${MASK} vào ~/kho/so-tay/.env và chạy xong.`],
      ['tool', 'CongCuLa', 'completed', null],
      ['tool', 'Write', 'completed', 'khoa.txt'],
      ['tool', 'Read', 'completed', '.env'],
      ['tool', 'Bash', 'failed', null],
      ['tool', 'Bash', 'completed', 'Gọi máy chủ thử'],
    ])
    // It was read by its newest handle; the log of the run before it was not touched.
    expect(commands().filter((call) => call.args[1] === 'worker-read').map((call) => call.args[3])).toEqual(['ctx_a2'])

    const refresh = await get<WorkerAnswer>(workerPath(KEY.mai, 'item-a', workers[0]!, { last: body.steps.at(-1)!.key, more: '1' }))
    expect(refresh.body.steps).toEqual(body.steps)
  })

  it('says so inside the answer when Orca cannot be read, and keeps answering for the rest', async () => {
    const failed = await get<ItemAnswer>(itemPath(KEY.mai, 'item-fails'))
    expect([failed.status, failed.body]).toEqual([200, { now: failed.body.now, readAt: null, error: 'failed', detail: null }])

    // A worker Orca does not know any more.
    const gone = await get<WorkerAnswer>(workerPath(KEY.mai, 'item-a', workers[1]!))
    expect([gone.status, gone.body.gone, gone.body.error, gone.body.steps]).toEqual([200, true, null, []])

    // A worker on the other machine whose read is refused.
    const remote = await get<ItemAnswer>(itemPath(KEY.lan, 'item-b'))
    const refused = await get<WorkerAnswer>(workerPath(KEY.lan, 'item-b', remote.body.detail!.workers[0]!.key))
    expect([refused.status, refused.body.error, refused.body.steps]).toEqual([200, 'failed', []])
    expect((await get('/api/board')).status).toBe(200)
  })

  it('anything that is not on the board, or not a worker of the item, is 404 and runs no command', async () => {
    await get(itemPath(KEY.mai, 'item-a'))
    const before = commands().length
    const paths = [
      itemPath(KEY.mai, 'item-old'), // closed longer ago than the board shows
      itemPath(KEY.mai, 'item-off'), // cancelled: not a status of the board
      itemPath(KEY.mai, 'item-b'), // of another bot
      itemPath(KEY.lan, 'item-a'),
      itemPath(KEY.mai, 'no-such-item'),
      itemPath('["","bot-9"]', 'item-a'),
      itemPath('not json', 'item-a'),
      itemPath(KEY.mai, '--help'),
      itemPath(KEY.mai, 'item-a --environment x'),
      itemPath(KEY.mai, '../item-a'),
      '/api/item',
      '/api/item?bot=' + encodeURIComponent(KEY.mai),
      '/api/item?id=item-a',
      '/api/item/item-a',
      '/api/item/',
      '/api/items',
      workerPath(KEY.mai, 'item-a', 'ctx_a1'),
      workerPath(KEY.mai, 'item-a', 'ctx_a2'),
      workerPath(KEY.mai, 'item-a', 'ctx_b1'),
      workerPath(KEY.mai, 'item-a', '0'),
      workerPath(KEY.mai, 'item-a', ''),
      workerPath(KEY.mai, 'item-old', workers[0]!),
      workerPath(KEY.lan, 'item-b', workers[0]!), // a worker of another item
      `/api/worker?bot=${encodeURIComponent(KEY.mai)}&id=item-a`,
      '/api/worker',
      '/api/worker/',
    ]
    for (const path of paths) {
      const { status, body } = await get(path)
      expect([path, status, body]).toEqual([path, 404, { error: 'not found' }])
    }
    expect(commands()).toHaveLength(before)
  })

  it('the step to go back from is only ever looked up: one the server does not hold gives the first page', async () => {
    for (const last of ['made-up-cursor', '--help', '../..', 'ctx_a1', 'x'.repeat(5000)]) {
      const { status, body } = await get<WorkerAnswer>(workerPath(KEY.mai, 'item-a', workers[0]!, { last, more: '1' }))
      expect([status, body.steps.length]).toEqual([200, 6])
    }
    // Orca's own cursor never comes back to it.
    expect(fake.calls().some((call) => call.args.includes('--cursor'))).toBe(false)
  })

  it("the two reads obey the board's rules: GET and HEAD, the right Host, nothing through Funnel, no allowance", async () => {
    const paths = [itemPath(KEY.mai, 'item-a'), workerPath(KEY.mai, 'item-a', workers[0]!)]
    const before = commands().length
    for (const path of paths) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        const res = await raw(path, { method, headers: ['Content-Length: 0'] })
        expect([path, method, res.slice(0, 12)]).toEqual([path, method, 'HTTP/1.1 405'])
        expect(res).toMatch(/\r\nAllow: GET, HEAD\r\n/)
      }
      for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1:${port + 1}`, 'may-ban.example.ts.net', '']) {
        expect([path, host, (await raw(path, { host })).slice(0, 12)]).toEqual([path, host, 'HTTP/1.1 403'])
      }
      expect((await raw(path, { headers: ['Tailscale-Funnel-Request: ?1'] })).slice(0, 12)).toBe('HTTP/1.1 403')

      const head = await raw(path, { method: 'HEAD' })
      expect(head.slice(0, 12)).toBe('HTTP/1.1 200')
      expect(head.slice(head.indexOf('\r\n\r\n') + 4)).toBe('')

      const cross = await raw(path, { headers: ['Origin: https://evil.example'] })
      expect(cross.slice(0, 12)).toBe('HTTP/1.1 200')
      expect(cross).not.toMatch(/access-control-/i)
      expect(cross).toMatch(/\r\nCross-Origin-Resource-Policy: same-origin\r\n/)
      expect(cross).toMatch(/\r\nCache-Control: no-store\r\n/)
      expect(cross).toMatch(/\r\nContent-Type: application\/json; charset=utf-8\r\n/)
    }
    // The refused requests reached no command (the two that were answered came from what was read before).
    expect(commands()).toHaveLength(before)
  })

  it('no secret is in any byte that was answered, nor in what would be logged', async () => {
    // Everything this file asked for is in `answered`; ask for the rest of what the server has.
    for (const path of ['/api/board', '/', '/board.js', '/board.css', '/healthz', '/api/item/%E0%A4%A']) await raw(path)
    const everything = [...answered, ...logged].join('\n')
    expect(answered.length).toBeGreaterThan(60)

    for (const [where, secret] of Object.entries(SECRET)) {
      expect([where, everything.includes(secret)]).toEqual([where, false])
      expect([where, everything.includes(secret.slice(4, 24))]).toEqual([where, false])
    }
    for (const word of PRIVATE) expect([word, everything.includes(word)]).toEqual([word, false])
    for (const word of ['curl -H', 'export KHOA', 'HTTP 200', 'Nhiệm vụ', 'Tôi sẽ dùng', 'Báo lại', 'Thông báo', '/man-hinh.png', 'Orca từ chối']) {
      expect([word, everything.includes(word)]).toEqual([word, false])
    }
    // The refusals were reported, as a kind and Orca's word for it.
    expect(logged).toContain('{"what":"detail of an item","reason":"failed","code":"invalid_argument"}')
    expect(logged).toContain('{"what":"log of a worker","reason":"failed","code":"dispatch_not_found"}')
    expect(logged.every((line) => /^\{"what":"[a-z ]+","reason":"[a-z-]+","code":("[a-z_]+"|null)\}$/.test(line))).toBe(true)
  })
})
