/**
 * projects.test.ts — which project a card belongs to (projects.ts), on a
 * made-up table in a temp folder and a made-up source that says where the
 * workers run.
 *
 *  - the four steps, each alone, and their order: the links, the workers, a
 *    repository name in the title, a key word in the title;
 *  - a step that finds several projects gives no answer: the title is asked
 *    next, and the first project that was found is taken only when the title
 *    has no answer;
 *  - in a title: whole words only, upper and lower case alike, accents
 *    count, NFC and NFD alike, the earliest match and then the longest,
 *    whatever the order of the table; nothing but the title is read;
 *  - the sections: those of the table in its order, then the others by name,
 *    none without an item; every item in exactly one, or in none;
 *  - the table: read again by itself when the file changes; every kind of
 *    file that cannot be used keeps the last good table, is told once, and
 *    never with a word of the file; without a table the first two steps work;
 *  - the workers: asked only when the links name no repository, a few per round,
 *    in the background; what was found is never asked again; no workspace
 *    yet, or a read that fails, is asked again later, and for a worker that
 *    has ended only a few times; the memory has a limit; a worker of another
 *    machine is asked on that machine.
 *
 * All names are invented.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createProjects,
  parseTable,
  ENDED_TRIES,
  RETRY_MS,
  TABLE_CHECK_MS,
  TABLE_MAX_BYTES,
  TableProblem,
  WORKERS_PER_ROUND,
  type Projects,
} from '../../src/giao-ban/projects.js'
import { SourceError, type ItemWorker, type PlaceSource, type SourceItem, type SourceMachine, type WorkerPlace } from '../../src/giao-ban/source.js'

const GARDEN = { name: 'Vườn Xanh', repos: ['vuon-xanh', 'dung-cu-vuon'], words: ['vườn xanh', 'nhà kính'] }
const LIBRARY = { name: 'Thư viện sách', repos: ['thu-vien-sach'], words: ['thư viện', 'mã vạch'] }
const COOKBOOK = { name: 'Sổ tay nấu ăn', repos: ['so-tay-nau-an'], words: ['công thức'] }
const TRAINING = { name: 'Lịch tập', repos: ['lich-tap'], words: ['lịch tập'] }
const TABLE = { projects: [GARDEN, LIBRARY, COOKBOOK, TRAINING] }
const OTHER: SourceMachine = { name: 'Máy phụ', on: 'May Phu' }

let dir: string
let file: string
let clock: number
/** What the made-up source answers for a worker, by '<machine>|<handle>'. Without an entry: no workspace yet. */
let places: Map<string, WorkerPlace | null | Error | 'hang'>
/** Every worker the source was asked for, in order. */
let asked: string[]
/** Every time the table was said to be unusable (the reason) or usable again (null). */
let said: (string | null)[]

const source: PlaceSource = {
  workerPlace(machine, ctx) {
    const key = `${machine?.on ?? ''}|${ctx}`
    asked.push(key)
    const made = places.get(key) ?? null
    if (made === 'hang') return new Promise(() => {})
    return made instanceof Error ? Promise.reject(made) : Promise.resolve(made)
  },
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'giao-ban-projects-'))
  file = join(dir, 'projects.json')
  clock = 1_800_000_000_000
  places = new Map()
  asked = []
  said = []
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Put a table into the file: an object as JSON, a text as it is. */
function write(table: unknown): void {
  writeFileSync(file, typeof table === 'string' ? table : JSON.stringify(table))
}

/** The projects of a board whose table is `table`; with `undefined`, of a board without the setting. */
function boardWith(table: unknown, opts: Partial<Parameters<typeof createProjects>[0]> = {}): Projects {
  if (table !== undefined) write(table)
  return createProjects({
    source,
    file: table === undefined ? undefined : file,
    now: () => clock,
    onChange: (problem) => said.push(problem),
    ...opts,
  })
}

let serial = 0
function item(title: string, over: Partial<SourceItem> = {}): SourceItem {
  serial += 1
  return { id: `item-${serial}`, number: serial, title, status: 'planned', line: null, project: null, repos: [], workers: [], note: null, wakes: [], report: false, ask: null, updatedAt: 0, closedAt: null, ...over }
}
const worker = (ctx: string, ended = true): ItemWorker => ({ ctx, ended })
const inRepo = (repo: string | null): WorkerPlace => ({ repo })

/** The project of one item of this Mac, by what is known now. */
const projectOf = (projects: Projects, one: SourceItem, machine: SourceMachine | null = null) =>
  projects.place([{ machine, item: one }]).of[0]

/** Let the answers of the made-up source arrive. */
const settle = () => new Promise((done) => setImmediate(done))

/** One round of the board for these items of this Mac: the workers are asked, and have answered. */
async function round(projects: Projects, items: SourceItem[], machine: SourceMachine | null = null): Promise<void> {
  projects.learn(machine, items)
  await settle()
}

