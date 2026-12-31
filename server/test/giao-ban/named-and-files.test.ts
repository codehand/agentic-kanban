/**
 * named-and-files.test.ts — the cards a text names, and the files of a card,
 * from the made-up `orca` command through the real source, board, detail and
 * HTTP server.
 *
 *  - '#45', 'M45' and '[words](item:45)' lead to the card they mean, on the
 *    right machine; a number without a card, and one that belongs to something
 *    else, leads nowhere;
 *  - a card that is not on the board is read only because an open card names
 *    it: a request alone reads nothing, few are read, and each once;
 *  - a file is asked for by a key, not by its place; its path is in no byte that is
 *    answered; only one of this Mac in Orca's own folder is given, and with
 *    headers that let it do nothing;
 *  - what is read through a name or a file is masked like the rest.
 *
 * All names, titles and tokens are invented.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBoard, type Board } from '../../src/giao-ban/board.js'
import { createDetail, MAX_NAMED, type ItemAnswer } from '../../src/giao-ban/detail.js'
import { createFiles } from '../../src/giao-ban/files.js'
import { startBoardServer } from '../../src/giao-ban/http.js'
import { MASK } from '../../src/giao-ban/mask.js'
import { createOrcaSource, type OrcaSource } from '../../src/giao-ban/orca-source.js'
import { makeFakeOrca, item, entry, type FakeOrca } from './fake-orca.js'
import { token } from './made-up-tokens.js'

const OTHER = { name: 'Máy phụ', on: 'May Phu' }
const KEY = { mai: '["","bot-1"]', lan: '["May Phu","bot-2"]' }
const LONG_AGO = Date.now() - 9 * 24 * 60 * 60 * 1000
const UP = '0a1b2c3d-0000-4000-8000-00000000000a'
const SECRET = { title: token('tieude'), text: token('noidung'), file: token('tep') }

const root = join(mkdtempSync(join(tmpdir(), 'giao-ban-named-')), 'may chu', 'agent-session-attachments')
const stored = (name: string) => join(root, UP, name)
const many = Array.from({ length: MAX_NAMED + 3 }, (_, n) => item({ uid: `cu-${n}`, number: 300 + n, title: `Việc cũ ${n}`, status: 'done', closedAt: LONG_AGO }))

let fake: FakeOrca
let source: OrcaSource
let board: Board
let server: Server
let base: string

beforeAll(async () => {
  mkdirSync(join(root, UP), { recursive: true })
  writeFileSync(stored('bao cao.html'), `<h1>Báo cáo</h1><script>1</script> ${SECRET.file}`)
  writeFileSync(stored('anh.png'), 'anh')
  writeFileSync(stored('goi.zip'), 'goi')
  writeFileSync(stored('ke-tiep.txt'), 'ke tiep')
  writeFileSync(join(root, '..', 'rieng.txt'), 'rieng')
  fake = makeFakeOrca({
    bots: [{ id: 'bot-1', name: 'Mai' }, { id: 'bot-2', name: 'Lan Anh', server: OTHER }],
    items: {
      '|Mai': [
        item({
          uid: 'item-a', number: 10, title: 'Báo cáo tuần',
          description: 'Tiếp theo #11, [việc cũ](item:20), M12, M21 và #999. Cũng là #10. PR #22, kho/so-tay#23, #24a, M2, X11, Script #5, [bước](item:6), [đã huỷ](item:25), #26.',
          links: [{ kind: 'file', ref: '/Users/chu-may/kho/ghi-chu.md' }, { kind: 'file', ref: 'url:https://example.org/ban-ve' }, { kind: 'file', ref: 'item:27' }, { kind: 'file', ref: 'item:999' }, { kind: 'file', ref: 'item:27' }],
        }),
        item({ uid: 'item-a2', number: 11, title: 'Việc kế tiếp', description: 'Xem #20.' }),
        item({ uid: 'item-many', number: 13, title: 'Nhiều việc cũ', description: many.map((one) => `#${one.number}`).join(' ') }),
        item({ uid: 'item-closed', number: 14, title: 'Vừa xong', status: 'done', closedAt: Date.now() - 1000, description: 'Nhắc #11 và #22.' }),
        item({
          uid: 'cu-20', number: 20, title: `Việc cũ ${SECRET.title}`, status: 'done', closedAt: LONG_AGO,
          description: `Khoá ${SECRET.text}, xem #11 và #22.`,
        }),
        item({ uid: 'mot-so-5', number: 5, title: 'Không ai nhắc', status: 'done', closedAt: LONG_AGO }),
        item({ uid: 'mot-so-6', number: 6, title: 'Bước sáu', status: 'done', closedAt: LONG_AGO }),
        item({ uid: 'cu-27', number: 27, title: `Việc gắn vào ${SECRET.title}`, status: 'done', closedAt: LONG_AGO }),
        ...[22, 23, 24].map((number) => item({ uid: `cu-${number}`, number, title: 'Không ai nhắc', status: 'done', closedAt: LONG_AGO })),
        item({ uid: 'huy-25', number: 25, title: 'Việc đã huỷ', status: 'canceled', closedAt: LONG_AGO }),
        item({ uid: 'la-26', number: 26, title: 'Trạng thái lạ', status: 'mới_lạ' }),
        ...many,
      ],
      'May Phu|Lan Anh': [
        item({ uid: 'item-b', number: 12, title: 'Việc ở máy phụ', description: 'Xem #21, M21 và #11.' }),
        item({ uid: 'cu-21', number: 21, title: 'Việc cũ ở máy phụ', status: 'done', closedAt: LONG_AGO }),
      ],
    },
    events: {
      '|item-a': [
        entry('commented', { text: 'Có ảnh.', images: [{ path: stored('anh.png'), name: 'anh.png', bytes: 3 }] }),
        entry('commented', { text: `Đã xong.\n\n@"${stored('bao cao.html')}"\n@"${stored('goi.zip')}"\n\nXem #11.` }),
        entry('commented', { text: `@"${stored(`../../rieng.txt`)}" và @"/etc/hosts"` }),
      ],
      '|item-a2': [entry('commented', { text: `@"${stored('ke-tiep.txt')}"` })],
      '|cu-20': [entry('commented', { text: `@"${stored('bao cao.html')}"` })],
      'May Phu|item-b': [entry('commented', { text: `@"${stored('bao cao.html')}" @/home/lan/orca/agent-session-attachments/${UP}/b.txt` })],
    },
  })
  source = createOrcaSource({ bin: fake.bin })
  board = createBoard({ source, pollMs: 3_600_000 })
  server = await startBoardServer({ port: 0, webDir: root, snapshot: board.snapshot, detail: createDetail({ board, source, files: createFiles(root) }) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  board.start()
  while (board.snapshot().bots.filter((bot) => bot.readAt !== null).length < 2) await new Promise((done) => setTimeout(done, 20))
}, 20_000)

afterAll(async () => {
  board.stop()
  source.stop()
  server.closeAllConnections()
  await new Promise<void>((done) => server.close(() => done()))
  fake.remove()
  rmSync(join(root, '..', '..'), { recursive: true, force: true })
})

const answered: string[] = []
async function ask(path: string, query: Record<string, string>): Promise<{ status: number; headers: Headers; text: string }> {
  const res = await fetch(`${base}${path}?${new URLSearchParams(query)}`)
  const text = await res.text()
  answered.push(text, JSON.stringify([...res.headers]))
  return { status: res.status, headers: res.headers, text }
}
const itemOf = async (bot: string, id: string, named?: string) => {
  const { status, text } = await ask('/api/item', { bot, id, ...(named === undefined ? {} : { named }) })
  return status === 200 ? (JSON.parse(text) as ItemAnswer) : null
}
const mentions = async (bot: string, id: string) => (await itemOf(bot, id))!.detail!.mentions.map((one) => [one.name, one.title, one.card?.id ?? null])
/** What was read by a number, in order. */
const byNumber = () => fake.calls().filter((call) => call.args[2] === 'show' && /^\d+$/.test(call.args[3]!)).map((call) => [call.args[3], call.args.includes('--environment')])