describe('the four steps', () => {
  it('step 1: the repositories of the links; one that is not in the table is a project of its own', () => {
    const projects = boardWith(TABLE)
    expect(projectOf(projects, item('Tưới cây', { repos: ['vuon-xanh'] }))).toBe('Vườn Xanh')
    expect(projectOf(projects, item('Mài kéo', { repos: ['dung-cu-vuon'] }))).toBe('Vườn Xanh')
    // Repository names are compared without upper and lower case.
    expect(projectOf(projects, item('Mài kéo', { repos: ['Dung-Cu-VUON'] }))).toBe('Vườn Xanh')
    // Two repositories of one project are one project.
    expect(projectOf(projects, item('Dọn kho', { repos: ['dung-cu-vuon', 'vuon-xanh'] }))).toBe('Vườn Xanh')
    // Not in the table: under the name of the repository.
    expect(projectOf(projects, item('Đổi tên 300 tệp', { repos: ['kho-anh'] }))).toBe('kho-anh')
    // Nothing of a repository name is enough: a piece of one, or one with more around it.
    expect(projectOf(projects, item('Tưới cây', { repos: ['vuon'] }))).toBe('vuon')
    expect(projectOf(projects, item('Tưới cây', { repos: ['vuon-xanh-2'] }))).toBe('vuon-xanh-2')
  })

  it('step 2: the repository a worker of the item runs in, once it is known', async () => {
    const projects = boardWith(TABLE)
    places.set('|ctx_a', inRepo('thu-vien-sach'))
    places.set('|ctx_b', inRepo('kho-anh'))
    const [shelf, photos] = [item('Xếp lại kệ số 3', { workers: [worker('ctx_a')] }), item('Đổi tên 300 tệp', { workers: [worker('ctx_b')] })]
    // Not known yet: no project, and nothing is asked by looking.
    expect(projectOf(projects, shelf)).toBeNull()
    expect(asked).toEqual([])
    await round(projects, [shelf, photos])
    expect(projectOf(projects, shelf)).toBe('Thư viện sách')
    expect(projectOf(projects, photos)).toBe('kho-anh')
    expect(asked).toEqual(['|ctx_a', '|ctx_b'])
  })

  it('step 3: a repository name of the table in the title; step 4: a key word of the table in the title', () => {
    const projects = boardWith(TABLE)
    expect(projectOf(projects, item('Cập nhật thu-vien-sach lên bản mới'))).toBe('Thư viện sách')
    expect(projectOf(projects, item('Dựng nhà kính trước mùa mưa'))).toBe('Vườn Xanh')
    // A repository that is not in the table is not looked for in a title, and neither is the name of a project.
    expect(projectOf(projects, item('Dọn kho-anh'))).toBeNull()
    expect(projectOf(projects, item('Họp về Sổ tay nấu ăn'))).toBeNull()
    expect(projectOf(projects, item('Gọi thợ sửa mái hiên'))).toBeNull()
  })

  it('the first step that gives an answer wins: links, then workers, then a repository name, then a key word', async () => {
    const projects = boardWith(TABLE)
    places.set('|ctx_a', inRepo('so-tay-nau-an'))
    // The key word stands before the repository name in the title: the step counts, not the place.
    const title = 'Xếp lịch tập cho thu-vien-sach'
    const all = item(title, { repos: ['vuon-xanh'], workers: [worker('ctx_a')] })
    const noLinks = item(title, { workers: [worker('ctx_a')] })
    await round(projects, [all, noLinks])
    expect(projectOf(projects, all)).toBe('Vườn Xanh') // 1
    expect(projectOf(projects, noLinks)).toBe('Sổ tay nấu ăn') // 2
    expect(projectOf(projects, item(title))).toBe('Thư viện sách') // 3
    expect(projectOf(projects, item('Xếp lịch tập cho tuần sau'))).toBe('Lịch tập') // 4
    expect(projectOf(projects, item('Xếp ghế cho tuần sau'))).toBeNull()
    // The links said it: the worker of that item was never asked.
    expect(asked).toEqual(['|ctx_a'])
  })
})

describe('a step that finds several projects', () => {
  it('gives no answer: the title decides, and without it the first project that was found is taken', async () => {
    const projects = boardWith(TABLE)
    places.set('|ctx_cook', inRepo('so-tay-nau-an'))
    places.set('|ctx_train', inRepo('lich-tap'))
    places.set('|ctx_garden', inRepo('vuon-xanh'))
    const two = ['vuon-xanh', 'thu-vien-sach']
    const cases = {
      // Two projects in the links, and nothing else: the first of them, in the order of the links.
      first: item('Việc chung', { repos: two }),
      firstOther: item('Việc chung', { repos: [...two].reverse() }),
      // One of them is not in the table: still two projects.
      withOwn: item('Việc chung', { repos: ['kho-anh', 'vuon-xanh'] }),
      // After the links it is the title's turn, not the workers': where they run changes nothing.
      worker: item('Việc chung', { repos: two, workers: [worker('ctx_cook')] }),
      workerOfOne: item('Việc chung', { repos: [...two].reverse(), workers: [worker('ctx_garden')] }),
      // The title decides: a repository name, else a key word.
      title: item('Việc chung của lich-tap', { repos: two }),
      word: item('Việc chung về công thức', { repos: two }),
      both: item('Công thức cho lich-tap', { repos: two }),
      // Workers in two projects beside it: still the title, and without it the first of the links.
      bothTitle: item('In mã vạch', { repos: two, workers: [worker('ctx_cook'), worker('ctx_train')] }),
      bothFirst: item('Việc chung', { repos: two, workers: [worker('ctx_cook'), worker('ctx_train')] }),
      // No links: the workers alone, in two projects.
      workersTitle: item('Sửa nhà kính', { workers: [worker('ctx_cook'), worker('ctx_train')] }),
      workersFirst: item('Việc chung', { workers: [worker('ctx_train'), worker('ctx_cook')] }),
    }
    await round(projects, Object.values(cases))
    expect(Object.fromEntries(Object.entries(cases).map(([name, one]) => [name, projectOf(projects, one)]))).toEqual({
      first: 'Vườn Xanh',
      firstOther: 'Thư viện sách',
      withOwn: 'kho-anh',
      worker: 'Vườn Xanh',
      workerOfOne: 'Thư viện sách',
      title: 'Lịch tập',
      word: 'Sổ tay nấu ăn',
      both: 'Lịch tập',
      bothTitle: 'Thư viện sách',
      bothFirst: 'Vườn Xanh',
      workersTitle: 'Vườn Xanh',
      workersFirst: 'Lịch tập',
    })
    // Only the workers of the two items without a link were asked, each once.
    expect(asked).toEqual(['|ctx_cook', '|ctx_train'])
  })
})

describe('a name or a key word in a title', () => {
  const TANK = { projects: [{ name: 'Bể cá', repos: ['be-ca'], words: ['tank', 'bể'] }] }
  const found = (projects: Projects, title: string) => projectOf(projects, item(title)) !== null

  it('whole words only: a letter or a digit of any language beside it means no match', () => {
    const projects = boardWith(TANK)
    const yes = ['tank', 'Clean the tank', 'tank: thay nước', '(tank)', 'thay nước/tank', 'tank-2', 'tank_2', '“tank”', 'Thay nước bể', 'be-ca: thay nước', 'be-ca/loc']
    const no = [
      'tanker', 'atank', 'tank2', '2tank', 'tanks', 'Thay nước bểu', 'xbể',
      'tankа', // a Cyrillic letter after it
      'пtank', '日tank', 'tank日', 'tank٣', // an Arabic-Indic digit
      'tank\u0301', // a mark on its last letter makes another letter of it
      'tank\u0302', // also a mark that Unicode has no single letter for together with the k
      'x\u0302tank', // and right before it, the mark of the letter before
      'be-cab', 'xbe-ca', 'be-ca2',
    ]
    expect(yes.filter((title) => !found(projects, title))).toEqual([])
    expect(no.filter((title) => found(projects, title))).toEqual([])
  })

  it('upper and lower case are alike; accents count', () => {
    const projects = boardWith(TANK)
    expect(['TANK', 'Tank', 'tAnK', 'BỂ', 'Bể', 'BE-CA', 'Be-Ca'].filter((title) => !found(projects, title))).toEqual([])
    expect(['be', 'bê', 'bẻ', 'bế', 'BE', 'tánk', 'bè-ca', 'be-cá'].filter((title) => found(projects, title))).toEqual([])
  })

  it('NFC and NFD are alike, in the title and in the table', () => {
    const [nfc, nfd] = ['bể', 'bể'.normalize('NFD')]
    expect([nfc.length, nfd.length]).toEqual([2, 4])
    for (const inTable of [nfc, nfd]) {
      const projects = boardWith({ projects: [{ name: 'Bể cá', words: [inTable] }] })
      for (const inTitle of [nfc, nfd]) {
        expect([inTable.length, inTitle.length, projectOf(projects, item(`Thay nước ${inTitle} hôm nay`))]).toEqual([inTable.length, inTitle.length, 'Bể cá'])
        expect(found(projects, `Thay nước ${inTitle}u`)).toBe(false)
      }
      // Without its accents it is another word, in whatever form.
      expect(found(projects, 'Thay nước be')).toBe(false)
      expect(found(projects, 'Thay nước ' + 'bê'.normalize('NFD'))).toBe(false)
    }
  })

  /** Every order of some entries. */
  function orders<T>(entries: T[]): T[][] {
    if (entries.length <= 1) return [entries]
    return entries.flatMap((one, at) => orders([...entries.slice(0, at), ...entries.slice(at + 1)]).map((rest) => [one, ...rest]))
  }

  it('of several matches the earliest in the title wins, then the longest, whatever the order of the table', () => {
    const entries = [
      { name: 'Ngắn', repos: ['nha'], words: ['nhà'] },
      { name: 'Dài', repos: ['nha-kinh'], words: ['nhà kính'] },
      { name: 'Dài nhất', repos: ['nha-kinh-lon'], words: ['nhà kính lớn', 'kính'] },
      { name: 'Khác', repos: ['ma-vach'], words: ['mã vạch'] },
    ]
    const expected = {
      // Key words.
      'Sửa nhà': 'Ngắn',
      'Sửa nhà kính': 'Dài', // two start at the same place: the longer one
      'Sửa nhà kính lớn': 'Dài nhất',
      'Sửa nhà kính lớnx': 'Dài', // the longest is no whole word here: the next one
      'Mã vạch cho nhà kính lớn': 'Khác', // the earliest, though a longer one comes later
      'Lau kính nhà kính lớn': 'Dài nhất', // 'kính' comes first, and it is of that project
      'Nhà có mã vạch': 'Ngắn',
      // Repository names, the same way.
      'Sửa nha': 'Ngắn',
      'Sửa nha-kinh': 'Dài',
      'Sửa nha-kinh-lon': 'Dài nhất',
      'ma-vach rồi nha-kinh-lon': 'Khác',
      // A repository name anywhere in the title goes before a key word.
      'Mã vạch cho nha-kinh': 'Dài',
    }
    for (const order of orders(entries)) {
      const projects = boardWith({ projects: order })
      const got = Object.fromEntries(Object.keys(expected).map((title) => [title, projectOf(projects, item(title))]))
      expect([order.map((entry) => entry.name), got]).toEqual([order.map((entry) => entry.name), expected])
    }
  })

  it('only the title is read: a key word in the line of an item, or anywhere else, places nothing', () => {
    const projects = boardWith(TABLE)
    const quiet = item('Gọi thợ sửa mái hiên', { line: 'Đợi thợ dựng nhà kính', project: 'thu-vien-sach', id: 'vuon-xanh' })
    expect(projectOf(projects, quiet)).toBeNull()
    // The same item, when its line changes: where it stands does not.
    expect(projectOf(projects, { ...quiet, line: 'In mã vạch cho thu-vien-sach' })).toBeNull()
  })

  it('a key word with signs that mean something in a pattern is looked for as it is written', () => {
    const projects = boardWith({ projects: [{ name: 'Dấu', words: ['c++', 'a.b', '(x)', 'm|n', '[k]', 'q?', '^h$', 'd\\e', '{2}'] }] })
    expect(['Học c++ cơ bản', 'tệp a.b', 'ô (x) đó', 'm|n', 'mục [k]', 'q?', 'dấu ^h$ này', 'd\\e', 'lặp {2} lần'].filter((title) => !found(projects, title))).toEqual([])
    expect(['Học c cơ bản', 'tệp axb', 'ô x đó', 'm', 'n', 'mục k', 'q', 'h', 'de', '2'].filter((title) => found(projects, title))).toEqual([])
  })
})