describe('the cards a text names', () => {
  it('a request alone reads nothing: neither a number, nor a name that no open card holds', async () => {
    for (const [bot, id, named] of [
      [KEY.mai, '20', undefined], [KEY.mai, 'cu-20', undefined], [KEY.mai, 'item-a', '#22'], [KEY.mai, 'item-a', '#23'], [KEY.mai, 'item-a', '#24'], [KEY.mai, 'item-a', '#5'],
      [KEY.mai, 'item-a', '20'], [KEY.mai, 'item-a', '#20 '], [KEY.mai, 'item-a', '#11'], [KEY.mai, 'item-a', '--help'], [KEY.mai, 'item-a', ''], [KEY.mai, 'item-a2', '#21'],
      [KEY.mai, 'item-closed', '#22'], // closed: only an open card brings in others
      [KEY.lan, 'item-b', '#20'],
    ] as const) expect([id, named, await itemOf(bot, id, named)]).toEqual([id, named, null])
    expect(byNumber()).toEqual([])
  })

  it('lead to the card they mean: on the board, or closed for long; anything else is no card', async () => {
    // The first answer waits a second for them at most.
    await expect.poll(async () => (await mentions(KEY.mai, 'item-a')).length, { timeout: 4000 }).toBe(7)
    expect(await mentions(KEY.mai, 'item-a')).toEqual([
      ['#11', 'Việc kế tiếp', 'item-a2'],
      ['M12', 'Việc ở máy phụ', 'item-b'],
      ['#27', `Việc gắn vào ${MASK}`, null], // linked: read before what is only named
      ['#20', `Việc cũ ${MASK}`, null],
      ['M21', 'Việc cũ ở máy phụ', null],
      ['#6', 'Bước sáu', null], // one digit counts only where it says that it is a card
      ['#25', 'Việc đã huỷ', null],
    ])
    // A link to a card is no file; one to a card that cannot be read is still named.
    const detail = (await itemOf(KEY.mai, 'item-a'))!.detail!
    expect(detail.cards).toEqual(['#27', '#999'])
    expect(detail.files.map((one) => one.name)).not.toContain('item:27')
    expect((await itemOf(KEY.mai, 'item-a', '#27'))!.card!.title).toBe(`Việc gắn vào ${MASK}`)
    // '#' is the machine of the card that says it: 21 there, not here.
    expect(await mentions(KEY.lan, 'item-b')).toEqual([['#21', 'Việc cũ ở máy phụ', null], ['M21', 'Việc cũ ở máy phụ', null]])
    // A card that is closed names those on the board only.
    expect(await mentions(KEY.mai, 'item-closed')).toEqual([['#11', 'Việc kế tiếp', 'item-a2']])
    // Each was read once, though three cards name them; those that are no mention, never.
    const read = byNumber()
    expect(new Set(read.map(String)).size).toBe(read.length)
    for (const never of ['22', '23', '24', '10', '5']) expect(read.map(([number]) => number)).not.toContain(never)
  })

  it('a card closed for long can be opened from the one that names it, masked, and leads on to the board only', async () => {
    const answer = (await itemOf(KEY.mai, 'item-a', '#20'))!
    expect(answer.card).toEqual({ number: '#20', title: `Việc cũ ${MASK}`, status: 'done', bot: 'Mai' })
    expect(answer.detail!.description).toBe(`Khoá ${MASK}, xem #11 và #22.`)
    expect(answer.detail!.mentions).toEqual([{ name: '#11', title: 'Việc kế tiếp', card: { bot: KEY.mai, id: 'item-a2' } }])
    expect(answer.detail!.files).toEqual([{ key: expect.any(String), name: 'bao cao.html', at: expect.any(Number), opens: false }])
    expect((await itemOf(KEY.mai, 'item-a', 'M21'))!.card).toEqual({ number: 'M21', title: 'Việc cũ ở máy phụ', status: 'done', bot: 'Mai' })
  })

  it(`no more than ${MAX_NAMED} of them are read for one card`, async () => {
    const before = byNumber().length
    expect((await itemOf(KEY.mai, 'item-many'))!.error).toBeNull()
    await expect.poll(async () => (await mentions(KEY.mai, 'item-many')).length).toBe(MAX_NAMED)
    expect(byNumber().length - before).toBe(MAX_NAMED)
    expect(await itemOf(KEY.mai, 'item-many', `#${300 + MAX_NAMED}`)).toBeNull()
  })
})