describe('the sections', () => {
  it('those of the table in its order, then the others by name; none without an item; every item in one or in none', () => {
    const projects = boardWith(TABLE)
    const items = [
      item('Đổi tên 300 tệp', { repos: ['kho-anh'] }),
      item('Xếp lịch tập'),
      item('Gọi thợ sửa mái hiên'),
      item('Dọn tệp cũ', { repos: ['Bep-nuc'] }),
      item('Tưới cây', { repos: ['vuon-xanh'] }),
      item('Vẽ sơ đồ', { repos: ['an-pha'] }),
      item('Sửa nhà kính'),
      item('Việc không tên'),
    ]
    const placed = projects.place(items.map((one) => ({ machine: null, item: one })))
    expect(placed.of).toEqual(['kho-anh', 'Lịch tập', null, 'Bep-nuc', 'Vườn Xanh', 'an-pha', 'Vườn Xanh', null])
    // 'Thư viện sách' and 'Sổ tay nấu ăn' have no item: no section. The others by name, upper and lower case alike.
    expect(placed.names).toEqual(['Vườn Xanh', 'Lịch tập', 'an-pha', 'Bep-nuc', 'kho-anh'])
    expect(placed.unread).toBeNull()
    // Every item once: under a name that is a section, or under none.
    expect(placed.of).toHaveLength(items.length)
    for (const name of placed.of) if (name !== null) expect(placed.names).toContain(name)
    expect(new Set(placed.names).size).toBe(placed.names.length)

    // The order of the table decides, not the order of the items.
    write({ projects: [...TABLE.projects].reverse() })
    clock += TABLE_CHECK_MS
    expect(projects.place(items.map((one) => ({ machine: null, item: one }))).names).toEqual(['Lịch tập', 'Vườn Xanh', 'an-pha', 'Bep-nuc', 'kho-anh'])
    expect(projects.place([]).names).toEqual([])
  })

  it('a repository written in two ways is one section; one that is called like a project of the table is that project', () => {
    const projects = boardWith({ projects: [{ name: 'Kho Ảnh' }, { name: 'lich-tap', repos: ['dong-ho'] }] })
    const items = [
      item('a', { repos: ['may-in'] }),
      item('b', { repos: ['May-In'] }),
      item('c', { repos: ['MAY-IN'] }),
      item('d', { repos: ['kho ảnh'] }),
      item('e', { repos: ['LICH-TAP'] }),
      item('f', { repos: ['dong-ho'] }),
    ]
    const placed = projects.place(items.map((one) => ({ machine: null, item: one })))
    expect(placed.of).toEqual(['MAY-IN', 'MAY-IN', 'MAY-IN', 'Kho Ảnh', 'lich-tap', 'lich-tap'])
    expect(placed.names).toEqual(['Kho Ảnh', 'lich-tap', 'MAY-IN'])
    // Whatever the order of the items, the same spelling.
    expect(projects.place([...items].reverse().map((one) => ({ machine: null, item: one }))).names).toEqual(placed.names)
  })
})

describe('the file of the table', () => {
  const garden = () => item('Tưới cây', { repos: ['vuon-xanh'] })

  it('is in the shape of the README: a name, and lists of repositories and key words that may be left out', () => {
    expect(parseTable(JSON.stringify({ projects: [{ name: 'Blue Garden', repos: ['blue-garden', 'garden-tools'], words: ['blue garden', 'greenhouse'] }] }))).toEqual([
      { name: 'Blue Garden', repos: ['blue-garden', 'garden-tools'], words: ['blue garden', 'greenhouse'] },
    ])
    expect(parseTable('{ "projects": [ { "name": " Một " }, { "name": "Hai", "repos": [], "words": [" ba bốn "] } ] }')).toEqual([
      { name: 'Một', repos: [], words: [] },
      { name: 'Hai', repos: [], words: ['ba bốn'] },
    ])
    expect(parseTable('{"projects":[]}')).toEqual([])
    // A name of one project may be a repository or a key word of another: these are looked up apart.
    expect(parseTable(JSON.stringify({ projects: [{ name: 'vuon', repos: ['nha'], words: ['nha'] }, { name: 'nha', repos: ['vuon'] }] }))).toHaveLength(2)
  })

  it('a changed file is in use without a restart, a moment after it was written', () => {
    const projects = boardWith(TABLE)
    expect(projectOf(projects, garden())).toBe('Vườn Xanh')

    // A project gets another name, another one takes its key word, and the order turns round.
    write({ projects: [{ name: 'Thư viện', words: ['nhà kính'] }, { name: 'Vườn Hồng', repos: ['vuon-xanh'] }] })
    // The file is not read on every look …
    clock += TABLE_CHECK_MS - 1
    expect(projectOf(projects, garden())).toBe('Vườn Xanh')
    // … but after a moment it is, with no other sign than the file itself.
    clock += 1
    expect(projectOf(projects, garden())).toBe('Vườn Hồng')
    expect(projectOf(projects, item('Sửa nhà kính'))).toBe('Thư viện')
    expect(projects.place([garden(), item('Sửa nhà kính')].map((one) => ({ machine: null, item: one }))).names).toEqual(['Thư viện', 'Vườn Hồng'])
    expect(said).toEqual([]) // nothing was ever wrong
  })

  /** A text that must appear in no word about a broken file. */
  const NEVER = 'Tên-Riêng-Không-Được-In'
  const broken: Record<string, () => void> = {
    'no file': () => rmSync(file, { force: true }),
    'a folder in its place': () => {
      rmSync(file, { force: true })
      mkdirSync(file)
    },
    'too large': () => write(JSON.stringify({ projects: [{ name: NEVER }] }) + ' '.repeat(TABLE_MAX_BYTES)),
    'not JSON': () => write(`{ "projects": [ { "name": "${NEVER}" }`),
    'empty': () => write(''),
    'a list': () => write([{ name: NEVER }]),
    'no projects': () => write({ [NEVER]: [] }),
    'projects that are no list': () => write({ projects: { name: NEVER } }),
    'something beside the projects': () => write({ projects: [{ name: NEVER }], more: NEVER }),
    'a project that is a text': () => write({ projects: [NEVER] }),
    'a project without a name': () => write({ projects: [{ repos: [NEVER] }] }),
    'a name that is no text': () => write({ projects: [{ name: 7, words: [NEVER] }] }),
    'a name of spaces': () => write({ projects: [{ name: '  ', words: [NEVER] }] }),
    'repositories that are no list': () => write({ projects: [{ name: NEVER, repos: NEVER }] }),
    'a repository that is no text': () => write({ projects: [{ name: NEVER, repos: [NEVER, null] }] }),
    'a key word that is empty': () => write({ projects: [{ name: NEVER, words: [NEVER, ''] }] }),
    'key words that are no list': () => write({ projects: [{ name: NEVER, words: { [NEVER]: 1 } }] }),
    'a key that is not known': () => write({ projects: [{ name: NEVER, word: [NEVER] }] }),
    'a name twice': () => write({ projects: [{ name: NEVER }, { name: 'Khác' }, { name: NEVER.toUpperCase() }] }),
    'a name twice, in another form': () => write({ projects: [{ name: `${NEVER} ể` }, { name: `${NEVER} ể`.normalize('NFD') }] }),
    'a repository twice in one project': () => write({ projects: [{ name: 'Một', repos: [NEVER, NEVER] }] }),
    'a repository twice, in two projects': () => write({ projects: [{ name: 'Một', repos: [NEVER] }, { name: 'Hai', repos: [NEVER.toLowerCase()] }] }),
    'a key word twice': () => write({ projects: [{ name: 'Một', words: [NEVER] }, { name: 'Hai', words: ['khác', ` ${NEVER} `] }] }),
  }

  for (const [kind, breakIt] of Object.entries(broken)) {
    it(`${kind}: the last good table stays, it is told once and without a word of the file, and a good file is taken again`, () => {
      const projects = boardWith(TABLE)
      expect(projects.place([]).unread).toBeNull()

      breakIt()
      clock += TABLE_CHECK_MS
      const placed = projects.place([{ machine: null, item: garden() }, { machine: null, item: item('Sửa nhà kính') }])
      expect([placed.of, placed.unread]).toEqual([['Vườn Xanh', 'Vườn Xanh'], 'last'])
      // Looked at again and again: told once.
      for (let n = 0; n < 3; n++) {
        clock += TABLE_CHECK_MS
        expect(projects.place([]).unread).toBe('last')
      }
      expect(said).toHaveLength(1)
      expect(said[0]).toEqual(expect.any(String))
      expect(said[0]!.toLowerCase()).not.toContain(NEVER.toLowerCase())
      expect(said[0]).not.toContain(dir)

      rmSync(file, { recursive: true, force: true })
      write({ projects: [{ name: 'Vườn Hồng', repos: ['vuon-xanh'] }] })
      clock += TABLE_CHECK_MS
      const again = projects.place([{ machine: null, item: garden() }])
      expect([again.of, again.unread, said.slice(1)]).toEqual([['Vườn Hồng'], null, [null]])
    })
  }

  it('every kind of broken file is another one: each is told in its own words', () => {
    const reasons = Object.entries(broken).map(([kind, breakIt]) => {
      rmSync(file, { recursive: true, force: true })
      said = []
      breakIt()
      boardWith(undefined, { file })
      expect([kind, said.length]).toEqual([kind, 1])
      return said[0]!
    })
    expect(new Set(reasons).size).toBeGreaterThanOrEqual(12)
    expect(reasons.join('\n').toLowerCase()).not.toContain(NEVER.toLowerCase())
  })

  it('broken from the start: no table, said at once; the links and the workers still place the cards', async () => {
    write('{ "projects": [ { "name": "Vườn Xanh", "repos": ["vuon-xanh"] }')
    const projects = boardWith(undefined, { file })
    expect(said).toEqual(['it is not JSON']) // before any page asked
    places.set('|ctx_a', inRepo('thu-vien-sach'))
    const shelf = item('Xếp lại kệ số 3 trong nhà kính', { workers: [worker('ctx_a')] })
    await round(projects, [shelf])
    const placed = projects.place([garden(), shelf, item('Sửa nhà kính')].map((one) => ({ machine: null, item: one })))
    expect(placed).toEqual({ of: ['vuon-xanh', 'thu-vien-sach', null], names: ['thu-vien-sach', 'vuon-xanh'], unread: 'none' })

    // The same broken text again changes nothing; the mended file is taken.
    write('{ "projects": [ { "name": "Vườn Xanh", "repos": ["vuon-xanh"] } ] }')
    clock += TABLE_CHECK_MS
    expect(projects.place([{ machine: null, item: garden() }])).toEqual({ of: ['Vườn Xanh'], names: ['Vườn Xanh'], unread: null })
    expect(said).toEqual(['it is not JSON', null])
  })

  it('a file that goes and comes back with the same text is read again', () => {
    const projects = boardWith(TABLE)
    rmSync(file)
    clock += TABLE_CHECK_MS
    expect(projects.place([]).unread).toBe('last')
    write(TABLE)
    clock += TABLE_CHECK_MS
    expect(projects.place([]).unread).toBeNull()
    expect(said).toEqual(['there is no such file', null])
  })

  it('what is no file is not opened at all: a folder, and a pipe that would never end', () => {
    for (const put of [() => mkdirSync(file), () => execFileSync('mkfifo', [file])]) {
      said = []
      put()
      const projects = boardWith(undefined, { file })
      expect([said, projects.place([]).unread]).toEqual([['it is not a file'], 'none'])
      rmSync(file, { recursive: true })
    }
  })

  it('a setting that is not an absolute path is no table, and is told', () => {
    const projects = boardWith(undefined, { file: 'projects.json' })
    expect(projects.place([{ machine: null, item: garden() }])).toEqual({ of: ['vuon-xanh'], names: ['vuon-xanh'], unread: 'none' })
    expect(said).toEqual(['GIAO_BAN_PROJECTS_FILE is not an absolute path'])
  })

  it('without the setting: no table and nothing wrong; the links and the workers place the cards', async () => {
    const projects = boardWith(undefined)
    places.set('|ctx_a', inRepo('thu-vien-sach'))
    const shelf = item('Xếp lại kệ số 3', { workers: [worker('ctx_a')] })
    await round(projects, [shelf])
    const placed = projects.place([garden(), shelf, item('Sửa nhà kính')].map((one) => ({ machine: null, item: one })))
    expect(placed).toEqual({ of: ['vuon-xanh', 'thu-vien-sach', null], names: ['thu-vien-sach', 'vuon-xanh'], unread: null })
    expect(said).toEqual([])
  })

  it('what is wrong is a TableProblem that names the place by its number', () => {
    const problem = (text: string) => {
      try {
        parseTable(text)
      } catch (err) {
        expect(err).toBeInstanceOf(TableProblem)
        return (err as Error).message
      }
      return null
    }
    expect(problem(JSON.stringify({ projects: [{ name: 'Một' }, { name: 'Hai' }, { name: 'MỘT' }] }))).toBe('a name of project 3 stands in project 1 already')
    expect(problem(JSON.stringify({ projects: [{ name: 'Một', repos: ['kho'] }, { name: 'Hai', repos: ['x', 'Kho'] }] }))).toBe('a repository of project 2 stands in project 1 already')
    expect(problem(JSON.stringify({ projects: [{ name: 'Một', words: ['nhà kính', 'Nhà Kính'] }] }))).toBe('a key word of project 1 stands in project 1 already')
    expect(problem(JSON.stringify({ projects: [{ name: 'Một' }, { repos: [] }] }))).toBe('project 2 has a name that is not a text')
    expect(problem(JSON.stringify({ projects: [{ name: 'Một', note: 'x' }] }))).toBe('project 1 has a key that is not "name", "repos" or "words"')
    expect(problem('{')).toBe('it is not JSON')
  })
})