describe('the files of a card', () => {
  const NAMES = ['anh.png', 'bao cao.html', 'goi.zip', 'rieng.txt', 'hosts', 'ghi-chu.md']
  const keysOf = async (bot: string, id: string, named?: string) => (await itemOf(bot, id, named))!.detail!.files.map((file) => file.key)

  it('are listed by name in the order they came, and the texts name them the same way', async () => {
    const { detail } = (await itemOf(KEY.mai, 'item-a'))!
    expect(detail!.files.map((file) => [file.name, file.opens])).toEqual(NAMES.map((name, place) => [name, place < 2]))
    expect(detail!.events.map((event) => event.text)).toEqual(['rieng.txt và hosts', 'Đã xong.\n\nbao cao.html\ngoi.zip\n\nXem #11.', 'Có ảnh.'])
    expect(detail!.urls).toEqual(['https://example.org/ban-ve'])
  })

  it('have a key each, the same at every read, that says nothing about where they are', async () => {
    const keys = await keysOf(KEY.mai, 'item-a')
    expect(keys.filter((key) => /^[0-9a-f]{16}$/.test(key))).toHaveLength(NAMES.length)
    expect(new Set(keys).size).toBe(NAMES.length)
    expect(await keysOf(KEY.mai, 'item-a')).toEqual(keys)
  })

  it('are given by their key, sent so that they can do nothing, and masked', async () => {
    const [picture, page] = (await keysOf(KEY.mai, 'item-a')) as [string, string]
    const html = await ask('/api/file', { bot: KEY.mai, id: 'item-a', file: page })
    expect([html.status, html.text]).toEqual([200, `<h1>Báo cáo</h1><script>1</script> ${MASK}`])
    expect(html.headers.get('content-security-policy')).toBe(
      "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    )
    for (const [name, value] of [['content-type', 'text/html; charset=utf-8'], ['x-content-type-options', 'nosniff'], ['referrer-policy', 'no-referrer'], ['cross-origin-resource-policy', 'same-origin'], ['cache-control', 'no-store']] as const) {
      expect([name, html.headers.get(name)]).toEqual([name, value])
    }
    const image = await ask('/api/file', { bot: KEY.mai, id: 'item-a', file: picture })
    expect([image.status, image.text, image.headers.get('content-type'), image.headers.get('content-security-policy')]).toEqual([200, 'anh', 'image/png', html.headers.get('content-security-policy')])
  })

  it('no other file: not elsewhere, of another type, of another card or machine, by a made-up key, a place or a path, or of a card that is not on the board', async () => {
    const own = await keysOf(KEY.mai, 'item-a')
    const [picture, page] = own as [string, string]
    const next = (await keysOf(KEY.mai, 'item-a2'))[0]! // it opens, but from its own card
    const afar = await keysOf(KEY.lan, 'item-b')
    expect((await ask('/api/file', { bot: KEY.mai, id: 'item-a2', file: next })).text).toBe('ke tiep')
    for (const [bot, id, file] of [
      ...[...own.slice(2), next, afar[1]!, '0123456789abcdef', picture.toUpperCase(), picture.slice(0, 15), `${picture}0`, ` ${picture}`, '0', '1', '', stored('anh.png')].map((key) => [KEY.mai, 'item-a', key] as const),
      [KEY.mai, 'item-a2', page], ...afar.map((key) => [KEY.lan, 'item-b', key] as const),
      [KEY.mai, 'cu-20', (await keysOf(KEY.mai, 'item-a', '#20'))[0]!], [KEY.mai, 'item-b', afar[0]!], ['', 'item-a', page],
    ] as const) {
      const { status, text } = await ask('/api/file', { bot, id, file })
      expect([id, file, status, text]).toEqual([id, file, 404, '{"error":"not found"}'])
    }
    expect((await ask('/api/file', { bot: KEY.mai, id: 'item-a', place: '1' })).status).toBe(404) // as it was asked for before
    expect((await itemOf(KEY.lan, 'item-b'))!.detail!.files.map((file) => [file.name, file.opens])).toEqual([['bao cao.html', false], ['b.txt', false]])
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      expect((await fetch(`${base}/api/file?${new URLSearchParams({ bot: KEY.mai, id: 'item-a', file: page })}`, { method })).status).toBe(405)
    }
  })

  it('no path and no secret is in any byte that was answered', () => {
    const all = answered.join('\n')
    expect(all.length).toBeGreaterThan(5000)
    for (const never of ['agent-session-attachments', UP, '/etc/', '/kho/ghi-chu', 'may chu', '/home/', ...Object.values(SECRET)]) expect([never, all.includes(never)]).toEqual([never, false])
  })
})