describe('where the workers run', () => {
  it('is asked only for an item whose links name no repository, a few per round, and in the background', async () => {
    const projects = boardWith(TABLE)
    const many = Array.from({ length: WORKERS_PER_ROUND + 3 }, (_, n) => item(`Việc ${n}`, { workers: [worker(`ctx_${n}`)] }))
    for (const [n] of many.entries()) places.set(`|ctx_${n}`, inRepo('lich-tap'))
    const items = [
      item('Có liên kết', { repos: ['vuon-xanh'], workers: [worker('ctx_linked')] }),
      item('Hai kho của một project', { repos: ['vuon-xanh', 'dung-cu-vuon'], workers: [worker('ctx_same')] }),
      item('Hai kho của hai project', { repos: ['vuon-xanh', 'thu-vien-sach'], workers: [worker('ctx_two')] }),
      item('Kho không có trong bảng', { repos: ['kho-anh'], workers: [worker('ctx_own')] }),
      item('Không có worker'),
      ...many,
    ]
    projects.learn(null, items)
    // Started, and not waited for: nothing is known when `learn` is back.
    expect(asked).toHaveLength(WORKERS_PER_ROUND)
    expect(projects.place(many.map((one) => ({ machine: null, item: one }))).of.every((name) => name === null)).toBe(true)
    await settle()
    expect(asked).toEqual(Array.from({ length: WORKERS_PER_ROUND }, (_, n) => `|ctx_${n}`))
    expect(projects.place(many.map((one) => ({ machine: null, item: one }))).of.filter((name) => name === 'Lịch tập')).toHaveLength(WORKERS_PER_ROUND)

    // The next round asks the rest, and nothing a second time.
    await round(projects, items)
    expect(asked.slice(WORKERS_PER_ROUND)).toEqual([8, 9, 10].map((n) => `|ctx_${n}`))
    for (let n = 0; n < 5; n++) {
      clock += RETRY_MS
      await round(projects, items)
    }
    expect(asked).toHaveLength(many.length)
    for (const never of ['ctx_linked', 'ctx_same', 'ctx_two', 'ctx_own']) expect(asked).not.toContain(`|${never}`)
  })

  it('what was found stays for the life of the board, also that a worker runs in no repository', async () => {
    const projects = boardWith(TABLE)
    places.set('|ctx_repo', inRepo('vuon-xanh'))
    places.set('|ctx_folder', inRepo(null))
    const items = [item('a', { workers: [worker('ctx_repo', false)] }), item('b', { workers: [worker('ctx_folder', false)] })]
    await round(projects, items)
    // Whatever Orca would say later: it is not asked.
    places.set('|ctx_repo', inRepo('thu-vien-sach'))
    places.set('|ctx_folder', inRepo('thu-vien-sach'))
    for (let n = 0; n < 5; n++) {
      clock += 10 * RETRY_MS
      await round(projects, items)
    }
    expect(asked).toEqual(['|ctx_repo', '|ctx_folder'])
    expect(projects.place(items.map((one) => ({ machine: null, item: one }))).of).toEqual(['Vườn Xanh', null])
  })

  for (const [kind, answer] of [['no workspace yet', null], ['a read that fails', new SourceError('timeout', 'made-up: no answer')]] as const) {
    it(`${kind}: asked again later, not on every round; for a worker that has ended, only ${ENDED_TRIES} times`, async () => {
      const projects = boardWith(TABLE)
      places.set('|ctx_run', answer)
      places.set('|ctx_end', answer)
      let running = item('Đang chạy', { workers: [worker('ctx_run', false)] })
      const ended = item('Đã xong', { workers: [worker('ctx_end', true)] })
      const times = (ctx: string) => asked.filter((key) => key === `|${ctx}`).length

      await round(projects, [running, ended])
      expect([times('ctx_run'), times('ctx_end')]).toEqual([1, 1])
      // Round after round within the wait: not asked again.
      for (let n = 0; n < 4; n++) {
        clock += RETRY_MS / 5
        await round(projects, [running, ended])
      }
      expect([times('ctx_run'), times('ctx_end')]).toEqual([1, 1])
      clock += RETRY_MS / 5
      await round(projects, [running, ended])
      expect([times('ctx_run'), times('ctx_end')]).toEqual([2, 2])
      expect(projects.place([running, ended].map((one) => ({ machine: null, item: one }))).of).toEqual([null, null])

      // Much later: the one that has ended was given up, the one that runs is still asked.
      for (let n = 0; n < 10; n++) {
        clock += RETRY_MS
        await round(projects, [running, ended])
      }
      expect([times('ctx_run'), times('ctx_end')]).toEqual([12, ENDED_TRIES])

      // It ends: a few more times, and then no more.
      running = { ...running, workers: [worker('ctx_run', true)] }
      for (let n = 0; n < 10; n++) {
        clock += RETRY_MS
        await round(projects, [running, ended])
      }
      expect([times('ctx_run'), times('ctx_end')]).toEqual([12 + ENDED_TRIES, ENDED_TRIES])
    })
  }

  it('an answer that comes at a later try is taken', async () => {
    const projects = boardWith(TABLE)
    const late = item('Việc mới giao', { workers: [worker('ctx_a', false)] })
    places.set('|ctx_a', new SourceError('failed', 'made-up: not now'))
    await round(projects, [late])
    places.set('|ctx_a', null)
    clock += RETRY_MS
    await round(projects, [late])
    expect(projectOf(projects, late)).toBeNull()
    places.set('|ctx_a', inRepo('lich-tap'))
    clock += RETRY_MS
    await round(projects, [late])
    expect([projectOf(projects, late), asked]).toEqual(['Lịch tập', ['|ctx_a', '|ctx_a', '|ctx_a']])
  })

  it('a worker that never answers is asked once, holds nothing up, and the other cards are placed', async () => {
    const projects = boardWith(TABLE)
    places.set('|ctx_hang', 'hang')
    places.set('|ctx_ok', inRepo('lich-tap'))
    const items = [item('Treo', { workers: [worker('ctx_hang', false)] }), item('Chạy', { workers: [worker('ctx_ok')] }), item('Tưới cây', { repos: ['vuon-xanh'] })]
    for (let n = 0; n < 5; n++) {
      clock += RETRY_MS
      await round(projects, items)
    }
    // Still out: not asked a second time on top of the first.
    expect(asked).toEqual(['|ctx_hang', '|ctx_ok'])
    expect(projects.place(items.map((one) => ({ machine: null, item: one }))).of).toEqual([null, 'Lịch tập', 'Vườn Xanh'])
  })

  it('a worker of another machine is asked on that machine, and is not the worker of that handle here', async () => {
    const projects = boardWith(TABLE)
    places.set('|ctx_a', inRepo('vuon-xanh'))
    places.set('May Phu|ctx_a', inRepo('thu-vien-sach'))
    const [here, there] = [item('Ở máy này', { workers: [worker('ctx_a')] }), item('Ở máy phụ', { workers: [worker('ctx_a')] })]
    await round(projects, [here])
    expect(projectOf(projects, there, OTHER)).toBeNull() // known for this Mac only
    await round(projects, [there], OTHER)
    expect(asked).toEqual(['|ctx_a', 'May Phu|ctx_a'])
    expect([projectOf(projects, here), projectOf(projects, there, OTHER)]).toEqual(['Vườn Xanh', 'Thư viện sách'])
  })

  it('keeps a limited number of workers in mind: the one that was not needed for the longest time is forgotten, and asked again when it is back', async () => {
    const projects = boardWith(TABLE, { maxWorkers: 3 })
    const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((name) => {
      places.set(`|ctx_${name}`, inRepo('lich-tap'))
      return item(`Việc ${name}`, { workers: [worker(`ctx_${name}`)] })
    }) as [SourceItem, SourceItem, SourceItem, SourceItem, SourceItem]
    const known = (items: SourceItem[]) => projects.place(items.map((one) => ({ machine: null, item: one }))).of.map((name) => name !== null)

    await round(projects, [a, b, c])
    expect(asked).toEqual(['|ctx_a', '|ctx_b', '|ctx_c'])
    // c has left the board, d is new: c goes, though a and b were asked before it.
    await round(projects, [a, b, d])
    await round(projects, [a, b, d])
    expect(asked.slice(3)).toEqual(['|ctx_d'])
    expect(known([a, b, c, d])).toEqual([true, true, false, true])
    // e comes for b, and c is back: the two that are needed are kept, and c is asked again.
    await round(projects, [a, e, d])
    await round(projects, [a, c, d])
    expect(asked.slice(4)).toEqual(['|ctx_e', '|ctx_c'])
    expect(known([a, b, c, d, e])).toEqual([true, false, true, true, false])
  })
})
