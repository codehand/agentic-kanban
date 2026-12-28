/**
 * giao-ban.spec.ts — the Giao ban board in a real browser.
 *
 * The board's own server (server/src/giao-ban/http.ts) serves the page; the
 * data comes from a made-up snapshot that each test may change, the way a new
 * read of Orca would.
 *
 *  - five columns by status, each card with title, line, bot and project;
 *    the column that needs the owner is the highlighted one;
 *  - a long column keeps its extra cards behind '+N việc nữa';
 *  - 'Theo bot': one list, a row per bot; bots without work left behind one
 *    last row; a bot that was not read says so on its row and never looks like
 *    a bot without work (the list itself is held by the view by project,
 *    below: both views are drawn by one piece of code);
 *  - the page updates by itself, shows when the data was read, says plainly
 *    when it is old, and keeps it on screen when the board cannot be reached;
 *  - text with HTML in it is shown as text;
 *  - every request goes to the page's own origin and is a GET;
 *  - by status, on a phone (up to 640 px wide) the columns are below each other, what
 *    needs the owner first, in the page in the order they are seen, and the
 *    buttons are high enough for a finger;
 *  - wider, all columns are in one row; without room the board scrolls
 *    sideways inside itself and the page does not, the board keeps its place
 *    when new data comes, and the keyboard can reach and scroll it;
 *  - at each of these sizes, in light and dark, with and without work that
 *    needs the owner: no accessibility violation (axe, WCAG A/AA).
 *
 * What is inside a card (the second part of this file): a click, or Enter on
 * a card, opens it beside the board, on a phone over the whole screen; the
 * button, Esc and the browser's Back close it and the focus goes back to the
 * card; the top rows, 'Lịch sử' and 'Công cụ'; long text folded; one part per
 * worker and 'Xem các bước trước'; it refreshes itself and keeps the tab, the
 * place and what was opened; an item that leaves the board; a read that
 * fails; text as text and links only for http and https; the Markdown of a
 * note (bold, code, a link with its words) and what stays as written; the
 * same sizes, light and dark, with axe. The server's own detail code
 * (detail.ts) answers, on a made-up source.
 *
 * The runs of a tool on another machine (the third part): a card that links
 * to such runs has a first tab with the tool's name and opens on it; each
 * run with its state, what was asked, its own numbers, its steps while it is
 * at work and its log, older rounds folded; pieces of work numbered by when
 * they started; numbers that are not of now say so, and so does a card whose
 * numbers were never read; what the board does not know is "không rõ"; what
 * was asked is text and nothing more; the reader's tab stays. The server's
 * own code (runs.ts) picks the runs of a card, from a made-up other machine.
 *
 * The numbers of the items (the fourth part): every card shows the number of
 * its item, in both views and on top of the detail, '#54' on this Mac and
 * with a letter of the machine on another ('M127'); an item without a number
 * has a card without one; the number is text that a click selects whole, to
 * copy, and that opens nothing, while a click beside it and Enter still open
 * the card; it stays selected when the cards are built again; the longest
 * label stays inside its card. Which letters a machine gets is the server's
 * (board.test.ts); here they come with the made-up snapshot.
 *
 * The view by project (the fifth part): a third button after 'Theo bot',
 * pressed, kept in the address and reached by the keyboard like the other
 * two; one list as wide as the page, its cards in up to three columns, a row
 * per project that opens and closes, with
 * the number of its cards and how many have which status; first the projects
 * that need the owner, open at the start, then the others, each part in the
 * order the server gives and the cards without a project last; projects with
 * nothing left to do behind one last row; what the owner opened or closed
 * stays through a poll, another view and a reload, with and without the
 * browser's storage, and a card that newly needs the owner opens its project
 * once; every card of the board in exactly one project, in the order of a
 * bot's column, with its bot, its status and its number; a card opens as in
 * the other views; the other two views are what they were; the name of a project is text; a table
 * of projects that could not be read is said in this view only; three
 * buttons in one row at 360 px, light and dark, with axe. Which project a
 * card belongs to is the server's (projects.test.ts); here it comes with the
 * made-up snapshot.
 *
 * The address of the tab (the last part): '#bot' or '#project' put into the
 * address of the open page switches the tab, and so does going back to none;
 * after a click on a tab the browser's Back goes to the tab before; with a
 * card open Back closes the card first and the tab stays, whichever way the
 * tab was changed meanwhile; Forward, a reload and a page opened at an
 * address; an unknown '#…' is the first tab; open rows stay open.
 *
 * All names and titles are invented.
 *
 * Run, in the browser engine of Chrome and in that of an iPhone:
 *   npx playwright test tests/ui/giao-ban.spec.ts --browser=chromium
 *   npx playwright test tests/ui/giao-ban.spec.ts --browser=webkit
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBoardServer } from '../../server/src/giao-ban/http';
import type { BoardBot, BoardItem, BoardSnapshot } from '../../server/src/giao-ban/board';
import { createDetail, type DetailService } from '../../server/src/giao-ban/detail';
import { createRuns, type Runs } from '../../server/src/giao-ban/runs';
import { checkAnswer } from '../../server/src/giao-ban/runs-source';
import { madeUpRuns, runUrl, taskLink, type Row } from '../../server/test/giao-ban/made-up-runs';
import {
  SourceError,
  type DetailSource,
  type SourceDetail,
  type SourceEvent,
  type SourceStep,
  type SourceWorker,
  type SourceWorkerLog,
  type SourceWorkerState,
} from '../../server/src/giao-ban/source';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../giao-ban');
const NOW = Date.now();
const MINUTE = 60_000;

let serial = 0;
/** An item without a number, unless `over` gives one. */
function item(status: BoardItem['status'], title: string, over: Partial<BoardItem> = {}): BoardItem {
  serial += 1;
  const waitsFor = status === 'waiting' ? 'somebody' : null;
  return {
    id: `item-${serial}`, number: null, title, status, line: null, project: null, belongsTo: null,
    waitsFor, next: null, due: null, at: NOW - serial * MINUTE, ...over,
  };
}

/** A bot of this Mac, or of the machine `over` names: its numbers then stand after 'M', as for one other machine with that letter. */
function bot(name: string, items: BoardItem[], over: Partial<BoardBot> = {}): BoardBot {
  const machine = over.machine ?? null;
  const mark = machine === null ? '#' : 'M';
  return { key: JSON.stringify([machine ?? '', name]), name, machine, mark, readAt: NOW, stale: false, error: null, items, ...over };
}

/** The projects of the made-up table, in its order. */
const TABLE = ['Thư viện sách', 'Sổ tay nấu ăn'];

/** The sections as the server gives them: the projects of the table that have an item, in its order, then the others by name. */
function sectionsOf(bots: BoardBot[]): string[] {
  const used = new Set(bots.flatMap((b) => b.items.flatMap((i) => (i.belongsTo === null ? [] : [i.belongsTo]))));
  return [...TABLE.filter((name) => used.has(name)), ...[...used].filter((name) => !TABLE.includes(name)).sort()];
}

/** A group of waiting items as the server gives it, here in the order of the bots: the page does not show it yet. */
function waitingFor(bots: BoardBot[], group: 'somebody' | 'day'): BoardSnapshot['waiting']['day'] {
  return bots.flatMap((b) => b.items.flatMap((i) => (i.waitsFor === group ? [{ bot: b.key, id: i.id }] : [])));
}

function snapshotOf(bots: BoardBot[], over: Partial<BoardSnapshot> = {}): BoardSnapshot {
  return {
    now: NOW,
    pollMs: 30_000,
    state: 'ok',
    lastGoodAt: NOW,
    roster: { readAt: NOW, error: null },
    away: [],
    unknownStatus: 0,
    projects: { names: sectionsOf(bots), unread: null },
    waiting: { somebody: waitingFor(bots, 'somebody'), day: waitingFor(bots, 'day') },
    bots,
    ...over,
  };
}

/**
 * A board like a real morning: four bots, one of them on another machine, one without work.
 * Every item has its number but one, and the other machine has a 127 of its own. Two
 * projects are in the owner's table, under names of their own; one repository is not, and is
 * a project under its own name; one item has no project.
 */
function morning(): BoardBot[] {
  const cookbook = { project: 'so-tay-nau-an', belongsTo: 'Sổ tay nấu ăn' };
  const library = { project: 'thu-vien-sach', belongsTo: 'Thư viện sách' };
  return [
    bot('Mai', [
      item('needs_you', 'Chọn ảnh bìa cho sổ tay nấu ăn', { number: 54, line: 'Dùng ảnh tô phở hay ảnh mâm cơm?', ...cookbook }),
      item('in_progress', 'Thêm bộ lọc món chay', { number: 127, ...cookbook }),
      item('waiting', 'Dịch 40 công thức sang tiếng Anh', { number: 9, line: 'Đợi người dịch gửi lại bản sửa', ...cookbook }),
      item('done', 'Sửa lỗi sai đơn vị gam và thìa', { number: 48, ...cookbook }),
    ]),
    bot('Sen', [
      item('planned', 'Viết hướng dẫn cho thủ thư'),
      item('planned', 'Nhập 200 đầu sách thiếu nhi', { number: 61, ...library }),
      item('planned', 'In mã vạch cho kệ số 3', { number: 62, ...library }),
      item('planned', 'Nhắc hạn trả sách qua thư', { number: 63, ...library }),
      item('planned', 'Thống kê sách mượn theo tháng', { number: 64, ...library }),
      item('in_progress', 'Tìm sách theo tên tác giả', { number: 58, ...library }),
      item('done', 'Sửa lỗi trùng thẻ bạn đọc', { number: 40, ...library }),
    ]),
    bot('Cúc', []),
    bot('Lan Anh', [item('waiting', 'Đồng bộ lịch tập với đồng hồ', { number: 127, line: 'Đợi lượt chạy thử đêm nay', project: 'lich-tap', belongsTo: 'lich-tap' })], {
      machine: 'Máy phụ',
    }),
  ];
}

let server: Server;
let baseUrl: string;
let current: BoardSnapshot;

// ---- what is inside the items: a made-up source for the server's own detail code ----

/** By the title of the item: what is inside it, or the failure of its read. An item not named here is a plain one. */
let inside: Map<string, SourceDetail | SourceError>;
/** By the handle of the worker: its log and whether it runs, or the failure of their read. */
let logs: Map<string, SourceWorkerLog | SourceError>;
let states: Map<string, SourceWorkerState | SourceError>;
/** Every read the page caused. */
let reads: string[];

function insideOf(over: Partial<SourceDetail> = {}): SourceDetail {
  return {
    doneMeans: 'Xong khi có kết quả',
    description: null,
    asks: false,
    questionLine: null,
    wait: null,
    wakes: [],
    prs: [],
    urls: [],
    workers: [],
    events: [],
    eventsCut: false,
    ...over,
  };
}

let eventSerial = 0;
/** One entry of a history; each is a minute after the one before. */
function happened(kind: string, over: Partial<SourceEvent> = {}): SourceEvent {
  eventSerial += 1;
  return {
    id: `e${eventSerial}`,
    at: NOW - 3 * 60 * MINUTE + eventSerial * MINUTE,
    kind,
    actor: { kind: 'bot', botId: 'Mai' },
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
  };
}

function workerOf(ref: string, over: Partial<SourceWorker> = {}): SourceWorker {
  return { ref, ctx: ref, agent: 'claude', state: 'completed', startedAt: NOW - 90 * MINUTE, settledAt: NOW - 60 * MINUTE, pr: null, ...over };
}

/** Steps `from`..`to` of a made-up log, oldest first: a tool, then what the worker said about it. */
function stepsOf(from: number, to: number): SourceStep[] {
  return Array.from({ length: to - from + 1 }, (_, n): SourceStep => {
    const number = from + n;
    const at = NOW - 60 * MINUTE + number * 20_000;
    return number % 3 === 0
      ? { key: `step-${number}`, at, kind: 'say', tool: null, state: null, text: `Xong bước ${number}, làm tiếp bước sau.` }
      : { key: `step-${number}`, at, kind: 'tool', tool: number % 3 === 1 ? 'Bash' : 'Read', state: 'completed', text: number % 3 === 1 ? `Chạy kiểm thử lần ${number}` : `tep-${number}.ts` };
  });
}

const titleOf = (itemId: string) => current.bots.flatMap((b) => b.items).find((i) => i.id === itemId)?.title ?? '';

const source: DetailSource = {
  async showItem(_bot, itemId) {
    reads.push(`item ${titleOf(itemId)}`);
    const made = inside.get(titleOf(itemId)) ?? insideOf({ events: [happened('made', { to: 'planned' })] });
    if (made instanceof Error) throw made;
    return made;
  },
  async showWorker(_machine, ctx) {
    reads.push(`state ${ctx}`);
    const made = states.get(ctx) ?? { model: 'mo-hinh-thu-5', live: false, idleMs: null };
    if (made instanceof Error) throw made;
    return made;
  },
  async readWorker(_machine, ctx) {
    reads.push(`log ${ctx}`);
    const made = logs.get(ctx) ?? new SourceError('failed', 'made-up: not known', 'dispatch_not_found');
    if (made instanceof Error) throw made;
    return made;
  },
};

/** The server's detail code on the made-up source. Each test has its own: it keeps what it has read. */
function makeDetail(): DetailService {
  return createDetail({
    // An item is on the board when the snapshot of the moment shows it.
    board: {
      find(botKey, itemId) {
        const found = current.bots.find((b) => b.key === botKey);
        if (!found || !found.items.some((i) => i.id === itemId)) return null;
        return { bot: { id: found.name, name: found.name, machine: null }, names: new Map(current.bots.map((b) => [b.name, b.name])) };
      },
    },
    source,
    runs: runs ?? undefined,
    freshMs: 0, // every request of the page reads the made-up source: a test changes it and sees the page follow
    endedFreshMs: 0,
  });
}
let detail: DetailService;

// ---- the runs of a tool on another machine: a made-up one, read by the server's own code ----

/** The made-up day of the runs: its minute 60 is now, and that is when the made-up machine read its tool. */
const made = madeUpRuns(NOW - 60 * MINUTE);
/** What the made-up machine answers, or the failure of the read. */
let machine: Row | Error;
/** The numbers the board holds; null while no such machine is set, as on a board without that setting. */
let runs: Runs | null;
/** The clock of the board for these numbers; null for the real one. */
let runsClock: number | null;

/**
 * The board reads the made-up machine now, as it would every 30 s: `next` is
 * what the machine answers from here on. The first call is the setting itself.
 */
async function readMachine(next: Row | Error): Promise<void> {
  machine = next;
  if (!runs) {
    runs = createRuns({
      read: async () => {
        if (machine instanceof Error) throw machine;
        return checkAnswer(machine);
      },
      pollMs: 3_600_000,
      now: () => runsClock ?? Date.now(),
    });
    detail = makeDetail();
  }
  runs.stop();
  runs.start();
  await new Promise((done) => setImmediate(done));
}

async function startServer(port = 0): Promise<void> {
  server = await startBoardServer({
    port,
    webDir: WEB_DIR,
    snapshot: () => current,
    detail: { item: (...args) => detail.item(...args), worker: (...args) => detail.worker(...args) },
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stopServer(): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

test.beforeAll(() => startServer());
test.afterAll(() => stopServer());
test.beforeEach(() => {
  current = snapshotOf(morning());
  inside = new Map();
  logs = new Map();
  states = new Map();
  reads = [];
  runs?.stop();
  runs = null;
  runsClock = null;
  detail = makeDetail();
});

/** Make the page ask its server now instead of at its next 10 s poll. */
async function readNow(page: Page): Promise<void> {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

const column = (page: Page, id: string) => page.locator(`section.col[data-col="${id}"]`);
const visibleTitles = (page: Page, id: string) => column(page, id).locator('.card:visible h3').allTextContents();

const VIEW_BUTTONS = { status: 'Theo trạng thái', bot: 'Theo bot', project: 'Theo project' };

/**
 * Open the board in one of its three views, chosen with its button. (The
 * address of a view is the matter of the last part of this file.)
 */
async function show(page: Page, view: keyof typeof VIEW_BUTTONS): Promise<void> {
  await page.goto(baseUrl);
  const button = page.getByRole('button', { name: VIEW_BUTTONS[view] });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('section.col').first()).toBeVisible();
}

/** By bot and by project: the button that opens and closes one, by its name; the rows in sight; and all of them open. */
const row = (page: Page, name: string) => page.locator('.row', { has: page.locator('.name', { hasText: new RegExp(`^${name}( |$)`) }) });
const rowNames = (page: Page) => page.locator('.row:visible .name').evaluateAll((names) => names.map((name) => name.firstChild!.textContent!.trim()));
const openRows = (page: Page) => page.locator('.row[aria-expanded=true]:visible .name').evaluateAll((names) => names.map((name) => name.firstChild!.textContent!.trim()));
async function openAllRows(page: Page): Promise<void> {
  const closed = page.locator('.row[aria-expanded=false]:visible');
  while ((await closed.count()) > 0) await closed.first().click();
}

/** Accessibility violations of the page as it is now (axe, WCAG A/AA), one line each. */
async function violations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page })
    .options({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } })
    .analyze();
  return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

/** Where the columns are, in the order they have in the page, and how far the page and the board can scroll sideways. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const board = document.getElementById('board')!;
    const boxes = [...document.querySelectorAll('section.col')].map((col) => col.getBoundingClientRect());
    return {
      titles: [...document.querySelectorAll('section.col h2')].map((h2) => h2.firstChild!.textContent),
      lefts: boxes.map((box) => Math.round(box.left)),
      tops: boxes.map((box) => Math.round(box.top)),
      pageWidth: document.documentElement.scrollWidth,
      windowWidth: window.innerWidth,
      boardWidth: board.scrollWidth,
      boardRoom: board.clientWidth,
    };
  });
}

const rising = (numbers: number[]) => numbers.every((n, at) => at === 0 || n > numbers[at - 1]!);
const heights = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));

const ON_A_PHONE = ['Cần bạn', 'Đang làm', 'Đang đợi', 'Sắp làm', 'Xong 24 giờ'];
const IN_A_ROW = ['Sắp làm', 'Đang làm', 'Đang đợi', 'Cần bạn', 'Xong 24 giờ'];

/** Eight bots, one of them not read; with or without work that needs the owner. */
function eightBots(needsYou: boolean): BoardSnapshot {
  const bots = [
    ...morning(),
    bot('Vy', [item('waiting', 'Việc đọc từ hôm qua', { number: 33 })], { stale: true, error: 'timeout', readAt: NOW - 26 * 60 * MINUTE }),
    bot('Thu', [item('needs_you', 'Duyệt bản nháp thư mời', { number: 71, line: 'Gửi hôm nay hay sáng mai?' }), item('planned', 'Soạn danh sách khách', { number: 72 })]),
    bot('Hoa', [item('in_progress', 'Dọn kho ảnh cũ', { number: 15, project: 'kho-anh', belongsTo: 'kho-anh' })]),
    bot('Đào', [item('done', 'Đổi tên 300 tệp', { number: 16, project: 'kho-anh', belongsTo: 'kho-anh' })]),
  ];
  const kept = needsYou ? bots : bots.map((b) => ({ ...b, items: b.items.filter((i) => i.status !== 'needs_you') }));
  return snapshotOf(kept, { state: 'partial' });
}

test.describe('Giao ban board', () => {
  test('five columns by status, each card with its line, bot and project', async ({ page }) => {
    await page.goto(baseUrl);
    await expect(page.locator('section.col')).toHaveCount(5);
    await expect(page.locator('section.col h2')).toHaveText(['Sắp làm', 'Đang làm', 'Đang đợi', 'Cần bạn', 'Xong 24 giờ']);
    await expect(page.locator('section.col .count')).toHaveText(['5', '2', '2', '1', '2']);

    const asks = column(page, 'status:needs_you').locator('.card');
    await expect(asks).toHaveCount(1);
    await expect(asks.locator('h3')).toHaveText('Chọn ảnh bìa cho sổ tay nấu ăn');
    await expect(asks.locator('.line')).toHaveText('Dùng ảnh tô phở hay ảnh mâm cơm?');
    await expect(asks.locator('.who')).toHaveText('MMai · so-tay-nau-an#54'); // avatar letter + bot · project, then the number

    const waits = column(page, 'status:waiting').locator('.card');
    await expect(waits.locator('.line')).toHaveText(['Đợi người dịch gửi lại bản sửa', 'Đợi lượt chạy thử đêm nay']);
    // No project is known for this one: only the bot is named.
    await expect(column(page, 'status:planned').locator('.card', { hasText: 'Viết hướng dẫn cho thủ thư' }).locator('.who')).toHaveText('SSen');

    // The column that needs the owner is the highlighted one, and only that one.
    const borders = await page.locator('section.col').evaluateAll((cols) => cols.map((col) => getComputedStyle(col).borderTopColor));
    expect(new Set(borders).size).toBe(2);
    expect(borders.filter((colour) => colour === borders[3])).toHaveLength(1);

    // The day and the time of the last good read are on the page.
    await expect(page.locator('#today')).toHaveText(/^(Chủ Nhật|Thứ (Hai|Ba|Tư|Năm|Sáu|Bảy)) \d\d\/\d\d$/);
    await expect(page.locator('#read-at')).toHaveText(/^\d\d:\d\d:\d\d$/);
    await expect(page.locator('#problem')).toBeHidden();
  });

  test("a long column shows three cards and keeps the rest behind '+N việc nữa'", async ({ page }) => {
    await page.goto(baseUrl);
    const planned = column(page, 'status:planned');
    await expect(planned.locator('.card')).toHaveCount(5);
    expect(await visibleTitles(page, 'status:planned')).toHaveLength(3);

    const more = planned.locator('.more');
    await expect(more).toHaveText('+2 việc nữa');
    await more.click();
    expect(await visibleTitles(page, 'status:planned')).toHaveLength(5);
    await expect(more).toHaveText('Thu gọn');
    await expect(more).toHaveAttribute('aria-expanded', 'true');

    // It stays open when the board is drawn again with new data.
    current = snapshotOf([...morning(), bot('Vy', [item('planned', 'Việc mới của Vy')])]);
    await readNow(page);
    await expect(planned.locator('.card')).toHaveCount(6);
    expect(await visibleTitles(page, 'status:planned')).toHaveLength(6);

    // What needs the owner is never folded away.
    current = snapshotOf([bot('Mai', Array.from({ length: 6 }, (_, n) => item('needs_you', `Câu hỏi ${n + 1}`)))]);
    await readNow(page);
    await expect(column(page, 'status:needs_you').locator('.card:visible')).toHaveCount(6);
    await expect(column(page, 'status:needs_you').locator('.more')).toHaveCount(0);
  });

  test("'Theo bot': a row per bot; the ones without work left behind the last row; a bot that was not read never looks like one without work", async ({ page }) => {
    current = snapshotOf(
      [
        ...morning(),
        bot('Vy', [item('waiting', 'Việc đọc từ hôm qua')], { machine: 'Máy phụ', stale: true, error: 'timeout', readAt: NOW - 26 * 60 * MINUTE }),
        bot('Thu', [], { machine: 'Máy phụ', stale: true, error: 'failed', readAt: null }),
        bot('Hoa', [], { readAt: null }),
        bot('Mai', [item('planned', 'Việc của Mai ở máy phụ')], { machine: 'Máy phụ' }),
        bot('Đào', [item('done', 'Đổi tên 300 tệp')]),
        bot('Lụa', [item('done', 'Việc xong hôm qua')], { stale: true, error: 'failed', readAt: NOW - 5 * MINUTE }),
      ],
      { state: 'partial' },
    );
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await expect(page.getByRole('button', { name: 'Theo bot' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/#bot$/);

    // Two bots are called Mai: the machine tells them apart. The bots that were not read are in the list, with or without cards.
    const names = () => page.locator('.row:visible .name').allTextContents();
    expect(await names()).toEqual([
      'Mai (máy này) 3 việc', 'Sen 6 việc', 'Lan Anh máy Máy phụ 1 việc', 'Vy máy Máy phụ ', 'Thu máy Máy phụ ', 'Hoa ', 'Mai (Máy phụ) máy Máy phụ 1 việc', 'Lụa ', 'Không còn việc: 2 bot',
    ]);
    expect(await openRows(page)).toEqual(['Mai (máy này)']); // it has a card that needs the owner

    // The row: the coloured letter, the name, the number of cards not done, and the counts.
    const mai = page.locator('section.col').first();
    await expect(mai.locator('.row > .avatar')).toHaveText('M');
    await expect(mai.locator('.row .counts .st')).toHaveText(['1 Cần bạn', '1 Đang làm', '1 Đang đợi', '1 Xong 24 giờ']);
    await expect(mai.locator('.row')).toHaveAccessibleName('Mai (máy này) 3 việc 1 Cần bạn 1 Đang làm 1 Đang đợi 1 Xong 24 giờ');
    // Open: what needs the owner first, what is done last; the status is on the card.
    await expect(mai.locator('.card:visible h3')).toHaveText(['Chọn ảnh bìa cho sổ tay nấu ăn', 'Thêm bộ lọc món chay', 'Dịch 40 công thức sang tiếng Anh', 'Sửa lỗi sai đơn vị gam và thìa']);
    await expect(mai.locator('.card .who').first()).toHaveText('Cần bạn · so-tay-nau-an#54');
    await row(page, 'Sen').click();
    await expect(page.locator('section.col', { has: row(page, 'Sen') }).locator('.card:visible')).toHaveCount(7);
    await expect(page.locator('.more')).toHaveCount(0);

    // Not read this time: said on the closed row, with the time of the read its cards come from.
    const vy = row(page, 'Vy');
    await expect(vy).toHaveAttribute('aria-expanded', 'false');
    await expect(vy.locator('.note.warn')).toBeVisible();
    await expect(vy.locator('.note.warn')).toHaveText(/^Chưa đọc được \(hết thời gian chờ\)\. Dữ liệu cũ, đọc lúc \d\d\/\d\d \d\d:\d\d$/);
    await expect(vy.locator('.counts')).toHaveText('1 Đang đợi');
    await expect(vy.locator('.count')).toHaveCount(0); // the number it had is old too
    await vy.click();
    await expect(page.locator('section.col', { has: vy }).locator('.card.old:visible .who')).toHaveText('Đang đợidữ liệu cũ');
    // Its old cards are all done: still a bot that was not read.
    await expect(row(page, 'Lụa').locator('.note.warn')).toContainText('Dữ liệu cũ');

    // Never read: no '0', no 'Không có việc', closed or open.
    const thu = row(page, 'Thu');
    await expect(thu.locator('.note.warn')).toHaveText('Chưa đọc được lần nào (Orca báo lỗi)');
    await expect(row(page, 'Hoa').locator('.note')).toHaveText('Đang đọc…');
    await thu.click();
    const thuPart = page.locator('section.col', { has: thu });
    await expect(thuPart.locator('.inside')).toHaveText('Chưa có gì để hiện.');
    await expect(thuPart).not.toContainText('Không có việc');

    // Read, and nothing to do: behind the last row, a bot without cards and one whose cards are done.
    await row(page, 'Không còn việc: 2 bot').click();
    expect((await names()).slice(-3)).toEqual(['Không còn việc: 2 bot', 'Cúc 0 việc', 'Đào 0 việc']);
    await row(page, 'Cúc').click();
    await expect(page.locator('section.col', { has: page.locator('h2 > .row', { hasText: 'Cúc' }) }).last().locator('.inside')).toHaveText('Không có việc');
    await expect(row(page, 'Đào').locator('.counts')).toHaveText('1 Xong 24 giờ');
    expect(await violations(page)).toEqual([]);

    // The strip names the bots that were not read.
    await expect(page.locator('#problem')).toHaveText('Chưa đọc được 3 bot: Vy, Thu, Lụa. Việc của các bot này là dữ liệu cũ.');

    // Back to the status view: the old card is marked there too.
    await page.getByRole('button', { name: 'Theo trạng thái' }).click();
    await expect(page.locator('section.col')).toHaveCount(5);
    await expect(column(page, 'status:waiting').locator('.card.old .who')).toHaveText('VVydữ liệu cũ');

    // The view is in the address: a reload keeps it.
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await page.reload();
    await expect(page.locator('.rows > section.col')).toHaveCount(9);
    await expect(page.getByRole('button', { name: 'Theo bot' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('updates by itself within its own poll, without a reload', async ({ page }) => {
    await page.goto(baseUrl);
    await expect(page.locator('section.col')).toHaveCount(5);
    await page.evaluate(() => { (window as unknown as { loadedOnce: boolean }).loadedOnce = true; });

    current = snapshotOf(
      [...morning(), bot('Vy', [item('in_progress', 'Việc vừa bắt đầu', { project: 'lich-tap' })])],
      { lastGoodAt: NOW + 30_000 },
    );
    // No nudge here: the page's own timer (10 s) must bring it in.
    await expect(column(page, 'status:in_progress').locator('.card h3')).toContainText(['Việc vừa bắt đầu'], { timeout: 15_000 });
    await expect(column(page, 'status:in_progress').locator('.count')).toHaveText('3');
    expect(await page.evaluate(() => (window as unknown as { loadedOnce?: boolean }).loadedOnce)).toBe(true); // same document

    // A bot that is new in Orca has its row without a reload too.
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await expect(page.locator('section.col h2')).toContainText(['Vy']);
  });

  test('says plainly when the data is old, and keeps it on screen', async ({ page }) => {
    await page.goto(baseUrl);
    await expect(page.locator('.card')).toHaveCount(12);
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');

    // Orca cannot be read: every bot keeps its last items.
    const readAt = NOW - 10 * MINUTE;
    current = snapshotOf(morning().map((b) => ({ ...b, stale: true, error: 'failed' as const, readAt })), {
      state: 'old',
      lastGoodAt: readAt,
      roster: { readAt, error: 'failed' },
    });
    await readNow(page);
    await expect(page.locator('#problem')).toHaveText(
      'Không đọc được Orca. Dữ liệu dưới đây là của lần đọc cuối và đã cũ. Bảng tự thử lại sau mỗi 30 giây.',
    );
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'old');
    const expected = new Date(readAt);
    const hhmm = `${String(expected.getHours()).padStart(2, '0')}:${String(expected.getMinutes()).padStart(2, '0')}`;
    await expect(page.locator('#read-at')).toContainText(hhmm);
    await expect(page.locator('.card')).toHaveCount(12);
    await expect(page.locator('.card.old')).toHaveCount(12);

    // Orca is back.
    current = snapshotOf(morning());
    await readNow(page);
    await expect(page.locator('#problem')).toBeHidden();
    await expect(page.locator('.card.old')).toHaveCount(0);
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');
  });

  test('started before Orca: says so, and fills in when Orca answers', async ({ page }) => {
    current = snapshotOf([], { state: 'never', lastGoodAt: null, roster: { readAt: null, error: 'failed' } });
    await page.goto(baseUrl);
    await expect(page.locator('#problem')).toHaveText('Chưa đọc được Orca; có thể Orca chưa chạy. Bảng tự thử lại sau mỗi 30 giây.');
    await expect(page.locator('#read-at')).toHaveText('chưa có');

    current = snapshotOf(morning());
    await readNow(page);
    await expect(page.locator('.card')).toHaveCount(12);
    await expect(page.locator('#problem')).toBeHidden();
  });

  test('a machine that is away and items the board cannot place are named', async ({ page }) => {
    current = snapshotOf(morning(), { away: ['Máy xa'], unknownStatus: 2 });
    await page.goto(baseUrl);
    await expect(page.locator('#problem')).toHaveText(
      'Máy không kết nối được: Máy xa. 2 việc có trạng thái bảng chưa biết nên không hiện.',
    );
  });

  test('when the board itself cannot be reached, the last data stays and is called old', async ({ page }) => {
    const port = Number(new URL(baseUrl).port);
    await page.goto(baseUrl);
    await expect(page.locator('.card')).toHaveCount(12);

    await stopServer();
    try {
      await readNow(page);
      await expect(page.locator('#problem')).toHaveText(
        'Mất kết nối với bảng trên máy Mac. Dữ liệu dưới đây là của lần đọc cuối và đã cũ. Trang tự thử lại.',
      );
      await expect(page.locator('#strip')).toHaveAttribute('data-state', 'lost');
      await expect(page.locator('.card')).toHaveCount(12);
      await expect(page.locator('#read-at')).toHaveText(/^\d\d:\d\d:\d\d$/);
    } finally {
      await startServer(port);
    }
    await readNow(page);
    await expect(page.locator('#problem')).toBeHidden();
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');
  });

  test('text with HTML in it is shown as text', async ({ page }) => {
    const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script><b>đậm</b>';
    current = snapshotOf(
      [
        bot(hostile, [item('waiting', hostile, { number: 7, line: hostile, project: hostile, belongsTo: hostile })], { machine: hostile, mark: hostile, stale: true, error: 'failed' }),
        bot(hostile, [], { key: 'other' }),
      ],
      { state: 'partial', away: [hostile] },
    );
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });

    for (const view of ['status', 'bot', 'project'] as const) {
      await show(page, view);
      // By bot: the bot that was not read, the last row, and behind it the bot without cards.
      await expect(page.locator('section.col')).toHaveCount({ status: 5, bot: 3, project: 1 }[view]);
      // The name of a project is the heading of its section: as text.
      if (view === 'project') await expect(page.locator('section.col h2 .name')).toHaveText(hostile + ' 1 việc');
      if (view === 'bot') await expect(page.locator('.row .name').first()).toContainText(`${hostile} (${hostile}) máy ${hostile}`);
      if (view !== 'status') await openAllRows(page);
      await expect(page.locator('.card h3')).toHaveText(hostile);
      await expect(page.locator('.card .line')).toHaveText(hostile);
      await expect(page.locator('.card .who')).toContainText(hostile);
      await expect(page.locator('.card .num')).toHaveText(hostile + '7');
      await expect(page.locator('#problem')).toContainText(hostile);
      expect(await page.locator('#board img, #board script, #board b, #strip img, #strip script, #strip b').count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
    }
    expect(dialogs).toEqual([]);
  });

  test('every request is a GET to the page\'s own origin, and nothing is blocked or failing', async ({ page }) => {
    const requests: string[] = [];
    const problems: string[] = [];
    page.on('request', (request) => requests.push(`${request.method()} ${request.url()}`));
    page.on('console', (message) => {
      // A browser may ask for a favicon by itself; the board has none, and that 404 is not the page's doing.
      if (message.location().url.endsWith('/favicon.ico')) return;
      if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
    });
    page.on('pageerror', (error) => problems.push(String(error)));

    await page.goto(baseUrl);
    await expect(page.locator('.card')).toHaveCount(12);
    await column(page, 'status:planned').locator('.more').click(); // '+N việc nữa'
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await row(page, 'Sen').click();
    await page.getByRole('button', { name: 'Theo project' }).click();
    await expect(page.locator('section.col')).toHaveCount(4);
    await row(page, 'Thư viện sách').click();
    await page.getByRole('button', { name: 'Mở hết' }).click();
    await page.getByRole('button', { name: 'Theo trạng thái' }).click();
    await readNow(page);
    await expect(page.locator('.card')).toHaveCount(12);

    const allowed = new Set(['/', '/board.css', '/board.js', '/api/board', '/favicon.ico'].map((p) => `GET ${baseUrl}${p}`));
    expect(requests.filter((request) => !allowed.has(request))).toEqual([]);
    expect(requests).toContain(`GET ${baseUrl}/api/board`);
    expect(problems).toEqual([]);
  });

  // ---- sizes: two phones upright, a phone on its side, a small and a large window ----

  /** By bot and by project, at every width: one list, with everything closed but what needs the owner, and with everything open. */
  async function oneList(page: Page, view: 'bot' | 'project', needsYou: boolean, touch: boolean): Promise<void> {
    await show(page, view);
    const last = 'Không còn việc: 2 bot';
    expect(await rowNames(page)).toEqual({
      bot: needsYou ? ['Mai', 'Thu', 'Sen', 'Lan Anh', 'Vy', 'Hoa', last] : ['Mai', 'Sen', 'Lan Anh', 'Vy', 'Thu', 'Hoa', last],
      project: needsYou ? ['Sổ tay nấu ăn', 'Chưa có project', 'Thư viện sách', 'kho-anh', 'lich-tap'] : ['Thư viện sách', 'Sổ tay nấu ăn', 'kho-anh', 'lich-tap', 'Chưa có project'],
    }[view]);
    expect(await openRows(page)).toEqual(!needsYou ? [] : view === 'bot' ? ['Mai', 'Thu'] : ['Sổ tay nấu ăn', 'Chưa có project']);
    for (const open of [false, true]) {
      if (open) await page.getByRole('button', { name: 'Mở hết' }).click();
      const seen = await layout(page);
      expect(rising(seen.tops.filter((top) => top > 0))).toBe(true); // 0: behind the closed last row
      expect(new Set(seen.lefts.filter((left) => left > 0)).size).toBe(1);
      expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
      expect(seen.boardWidth).toBeLessThanOrEqual(seen.boardRoom);
      // Every row is as wide as the page; how the cards of an open one stand is a test of its own, by project.
      const wide = await page.evaluate(() => {
        const board = document.getElementById('board')!;
        const style = getComputedStyle(board);
        const room = board.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return { room, rows: [...document.querySelectorAll('.rows > section.col')].map((col) => col.getBoundingClientRect().width) };
      });
      expect(wide.rows).toEqual(wide.rows.map(() => wide.room));
      for (const px of await heights(page, '.row:visible')) expect(px).toBeGreaterThanOrEqual(44);
      if (touch) for (const px of await heights(page, '.all')) expect(px).toBeGreaterThanOrEqual(44);
      expect(await outOfPlace(page)).toEqual({ numbers: 0, cards: 0, squeezed: 0 });
      expect(await violations(page)).toEqual([]);
    }
  }

  for (const [width, height] of [[440, 956], [390, 844]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const needsYou of [true, false]) {
        test(`phone ${width}x${height}, ${scheme}, ${needsYou ? 'with' : 'without'} work in Cần bạn: columns and lists below each other, what needs the owner first`, async ({ browser }) => {
          const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: true });
          const page = await context.newPage();
          current = eightBots(needsYou);
          try {
            await show(page, 'status');
            const seen = await layout(page);
            // In the page in the order they are seen: one below the other, the column of the owner first.
            expect(seen.titles).toEqual(ON_A_PHONE);
            expect(rising(seen.tops)).toBe(true);
            expect(new Set(seen.lefts).size).toBe(1);
            // Nothing scrolls sideways, neither the page nor the board.
            expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
            expect(seen.boardWidth).toBeLessThanOrEqual(seen.boardRoom);

            const asks = column(page, 'status:needs_you');
            await expect(asks.locator('.count')).toHaveText(needsYou ? '2' : '0');
            if (!needsYou) await expect(asks.locator('.note')).toHaveText('Không có việc');

            // High enough for a finger: the view switch and '+N việc nữa'.
            await expect(column(page, 'status:planned').locator('.more')).toHaveText('+3 việc nữa');
            for (const px of [...(await heights(page, '.views button')), ...(await heights(page, '.more'))]) {
              expect(px).toBeGreaterThanOrEqual(44);
            }
            expect(await violations(page)).toEqual([]);

            await oneList(page, 'bot', needsYou, true);
            await oneList(page, 'project', needsYou, true);

            // Dark is really dark, light really light.
            const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
            expect(background).toBe(scheme === 'dark' ? 'rgb(14, 15, 19)' : 'rgb(245, 246, 248)');
          } finally {
            await context.close();
          }
        });
      }
    }
  }

  // [width, height, a touch screen]
  for (const [width, height, touch] of [[956, 440, true], [1100, 800, false], [1920, 1080, false]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const needsYou of [true, false]) {
        test(`${width}x${height}, ${scheme}, ${needsYou ? 'with' : 'without'} work in Cần bạn: all columns in one row, and only the board scrolls sideways; bots and projects in one list`, async ({ browser }) => {
          const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch });
          const page = await context.newPage();
          current = eightBots(needsYou);
          try {
            await show(page, 'status');
            const seen = await layout(page);
            expect(seen.titles).toEqual(IN_A_ROW);
            // One row, in the page from left to right.
            expect(new Set(seen.tops).size).toBe(1);
            expect(rising(seen.lefts)).toBe(true);
            expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
            // Five columns need 1138 px: with less the board scrolls, with more it does not.
            if (width < 1138) expect(seen.boardWidth).toBeGreaterThan(seen.boardRoom);
            else expect(seen.boardWidth).toBe(seen.boardRoom);
            await expect(column(page, 'status:needs_you').locator('.count')).toHaveText(needsYou ? '2' : '0');
            expect(await violations(page)).toEqual([]);

            await oneList(page, 'bot', needsYou, touch);
            await oneList(page, 'project', needsYou, touch);

            // A phone on its side is wide, and still used with a finger.
            if (touch) {
              for (const px of [...(await heights(page, '.views button')), ...(await heights(page, '.more'))]) {
                expect(px).toBeGreaterThanOrEqual(44);
              }
            }
          } finally {
            await context.close();
          }
        });
      }
    }
  }

  test('the columns change their order in the page at 640 px, and when a phone is turned', async ({ page }) => {
    await page.setViewportSize({ width: 440, height: 956 });
    await show(page, 'status');
    expect((await layout(page)).titles).toEqual(ON_A_PHONE);

    // Turned on its side: one row, in the order of a wide screen; the page is not loaded again.
    await page.evaluate(() => { (window as unknown as { loadedOnce: boolean }).loadedOnce = true; });
    await page.setViewportSize({ width: 956, height: 440 });
    await expect(page.locator('section.col h2').first()).toHaveText('Sắp làm');
    let seen = await layout(page);
    expect(seen.titles).toEqual(IN_A_ROW);
    expect(new Set(seen.tops).size).toBe(1);

    await page.setViewportSize({ width: 440, height: 956 });
    await expect(page.locator('section.col h2').first()).toHaveText('Cần bạn');
    expect((await layout(page)).titles).toEqual(ON_A_PHONE);

    // The last width of a phone and the first of a wide screen: the order and the layout change together.
    await page.setViewportSize({ width: 640, height: 800 });
    await expect(page.locator('section.col h2').first()).toHaveText('Cần bạn');
    seen = await layout(page);
    expect([seen.titles, new Set(seen.lefts).size, rising(seen.tops)]).toEqual([ON_A_PHONE, 1, true]);
    await page.setViewportSize({ width: 641, height: 800 });
    await expect(page.locator('section.col h2').first()).toHaveText('Sắp làm');
    seen = await layout(page);
    expect([seen.titles, new Set(seen.tops).size, rising(seen.lefts)]).toEqual([IN_A_ROW, 1, true]);
    expect(await page.evaluate(() => (window as unknown as { loadedOnce?: boolean }).loadedOnce)).toBe(true);
  });

  test('the board keeps its place when new data comes', async ({ page }) => {
    const scrolled = () => page.evaluate(() => [document.getElementById('board')!.scrollLeft, Math.round(window.scrollY)]);

    // Wide: scrolled sideways inside the board.
    await page.setViewportSize({ width: 700, height: 800 });
    current = eightBots(true);
    await show(page, 'status');
    await page.evaluate(() => { document.getElementById('board')!.scrollLeft = 400; });
    expect(await scrolled()).toEqual([400, 0]);
    current = snapshotOf([...eightBots(true).bots, bot('Mận', [item('planned', 'Việc vừa thêm')])]);
    await readNow(page);
    await expect(page.locator('.card h3', { hasText: 'Việc vừa thêm' })).toHaveCount(1); // drawn again
    expect(await scrolled()).toEqual([400, 0]);

    // Another view and back: it starts at the first column.
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await page.getByRole('button', { name: 'Theo trạng thái' }).click();
    await expect(page.locator('section.col')).toHaveCount(5);
    expect(await scrolled()).toEqual([0, 0]);

    // Phone: scrolled down the page.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('section.col h2').first()).toHaveText('Cần bạn');
    await page.evaluate(() => window.scrollTo(0, 700));
    expect(await scrolled()).toEqual([0, 700]);
    current = snapshotOf([...eightBots(true).bots, bot('Mận', [item('done', 'Việc vừa xong')])]);
    await readNow(page);
    await expect(page.locator('.card h3', { hasText: 'Việc vừa xong' })).toHaveCount(1);
    expect(await scrolled()).toEqual([0, 700]);
  });

  test('the keyboard reaches the board and scrolls it sideways', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 800 });
    current = eightBots(true);
    await show(page, 'status');
    const board = page.locator('#board');

    // After the view switch, the next stop of the Tab key is the board itself.
    await page.getByRole('button', { name: 'Theo project' }).focus();
    await page.keyboard.press('Tab');
    await expect(board).toBeFocused();
    await expect(board).toHaveAccessibleName('Bảng giao ban');
    // The focus is shown.
    expect(await board.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('solid');

    await page.keyboard.down('ArrowRight');
    await expect.poll(() => board.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
    await page.keyboard.up('ArrowRight');
    expect(await page.evaluate(() => window.scrollX)).toBe(0); // the board moved, not the page
  });
});

// ---- what is inside a card ----

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const FILTER = 'Thêm bộ lọc món chay'; // an item of Mai, in 'Đang làm'
const COVER = 'Chọn ảnh bìa cho sổ tay nấu ăn'; // an item of Mai, in 'Cần bạn'
const SEARCH = 'Tìm sách theo tên tác giả'; // an item of Sen, in 'Đang làm'

/** An item with everything in it: two workers, a pull request, a link, and a history of every kind. */
function filterWork(): SourceDetail {
  return insideOf({
    doneMeans: 'Xong khi lọc được món chay trên điện thoại và pull request đã được gộp.',
    description: 'Bộ lọc nằm ở đầu trang công thức, cạnh ô tìm kiếm.',
    prs: [{ repo: 'ban-be/so-tay-nau-an', number: 12, url: 'https://example.org/ban-be/so-tay-nau-an/pull/12', title: 'Thêm bộ lọc món chay', state: 'open', checks: 'success', review: null }],
    urls: ['https://example.org/so-tay/ban-ve-bo-loc'],
    workers: [workerOf('w-cu'), workerOf('w-moi', { state: 'working', startedAt: NOW - 20 * MINUTE, settledAt: null })],
    events: [
      happened('made', { to: 'planned' }),
      happened('linked', { links: [{ kind: 'worker', text: null }] }),
      happened('status', { from: 'planned', to: 'in_progress' }),
      happened('commented', { text: 'Đã thêm nút lọc; còn thiếu ảnh cho nút.', images: 2 }),
      happened('status', { from: 'in_progress', to: 'waiting', text: 'Đợi bản dựng đêm nay' }),
      happened('wait_ended', { actor: { kind: 'orca', botId: null }, wait: { name: 'Xem lại bản dựng', ending: 'deadline' } }),
      happened('status', { from: 'waiting', to: 'in_progress', actor: { kind: 'owner', botId: null } }),
      happened('edited', { fields: [{ name: 'doneMeans', to: 'Xong khi lọc được món chay trên điện thoại.' }] }),
    ],
  });
}

/** `filterWork` with its two workers: the old one has ended, the new one runs and has a long log. */
function withFilterWork(): void {
  inside.set(FILTER, filterWork());
  states.set('w-moi', { model: 'mo-hinh-thu-5', live: true, idleMs: 2 * MINUTE });
  logs.set('w-moi', { steps: stepsOf(1, 50), omitted: true, live: true });
  logs.set('w-cu', { steps: stepsOf(1, 4), omitted: false, live: false });
}

/** A long run that is done and merged: six rounds, 73 minutes, sent back once. Made-up task 1. */
function longRun(): Row {
  const { at, round, run } = made;
  return run(1, {
    title: 'Today the search finds no author whose name has a mark above a letter',
    round: 6,
    startedAt: at(-15),
    finishedAt: at(58),
    costUsd: 8.4,
    criteria: { pass: 4, total: 4 },
    log: [
      { at: at(59), kind: 'merged' },
      { at: at(58), kind: 'approved', by: 'ana' },
      round(6, 55, { criteria: { pass: 4, total: 4 }, findings: 1, next: 'approval' }),
      { at: at(47), kind: 'rejected', by: 'ana' },
      round(5, 41, { criteria: { pass: 4, total: 4 }, next: 'approval' }),
      round(4, 31, { criteria: { pass: 4, total: 4 } }),
      round(3, 22, { criteria: { pass: 3, total: 4 }, stopped: 'judge', findings: null }),
      round(2, 12, { criteria: null, stopped: 'test', findings: null }),
      round(1, 2, { criteria: { pass: 4, total: 4 }, findings: 3 }),
      { at: at(-15), kind: 'started' },
    ],
  });
}

/** The runs of the card SEARCH: one at work (task 2), the long one (task 1) and an earlier try of it that was given up. */
async function withRunsOfSearch(): Promise<void> {
  const { at, run, running, answer } = made;
  inside.set(SEARCH, insideOf({
    doneMeans: 'Xong khi tìm được sách theo tên tác giả, có dấu hay không dấu.',
    urls: [taskLink(1), 'https://example.org/thu-vien/ban-ve', taskLink(2)],
    events: [
      happened('made', { to: 'planned', actor: { kind: 'bot', botId: 'Sen' } }),
      happened('linked', { actor: { kind: 'bot', botId: 'Sen' }, links: [{ kind: 'url', text: taskLink(1) }, { kind: 'url', text: taskLink(2) }] }),
      happened('status', { actor: { kind: 'bot', botId: 'Sen' }, from: 'planned', to: 'in_progress', text: 'lò rèn đang chạy việc 2' }),
    ],
  }));
  await readMachine(answer([
    running(3, 'code', 59, { task: made.run(2).task, title: 'Today the list of authors is sorted without regard to marks' }),
    longRun(),
    run(4, { task: made.run(1).task, title: 'Today the search finds no author whose name has a mark above a letter', state: 'cancelled', merge: null, reason: 'expired', round: 1, startedAt: at(-40), finishedAt: at(-30), costUsd: 0.4, criteria: null, url: runUrl(4), log: [{ at: at(-30), kind: 'cancelled' }, { at: at(-40), kind: 'started' }] }),
  ]));
}

/** The card of an item, also one inside a closed project. */
const cardOf = (page: Page, title: string) => page.locator('.card', { has: page.getByRole('button', { name: title, exact: true, includeHidden: true }) });
const panel = (page: Page) => page.locator('#detail');
const historyRows = (page: Page) => page.locator('#panel-history .log > li');
const fact = (page: Page, label: string) =>
  page.locator('#detail-facts dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');
const workerPart = (page: Page, nth: number) => page.locator('#panel-tools section.worker').nth(nth);

async function openCard(page: Page, title: string): Promise<void> {
  await cardOf(page, title).getByRole('button', { name: title, exact: true }).click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#detail-title')).toHaveText(title);
  await expect(page.locator('#detail-problem')).toBeHidden(); // read
}

/** Where the detail and the board are, and whether the page can scroll sideways. */
async function places(page: Page) {
  return page.evaluate(() => {
    const box = (id: string) => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    };
    return {
      detail: box('detail'),
      board: box('board'),
      window: { width: window.innerWidth, height: window.innerHeight },
      pageWidth: document.documentElement.scrollWidth,
      boardInert: document.getElementById('board')!.inert,
    };
  });
}

test.describe('Giao ban board: what is inside a card', () => {
  test('a click on a card opens it beside the board: status, bot, project, title, and the rows about it', async ({ page }) => {
    withFilterWork();
    await page.goto(baseUrl);
    await expect(panel(page)).toBeHidden();
    await openCard(page, FILTER);

    await expect(page.locator('#detail-meta')).toHaveText('#127Đang làmMai · so-tay-nau-an');
    await expect(page.locator('#detail-facts dt')).toHaveText(['Xong khi', 'Mô tả', 'Worker', 'Liên kết']);
    await expect(fact(page, 'Xong khi')).toHaveText('Xong khi lọc được món chay trên điện thoại và pull request đã được gộp.');
    await expect(fact(page, 'Mô tả')).toHaveText('Bộ lọc nằm ở đầu trang công thức, cạnh ô tìm kiếm.');
    // The newest worker first.
    await expect(fact(page, 'Worker').locator('p')).toHaveText([
      'Worker 2: Đang chạy, bước gần nhất 2 phút trước',
      `Worker 1: Đã xong lúc ${hhmm(NOW - 60 * MINUTE)}`,
    ]);
    const links = fact(page, 'Liên kết');
    await expect(links.locator('p').first()).toHaveText('Pull request 12, ban-be/so-tay-nau-an, đang mở, kiểm tra tự động đạtThêm bộ lọc món chay');
    await expect(links.getByRole('link', { name: 'Pull request 12' })).toHaveAttribute('href', 'https://example.org/ban-be/so-tay-nau-an/pull/12');
    await expect(links.getByRole('link', { name: 'example.org/so-tay/ban-ve-bo-loc' })).toHaveAttribute('href', 'https://example.org/so-tay/ban-ve-bo-loc');
    for (const link of await links.getByRole('link').all()) {
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      await expect(link).toHaveAttribute('target', '_blank');
    }

    // The board is still there, left of the detail, and the open card is marked.
    const seen = await places(page);
    expect(seen.detail.right).toBe(seen.window.width);
    expect(seen.detail.top).toBe(0);
    expect(seen.detail.bottom).toBe(seen.window.height);
    expect(seen.board.right).toBeLessThanOrEqual(seen.detail.left);
    expect(seen.boardInert).toBe(false);
    expect(seen.pageWidth).toBeLessThanOrEqual(seen.window.width);
    await expect(page.locator('section.col')).toHaveCount(5);
    await expect(page.locator('.card.current h3')).toHaveText([FILTER]);
    await expect(cardOf(page, FILTER).getByRole('button')).toHaveAttribute('aria-expanded', 'true');

    // Another card: the detail changes to it. The button closes it, and the focus is back on that card.
    await openCard(page, 'Viết hướng dẫn cho thủ thư');
    await expect(page.locator('#detail-meta')).toHaveText('Sắp làmSen');
    await expect(page.locator('#detail-facts dt')).toHaveText(['Xong khi']);
    await expect(page.locator('.card.current h3')).toHaveText(['Viết hướng dẫn cho thủ thư']);
    await page.getByRole('button', { name: 'Đóng' }).click();
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('.card.current')).toHaveCount(0);
    await expect(cardOf(page, 'Viết hướng dẫn cho thủ thư').getByRole('button')).toBeFocused();
    expect((await places(page)).board.right).toBeGreaterThan(seen.board.right); // the board has its room back
  });

  test("'Lịch sử': newest first, who did what and when, with notes and answers", async ({ page }) => {
    withFilterWork();
    await page.goto(baseUrl);
    await openCard(page, FILTER);

    await expect(page.getByRole('tab', { name: 'Lịch sử' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#panel-tools')).toBeHidden();
    const events = filterWork().events.length;
    await expect(historyRows(page)).toHaveCount(events);
    await expect(historyRows(page).locator('.what')).toHaveText([
      'Mai sửa điều kiện xong',
      'Bạn chuyển sang Đang làm',
      'Hết giờ hẹn “Xem lại bản dựng”',
      'Mai chuyển sang Đang đợi',
      'Mai ghi chú',
      'Mai chuyển sang Đang làm',
      'Mai giao cho một worker',
      'Mai tạo việc',
    ]);
    await expect(historyRows(page).nth(0).locator('.body')).toHaveText('Xong khi lọc được món chay trên điện thoại.');
    await expect(historyRows(page).nth(3).locator('.body')).toHaveText('Đợi bản dựng đêm nay');
    // Pictures: how many, never the pictures.
    await expect(historyRows(page).nth(4)).toContainText('Đã thêm nút lọc; còn thiếu ảnh cho nút.');
    await expect(historyRows(page).nth(4).locator('.sub')).toHaveText('Kèm 2 ảnh (xem trong Orca)');
    expect(await panel(page).locator('img').count()).toBe(0);
    // Each row has its time; the rows go back in time.
    const times = await historyRows(page).locator('time').evaluateAll((nodes) => nodes.map((node) => Date.parse((node as HTMLTimeElement).dateTime)));
    expect(times.every((at, n) => n === 0 || at < times[n - 1]!)).toBe(true);
    await expect(historyRows(page).locator('time').first()).toHaveText(/^\d\d:\d\d$/);
    // The status in a row has the colour of its column.
    await expect(historyRows(page).nth(3).locator('.st .dot')).toHaveAttribute('data-status', 'waiting');
  });

  test('an entry that links several things names each kind once, with how many', async ({ page }) => {
    const address = (n: number) => ({ kind: 'url' as const, text: `https://example.org/tai-lieu/${n}` });
    inside.set(FILTER, insideOf({
      events: [
        happened('made', {
          to: 'planned',
          links: [
            { kind: 'worker', text: null }, { kind: 'pr', text: 'ban-be/so-tay#12' }, address(1), { kind: 'worker', text: null },
            { kind: 'timer', text: 'Xem lại một lần' }, { kind: 'other', text: null }, { kind: 'timer', text: 'Xem lại một lần' },
          ],
        }),
        happened('linked', { links: [1, 2, 3, 4, 5, 6].map(address) }),
        happened('linked', { links: [address(7)] }),
      ],
    }));
    await page.goto(baseUrl);
    await openCard(page, FILTER);
    await expect(historyRows(page).locator('.what')).toHaveText([
      'Mai gắn một liên kết',
      'Mai gắn 6 liên kết',
      // In the order they come: the workers, the pull request, the other links, and each timer by its name.
      'Mai tạo việc, giao cho 2 worker, gắn pull request ban-be/so-tay#12, gắn 2 liên kết, đặt hẹn giờ “Xem lại một lần”, đặt hẹn giờ “Xem lại một lần”',
    ]);
    // Each address is still there to open, under the sentence.
    await expect(historyRows(page).nth(1).getByRole('link')).toHaveText([1, 2, 3, 4, 5, 6].map((n) => `example.org/tai-lieu/${n}`));
  });

  test('a question to the owner is shown with its options, to read only', async ({ page }) => {
    const asked = happened('commented', { ask: { context: null, questions: [] }, text: 'Tôi cần bạn chọn ảnh bìa.' });
    const answered = happened('commented', { ask: { context: null, questions: [] }, text: 'Câu hỏi hôm qua' });
    inside.set(COVER, insideOf({
      asks: true,
      questionLine: 'Dùng ảnh tô phở hay ảnh mâm cơm?',
      wait: { text: 'Đợi bạn chọn ảnh', at: NOW - 30 * MINUTE },
      // Orca keeps a timer that has run as on, with its old time: the soonest that is still ahead is shown.
      wakes: [NOW + 3 * 60 * MINUTE, NOW - 25 * MINUTE, NOW + 45 * MINUTE],
      events: [
        answered,
        happened('commented', { answers: answered.id, text: 'Ảnh mâm cơm', actor: { kind: 'owner', botId: null } }),
        {
          ...asked,
          ask: {
            context: 'Hai ảnh đều đủ nét để in bìa.',
            questions: [
              { prompt: 'Dùng ảnh nào làm bìa?', options: [{ label: 'Tô phở', detail: 'Nền sáng, hợp với chữ đậm' }, { label: 'Mâm cơm', detail: null }], recommended: 0 },
              { prompt: 'Có in tên tác giả không?', options: [], recommended: null },
            ],
          },
        },
        happened('status', { from: 'in_progress', to: 'needs_you' }),
      ],
    }));
    await page.goto(baseUrl);
    await openCard(page, COVER);

    await expect(page.locator('#detail-meta')).toHaveText('#54Cần bạnMai · so-tay-nau-an');
    const question = fact(page, 'Cần bạn trả lời');
    await expect(question.locator('.body')).toHaveText('Hai ảnh đều đủ nét để in bìa.');
    await expect(question.locator('.ask')).toHaveText(['Dùng ảnh nào làm bìa?', 'Có in tên tác giả không?']);
    await expect(question.locator('.options li')).toHaveText(['Tô phở (bot đề xuất)Nền sáng, hợp với chữ đậm', 'Mâm cơm']);
    await expect(question.locator('p').last()).toHaveText('Trả lời trong Orca.');
    // Nothing here answers: no field to type in, no button, no link.
    expect(await question.locator('button, input, textarea, select, a, [contenteditable]').count()).toBe(0);

    await expect(fact(page, 'Đang đợi').locator('p')).toHaveText([
      'Đợi bạn chọn ảnh',
      `Đợi từ ${hhmm(NOW - 30 * MINUTE)}`,
      `Bot tự xem lại lúc ${hhmm(NOW + 45 * MINUTE)}`,
    ]);
    await expect(historyRows(page).locator('.what')).toHaveText(['Mai chuyển sang Cần bạn', 'Mai hỏi bạn', 'Bạn trả lời', 'Mai hỏi bạn']);
    await expect(historyRows(page).nth(2).locator('.body')).toHaveText('Ảnh mâm cơm');

    // A question without options in the history: the one line the item gives. Its only timer
    // has run: a time that is past is not shown as the time the bot looks again.
    inside.set(COVER, insideOf({
      asks: true,
      questionLine: 'Dùng ảnh tô phở hay ảnh mâm cơm?',
      wait: { text: 'Đợi bạn chọn ảnh', at: NOW - 30 * MINUTE },
      wakes: [NOW - 25 * MINUTE],
    }));
    await readNow(page);
    await expect(question.locator('.body')).toHaveText('Dùng ảnh tô phở hay ảnh mâm cơm?');
    await expect(fact(page, 'Đang đợi').locator('p')).toHaveText(['Đợi bạn chọn ảnh', `Đợi từ ${hhmm(NOW - 30 * MINUTE)}`]);
    await expect(question.locator('.options')).toHaveCount(0);
    await expect(question.locator('p').last()).toHaveText('Trả lời trong Orca.');
  });

  test("'Công cụ': one part per worker, the steps newest first, and 'Xem các bước trước' for earlier ones", async ({ page }) => {
    withFilterWork();
    await page.goto(baseUrl);
    await openCard(page, FILTER);
    expect(reads.filter((read) => read.startsWith('log'))).toEqual([]); // no log is read before the tab is opened

    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(page.getByRole('tab', { name: 'Công cụ' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#panel-history')).toBeHidden();
    await expect(page.locator('#panel-tools section.worker')).toHaveCount(2);

    // The newest worker first.
    const running = workerPart(page, 0);
    await expect(running.locator('.worker-head')).toHaveText(
      `Worker 2: Claude, model mo-hinh-thu-5, chạy từ ${hhmm(NOW - 20 * MINUTE)}. Bước mới nhất ở trên.`,
    );
    await expect(running.locator('.log > li')).toHaveCount(20);
    // A step: its time, the tool's name and what it was used for; between them what the worker said.
    await expect(running.locator('.log > li').nth(0)).toHaveText(new RegExp(`^${hhmm(NOW - 60 * MINUTE + 50 * 20_000)}Readtep-50\\.ts$`));
    await expect(running.locator('.log > li').nth(1)).toHaveText(/^\d\d:\d\dBashChạy kiểm thử lần 49$/);
    await expect(running.locator('.log > li').nth(1).locator('code')).toHaveText('Bash');
    await expect(running.locator('.log > li').nth(2).locator('.say')).toHaveText('“Xong bước 48, làm tiếp bước sau.”');

    const earlier = running.getByRole('button', { name: 'Xem các bước trước' });
    await earlier.click();
    await expect(running.locator('.log > li')).toHaveCount(40);
    await earlier.click();
    await expect(running.locator('.log > li')).toHaveCount(50);
    await expect(running.locator('.log > li').last()).toHaveText(/BashChạy kiểm thử lần 1$/);
    // Nothing earlier can be read: said, and the button is gone.
    await expect(earlier).toHaveCount(0);
    await expect(running.locator('.note')).toHaveText('Orca chỉ cho đọc những bước gần đây của một worker; các bước trước đó không xem được ở đây.');

    // The worker that has ended: its whole log fits, so there is nothing to load and nothing to say.
    const ended = workerPart(page, 1);
    await expect(ended.locator('.worker-head')).toHaveText(
      `Worker 1: Claude, model mo-hinh-thu-5, chạy từ ${hhmm(NOW - 90 * MINUTE)} đến ${hhmm(NOW - 60 * MINUTE)}. Bước mới nhất ở trên.`,
    );
    await expect(ended.locator('.log > li')).toHaveCount(4);
    await expect(ended.getByRole('button')).toHaveCount(0);
    await expect(ended.locator('.note')).toHaveCount(0);
  });

  test("'Công cụ' opened while the item is still being read shows the steps as soon as it is read", async ({ page }) => {
    withFilterWork();
    // The read of the item takes a second.
    const slow = makeDetail();
    detail = { item: async (...args) => { await new Promise((done) => setTimeout(done, 1000)); return slow.item(...args); }, worker: (...args) => slow.worker(...args) };
    await page.goto(baseUrl);
    await cardOf(page, FILTER).getByRole('button').click();
    await expect(page.locator('#detail-problem')).toHaveText('Đang đọc chi tiết…');
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    // Well before the page's next round of 10 s.
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(20, { timeout: 5000 });
    await expect(page.locator('#detail-problem')).toBeHidden();
  });

  test('a tool that runs or failed says so; an item without a worker says that the bot did it itself', async ({ page }) => {
    inside.set(FILTER, insideOf({ workers: [workerOf('w-1', { agent: null, state: 'working', startedAt: null, settledAt: null })] }));
    states.set('w-1', { model: null, live: true, idleMs: null });
    logs.set('w-1', {
      omitted: false,
      live: true,
      steps: [
        { key: 's1', at: NOW - 3 * MINUTE, kind: 'tool', tool: 'Bash', state: 'failed', text: 'Chạy bộ kiểm thử' },
        { key: 's2', at: NOW - 2 * MINUTE, kind: 'tool', tool: null, state: 'completed', text: null },
        { key: 's3', at: NOW - MINUTE, kind: 'tool', tool: 'mcp__kho__tim_kiem', state: 'running', text: null },
        { key: 's4', at: NOW, kind: 'tool', tool: 'Bash', state: 'running', text: 'Đợi bản dựng' },
      ],
    });
    await page.goto(baseUrl);
    await openCard(page, FILTER);
    await expect(fact(page, 'Worker')).toHaveText('Đang chạy'); // one worker: no number
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(workerPart(page, 0).locator('.worker-head')).toHaveText('Worker. Bước mới nhất ở trên.');
    await expect(workerPart(page, 0).locator('.log > li .tool')).toHaveText([
      'BashĐợi bản dựng (đang chạy)',
      'mcp__kho__tim_kiemđang chạy',
      'Công cụ khác',
      'BashChạy bộ kiểm thử (báo lỗi)',
    ]);

    // A worker that has not used a tool yet.
    inside.set('Tìm sách theo tên tác giả', insideOf({ workers: [workerOf('w-2', { state: 'working', settledAt: null })] }));
    logs.set('w-2', { omitted: false, live: true, steps: [] });
    await openCard(page, 'Tìm sách theo tên tác giả');
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(workerPart(page, 0).locator('.note')).toHaveText('Worker chưa dùng công cụ nào.');

    // No worker at all.
    await openCard(page, 'Viết hướng dẫn cho thủ thư');
    await expect(page.locator('#detail-facts dt')).toHaveText(['Xong khi']);
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(page.locator('#panel-tools')).toHaveText('Bot tự làm việc này, không có nhật ký công cụ.');
  });

  test('with the keyboard only: Enter opens, Tab goes through, the arrows change the tab, Esc closes', async ({ page, browserName }) => {
    // Safari gives the Tab key to buttons only with Option held, unless the user changed its setting.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    withFilterWork();
    await page.goto(baseUrl);
    await expect(page.locator('.card')).toHaveCount(12);

    // From the view switch: the board, then its cards one after the other.
    await page.getByRole('button', { name: 'Theo project' }).focus();
    await page.keyboard.press(tab);
    await expect(page.locator('#board')).toBeFocused();
    for (let n = 0; n < 40 && !(await cardOf(page, FILTER).getByRole('button').evaluate((node) => node === document.activeElement)); n++) {
      await page.keyboard.press(tab);
    }
    const opener = cardOf(page, FILTER).getByRole('button');
    await expect(opener).toBeFocused();
    // The focus is shown around the card.
    expect(await opener.evaluate((node) => getComputedStyle(node, '::after').outlineStyle)).toBe('solid');

    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('#detail-title')).toHaveText(FILTER);
    await expect(page.getByRole('button', { name: 'Đóng' })).toBeFocused();
    await expect(panel(page)).toHaveAccessibleName(FILTER);
    await expect(page.locator('#detail-problem')).toBeHidden(); // read: the rows with their links are there

    // Tab: the links of the top rows, then the tabs as one stop.
    await page.keyboard.press(tab);
    await expect(page.getByRole('link', { name: 'Pull request 12' })).toBeFocused();
    await page.keyboard.press(tab);
    await page.keyboard.press(tab);
    await expect(page.getByRole('tab', { name: 'Lịch sử' })).toBeFocused();
    expect(await page.getByRole('tab', { name: 'Lịch sử' }).evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('solid');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Công cụ' })).toBeFocused();
    await expect(page.getByRole('tab', { name: 'Công cụ' })).toHaveAttribute('aria-selected', 'true');
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(20);

    // The next stop is inside the tab that is open: 'Xem các bước trước', and Enter loads them.
    await page.keyboard.press(tab);
    const earlier = workerPart(page, 0).getByRole('button', { name: 'Xem các bước trước' });
    await expect(earlier).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(40);
    await expect(earlier).toBeFocused(); // the list was drawn again, the focus stayed on the button

    await page.keyboard.press('Shift+' + tab);
    await expect(page.getByRole('tab', { name: 'Công cụ' })).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('tab', { name: 'Lịch sử' })).toBeFocused();
    await expect(page.locator('#panel-history')).toBeVisible();

    // Esc closes, and the focus is back on the card it was opened from.
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(opener).toBeFocused();
    // Space opens a card too; a second Esc does nothing more (the page is still the board).
    await page.keyboard.press('Space');
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(page).toHaveURL(baseUrl + '/');
    await expect(page.locator('.card')).toHaveCount(12);
  });

  test("the browser's Back closes it, Forward opens it again, and a page loaded again keeps it open", async ({ page }) => {
    withFilterWork();
    await page.goto(baseUrl);
    await page.evaluate(() => { (window as unknown as { loadedOnce: boolean }).loadedOnce = true; });
    await openCard(page, FILTER);
    await page.goBack();
    await expect(panel(page)).toBeHidden();
    await expect(cardOf(page, FILTER).getByRole('button')).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { loadedOnce?: boolean }).loadedOnce)).toBe(true); // still the same page
    await expect(page.locator('.card')).toHaveCount(12);

    await page.goForward();
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('#detail-title')).toHaveText(FILTER);

    // Going from card to card is one step of Back, not one per card.
    await openCard(page, 'Viết hướng dẫn cho thủ thư');
    await openCard(page, COVER);
    await page.goBack();
    await expect(panel(page)).toBeHidden();
    await expect(page).toHaveURL(baseUrl + '/');

    // The view switch does not lose the open card, and a reload opens it again.
    await openCard(page, FILTER);
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('.card.current h3')).toHaveText([FILTER]);
    await page.reload();
    await expect(page.locator('#detail-title')).toHaveText(FILTER);
    await expect(historyRows(page)).toHaveCount(filterWork().events.length);
    await page.getByRole('button', { name: 'Đóng' }).click();
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('section.col')).toHaveCount(5); // 'Theo bot', as before: four bots and the last row
  });

  test("a long text is folded behind 'Xem thêm'", async ({ page }) => {
    const long = Array.from({ length: 30 }, (_, n) => `Dòng ${n + 1} của một ghi chú dài về bộ lọc món chay.`).join('\n');
    const wide = 'Một đoạn rất dài không xuống dòng. '.repeat(40).trim();
    inside.set(FILTER, insideOf({
      description: long,
      workers: [workerOf('w-1')],
      events: [happened('commented', { text: wide }), happened('commented', { text: 'Ngắn thôi.' }), happened('status', { from: 'planned', to: 'waiting', text: `${long}\nXem thêm ở https://example.org/ghi-chu.` })],
    }));
    logs.set('w-1', { omitted: false, live: false, steps: [{ key: 's1', at: NOW, kind: 'say', tool: null, state: null, text: long }] });
    await page.goto(baseUrl);
    await openCard(page, FILTER);

    const description = fact(page, 'Mô tả');
    await expect(description.locator('.body')).toHaveText(/^Dòng 1 của[\s\S]*Dòng 6 của một ghi chú dài về bộ lọc món chay\.…$/);
    const more = description.getByRole('button', { name: 'Xem thêm' });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    await expect(description.locator('.body')).toHaveText(long);
    await expect(description.getByRole('button', { name: 'Thu gọn' })).toHaveAttribute('aria-expanded', 'true');
    await description.getByRole('button', { name: 'Thu gọn' }).click();
    await expect(description.locator('.body')).toHaveText(/Dòng 6 [^\n]*…$/);

    // In the history: the long ones are folded, the short one is not. Newest first.
    const rows = historyRows(page);
    await expect(rows.getByRole('button', { name: 'Xem thêm' })).toHaveCount(2);
    await expect(rows.nth(1).getByRole('button')).toHaveCount(0);
    const folded = await rows.nth(2).locator('.body').innerText();
    expect(folded.length).toBeLessThanOrEqual(321);
    expect(folded.endsWith('…')).toBe(true);
    // Folded text has no links (an address may be cut in it); opened, the address at its end is one.
    await expect(rows.nth(0).getByRole('link')).toHaveCount(0);
    await rows.nth(0).getByRole('button', { name: 'Xem thêm' }).click();
    await expect(rows.nth(0).getByRole('link')).toHaveAttribute('href', 'https://example.org/ghi-chu');
    await expect(rows.nth(0).locator('.body')).toHaveText(new RegExp('Xem thêm ở https://example\\.org/ghi-chu\\.$'));

    // Where 'Xem thêm' stands: at the left under its text, and upright.
    const buttonOf = (box: Locator) => box.evaluate((node) => {
      const button = node.querySelector('.fold')!;
      const [text, own] = [node.querySelector('.body')!.getBoundingClientRect(), button.getBoundingClientRect()];
      return { left: Math.round(own.left - text.left), below: own.top >= text.bottom - 1, width: Math.round(own.width), style: getComputedStyle(button).fontStyle };
    });
    const inHistory = await buttonOf(rows.nth(2).locator('.text'));
    expect(inHistory).toEqual({ left: 0, below: true, width: inHistory.width, style: 'normal' });

    // What a worker said, too.
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    const said = workerPart(page, 0).locator('.log > li .say');
    await expect(said.locator('.body')).toHaveText(/^“Dòng 1 [\s\S]*…$/);
    // The same button as in 'Lịch sử': not in the middle of the row, not in the italics of the worker's words.
    expect(await said.locator('.body').evaluate((node) => getComputedStyle(node).fontStyle)).toBe('italic');
    expect(await buttonOf(said)).toEqual(inHistory);
    await said.getByRole('button', { name: 'Xem thêm' }).click();
    await expect(said.locator('.body')).toHaveText(`“${long}”`);
  });

  /** What a text of the detail shows: its words, and which of them are bold, code or a link. */
  const shownIn = (body: Locator) => body.evaluate((node) => ({
    text: node.textContent,
    bold: [...node.querySelectorAll('strong')].map((part) => part.textContent),
    code: [...node.querySelectorAll('code')].map((part) => part.textContent),
    links: [...node.querySelectorAll('a')].map((part) => [part.textContent, part.getAttribute('href')]),
    // Every link opens in a new tab and tells the other site nothing; and nothing else became an element.
    plain: [...node.querySelectorAll('a')].every((part) => part.rel === 'noopener noreferrer' && part.target === '_blank') &&
      node.querySelectorAll('*:not(strong):not(code):not(a)').length === 0,
  }));

  test('the Markdown of a note: bold, code and a link with its words; a link to another item is its words', async ({ page }) => {
    const note = [
      '**Kết quả:** bộ lọc chạy được, xem [pull request 12](https://example.org/ban-be/so-tay-nau-an/pull/12).',
      'Chạy `pnpm test -- loc` rồi xem [việc in mã vạch](item:45).',
      'Cờ `a` và `b`; trang thử ở `http://127.0.0.1:3000/thu`.',
      '**Lưu ý `--chay`** và **[bản vẽ](https://example.org/so-tay/ban-ve)**; [**bản dựng** đêm](https://example.org/ban-dung).',
      '```sh',
      'pnpm test **/loc.test.ts && echo `date`',
      '```',
      'Địa chỉ trần: https://example.org/tran.',
    ].join('\n');
    const seen = {
      text: [
        'Kết quả: bộ lọc chạy được, xem pull request 12.',
        'Chạy pnpm test -- loc rồi xem việc in mã vạch.',
        'Cờ a và b; trang thử ở http://127.0.0.1:3000/thu.',
        'Lưu ý --chay và bản vẽ; bản dựng đêm.',
        'pnpm test **/loc.test.ts && echo `date`', // code is shown as it is written
        'Địa chỉ trần: https://example.org/tran.',
      ].join('\n'),
      bold: ['Kết quả:', 'Lưu ý ', '--chay', 'bản vẽ', 'bản dựng'],
      // Code of one letter ends at its own backtick; an address in code is still a link, as it was before.
      code: ['pnpm test -- loc', 'a', 'b', 'http://127.0.0.1:3000/thu', '--chay', 'pnpm test **/loc.test.ts && echo `date`'],
      links: [
        ['pull request 12', 'https://example.org/ban-be/so-tay-nau-an/pull/12'],
        ['http://127.0.0.1:3000/thu', 'http://127.0.0.1:3000/thu'],
        ['bản vẽ', 'https://example.org/so-tay/ban-ve'],
        ['bản dựng đêm', 'https://example.org/ban-dung'], // one link, though half of its words are bold
        ['https://example.org/tran', 'https://example.org/tran'],
      ],
      plain: true,
    };
    inside.set(FILTER, insideOf({
      doneMeans: note,
      description: note,
      asks: true,
      wait: { text: note, at: NOW },
      workers: [workerOf('w-1')],
      events: [
        happened('commented', { text: note, ask: { context: note, questions: [] } }),
        happened('status', { from: 'planned', to: 'waiting', text: note }),
        happened('edited', { fields: [{ name: 'description', to: note }] }),
      ],
    }));
    logs.set('w-1', { omitted: false, live: false, steps: [{ key: 's1', at: NOW, kind: 'say', tool: null, state: null, text: note }] });
    await page.goto(baseUrl);
    await openCard(page, FILTER);

    // The same in every place a note, a description or a question is shown.
    for (const label of ['Xong khi', 'Mô tả', 'Cần bạn trả lời', 'Đang đợi']) {
      expect(await shownIn(fact(page, label).locator('.body')), label).toEqual(seen);
    }
    await expect(historyRows(page)).toHaveCount(3);
    for (const row of await historyRows(page).all()) expect(await shownIn(row.locator('.body'))).toEqual(seen);
    // And in what a worker said, between its quotation marks: the mark that closes is not part of the address before it.
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    expect(await shownIn(workerPart(page, 0).locator('.say .body'))).toEqual({ ...seen, text: `“${seen.text}”` });
    // Bold is bold and code has the font of code, also in the italics of a worker's words.
    const fonts = await workerPart(page, 0).locator('.say .body').evaluate((node) => {
      const weight = (part: Element) => Number(getComputedStyle(part).fontWeight);
      return [weight(node.querySelector('strong')!) > weight(node), getComputedStyle(node.querySelector('code')!).fontFamily];
    });
    expect(fonts[0]).toBe(true);
    expect(fonts[1]).toMatch(/monospace/);
  });

  test('a mark that is not closed, or a link to anything but a web address, stays as it is written', async ({ page }) => {
    const hostile = '**<img src=x onerror="window.pwned=11">** `<script>window.pwned=12</script>` [<i>nghiêng</i>](https://example.org/the)';
    const written = [
      'Chưa đóng: **đậm dở, `mã dở, [chữ](https://example.org/do',
      'Không phải địa chỉ web: [tệp](docs/ghi-chu.md), [thư](mailto:mai@example.org), tay[ten](su-kien), [bấm](javascript:window.pwned=13), [bấm](data:text/html,x), [bấm](//example.org/x), [](https://example.org/trong)',
      'Sao lẻ: 2 ** 3, a ** b ** c, ***ba sao*** và ** cách **',
      'Mã có sao: 2**3 = `2**3`; ``hai dấu `trong` đó``; ba dấu chưa đóng: ```',
    ].join('\n');
    // Words that name another address than the link's own: the real address is shown beside them.
    const named = [
      '[https://example.org/ngan-hang](https://example.net/khac)',
      '[example.org](https://example.net/khac)',
      '[example.org/khac](https://example.net/khac)', // the same path on another host is another address
      '[xem 10.0.0.7:8080 nhé](https://example.net/khac)',
      '[ngân-hàng.example](https://example.net/khac)',
      '[README.md](https://example.org/kho/README.md)', // a file name reads like an address too
      // The same address, written another way: an ordinary link.
      '[https://example.org/a](https://example.org/a/)',
      '[mở example.org/a?b=1 nhé](http://www.example.org/a?b=1)',
      // Words with a full stop or a number in them name no address.
      '[Xong. Xem bản v1.2 nhé.](https://example.org/tiep)',
    ].join(', ');
    inside.set(FILTER, insideOf({
      description: written,
      events: [happened('commented', { text: named }), happened('commented', { text: hostile })],
    }));
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
    await page.goto(baseUrl);
    await openCard(page, FILTER);

    await fact(page, 'Mô tả').getByRole('button', { name: 'Xem thêm' }).click(); // it is long
    expect(await shownIn(fact(page, 'Mô tả').locator('.body'))).toEqual({
      text: written.replace('`2**3`', '2**3').replace('``hai dấu `trong` đó``', 'hai dấu `trong` đó'),
      bold: [],
      code: ['2**3', 'hai dấu `trong` đó'],
      links: [
        ['https://example.org/do', 'https://example.org/do'], // an address by itself is a link, as before
        ['https://example.org/trong', 'https://example.org/trong'],
      ],
      plain: true,
    });
    await historyRows(page).nth(1).getByRole('button', { name: 'Xem thêm' }).click(); // it is long
    expect(await shownIn(historyRows(page).nth(1).locator('.body'))).toEqual({
      text: [
        'https://example.org/ngan-hang (https://example.net/khac)',
        'example.org (https://example.net/khac)',
        'example.org/khac (https://example.net/khac)',
        'xem 10.0.0.7:8080 nhé (https://example.net/khac)',
        'ngân-hàng.example (https://example.net/khac)',
        'README.md (https://example.org/kho/README.md)',
        'https://example.org/a',
        'mở example.org/a?b=1 nhé',
        'Xong. Xem bản v1.2 nhé.',
      ].join(', '),
      bold: [],
      code: [],
      links: [
        ['https://example.net/khac', 'https://example.net/khac'],
        ['https://example.net/khac', 'https://example.net/khac'],
        ['https://example.net/khac', 'https://example.net/khac'],
        ['https://example.net/khac', 'https://example.net/khac'],
        ['https://example.net/khac', 'https://example.net/khac'],
        ['https://example.org/kho/README.md', 'https://example.org/kho/README.md'],
        ['https://example.org/a', 'https://example.org/a/'],
        ['mở example.org/a?b=1 nhé', 'http://www.example.org/a?b=1'],
        ['Xong. Xem bản v1.2 nhé.', 'https://example.org/tiep'],
      ],
      plain: true,
    });
    // HTML inside a mark is text inside that mark.
    expect(await shownIn(historyRows(page).nth(0).locator('.body'))).toEqual({
      text: '<img src=x onerror="window.pwned=11"> <script>window.pwned=12</script> <i>nghiêng</i>',
      bold: ['<img src=x onerror="window.pwned=11">'],
      code: ['<script>window.pwned=12</script>'],
      links: [['<i>nghiêng</i>', 'https://example.org/the']],
      plain: true,
    });
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
    expect(dialogs).toEqual([]);
  });

  test('the folded beginning of a text shows no half mark', async ({ page }) => {
    const bold = `Mở đầu. **${'đậm '.repeat(100).trim()}** rồi [liên kết](https://example.org/xa) và \`mã\`.`;
    const linked = `${'x'.repeat(300)} **đậm** [một liên kết có chữ rất dài](https://example.org/dai) và https://example.org/tran hết.`;
    const lines = ['Dòng 1', 'Dòng 2 **đậm**', 'Dòng 3', '```sh', 'mã 1', 'mã 2', 'mã 3', 'mã 4', '```', 'Dòng cuối, xem [bản vẽ](https://example.org/ve)'].join('\n');
    inside.set(FILTER, insideOf({
      description: lines,
      events: [happened('commented', { text: bold }), happened('commented', { text: linked })],
    }));
    await page.goto(baseUrl);
    await openCard(page, FILTER);

    // Cut inside the words of a link, after 320 characters of what is seen: the words so far, no address, no bracket.
    const cutInLink = historyRows(page).nth(0).locator('.text');
    expect(await shownIn(cutInLink.locator('.body'))).toEqual({
      text: `${'x'.repeat(300)} đậm một liên kết có…`, bold: ['đậm'], code: [], links: [], plain: true,
    });
    await cutInLink.getByRole('button', { name: 'Xem thêm' }).click();
    expect(await shownIn(cutInLink.locator('.body'))).toEqual({
      text: `${'x'.repeat(300)} đậm một liên kết có chữ rất dài và https://example.org/tran hết.`,
      bold: ['đậm'],
      code: [],
      links: [['một liên kết có chữ rất dài', 'https://example.org/dai'], ['https://example.org/tran', 'https://example.org/tran']],
      plain: true,
    });

    // Cut inside bold words: what is left of them is bold, and no star is shown.
    const cutInBold = historyRows(page).nth(1).locator('.text');
    const start = `Mở đầu. ${'đậm '.repeat(78).trim()}`;
    expect(start).toHaveLength(319); // 320 characters end in a space, which is not shown
    expect(await shownIn(cutInBold.locator('.body'))).toEqual({ text: `${start}…`, bold: [start.slice(8)], code: [], links: [], plain: true });
    await cutInBold.getByRole('button', { name: 'Xem thêm' }).click();
    expect((await shownIn(cutInBold.locator('.body'))).bold).toEqual(['đậm '.repeat(100).trim()]);

    // Cut after six lines, inside lines of code: they are still code, and no backtick is shown.
    const cutInCode = fact(page, 'Mô tả');
    expect(await shownIn(cutInCode.locator('.body'))).toEqual({
      text: 'Dòng 1\nDòng 2 đậm\nDòng 3\nmã 1\nmã 2\nmã 3…', bold: ['đậm'], code: ['mã 1\nmã 2\nmã 3'], links: [], plain: true,
    });
    await cutInCode.getByRole('button', { name: 'Xem thêm' }).click();
    expect(await shownIn(cutInCode.locator('.body'))).toEqual({
      text: 'Dòng 1\nDòng 2 đậm\nDòng 3\nmã 1\nmã 2\nmã 3\nmã 4\nDòng cuối, xem bản vẽ',
      bold: ['đậm'],
      code: ['mã 1\nmã 2\nmã 3\nmã 4'],
      links: [['bản vẽ', 'https://example.org/ve']],
      plain: true,
    });
  });

  test('a long row of marks after an address is read once: thirty such notes open as fast as any', async ({ page }) => {
    // As long as a note can be. Read from every mark in the row, one of these takes more than half a second.
    const marks = ')'.repeat(19_900);
    const inside20k = `https://example.org/a${marks}b`; // one address to its last letter
    const before20k = `Xem https://example.org/a${marks}`; // an address, and marks that are not part of it
    const others = ['.', '”', ']', '!?;:,'].map((mark) => `https://example.org/a${mark.repeat(19_900 / mark.length)}b`);
    inside.set(FILTER, insideOf({
      events: [inside20k, before20k, ...others, ...Array.from({ length: 24 }, () => inside20k)].map((text) => happened('commented', { text })).reverse(),
    }));
    await page.goto(baseUrl);
    const started = Date.now();
    await cardOf(page, FILTER).getByRole('button').click();
    await expect(historyRows(page)).toHaveCount(30);
    expect(Date.now() - started).toBeLessThan(5000);

    // And they are read as any other: the address to its last letter is one link, the marks after an address are text.
    const [whole, cut] = [historyRows(page).nth(0), historyRows(page).nth(1)];
    await whole.getByRole('button', { name: 'Xem thêm' }).click();
    expect(await whole.getByRole('link').evaluateAll((links) => links.map((link) => [link.textContent!.length, link.textContent!.slice(0, 22), link.textContent!.slice(-2)]))).toEqual([[inside20k.length, 'https://example.org/a)', ')b']]);
    await cut.getByRole('button', { name: 'Xem thêm' }).click();
    await expect(cut.getByRole('link')).toHaveText(['https://example.org/a']);
    expect(await cut.locator('.body').evaluate((body) => body.textContent!.length)).toBe(before20k.length);
  });

  test('refreshes itself, and keeps the tab, the place it was scrolled to, and what was opened or loaded', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 600 });
    const long = Array.from({ length: 12 }, (_, n) => `Dòng ${n + 1} của ghi chú.`).join('\n');
    const history = [happened('commented', { text: long }), ...Array.from({ length: 40 }, (_, n) => happened('commented', { text: `Ghi chú số ${n + 1}` }))];
    inside.set(FILTER, insideOf({ workers: [workerOf('w-moi', { state: 'working', settledAt: null })], events: history }));
    states.set('w-moi', { model: 'mo-hinh-thu-5', live: true, idleMs: 0 });
    logs.set('w-moi', { steps: stepsOf(1, 50), omitted: true, live: true });
    await page.goto(baseUrl);
    await page.evaluate(() => { (window as unknown as { loadedOnce: boolean }).loadedOnce = true; });
    await openCard(page, FILTER);
    await expect(historyRows(page)).toHaveCount(41);

    // Open the long note at the bottom, then scroll to the middle of the history.
    await historyRows(page).last().getByRole('button', { name: 'Xem thêm' }).click();
    const place = () => page.evaluate(() => {
      const box = document.getElementById('detail')!;
      const top = box.getBoundingClientRect().top;
      const row = [...box.querySelectorAll<HTMLElement>('[data-key]')].find((node) => node.offsetParent !== null && node.getBoundingClientRect().bottom > top)!;
      return { scrollTop: Math.round(box.scrollTop), row: row.textContent, y: Math.round(row.getBoundingClientRect().top) };
    });
    await page.evaluate(() => { document.getElementById('detail')!.scrollTop = 900; });
    const before = await place();
    expect(before.scrollTop).toBe(900);

    // Three new entries come in above. No nudge: the page's own timer (10 s) must bring them.
    const newer = Array.from({ length: 3 }, (_, n) => happened('commented', { text: `Ghi chú mới ${n + 1}` }));
    inside.set(FILTER, insideOf({ workers: [workerOf('w-moi', { state: 'working', settledAt: null })], events: [...history, ...newer] }));
    await expect(historyRows(page)).toHaveCount(44, { timeout: 15_000 });
    const after = await place();
    // The same row is at the same height: the list grew above it, and the reader did not lose the line.
    expect(after.row).toBe(before.row);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
    expect(after.scrollTop).toBeGreaterThan(before.scrollTop);
    await expect(historyRows(page).last().getByRole('button', { name: 'Thu gọn' })).toBeVisible(); // still opened
    await expect(page.getByRole('tab', { name: 'Lịch sử' })).toHaveAttribute('aria-selected', 'true');

    // 'Công cụ': load earlier steps, scroll, and let two new steps come in.
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    const rows = workerPart(page, 0).locator('.log > li');
    await workerPart(page, 0).getByRole('button', { name: 'Xem các bước trước' }).click();
    await expect(rows).toHaveCount(40);
    await page.evaluate(() => { document.getElementById('detail')!.scrollTop = 700; });
    const loaded = await place();
    logs.set('w-moi', { steps: stepsOf(3, 52), omitted: true, live: true });
    await readNow(page);
    await expect(rows).toHaveCount(42); // the two new ones, and all forty that were loaded
    await expect(rows.first()).toHaveText(/BashChạy kiểm thử lần 52$/);
    await expect(rows.last()).toHaveText(/Readtep-11\.ts$/);
    const kept = await place();
    expect(kept.row).toBe(loaded.row);
    expect(Math.abs(kept.y - loaded.y)).toBeLessThanOrEqual(1); // a row's height is not a whole number of pixels
    await expect(page.getByRole('tab', { name: 'Công cụ' })).toHaveAttribute('aria-selected', 'true');
    // Steps the source no longer gives (1 and 2) are still there to go back to.
    await workerPart(page, 0).getByRole('button', { name: 'Xem các bước trước' }).click();
    await expect(rows).toHaveCount(52);
    await expect(rows.last()).toHaveText(/BashChạy kiểm thử lần 1$/);

    // A refresh that brings nothing new changes nothing on the page.
    await page.evaluate(() => { (window as unknown as { marked: Element }).marked = document.querySelector('#panel-tools .log')!; });
    const readsBefore = reads.length;
    await readNow(page);
    await expect.poll(() => reads.length).toBeGreaterThan(readsBefore);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { marked: Element }).marked.isConnected)).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { loadedOnce?: boolean }).loadedOnce)).toBe(true);
  });

  test('an item that leaves the board while it is open: said in the detail, with what was read last', async ({ page }) => {
    withFilterWork();
    await page.goto(baseUrl);
    await openCard(page, FILTER);
    await expect(historyRows(page)).toHaveCount(8);

    // Closed more than a day ago, cancelled or removed: the board no longer has it.
    current = snapshotOf(current.bots.map((b) => ({ ...b, items: b.items.filter((i) => i.title !== FILTER) })));
    await readNow(page);
    await expect(page.locator('#detail-problem')).toHaveText(
      /^Việc này không còn trên bảng: đã xong hơn 24 giờ, đã huỷ hoặc đã bị xoá\. Dưới đây là dữ liệu đọc lúc \d\d:\d\d:\d\d\.$/,
    );
    await expect(page.locator('.card')).toHaveCount(11);
    await expect(page.locator('#detail-title')).toHaveText(FILTER);
    await expect(page.locator('#detail-meta')).toHaveText('#127Đang làmMai · so-tay-nau-an');
    await expect(historyRows(page)).toHaveCount(8);

    // It is not asked for again.
    const asked = reads.length;
    await readNow(page);
    await readNow(page);
    await expect(page.locator('#problem')).toBeHidden();
    await page.waitForTimeout(300);
    expect(reads.length).toBe(asked);

    // Closing puts the focus on the board: the card is not there to go back to.
    await page.getByRole('button', { name: 'Đóng' }).click();
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('#board')).toBeFocused();
    // Forward in the browser to the card that is gone: said, without a title or data of another card.
    await page.goForward();
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('#detail-title')).toHaveText('Việc không còn trên bảng');
    await expect(page.locator('#detail-problem')).toHaveText('Việc này không còn trên bảng: đã xong hơn 24 giờ, đã huỷ hoặc đã bị xoá.');
    await expect(page.locator('#detail-meta')).toBeEmpty();
    await expect(page.locator('#panel-history')).toHaveText('Chưa có gì để hiện.');
    await page.goBack();
    await expect(panel(page)).toBeHidden();
    // The rest of the board opens as before.
    await openCard(page, COVER);
  });

  test('a read that fails is told inside the detail; old data is called old; the board goes on', async ({ page }) => {
    // Never read: why, and nothing made up in its place.
    inside.set(FILTER, new SourceError('timeout', 'made-up'));
    await page.goto(baseUrl);
    await cardOf(page, FILTER).getByRole('button').click();
    await expect(page.locator('#detail-problem')).toHaveText('Chưa đọc được chi tiết từ Orca (hết thời gian chờ). Trang tự thử lại.');
    await expect(page.locator('#detail-title')).toHaveText(FILTER); // what the board knows is shown at once
    await expect(page.locator('#detail-facts dt')).toHaveCount(0);
    await expect(historyRows(page)).toHaveCount(0);
    // The two tabs say that there is nothing, rather than stand empty.
    await expect(page.locator('#panel-history')).toHaveText('Chưa có gì để hiện.');
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(page.locator('#panel-tools')).toHaveText('Chưa có gì để hiện.');
    await page.getByRole('tab', { name: 'Lịch sử' }).click();
    await expect(page.locator('#problem')).toBeHidden(); // nothing is wrong with the board
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');

    // It is read: the detail fills in and the line goes.
    withFilterWork();
    await readNow(page);
    await expect(historyRows(page)).toHaveCount(8);
    await expect(page.locator('#detail-problem')).toBeHidden();
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(20);

    // Then Orca fails: what was read stays, and is called old with its time.
    inside.set(FILTER, new SourceError('failed', 'made-up'));
    logs.set('w-moi', new SourceError('bad-output', 'made-up'));
    await readNow(page);
    await expect(page.locator('#detail-problem')).toHaveText(
      /^Chưa đọc được chi tiết từ Orca \(Orca báo lỗi\)\. Dưới đây là dữ liệu cũ, đọc lúc \d\d:\d\d:\d\d\. Trang tự thử lại\.$/,
    );
    await expect(page.locator('#detail-facts dt')).toHaveText(['Xong khi', 'Mô tả', 'Worker', 'Liên kết']);
    await expect(workerPart(page, 0).locator('.note.warn')).toHaveText(
      /^Chưa đọc được nhật ký \(câu trả lời không đọc được\)\. Các bước dưới đây đọc lúc \d\d:\d\d:\d\d\.$/,
    );
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(20);
    // The board itself is read and drawn as ever.
    current = snapshotOf([...current.bots, bot('Vy', [item('planned', 'Việc mới trong lúc Orca lỗi')])]);
    await readNow(page);
    await expect(page.locator('.card h3', { hasText: 'Việc mới trong lúc Orca lỗi' })).toHaveCount(1);
    await expect(page.locator('#problem')).toBeHidden();

    // A worker Orca does not know any more, and one whose log was never read.
    inside.set(FILTER, insideOf({ workers: [workerOf('w-quen'), workerOf('w-loi')] }));
    logs.set('w-loi', new SourceError('timeout', 'made-up'));
    await readNow(page);
    await expect(page.locator('#detail-problem')).toBeHidden();
    await expect(workerPart(page, 1).locator('.note')).toHaveText('Orca không còn giữ nhật ký của worker này.');
    await expect(workerPart(page, 0).locator('.note')).toHaveText('Chưa đọc được nhật ký (hết thời gian chờ).');
  });

  test('when the board itself cannot be reached, the detail says so and keeps what it had', async ({ page }) => {
    const port = Number(new URL(baseUrl).port);
    withFilterWork();
    await page.goto(baseUrl);
    await openCard(page, FILTER);
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(20);

    await stopServer();
    try {
      await readNow(page);
      await expect(page.locator('#detail-problem')).toHaveText(
        /^Mất kết nối với bảng trên máy Mac: chưa đọc được chi tiết\. Dưới đây là dữ liệu đọc lúc \d\d:\d\d:\d\d\. Trang tự thử lại\.$/,
      );
      await expect(page.locator('#strip')).toHaveAttribute('data-state', 'lost');
      await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(20);
      await expect(page.locator('#detail-facts dt')).toHaveText(['Xong khi', 'Mô tả', 'Worker', 'Liên kết']);
    } finally {
      await startServer(port);
    }
    await readNow(page);
    await expect(page.locator('#detail-problem')).toBeHidden();
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');
  });

  test('text from an item or a log is text, never HTML; only http and https addresses are links', async ({ page }) => {
    const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script><b>đậm</b>';
    const addresses = 'Xem javascript:window.pwned=3 và data:text/html,<script>window.pwned=4</script>, vbscript:x, file:///etc/passwd, //example.org/x; còn https://example.org/duoc?a=1&b=2. Hết.';
    current = snapshotOf([bot(hostile, [item('needs_you', hostile, { number: 7, line: hostile, project: hostile })], { mark: hostile })]);
    inside.set(hostile, insideOf({
      doneMeans: hostile,
      description: addresses,
      asks: true,
      wait: { text: hostile, at: NOW },
      prs: [
        { repo: hostile, number: 7, url: 'javascript:window.pwned=5', title: hostile, state: hostile, checks: hostile, review: hostile },
        { repo: null, number: null, url: 'http://example.org/pr', title: null, state: 'merged', checks: 'failure', review: 'approved' },
      ],
      urls: ['javascript:window.pwned=6', 'https://example.org/tot', 'data:text/html,<b>x</b>'],
      workers: [workerOf('w-1', { agent: hostile, state: hostile })],
      events: [
        happened('commented', { text: hostile, ask: { context: hostile, questions: [{ prompt: hostile, options: [{ label: hostile, detail: hostile }], recommended: 0 }] } }),
        happened('status', { from: hostile, to: hostile, text: addresses }),
        happened('linked', { links: [{ kind: 'url', text: 'javascript:window.pwned=7' }, { kind: 'url', text: 'https://example.org/lien-ket' }, { kind: 'pr', text: hostile }, { kind: 'timer', text: hostile }] }),
        happened('wait_ended', { wait: { name: hostile, ending: hostile } }),
        happened('edited', { fields: [{ name: hostile, to: hostile }] }),
        happened(hostile, { text: hostile, actor: { kind: hostile, botId: hostile } }),
      ],
    }));
    states.set('w-1', { model: hostile, live: true, idleMs: 0 });
    logs.set('w-1', {
      omitted: true,
      live: true,
      steps: [
        { key: 's1', at: NOW, kind: 'tool', tool: hostile, state: hostile, text: hostile },
        { key: 's2', at: NOW, kind: 'say', tool: null, state: null, text: `${hostile} ${addresses}` },
      ],
    });
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });

    await page.goto(baseUrl);
    await page.locator('.card .open').click();
    await expect(page.locator('#detail-title')).toHaveText(hostile);
    await expect(page.locator('#detail-meta .num')).toHaveText(hostile + '7');
    await expect(fact(page, 'Xong khi')).toHaveText(hostile);
    await expect(historyRows(page)).toHaveCount(6);
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(2);
    await expect(workerPart(page, 0).locator('code')).toHaveText(hostile);

    // Nothing of it became an element, in either tab.
    expect(await panel(page).locator('img, script, b:not(.options b), iframe, object').count()).toBe(0);
    await expect(panel(page).locator('.options b')).toHaveText(hostile);
    // The only links are the http and https addresses, each with rel and target.
    const hrefs = await panel(page).locator('a').evaluateAll((nodes) => nodes.map((node) => [node.getAttribute('href'), node.getAttribute('rel'), node.getAttribute('target')]));
    expect(hrefs.map(([href]) => href).sort()).toEqual([
      'http://example.org/pr',
      'https://example.org/duoc?a=1&b=2', // in the description
      'https://example.org/duoc?a=1&b=2', // in the note of the history
      'https://example.org/duoc?a=1&b=2', // in what the worker said
      'https://example.org/lien-ket',
      'https://example.org/tot',
    ]);
    for (const [, rel, target] of hrefs) expect([rel, target]).toEqual(['noopener noreferrer', '_blank']);
    // The address that is no link is still there to read.
    await expect(fact(page, 'Mô tả')).toContainText('javascript:window.pwned=3');
    await expect(fact(page, 'Liên kết')).toContainText('javascript:window.pwned=6');
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
    expect(dialogs).toEqual([]);
  });

  test("every request for a detail is a GET to the page's own origin, and none is made while no card is open", async ({ page }) => {
    withFilterWork();
    const requests: string[] = [];
    const problems: string[] = [];
    page.on('request', (request) => requests.push(`${request.method()} ${new URL(request.url()).origin}${new URL(request.url()).pathname}`));
    page.on('console', (message) => {
      if (message.location().url.endsWith('/favicon.ico')) return;
      if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
    });
    page.on('pageerror', (error) => problems.push(String(error)));

    await page.goto(baseUrl);
    await expect(page.locator('.card')).toHaveCount(12);
    await readNow(page);
    await readNow(page);
    expect(reads).toEqual([]); // no card open: Orca is not asked
    expect(requests.filter((request) => /api\/(item|worker)/.test(request))).toEqual([]);

    await openCard(page, FILTER);
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await workerPart(page, 0).getByRole('button', { name: 'Xem các bước trước' }).click();
    await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(40);
    await page.getByRole('button', { name: 'Đóng' }).click();
    const asked = reads.length;
    expect(asked).toBeGreaterThan(3);
    await readNow(page);
    await readNow(page);
    await page.waitForTimeout(300);
    expect(reads.length).toBe(asked); // closed again: nothing more is read

    const allowed = new Set(['/', '/board.css', '/board.js', '/api/board', '/api/item', '/api/worker', '/favicon.ico'].map((p) => `GET ${baseUrl}${p}`));
    expect(requests.filter((request) => !allowed.has(request))).toEqual([]);
    expect(requests).toContain(`GET ${baseUrl}/api/item`);
    expect(requests).toContain(`GET ${baseUrl}/api/worker`);
    expect(problems).toEqual([]);
  });

  // ---- sizes: the same five as the board, light and dark ----

  for (const [width, height, touch] of [[390, 844, true], [440, 956, true], [956, 440, true], [1100, 800, false], [1920, 1080, false]] as const) {
    const phone = width <= 640;
    for (const scheme of ['light', 'dark'] as const) {
      test(`${width}x${height}, ${scheme}: the detail ${phone ? 'takes the whole screen' : 'stands at the right, the board beside it'}`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch });
        const page = await context.newPage();
        current = eightBots(true);
        withFilterWork();
        await withRunsOfSearch();
        inside.set(COVER, insideOf({
          asks: true,
          wait: { text: 'Đợi bạn chọn ảnh', at: NOW - 30 * MINUTE },
          events: [happened('commented', {
            text: 'Tôi cần bạn chọn ảnh bìa.',
            ask: { context: 'Hai ảnh đều đủ nét.', questions: [{ prompt: 'Dùng ảnh nào làm bìa?', options: [{ label: 'Tô phở', detail: 'Nền sáng' }, { label: 'Mâm cơm', detail: null }], recommended: 0 }] },
          })],
        }));
        try {
          await show(page, 'status');
          // Scrolled down a little, as far as the card stays in sight: the page is there again after the detail.
          const scrolledTo = phone ? 120 : 0;
          await page.evaluate((y) => window.scrollTo(0, y), scrolledTo);
          await openCard(page, FILTER);
          let seen = await places(page);
          expect(seen.pageWidth).toBeLessThanOrEqual(seen.window.width); // the page never scrolls sideways
          if (phone) {
            // Over everything; what is behind it cannot be reached by a finger, the keyboard or a screen reader.
            expect(seen.detail).toEqual({ left: 0, top: 0, right: width, bottom: height });
            expect(seen.boardInert).toBe(true);
            await expect(panel(page)).toHaveAttribute('aria-modal', 'true');
          } else {
            expect([seen.detail.top, seen.detail.right, seen.detail.bottom]).toEqual([0, width, height]);
            expect(seen.detail.right - seen.detail.left).toBeGreaterThanOrEqual(360);
            expect(seen.board.right).toBeLessThanOrEqual(seen.detail.left);
            expect(seen.board.right - seen.board.left).toBeGreaterThanOrEqual(200); // a column of the board is still in sight
            expect(seen.boardInert).toBe(false);
            await expect(page.locator('section.col').first()).toBeVisible();
          }
          // Nothing in the detail is wider than the detail.
          expect(await panel(page).evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
          expect(await violations(page)).toEqual([]);

          await page.getByRole('tab', { name: 'Công cụ' }).click();
          await expect(workerPart(page, 0).locator('.log > li')).toHaveCount(20);
          expect(await panel(page).evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
          expect(await violations(page)).toEqual([]);
          // The detail scrolls inside itself, and the page behind it stays where it was.
          await panel(page).evaluate((box) => { box.scrollTop = 400; });
          expect(await panel(page).evaluate((box) => box.scrollTop)).toBe(400);
          expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(scrolledTo);

          if (touch) {
            const targets = ['#detail-close', '.tabs button:not([hidden])', '#panel-tools .earlier']; // the tab of runs is not there on this card
            for (const px of (await Promise.all(targets.map((selector) => heights(page, selector)))).flat()) {
              expect(px).toBeGreaterThanOrEqual(44);
            }
          }
          const background = await panel(page).evaluate((box) => getComputedStyle(box).backgroundColor);
          expect(background).toBe(scheme === 'dark' ? 'rgb(21, 23, 29)' : 'rgb(255, 255, 255)');

          // A question with its options, at this size.
          await page.getByRole('button', { name: 'Đóng' }).click();
          await expect(panel(page)).toBeHidden();
          seen = await places(page);
          expect(seen.boardInert).toBe(false);
          expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(scrolledTo);
          await expect(cardOf(page, FILTER).getByRole('button')).toBeFocused();
          await openCard(page, COVER);
          await expect(fact(page, 'Cần bạn trả lời').locator('.options li')).toHaveCount(2);
          expect(await panel(page).evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
          expect(await violations(page)).toEqual([]);

          // The runs of a tool on another machine, at this size: one at work with its steps, one done with its log.
          await page.getByRole('button', { name: 'Đóng' }).click(); // on a phone the detail covers the cards
          await expect(panel(page)).toBeHidden();
          await openCard(page, SEARCH);
          await expect(page.getByRole('tab', { name: 'lò rèn' })).toHaveAttribute('aria-selected', 'true');
          await expect(page.locator('#panel-runs .run')).toHaveCount(3);
          await page.locator('#panel-runs .fold').click();
          expect(await panel(page).evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
          expect(await violations(page)).toEqual([]);
          // The eight steps in one row, on a phone in two.
          const stepTops = await page.locator('#panel-runs .steps').first().locator('li').evaluateAll((steps) => steps.map((step) => Math.round(step.getBoundingClientRect().top)));
          expect(new Set(stepTops).size).toBe(phone ? 2 : 1);
          if (touch) {
            for (const px of await heights(page, '.tabs button:not([hidden]), #panel-runs .fold')) expect(px).toBeGreaterThanOrEqual(44);
          }
        } finally {
          await context.close();
        }
      });
    }
  }

  // The pictures of docs/ui/giao-ban/, with the made-up data of this file. Not a check: it runs
  // only when asked to, GIAO_BAN_PICTURES=docs/ui/giao-ban npx playwright test tests/ui/giao-ban.spec.ts -g pictures
  test('pictures of the detail, for the docs', async ({ browser }) => {
    const dir = process.env.GIAO_BAN_PICTURES;
    test.skip(!dir, 'only when GIAO_BAN_PICTURES names a folder');
    const shots = [
      { name: 'detail-desktop-light-history', width: 1440, height: 900, scheme: 'light', card: FILTER, tab: 'Lịch sử' },
      { name: 'detail-desktop-dark-tools', width: 1440, height: 900, scheme: 'dark', card: FILTER, tab: 'Công cụ' },
      { name: 'detail-phone-light-question', width: 390, height: 844, scheme: 'light', card: COVER, tab: 'Lịch sử' },
      { name: 'detail-phone-dark-tools', width: 390, height: 844, scheme: 'dark', card: FILTER, tab: 'Công cụ' },
      { name: 'detail-desktop-light-markdown', width: 1440, height: 900, scheme: 'light', card: SEARCH, tab: 'Lịch sử' },
      { name: 'detail-phone-dark-markdown', width: 390, height: 844, scheme: 'dark', card: SEARCH, tab: 'Công cụ' },
      { name: 'detail-desktop-light-runs', width: 1440, height: 900, scheme: 'light', card: SEARCH, tab: 'lò rèn' },
      { name: 'detail-phone-dark-runs', width: 390, height: 844, scheme: 'dark', card: SEARCH, tab: 'lò rèn' },
    ] as const;
    for (const shot of shots) {
      const context = await browser.newContext({ viewport: { width: shot.width, height: shot.height }, colorScheme: shot.scheme, deviceScaleFactor: 2 });
      const page = await context.newPage();
      withFilterWork();
      inside.set(COVER, insideOf({
        doneMeans: 'Xong khi bìa đã có ảnh và bản in thử đã được duyệt.',
        asks: true,
        events: [
          happened('made', { to: 'planned' }),
          happened('status', { from: 'planned', to: 'in_progress' }),
          happened('commented', {
            text: 'Tôi cần bạn chọn ảnh bìa.',
            ask: { context: 'Hai ảnh đều đủ nét để in bìa.', questions: [{ prompt: 'Dùng ảnh nào làm bìa?', options: [{ label: 'Tô phở', detail: 'Nền sáng, hợp với chữ đậm' }, { label: 'Mâm cơm', detail: 'Nhiều màu hơn' }], recommended: 0 }] },
          }),
          happened('status', { from: 'in_progress', to: 'needs_you' }),
        ],
      }));
      // A note with the marks of Markdown that are shown, a long one that is folded, and an entry with several links.
      const said = [
        '**Kết quả:** tìm theo tên tác giả chạy được, xem [pull request 31](https://example.org/ban-be/thu-vien-sach/pull/31).',
        'Chạy `pnpm test -- tim-kiem`, rồi xem [việc in mã vạch](item:45).',
        '```sh',
        'pnpm test -- tim-kiem',
        '```',
        ...Array.from({ length: 6 }, (_, n) => `- Bước ${n + 1}: so tên có dấu và không dấu.`),
      ].join('\n');
      inside.set(SEARCH, insideOf({
        doneMeans: 'Xong khi tìm được sách theo **tên tác giả**, có dấu hay không dấu.',
        description: 'Ô tìm kiếm ở đầu trang; mã ở `tim-kiem.ts`. Bản vẽ: [ô tìm kiếm](https://example.org/thu-vien/ban-ve).',
        workers: [workerOf('w-tim')],
        events: [
          happened('made', { to: 'planned', actor: { kind: 'bot', botId: 'Sen' } }),
          happened('linked', { actor: { kind: 'bot', botId: 'Sen' }, links: [1, 2, 3].map((n) => ({ kind: 'url' as const, text: `https://example.org/thu-vien/tai-lieu/${n}` })) }),
          happened('commented', { actor: { kind: 'bot', botId: 'Sen' }, text: said }),
          happened('commented', { actor: { kind: 'bot', botId: 'Sen' }, text: said.split('\n').slice(0, 2).join('\n') }),
        ],
      }));
      logs.set('w-tim', {
        omitted: false,
        live: false,
        steps: [
          { key: 's1', at: NOW - 70 * MINUTE, kind: 'tool', tool: 'Bash', state: 'completed', text: 'Chạy kiểm thử của ô tìm kiếm' },
          { key: 's2', at: NOW - 65 * MINUTE, kind: 'say', tool: null, state: null, text: said },
          { key: 's3', at: NOW - 61 * MINUTE, kind: 'say', tool: null, state: null, text: said.split('\n').slice(0, 2).join('\n') },
        ],
      });
      // The same card with runs of a made-up tool on a made-up machine, for the two pictures of that part.
      if (shot.tab === 'lò rèn') await withRunsOfSearch();
      await page.goto(baseUrl);
      await openCard(page, shot.card);
      await page.getByRole('tab', { name: shot.tab }).click();
      if (shot.tab === 'Công cụ') await expect(workerPart(page, 0).locator('.log > li')).not.toHaveCount(0);
      await page.screenshot({ path: path.join(dir!, `${shot.name}.png`) });
      await context.close();
    }
  });

  test('a phone turned on its side with a card open: the detail moves beside the board, and back', async ({ page }) => {
    withFilterWork();
    await page.setViewportSize({ width: 440, height: 956 });
    await page.goto(baseUrl);
    await openCard(page, FILTER);
    expect((await places(page)).boardInert).toBe(true);

    await page.setViewportSize({ width: 956, height: 440 });
    await expect.poll(async () => (await places(page)).boardInert).toBe(false);
    const seen = await places(page);
    expect(seen.board.right).toBeLessThanOrEqual(seen.detail.left);
    await expect(panel(page)).not.toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('#detail-title')).toHaveText(FILTER);

    await page.setViewportSize({ width: 440, height: 956 });
    await expect.poll(async () => (await places(page)).boardInert).toBe(true);
    expect((await places(page)).detail).toEqual({ left: 0, top: 0, right: 440, bottom: 956 });
  });
});

// ---- the runs of a tool on another machine ----

const runsPanel = (page: Page) => page.locator('#panel-runs');
const runBlocks = (page: Page) => page.locator('#panel-runs .run');
/** The numbers of a run as they are read: the number, then what it counts. */
const numsOf = (run: Locator) =>
  run.locator('.nums div').evaluateAll((pairs) => pairs.map((pair) => `${pair.querySelector('dd')!.textContent} ${pair.querySelector('dt')!.textContent}`));
/** The lines of a run's log that are in sight: its time and what it says. */
const logOf = (run: Locator) => run.locator('.runlog:visible li').evaluateAll((rows) => rows.map((row) => `${row.firstElementChild!.textContent} ${row.lastElementChild!.textContent}`));
const tabNames = (page: Page) => page.locator('.tabs [role=tab]:visible').allTextContents();

test.describe('Giao ban board: the runs of a tool on another machine', () => {
  test('a card with runs has a first tab with the name of the tool and opens on it; its links to the runs are not shown again', async ({ page }) => {
    await withRunsOfSearch();
    await page.goto(baseUrl);
    await openCard(page, SEARCH);

    expect(await tabNames(page)).toEqual(['lò rèn', 'Lịch sử', 'Công cụ']);
    await expect(page.getByRole('tab', { name: 'lò rèn' })).toHaveAttribute('aria-selected', 'true');
    await expect(runsPanel(page)).toBeVisible();
    await expect(page.locator('#panel-history')).toBeHidden();
    await expect(runsPanel(page).locator('.note')).toHaveText(`Số liệu của lò rèn trên Máy xưởng, lúc ${hhmm(NOW)}`);
    await expect(runsPanel(page).locator('.note')).not.toHaveClass(/warn/);
    // The newest piece of work first; one task with two runs is one piece of work, its newest run first.
    await expect(runBlocks(page).locator('h3')).toHaveText(['Việc 2', 'Việc 1, lượt 2', 'Việc 1, lượt 1']);
    await expect(runsPanel(page).locator('section.job')).toHaveCount(2);

    // The links that name the runs are under neither 'Liên kết' nor 'Lịch sử'; the other link is.
    await expect(fact(page, 'Liên kết').getByRole('link')).toHaveText(['example.org/thu-vien/ban-ve']);
    await page.getByRole('tab', { name: 'Lịch sử' }).click();
    await expect(historyRows(page).locator('.what')).toHaveText(['Sen chuyển sang Đang làm', 'Sen tạo việc']);
    expect(await panel(page).getByRole('link').evaluateAll((links) => links.filter((link) => /tasks|executions/.test(link.getAttribute('href')!)).length)).toBe(0);
    // No worker in Orca did this work: 'Công cụ' says where to look.
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(page.locator('#panel-tools')).toHaveText('Việc này không có worker trong Orca. lò rèn làm, xem ở phần lò rèn.');

    // A card without runs is as it always was: two tabs, and it opens on its history.
    await openCard(page, FILTER);
    expect(await tabNames(page)).toEqual(['Lịch sử', 'Công cụ']);
    await expect(page.getByRole('tab', { name: 'Lịch sử' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#tab-runs')).toBeHidden();
    await expect(runsPanel(page)).toBeHidden();
    await expect(runsPanel(page)).toBeEmpty();
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(page.locator('#panel-tools')).toHaveText('Bot tự làm việc này, không có nhật ký công cụ.');
    // And back on the card with runs, it opens on them again.
    await openCard(page, SEARCH);
    await expect(page.getByRole('tab', { name: 'lò rèn' })).toHaveAttribute('aria-selected', 'true');
  });

  test('each run: its state, what was asked, its own numbers, its steps while it is at work, and its log with the older rounds folded', async ({ page }) => {
    await withRunsOfSearch();
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    const [atWork, long, givenUp] = [runBlocks(page).nth(0), runBlocks(page).nth(1), runBlocks(page).nth(2)];

    // At work: the steps, the one that runs marked, and no number it does not have yet.
    await expect(atWork.locator('.st')).toHaveText('Đang chạy');
    await expect(atWork.locator('.st .dot')).toHaveAttribute('data-run', 'running');
    await expect(atWork.locator('.goal')).toHaveText('Today the list of authors is sorted without regard to marks');
    expect(await numsOf(atWork)).toEqual(['1 vòng', '1 phút', '0,03 USD']);
    await expect(atWork.locator('.steps li')).toHaveText(['Kế hoạch', 'Viết code', 'Build', 'Test', 'Chấm', 'Soát lỗi', 'Duyệt', 'Gộp']);
    await expect(atWork.getByRole('list', { name: 'Các bước của việc 2' })).toBeVisible();
    expect(await atWork.locator('.steps li').evaluateAll((steps) => steps.map((step) => `${step.className}${step.getAttribute('aria-current') ?? ''}`))).toEqual(['done', 'nowstep', '', '', '', '', '', '']);
    expect(await logOf(atWork)).toEqual([`${hhmm(made.ms(59))} Bắt đầu`]);

    // Done and merged: the numbers of this run alone, and its log, newest first.
    await expect(long.locator('.st')).toHaveText('Đã gộp');
    await expect(long.locator('.st .dot')).toHaveAttribute('data-run', 'done');
    expect(await numsOf(long)).toEqual(['6 vòng', '73 phút', '8,40 USD', '4/4 tiêu chí đạt']);
    await expect(long.locator('.steps')).toHaveCount(0);
    expect(await logOf(long)).toEqual([
      `${hhmm(made.ms(59))} Đã gộp`,
      `${hhmm(made.ms(58))} ana duyệt`,
      `${hhmm(made.ms(55))} Vòng 6: đạt 4/4 tiêu chí, người soát nêu 1 điểm. Chờ duyệt`,
      `${hhmm(made.ms(47))} ana trả lại để sửa`,
      `${hhmm(made.ms(41))} Vòng 5: đạt 4/4 tiêu chí, người soát nêu 2 điểm. Chờ duyệt`,
    ]);
    // What a person did stands out.
    await expect(long.locator('.runlog b')).toHaveText(['ana duyệt', 'ana trả lại']);
    // And stands on one line with the rest of its sentence.
    expect(await long.locator('.runlog li').nth(3).evaluate((row) => {
      const [name, rest] = [row.querySelector('b')!.getBoundingClientRect(), row.lastElementChild!.getBoundingClientRect()];
      return Math.round(rest.height) <= Math.round(name.height) + 4;
    })).toBe(true);
    // The four rounds before those two wait behind a button.
    const more = long.getByRole('button', { name: 'Xem 4 vòng trước' });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    await expect(long.getByRole('button', { name: 'Thu gọn' })).toHaveAttribute('aria-expanded', 'true');
    expect((await logOf(long)).slice(5)).toEqual([
      `${hhmm(made.ms(31))} Vòng 4: đạt 4/4 tiêu chí, người soát nêu 2 điểm. Tự sửa tiếp`,
      `${hhmm(made.ms(22))} Vòng 3: đạt 3/4 tiêu chí. Tự sửa tiếp`,
      `${hhmm(made.ms(12))} Vòng 2: test hỏng. Tự sửa tiếp`,
      `${hhmm(made.ms(2))} Vòng 1: đạt 4/4 tiêu chí, người soát nêu 3 điểm. Tự sửa tiếp`,
      `${hhmm(made.ms(-15))} Bắt đầu`,
    ]);
    // Where it can be looked at: a link that says on which machine it opens.
    const there = long.getByRole('link', { name: 'Mở trong lò rèn để xem code (chỉ trên Máy xưởng)' });
    await expect(there).toHaveAttribute('href', runUrl(1));
    await expect(there).toHaveAttribute('rel', 'noopener noreferrer');

    // Given up: why, and no money or criteria it never had... but its own minutes and money.
    await expect(givenUp.locator('.st')).toHaveText('Đã huỷ (hết hạn)');
    expect(await numsOf(givenUp)).toEqual(['1 vòng', '10 phút', '0,40 USD']);
    expect(await logOf(givenUp)).toEqual([`${hhmm(made.ms(-30))} Đã huỷ`, `${hhmm(made.ms(-40))} Bắt đầu`]);
    await expect(givenUp.getByRole('button')).toHaveCount(0);

    // Only to look at: nothing in the part approves, sends back, runs or stops anything.
    await expect(runsPanel(page).getByRole('button')).toHaveText(['Thu gọn']);
    expect(await runsPanel(page).locator('input, textarea, select, form, [contenteditable]').count()).toBe(0);

    // A refresh keeps the older rounds open.
    await readNow(page);
    await page.waitForTimeout(200);
    await expect(long.getByRole('button', { name: 'Thu gọn' })).toBeVisible();
  });

  test('every state a run can be in, and every line a log can hold', async ({ page }) => {
    const { at, run, running, queued, round, answer } = made;
    const states: [Row, string, string, string[]][] = [
      [queued(1), 'Xếp hàng', 'queued', ['0 vòng']],
      [running(2, 'plan', 50), 'Đang chạy', 'running', ['1 vòng', '10 phút', '0,03 USD']],
      [run(3, { state: 'waiting', merge: null, step: 'approval', finishedAt: null, costUsd: 1234.5 }), 'Chờ duyệt', 'waiting', ['2 vòng', '20 phút', '1234,50 USD', '3/3 tiêu chí đạt']],
      [run(4, { merge: null }), 'Đã xong', 'done', ['2 vòng', '18 phút', '1,25 USD', '3/3 tiêu chí đạt']],
      [run(5, { merge: 'pending', step: 'merge' }), 'Đã xong, chờ gộp', 'done', ['2 vòng', '18 phút', '1,25 USD', '3/3 tiêu chí đạt']],
      [run(6, { merge: 'merged', costUsd: 0 }), 'Đã gộp', 'done', ['2 vòng', '18 phút', '0,00 USD', '3/3 tiêu chí đạt']],
      [run(7, { merge: 'failed', reason: 'merge_conflict' }), 'Đã xong, gộp không được (xung đột khi gộp)', 'failed', ['2 vòng', '18 phút', '1,25 USD', '3/3 tiêu chí đạt']],
      [run(8, { state: 'failed', merge: null, reason: 'gate_red', criteria: { pass: 1, total: 3 }, costUsd: null }), 'Hỏng (kiểm tra không đạt)', 'failed', ['2 vòng', '18 phút', '1/3 tiêu chí đạt']],
      [run(9, { state: 'failed', merge: null, reason: 'unverified', criteria: null }), 'Hỏng (có tiêu chí không kiểm được)', 'failed', ['2 vòng', '18 phút', '1,25 USD']],
      [run(10, { state: 'cancelled', merge: null, reason: 'cancelled' }), 'Đã huỷ', 'cancelled', ['2 vòng', '18 phút', '1,25 USD', '3/3 tiêu chí đạt']],
    ];
    const moreReasons: [string, string][] = [['expired', 'hết hạn'], ['coding_failed', 'viết code hỏng'], ['baseline_moved', 'nhánh gốc đã đổi'], ['error', 'lỗi'], ['cancelled', 'bị huỷ']];
    const lines: [Row, string][] = [
      [{ kind: 'started' }, 'Bắt đầu'],
      [{ kind: 'approved', by: 'ana' }, 'ana duyệt'],
      [{ kind: 'approved' }, 'Đã duyệt'],
      [{ kind: 'rejected', by: 'ana' }, 'ana trả lại để sửa'],
      [{ kind: 'rejected' }, 'Bị trả lại để sửa'],
      [{ kind: 'merged' }, 'Đã gộp'],
      [{ kind: 'merge_failed' }, 'Gộp không được'],
      [{ kind: 'failed' }, 'Hỏng'],
      [{ kind: 'cancelled' }, 'Đã huỷ'],
      [round(1, 0), 'Vòng 1: đạt 3/3 tiêu chí, người soát nêu 2 điểm. Tự sửa tiếp'],
      // Nothing raised is said in words: "0 điểm" would read like a mark of zero.
      [round(2, 0, { stopped: null, findings: 0, next: 'approval' }), 'Vòng 2: đạt 3/3 tiêu chí, người soát không nêu gì. Chờ duyệt'],
      // The reviewer still has points, and there are no rounds left: it waits for a person.
      [round(3, 0, { findings: 1, next: 'approval' }), 'Vòng 3: đạt 3/3 tiêu chí, người soát nêu 1 điểm. Chờ duyệt'],
      // It broke while the code was written: nothing was judged or reviewed.
      [round(4, 0, { stopped: 'code', criteria: null, findings: null, next: 'end' }), 'Vòng 4: viết code hỏng. Dừng'],
      [round(5, 0, { stopped: 'build', criteria: null, findings: null }), 'Vòng 5: build hỏng. Tự sửa tiếp'],
      [round(6, 0, { stopped: 'test', criteria: null, findings: null }), 'Vòng 6: test hỏng. Tự sửa tiếp'],
      // A criterion that cannot be checked: the run ends there.
      [round(7, 0, { stopped: 'judge', criteria: { pass: 2, total: 3 }, findings: null, next: 'end' }), 'Vòng 7: đạt 2/3 tiêu chí. Dừng'],
      [round(8, 0, { stopped: 'judge', criteria: null, findings: null, next: 'end' }), 'Vòng 8: dừng ở bước Chấm. Dừng'],
      [round(9, 0, { stopped: null, criteria: null, findings: null, next: null }), 'Vòng 9'],
    ];
    const cards = [...states.map(([row]) => row), ...moreReasons.map(([reason], n) => run(20 + n, { state: 'failed', merge: null, reason })), run(30, { log: lines.map(([entry]) => ({ ...entry, at: at(30) })) })];
    inside.set(SEARCH, insideOf({ urls: cards.map((row) => runUrl(Number(String(row.id).slice(0, 8)))) }));
    await readMachine(answer(cards));
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    await expect(runBlocks(page)).toHaveCount(cards.length);

    /** The run of made-up task `n`, by the piece of work it is: all start at the same minute, so they keep the order given. */
    const block = (index: number) => runBlocks(page).nth(index);
    for (const [index, [, words, hue, nums]] of states.entries()) {
      // The run in the queue has not started: it is numbered last, and so stands first.
      const at = index === 0 ? 0 : index;
      await expect(block(at).locator('.st'), words).toHaveText(words);
      await expect(block(at).locator('.st .dot')).toHaveAttribute('data-run', hue);
      expect(await numsOf(block(at)), words).toEqual(nums);
    }
    await expect(block(0).locator('h3')).toHaveText(`Việc ${cards.length}`);
    // Steps only while a step is at work: the run at work and the one that waits for a person.
    await expect(runsPanel(page).locator('.steps')).toHaveCount(2);
    await expect(block(2).locator('.steps .now')).toHaveText('Duyệt');
    await expect(block(2).locator('.steps .done')).toHaveCount(6);
    await expect(block(1).locator('.steps .now')).toHaveText('Kế hoạch');
    for (const [n, [, words]] of moreReasons.entries()) await expect(block(states.length + n).locator('.st')).toHaveText(`Hỏng (${words})`);

    const last = block(cards.length - 1);
    await last.getByRole('button', { name: /^Xem \d+ vòng trước$/ }).click();
    expect(await logOf(last)).toEqual(lines.map(([, words]) => `${hhmm(made.ms(30))} ${words}`));
  });

  test('what the board does not know is shown as "không rõ", and breaks nothing beside it', async ({ page }) => {
    const { at, run, round, answer } = made;
    const strange = run(2, {
      state: 'paused', merge: 'squashed', step: 'deploy', round: '2', startedAt: 'sớm', costUsd: '1.25', criteria: { pass: 9, total: 3 }, reason: 'vì thế',
      log: [
        { at: at(50), kind: 'deployed' },
        { at: 'sớm', kind: 'merged' },
        round(3, 45, { round: 1.5, stopped: 'lint', criteria: 'tốt', findings: -1, next: 'again' }),
        round(2, 40, { stopped: 'lint', criteria: null, findings: null, next: null }),
        'not an entry',
      ],
    });
    const cards = [
      run(3, { state: 'done', merge: 'squashed' }),
      run(4, { state: 'running', merge: null, step: 'deploy', finishedAt: null }),
      strange,
      { id: 'không phải id', title: 'Lượt không có id' },
      'not a run',
      run(1),
    ];
    inside.set(SEARCH, insideOf({ urls: [1, 2, 3, 4].map(runUrl) }));
    await readMachine(answer(cards, { problem: 'on fire' }));
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(String(error)));
    await page.goto(baseUrl);
    await openCard(page, SEARCH);

    await expect(runBlocks(page).locator('h3')).toHaveText(['Việc 4', 'Việc 3', 'Việc 2', 'Việc 1']);
    const [odd, merged, steps, good] = [runBlocks(page).nth(0), runBlocks(page).nth(1), runBlocks(page).nth(2), runBlocks(page).nth(3)];
    // The run that is strange all over: it has not started as far as the board can tell, so it is numbered last.
    await expect(odd.locator('.st')).toHaveText('Trạng thái không rõ (không rõ lý do)');
    expect(await numsOf(odd)).toEqual(['không rõ vòng', 'không rõ phút', 'không rõ USD', 'không rõ tiêu chí đạt']);
    await expect(odd.locator('.steps')).toHaveCount(0);
    await expect(odd.locator('.sub').first()).toHaveText('Đang ở bước không rõ');
    expect(await logOf(odd)).toEqual([
      `${hhmm(made.ms(50))} Mục không rõ`,
      'không rõ Đã gộp',
      `${hhmm(made.ms(45))} Vòng không rõ: đạt không rõ tiêu chí, người soát nêu không rõ điểm. Tiếp theo: không rõ`,
      `${hhmm(made.ms(40))} Vòng 2: dừng ở bước không rõ`,
    ]);
    await expect(steps.locator('.st')).toHaveText('Đang chạy');
    await expect(steps.locator('.sub').first()).toHaveText('Đang ở bước không rõ');
    await expect(merged.locator('.st')).toHaveText('Đã xong, gộp: không rõ');
    // The run beside them is whole, and the two that are no runs are simply not there.
    await expect(good.locator('.st')).toHaveText('Đã gộp');
    expect(await numsOf(good)).toEqual(['2 vòng', '18 phút', '1,25 USD', '3/3 tiêu chí đạt']);
    await expect(panel(page)).not.toContainText('Lượt không có id');
    // A problem of a kind the board does not know: the numbers are the last ones, for a reason that is not known.
    await expect(runsPanel(page).locator('.note')).toHaveText(`Chưa đọc lại được số liệu của lò rèn trên Máy xưởng (không rõ lý do). Số liệu lần cuối, lúc ${hhmm(NOW)}.`);
    expect(problems).toEqual([]);
  });

  test('what was asked, who approved and the names of the tool and its machine are text: no link, no mark, never HTML', async ({ page }) => {
    const { at, run, answer } = made;
    const hostile = '<img src=x onerror="window.pwned=21"><b>đậm</b>';
    const title = 'Today `demo sum` prints **the total** twice, see [the note](https://example.org/note) and http://localhost:3000/x in docs/sum.md';
    inside.set(SEARCH, insideOf({ urls: [1, 2, 3, 4, 5].map(taskLink) }));
    await readMachine(answer(
      [
        run(1, { title, log: [{ at: at(58), kind: 'approved', by: hostile }, { at: at(57), kind: 'rejected', by: '[ana](https://example.org/ana) **ana**' }] }),
        run(2, { title: hostile }),
        run(3, { url: 'javascript:window.pwned=22' }),
        run(4, { url: 'data:text/html,<script>window.pwned=23</script>' }),
        run(5, { title: null }),
      ],
      { name: `lò <i>rèn</i>`, where: hostile },
    ));
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
    await page.goto(baseUrl);
    await openCard(page, SEARCH);

    await expect(page.locator('#tab-runs')).toHaveText('lò <i>rèn</i>');
    await expect(runsPanel(page).locator('.note')).toHaveText(`Số liệu của lò <i>rèn</i> trên ${hostile}, lúc ${hhmm(NOW)}`);
    // All five started at the same minute: they stand in the order the machine gives them.
    const plain = 'Today the demo prints the total twice';
    const goals = runsPanel(page).locator('.goal');
    await expect(goals).toHaveText([title, hostile, plain, plain]); // a run without what was asked has no such line
    // The line is the text as it was written: backticks, stars, brackets and addresses, none of them turned into anything.
    expect(await goals.evaluateAll((lines) => lines.map((line) => line.children.length))).toEqual([0, 0, 0, 0]);
    const first = runBlocks(page).nth(0);
    await expect(first.locator('.runlog b')).toHaveText([`${hostile} duyệt`, '[ana](https://example.org/ana) **ana** trả lại']);
    // The only elements made of this data are the links to the runs that have a web address.
    expect(await runsPanel(page).locator('img, script, i, strong, code, iframe, object').count()).toBe(0);
    expect(await runsPanel(page).locator('b').evaluateAll((bold) => bold.every((part) => part.children.length === 0))).toBe(true);
    const links = await runsPanel(page).locator('a').evaluateAll((all) => all.map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('rel'), link.getAttribute('target')]));
    expect(links).toEqual([1, 2, 5].map((n) => [`Mở trong lò <i>rèn</i> để xem code (chỉ trên ${hostile})`, runUrl(n), 'noopener noreferrer', '_blank']));
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
    expect(dialogs).toEqual([]);
  });

  test('numbers that are not of now say so, why, and of when they are', async ({ page }) => {
    const { at, run, answer } = made;
    inside.set(SEARCH, insideOf({ urls: [taskLink(1)] }));
    await readMachine(answer([run(1)]));
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    const note = runsPanel(page).locator('.note');
    const whose = 'số liệu của lò rèn trên Máy xưởng';
    await expect(note).toHaveText(`Số liệu của lò rèn trên Máy xưởng, lúc ${hhmm(NOW)}`);

    // The board cannot read the other machine: the numbers stay, and are called the last ones.
    const failures: [Error, string][] = [
      [new SourceError('timeout', 'made-up'), 'hết thời gian chờ'],
      [new SourceError('failed', 'made-up'), 'không kết nối được'],
      [new SourceError('bad-output', 'made-up'), 'câu trả lời không đọc được'],
    ];
    for (const [error, why] of failures) {
      await readMachine(error);
      await readNow(page);
      await expect(note).toHaveText(`Chưa đọc lại được ${whose} (${why}). Số liệu lần cuối, lúc ${hhmm(NOW)}.`);
      await expect(note).toHaveClass(/warn/);
      await expect(runBlocks(page)).toHaveCount(1);
      expect(await numsOf(runBlocks(page).first())).toEqual(['2 vòng', '18 phút', '1,25 USD', '3/3 tiêu chí đạt']);
    }
    // The other machine answers, and says that it cannot read its tool: its numbers are of its last good read.
    for (const [problem, why] of [['unreachable', 'lò rèn không trả lời'], ['refused', 'lò rèn từ chối']] as const) {
      await readMachine(answer([run(1)], { readAt: at(20), problem }));
      await readNow(page);
      await expect(note).toHaveText(`Chưa đọc lại được ${whose} (${why}). Số liệu lần cuối, lúc ${hhmm(made.ms(20))}.`);
    }
    // It answers without a word of a problem, but with numbers it read long ago.
    await readMachine(answer([run(1)], { readAt: at(57) }));
    await readNow(page);
    await expect(note).toHaveText(`Chưa có ${whose} mới hơn. Số liệu lần cuối, lúc ${hhmm(made.ms(57))}.`);
    await expect(note).toHaveClass(/warn/);
    // Read again, of now: the plain line is back.
    await readMachine(answer([run(1)]));
    await readNow(page);
    await expect(note).toHaveText(`Số liệu của lò rèn trên Máy xưởng, lúc ${hhmm(NOW)}`);
    await expect(note).not.toHaveClass(/warn/);
    // Numbers that were of now grow old by themselves, without a read: two minutes is the limit.
    runsClock = NOW + 2 * MINUTE + 1000;
    await readNow(page);
    await expect(note).toHaveText(`Chưa có ${whose} mới hơn. Số liệu lần cuối, lúc ${hhmm(NOW)}.`);
  });

  test('numbers that were never read: the links stay links, and the card says that no numbers were read', async ({ page }) => {
    inside.set(SEARCH, insideOf({
      urls: [taskLink(1), 'https://example.org/thu-vien/ban-ve'],
      events: [happened('linked', { actor: { kind: 'bot', botId: 'Sen' }, links: [{ kind: 'url', text: taskLink(1) }] })],
    }));
    inside.set(FILTER, insideOf({ urls: ['https://example.org/so-tay/ban-ve'] }));
    await readMachine(new SourceError('timeout', 'made-up'));
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    expect(await tabNames(page)).toEqual(['Lịch sử', 'Công cụ']);
    await expect(fact(page, 'Liên kết').getByRole('link')).toHaveText(['localhost:1234/tasks/00000001-2222-4222-8222-222222222222', 'example.org/thu-vien/ban-ve']);
    await expect(fact(page, 'Liên kết').locator('.sub')).toHaveText('Chưa đọc được số liệu lượt chạy lần nào: liên kết tới lượt chạy vẫn hiện ở đây.');
    await expect(historyRows(page).locator('.what')).toHaveText(['Sen gắn một liên kết']);
    // A card none of whose links could be a run is told nothing.
    await openCard(page, FILTER);
    await expect(fact(page, 'Liên kết').locator('.sub')).toHaveCount(0);

    // The other machine has never read its tool: it answers, with no numbers. The same.
    await readMachine(made.answer([], { readAt: null, problem: 'unreachable' }));
    await openCard(page, SEARCH);
    expect(await tabNames(page)).toEqual(['Lịch sử', 'Công cụ']);
    await expect(fact(page, 'Liên kết').locator('.sub')).toHaveCount(1);

    // Then the numbers come: the part is there and the line and the links to runs are gone. The reader stays where they are.
    await readMachine(made.answer([made.run(1)]));
    await readNow(page);
    await expect.poll(() => tabNames(page)).toEqual(['lò rèn', 'Lịch sử', 'Công cụ']);
    await expect(page.getByRole('tab', { name: 'Lịch sử' })).toHaveAttribute('aria-selected', 'true');
    await expect(fact(page, 'Liên kết').getByRole('link')).toHaveText(['example.org/thu-vien/ban-ve']);
    await expect(fact(page, 'Liên kết').locator('.sub')).toHaveCount(0);
    await expect(page.locator('#panel-history')).toHaveText('Chưa có gì trong lịch sử.');
  });

  test('the tab a reader picked stays through every refresh; the keyboard goes through the tabs that are there', async ({ page, browserName }) => {
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    await withRunsOfSearch();
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    const [runsTab, historyTab, toolsTab] = ['lò rèn', 'Lịch sử', 'Công cụ'].map((name) => page.getByRole('tab', { name }));
    await expect(runsTab).toHaveAttribute('aria-selected', 'true');

    // On the runs: new numbers come, and the tab and what was opened stay.
    await runBlocks(page).nth(1).getByRole('button', { name: 'Xem 4 vòng trước' }).click();
    await readMachine(made.answer([made.running(3, 'test', 59, { task: made.run(2).task, round: 2 }), longRun()]));
    await readNow(page);
    await expect(runBlocks(page).first().locator('.steps .now')).toHaveText('Test');
    await expect(runsTab).toHaveAttribute('aria-selected', 'true');
    await expect(runBlocks(page).nth(1).getByRole('button', { name: 'Thu gọn' })).toBeVisible();

    // The reader goes to the history: it stays there, whatever the numbers do.
    await historyTab.click();
    await readMachine(made.answer([made.running(3, 'judge', 59, { task: made.run(2).task, round: 3 }), longRun()]));
    await readNow(page);
    await page.getByRole('tab', { name: 'lò rèn' }).waitFor();
    await page.waitForTimeout(300);
    await expect(historyTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#panel-history')).toBeVisible();
    await expect(runsPanel(page)).toBeHidden();

    // The keyboard: the tabs are one stop, and the arrows go round the three of them.
    await historyTab.focus();
    for (const [key, to] of [['ArrowRight', toolsTab], ['ArrowRight', runsTab], ['ArrowRight', historyTab], ['ArrowLeft', runsTab], ['ArrowLeft', toolsTab]] as const) {
      await page.keyboard.press(key);
      await expect(to).toBeFocused();
      await expect(to).toHaveAttribute('aria-selected', 'true');
    }
    await page.keyboard.press('ArrowRight');
    await expect(runsTab).toBeFocused();
    expect(await page.locator('.tabs [role=tab]').evaluateAll((tabs) => tabs.map((one) => (one as HTMLElement).tabIndex))).toEqual([0, -1, -1]);
    // From the tab into its part: the link of the run at work, then the button of the older rounds of the next.
    await page.keyboard.press(tab);
    await expect(runBlocks(page).nth(0).getByRole('link')).toBeFocused();
    await page.keyboard.press(tab);
    await expect(runBlocks(page).nth(1).getByRole('button', { name: 'Thu gọn' })).toBeFocused();

    // The card loses its runs while the reader is on them (the links were taken away): the history is shown, with two tabs.
    await runsTab.click();
    inside.set(SEARCH, insideOf({ urls: ['https://example.org/thu-vien/ban-ve'] }));
    await readNow(page);
    await expect.poll(() => tabNames(page)).toEqual(['Lịch sử', 'Công cụ']);
    await expect(historyTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#panel-history')).toBeVisible();
    await historyTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(toolsTab).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(historyTab).toBeFocused();
  });

  test('a read that brings only a newer time draws the line of the numbers again and no run: a selection and the keyboard keep their place', async ({ page }) => {
    const { at, answer, run } = made;
    // No run at work: nothing in a run changes with the time the numbers were read.
    const finished = () => [longRun(), run(2, { title: 'Today the list of authors has no page numbers' })];
    inside.set(SEARCH, insideOf({ urls: [taskLink(1), taskLink(2)] }));
    await readMachine(answer(finished()));
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    const note = runsPanel(page).locator('.note');
    await expect(note).toHaveText(`Số liệu của lò rèn trên Máy xưởng, lúc ${hhmm(NOW)}`);
    await runBlocks(page).nth(1).getByRole('button', { name: 'Xem 4 vòng trước' }).click();

    // The reader stands on the link of a run with the keyboard, and has selected what was asked of the other.
    await page.evaluate(() => {
      const panel = document.getElementById('panel-runs')!;
      (window as unknown as { drawn: Element[] }).drawn = [...panel.querySelectorAll('.job, .job *')];
      panel.querySelectorAll<HTMLElement>('.run a')[1]!.focus();
      getSelection()!.selectAllChildren(panel.querySelectorAll('.goal')[0]!);
    });
    const seen = () => page.evaluate(() => {
      const drawn = (window as unknown as { drawn: Element[] }).drawn;
      const now = [...document.querySelectorAll('#panel-runs .job, #panel-runs .job *')];
      return {
        sameNodes: now.length === drawn.length && now.every((node, index) => node === drawn[index]),
        selected: String(getSelection()),
        focus: [document.activeElement!.tagName, document.activeElement!.getAttribute('href')],
      };
    });
    const untouched = { sameNodes: true, selected: 'Today the list of authors has no page numbers', focus: ['A', runUrl(1)] };
    expect(await seen()).toEqual(untouched);

    // The other machine reads its tool again and again, as it does every 30 seconds: the same runs, a later time.
    for (const minute of [61, 62, 63]) {
      await readMachine(answer(finished(), { readAt: at(minute) }));
      await readNow(page);
      await expect(note).toHaveText(`Số liệu của lò rèn trên Máy xưởng, lúc ${hhmm(made.ms(minute))}`);
      expect(await seen()).toEqual(untouched);
    }
    // The line itself changes, also to the one of numbers that are not of now, and still no run is drawn again.
    await readMachine(new SourceError('timeout', 'made-up'));
    await readNow(page);
    await expect(note).toHaveText(`Chưa đọc lại được số liệu của lò rèn trên Máy xưởng (hết thời gian chờ). Số liệu lần cuối, lúc ${hhmm(made.ms(63))}.`);
    await expect(note).toHaveClass(/warn/);
    expect(await seen()).toEqual(untouched);
    await expect(runBlocks(page).nth(1).getByRole('button', { name: 'Thu gọn' })).toBeVisible();
    // There is one line, above the runs.
    expect(await runsPanel(page).evaluate((panel) => [panel.querySelectorAll('.note').length, panel.firstElementChild!.contains(panel.querySelector('.note'))])).toEqual([1, true]);
  });

  test('a run at work changes its numbers: the keyboard stays on the link it stood on', async ({ page }) => {
    const { at, answer, running } = made;
    const atWork = (over: Row) => running(3, 'code', 59, { task: made.run(2).task, title: 'Today the list of authors is sorted without regard to marks', ...over });
    inside.set(SEARCH, insideOf({ urls: [taskLink(1), taskLink(2)] }));
    await readMachine(answer([atWork({}), longRun()]));
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    const [work, long] = [runBlocks(page).nth(0), runBlocks(page).nth(1)];
    expect(await numsOf(work)).toEqual(['1 vòng', '1 phút', '0,03 USD']);

    // On the link of the run at work, whose numbers change with the next read.
    await work.getByRole('link').focus();
    await readMachine(answer([atWork({ step: 'test', round: 2, costUsd: 0.5 }), longRun()], { readAt: at(62) }));
    await readNow(page);
    await expect.poll(() => numsOf(work)).toEqual(['2 vòng', '3 phút', '0,50 USD']);
    await expect(work.locator('.steps .now')).toHaveText('Test');
    await expect(work.getByRole('link')).toBeFocused();
    await expect(work.getByRole('link')).toHaveAttribute('href', runUrl(3));

    // On the link of the run beside it, which does not change: the same.
    await long.getByRole('link').focus();
    await readMachine(answer([atWork({ step: 'judge', round: 2, costUsd: 0.75 }), longRun()], { readAt: at(63) }));
    await readNow(page);
    await expect.poll(() => numsOf(work)).toEqual(['2 vòng', '4 phút', '0,75 USD']);
    await expect(long.getByRole('link')).toBeFocused();
    await expect(long.getByRole('link')).toHaveAttribute('href', runUrl(1));
    await expect(page.getByRole('button', { name: 'Đóng' })).not.toBeFocused();
  });

  test('a reader who picks a tab before the card is read keeps it', async ({ page }) => {
    await withRunsOfSearch();
    const slow = makeDetail();
    detail = { item: async (...args) => { await new Promise((done) => setTimeout(done, 800)); return slow.item(...args); }, worker: (...args) => slow.worker(...args) };
    await page.goto(baseUrl);
    await cardOf(page, SEARCH).getByRole('button').click();
    await expect(page.locator('#detail-problem')).toHaveText('Đang đọc chi tiết…');
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(page.getByRole('tab', { name: 'lò rèn' })).toBeVisible(); // read: the part is there
    await expect(page.getByRole('tab', { name: 'Công cụ' })).toHaveAttribute('aria-selected', 'true');
    await expect(runsPanel(page)).toBeHidden();
  });

  test('the page asks its own server and nobody else, runs or not', async ({ page }) => {
    await withRunsOfSearch();
    const requests: string[] = [];
    const problems: string[] = [];
    page.on('request', (request) => requests.push(`${request.method()} ${new URL(request.url()).origin}${new URL(request.url()).pathname}`));
    page.on('console', (message) => {
      if (message.location().url.endsWith('/favicon.ico')) return;
      if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
    });
    page.on('pageerror', (error) => problems.push(String(error)));
    await page.goto(baseUrl);
    await openCard(page, SEARCH);
    await runBlocks(page).nth(1).getByRole('button', { name: 'Xem 4 vòng trước' }).click();
    await readNow(page);
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await page.getByRole('tab', { name: 'lò rèn' }).click();
    await page.waitForTimeout(300);
    const allowed = new Set(['/', '/board.css', '/board.js', '/api/board', '/api/item', '/favicon.ico'].map((p) => `GET ${baseUrl}${p}`));
    expect(requests.filter((request) => !allowed.has(request))).toEqual([]);
    expect(requests).toContain(`GET ${baseUrl}/api/item`);
    expect(problems).toEqual([]);
  });
});


// ---- the numbers of the items ----

const GUIDE = 'Viết hướng dẫn cho thủ thư'; // an item of Sen that Orca gave no number for
const SYNC = 'Đồng bộ lịch tập với đồng hồ'; // an item of Lan Anh, on the other machine: its 127 is not Mai's
const numberOn = (page: Page, title: string) => cardOf(page, title).locator('.num');
const selected = (page: Page) => page.evaluate(() => String(getSelection()));

/** The middle of what a locator finds, for the mouse or a finger. */
async function middleOf(node: Locator): Promise<[number, number]> {
  const box = (await node.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/**
 * What is out of place among the things in sight: numbers that reach out of their card (or out
 * of the detail), cards that reach out of their column, and words left with less than 60 px on
 * the row they share with a number.
 */
async function outOfPlace(page: Page) {
  return page.evaluate(() => {
    const inSight = (node: Element) => node.getClientRects().length > 0;
    const inside = (inner: Element, outer: Element) => {
      const a = inner.getBoundingClientRect();
      const b = outer.getBoundingClientRect();
      return a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
    };
    const numbers = [...document.querySelectorAll('.card .num, #detail .num')].filter(inSight);
    return {
      numbers: numbers.filter((num) => !inside(num, num.closest('.card, #detail')!)).length,
      cards: [...document.querySelectorAll('.card')].filter(inSight).filter((card) => !inside(card, card.closest('.col')!)).length,
      squeezed: numbers.filter((num) => {
        const words = num.matches('.who > .num') ? num.parentElement!.children[1]!.getBoundingClientRect() : null;
        const box = num.getBoundingClientRect();
        return words !== null && words.top < box.bottom && box.top < words.bottom && words.width < 60;
      }).length,
    };
  });
}

test.describe('Giao ban board: the numbers of the items', () => {
  test('every card shows the number of its item, in both views and on top of the detail: # on this Mac, a letter of the machine on another', async ({ page }) => {
    await page.goto(baseUrl);
    // By status. Mai's 127 and Lan Anh's 127 are two items: the other machine counts on its own.
    await expect(column(page, 'status:in_progress').locator('.card .num')).toHaveText(['#127', '#58']);
    await expect(column(page, 'status:waiting').locator('.card .num')).toHaveText(['#9', 'M127']);
    await expect(numberOn(page, FILTER)).toHaveText('#127');
    await expect(numberOn(page, SYNC)).toHaveText('M127');
    // The number ends the last row of the card.
    await expect(cardOf(page, SYNC).locator('.who')).toHaveText('LLan Anh · lich-tap' + 'M127');
    // Twelve cards, one of them of an item without a number: it has none, and nothing else of it is missing.
    await expect(page.locator('.card')).toHaveCount(12);
    await expect(page.locator('.card .num')).toHaveCount(11);
    await expect(numberOn(page, GUIDE)).toHaveCount(0);
    await expect(cardOf(page, GUIDE).locator('.who')).toHaveText('SSen');
    // Read like the title beside it, not like the small grey words: the same size, weight and colour.
    const looks = (node: Locator) => node.evaluate((n) => { const s = getComputedStyle(n); return [s.fontSize, s.fontWeight, s.color]; });
    expect(await looks(numberOn(page, FILTER))).toEqual(await looks(cardOf(page, FILTER).locator('h3')));

    // By bot: the same numbers on the same cards.
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await expect(page.locator('section.col').first().locator('.card .num')).toHaveText(['#54', '#127', '#9', '#48']);
    await expect(numberOn(page, SYNC)).toHaveText('M127');
    await expect(cardOf(page, SYNC).locator('.who')).toHaveText('Đang đợi · lich-tap' + 'M127');
    await expect(page.locator('.card .num')).toHaveCount(11);
    await expect(numberOn(page, GUIDE)).toHaveCount(0);

    // On top of the detail, before the status.
    await openAllRows(page);
    await openCard(page, FILTER);
    await expect(page.locator('#detail-meta .num')).toHaveText('#127');
    await expect(page.locator('#detail-meta')).toHaveText('#127' + 'Đang làm' + 'Mai · so-tay-nau-an');
    await openCard(page, SYNC);
    await expect(page.locator('#detail-meta')).toHaveText('M127' + 'Đang đợi' + 'Lan Anh · lich-tap');
    await openCard(page, GUIDE);
    await expect(page.locator('#detail-meta')).toHaveText('Sắp làm' + 'Sen');
    await expect(page.locator('#detail-meta .num')).toHaveCount(0);

    // The letters of a machine change (another machine with the same first letter is paired): the cards follow.
    current = snapshotOf(current.bots.map((b) => (b.machine === null ? b : { ...b, mark: 'MÁYP' })));
    await readNow(page);
    await expect(numberOn(page, SYNC)).toHaveText('MÁYP127');
    await openCard(page, SYNC);
    await expect(page.locator('#detail-meta .num')).toHaveText('MÁYP127');
  });

  test('a number is text to select and copy: a click selects all of it and opens nothing; a click beside it, and Enter, still open the card', async ({ page, context, browserName }) => {
    await page.goto(baseUrl);
    const number = numberOn(page, FILTER);
    const [x, y] = await middleOf(number);
    // The number is what the mouse meets there, not the button that covers the card.
    expect(await page.evaluate(([px, py]) => document.elementFromPoint(px!, py!)!.className, [x, y])).toBe('num');
    expect(await number.evaluate((node) => node.closest('button'))).toBeNull();

    await page.mouse.click(x, y);
    expect(await selected(page)).toBe('#127');
    await expect(panel(page)).toBeHidden();
    // What a copy takes is the selection. (The key itself only in Chromium, whose test browser has a clipboard of its own.)
    if (browserName === 'chromium') {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.keyboard.press('ControlOrMeta+C');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('#127');
    }

    // A double click and a drag across it: the same, and still nothing opens.
    await page.mouse.click(5, 5);
    expect(await selected(page)).toBe('');
    await page.mouse.dblclick(x, y);
    expect(await selected(page)).toBe('#127');
    await page.mouse.click(5, 5);
    const box = (await number.boundingBox())!;
    await page.mouse.move(box.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, y, { steps: 4 });
    await page.mouse.up();
    expect(await selected(page)).toBe('#127');
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('.card.current')).toHaveCount(0);

    // A click on the same row of the card, beside the number, opens the card.
    const card = (await cardOf(page, FILTER).boundingBox())!;
    await page.mouse.click(card.x + 60, y);
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('#detail-title')).toHaveText(FILTER);
    // On top of the detail the number is selected the same way.
    await page.mouse.click(...(await middleOf(page.locator('#detail-meta .num'))));
    expect(await selected(page)).toBe('#127');
    await expect(panel(page)).toBeVisible();

    // The keyboard: the card is still one stop, and Enter opens it.
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(cardOf(page, FILTER).getByRole('button')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('#detail-title')).toHaveText(FILTER);
    // The name of the button is the title alone: the number is read after it, as text of the card.
    await expect(cardOf(page, FILTER).getByRole('button')).toHaveAccessibleName(FILTER);

    // A press on a number that selects nothing (a screen reader or a voice command that
    // activates it does that) opens its card, like a press beside it.
    await numberOn(page, COVER).evaluate((node: HTMLElement) => node.click());
    await expect(page.locator('#detail-title')).toHaveText(COVER);
    expect(await selected(page)).toBe('');
  });

  test('with a finger: a tap on a number opens the card unless it selected the number, and no number of the board shows through the detail', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await context.newPage();
    try {
      await page.goto(baseUrl);
      const [x, y] = await middleOf(numberOn(page, COVER));
      await page.touchscreen.tap(x, y);
      // The engines differ: one selects the number with a tap, another gives the tap to the card. It is one of the two.
      const picked = await selected(page);
      if (picked === '') await expect(panel(page)).toBeVisible();
      else {
        expect(picked).toBe('#54');
        await expect(panel(page)).toBeHidden();
        await page.touchscreen.tap(x - 150, y); // beside the number, on the card
        await expect(panel(page)).toBeVisible();
      }
      await expect(page.locator('#detail-title')).toHaveText(COVER);
      await expect(page.locator('#detail-meta .num')).toHaveText('#54');

      // The detail covers the board, and the numbers of the cards behind it stay behind it: with
      // the board taken out of sight the screen is the same picture. (What is covered cannot be
      // pressed, so asking what is under a point would not see a number that shows through.)
      const behind = await page.evaluate(() => [...document.querySelectorAll('#board .num')]
        .map((num) => num.getBoundingClientRect()).filter((box) => box.width > 0 && box.top >= 0 && box.bottom <= window.innerHeight).length);
      expect(behind).toBeGreaterThan(0);
      await expect(page.locator('#detail-problem')).toBeHidden(); // read: nothing more is drawn
      const withBoard = await page.screenshot();
      await page.evaluate(() => { document.getElementById('board')!.style.visibility = 'hidden'; });
      expect((await page.screenshot()).equals(withBoard)).toBe(true);
    } finally {
      await context.close();
    }
  });

  test('a number that is selected stays selected when the cards are built again', async ({ page }) => {
    await page.goto(baseUrl);
    await page.mouse.click(...(await middleOf(numberOn(page, FILTER))));
    expect(await selected(page)).toBe('#127');
    const mine = () => page.evaluate((title) => {
      const card = [...document.querySelectorAll('#board .card')].find((node) => node.querySelector('h3')!.textContent === title)!;
      const picked = getSelection()!;
      return { selected: String(picked), inThisCard: !picked.isCollapsed && card.contains(picked.anchorNode) };
    }, FILTER);

    // New data: every card is built again, as it is with any change on the board.
    await page.evaluate(() => { (window as unknown as { before: Element }).before = document.querySelector('#board .card')!; });
    current = snapshotOf([...current.bots, bot('Vy', [item('planned', 'Việc vừa thêm', { number: 80 })])]);
    await readNow(page);
    await expect(page.locator('.card h3', { hasText: 'Việc vừa thêm' })).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { before: Element }).before.isConnected)).toBe(false);
    expect(await mine()).toEqual({ selected: '#127', inThisCard: true });
    await expect(panel(page)).toBeHidden();

    // The item gets another number: what was selected is not there any more, and nothing else is selected for it.
    current = snapshotOf(current.bots.map((b) => ({ ...b, items: b.items.map((i) => (i.title === FILTER ? { ...i, number: 128 } : i)) })));
    await readNow(page);
    await expect(numberOn(page, FILTER)).toHaveText('#128');
    expect(await selected(page)).toBe('');
  });

  // The longest label there can be: two machines whose names differ in their last letters only, and the largest number.
  const TIEN = { machine: 'MacBook Pro của Thuỷ Tiên', mark: 'MACBOOKPROCỦATHUỶTI' };
  const TRUC = { machine: 'MacBook Pro của Thuỷ Trúc', mark: 'MACBOOKPROCỦATHUỶTR' };
  const FRAME = 'Vẽ khung thiệp';
  function longLabels(): BoardSnapshot {
    return snapshotOf([
      ...eightBots(true).bots.filter((b) => b.machine === null),
      bot('Lụa', [
        item('needs_you', 'Chọn giấy in thiệp', { number: 12345, line: 'Giấy trơn hay giấy gân?', project: 'thiep-moi-cho-nguoi-moi-bat-dau' }),
        item('in_progress', FRAME, { number: Number.MAX_SAFE_INTEGER }),
      ], TIEN),
      bot('Gấm', [item('waiting', 'Chờ mẫu chữ cho thiệp', { number: 54, project: 'thiep-moi' })], { ...TRUC, stale: true, error: 'timeout', readAt: NOW - 5 * MINUTE }),
    ], { state: 'partial' });
  }

  // A phone, and the window in which the columns are at their narrowest (210 px).
  for (const [width, height, touch] of [[390, 844, true], [1100, 800, false]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${width}x${height}, ${scheme}: the longest label stays inside its card, in every view and in the detail`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch });
        const page = await context.newPage();
        current = longLabels();
        try {
          for (const view of ['status', 'bot', 'project'] as const) {
            await show(page, view);
            // Every card in sight, also those behind '+N việc nữa'.
            const closed = page.locator('.more[aria-expanded=false]');
            while ((await closed.count()) > 0) await closed.first().click();
            if (view !== 'status') await openAllRows(page);
            await expect(numberOn(page, FRAME)).toHaveText('MACBOOKPROCỦATHUỶTI9007199254740991');
            await expect(numberOn(page, 'Chờ mẫu chữ cho thiệp')).toHaveText('MACBOOKPROCỦATHUỶTR54');
            expect(await outOfPlace(page)).toEqual({ numbers: 0, cards: 0, squeezed: 0 });
            const seen = await layout(page);
            expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
            if (width <= 640) expect(seen.boardWidth).toBeLessThanOrEqual(seen.boardRoom);
            expect(await violations(page)).toEqual([]); // the contrast of the numbers among them
          }

          await openCard(page, FRAME);
          await expect(page.locator('#detail-meta .num')).toHaveText('MACBOOKPROCỦATHUỶTI9007199254740991');
          expect(await panel(page).evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
          expect((await outOfPlace(page)).numbers).toBe(0);
          await expect(page.getByRole('button', { name: 'Đóng' })).toBeInViewport({ ratio: 1 });
          const seen = await places(page);
          expect(seen.pageWidth).toBeLessThanOrEqual(seen.window.width);
          expect(await violations(page)).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }

  // Two pictures for docs/ui/giao-ban/, with the made-up data of this file. Not a check: it runs only when asked to,
  // GIAO_BAN_PICTURES=docs/ui/giao-ban npx playwright test tests/ui/giao-ban.spec.ts -g "pictures of the numbers"
  test('pictures of the numbers, for the docs', async ({ browser }) => {
    const dir = process.env.GIAO_BAN_PICTURES;
    test.skip(!dir, 'only when GIAO_BAN_PICTURES names a folder');
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', deviceScaleFactor: 2 });
    let page = await phone.newPage();
    await show(page, 'status');
    await page.screenshot({ path: path.join(dir!, 'numbers-phone-light.png') });
    await phone.close();

    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', deviceScaleFactor: 2 });
    page = await desktop.newPage();
    inside.set(SYNC, insideOf({
      doneMeans: 'Xong khi lịch tập trên đồng hồ khớp với lịch trong ứng dụng.',
      wait: { text: 'Đợi lượt chạy thử đêm nay', at: NOW - 40 * MINUTE },
      events: [
        happened('made', { to: 'planned', actor: { kind: 'bot', botId: 'Lan Anh' } }),
        happened('status', { from: 'planned', to: 'waiting', actor: { kind: 'bot', botId: 'Lan Anh' } }),
      ],
    }));
    await show(page, 'bot');
    await row(page, 'Lan Anh').click();
    await openCard(page, SYNC);
    await page.screenshot({ path: path.join(dir!, 'numbers-desktop-dark.png') });
    await desktop.close();
  });
});

// ---- the view by project ----

const viewButton = (page: Page, view: keyof typeof VIEW_BUTTONS) => page.getByRole('button', { name: VIEW_BUTTONS[view] });
const sectionTitles = (page: Page) => page.locator('section.col h2'); // of the view in columns
const allTitles = async (page: Page) => (await page.locator('.card h3').allTextContents()).sort();
/** What the board shows now, as it stands in the page. */
const boardHtml = (page: Page) => page.locator('#board').evaluate((board) => board.innerHTML);

test.describe('Giao ban board: the view by project', () => {
  test("a third button after 'Theo bot': one row per project with the number of its cards and their statuses; every card once, with its bot, status and number", async ({ page }) => {
    await page.goto(baseUrl);
    await expect(page.locator('.views button')).toHaveText(['Theo trạng thái', 'Theo bot', 'Theo project']);
    await expect(page.getByRole('group', { name: 'Cách xem' }).getByRole('button')).toHaveCount(3);
    await expect(viewButton(page, 'project')).toHaveAttribute('aria-pressed', 'false');
    const byStatus = await allTitles(page);
    expect(byStatus).toHaveLength(12);

    await viewButton(page, 'project').click();
    await expect(viewButton(page, 'project')).toHaveAttribute('aria-pressed', 'true');
    await expect(viewButton(page, 'status')).toHaveAttribute('aria-pressed', 'false');
    await expect(viewButton(page, 'bot')).toHaveAttribute('aria-pressed', 'false');
    await expect(page).toHaveURL(/#project$/);

    // First the project that needs the owner; then the table in its order, the repository that is not in it, and the cards without a project.
    expect(await rowNames(page)).toEqual(['Sổ tay nấu ăn', 'Thư viện sách', 'lich-tap', 'Chưa có project']);
    await expect(page.locator('.row .count')).toHaveText(['3 việc', '5 việc', '1 việc', '1 việc']); // the cards that are not done
    // How many have which status, in the board's words and colours; a status without a card is not named.
    const countsOf = (name: string) => row(page, name).locator('.counts .st').evaluateAll((all) => all.map((one) => `${one.querySelector<HTMLElement>('.dot')!.dataset.status} ${one.textContent}`));
    expect(await countsOf('Sổ tay nấu ăn')).toEqual(['needs_you 1 Cần bạn', 'in_progress 1 Đang làm', 'waiting 1 Đang đợi', 'done 1 Xong 24 giờ']);
    expect(await countsOf('Thư viện sách')).toEqual(['in_progress 1 Đang làm', 'planned 4 Sắp làm', 'done 1 Xong 24 giờ']);
    expect(await countsOf('lich-tap')).toEqual(['waiting 1 Đang đợi']);
    await expect(row(page, 'Thư viện sách')).toHaveAccessibleName(/^Thư viện sách 5 việc 1 Đang làm 4 Sắp làm 1 Xong 24 giờ$/);
    // Every card of the board, each once.
    expect(await allTitles(page)).toEqual(byStatus);

    // Inside a section the order of a bot's column: what needs the owner first, what is done last.
    await expect(column(page, 'project:Sổ tay nấu ăn').locator('.card h3')).toHaveText([COVER, FILTER, 'Dịch 40 công thức sang tiếng Anh', 'Sửa lỗi sai đơn vị gam và thìa']);
    await expect(column(page, 'project:Thư viện sách').locator('.card h3')).toHaveText([
      SEARCH, 'Nhập 200 đầu sách thiếu nhi', 'In mã vạch cho kệ số 3', 'Nhắc hạn trả sách qua thư', 'Thống kê sách mượn theo tháng', 'Sửa lỗi trùng thẻ bạn đọc',
    ]);
    await expect(column(page, 'no-project').locator('.card h3')).toHaveText([GUIDE]);

    // A card: its line as in the other views; then the bot, the status with its colour, and the number.
    await expect(cardOf(page, COVER).locator('.line')).toHaveText('Dùng ảnh tô phở hay ảnh mâm cơm?');
    await expect(cardOf(page, COVER).locator('.who')).toHaveText('MMai · Cần bạn' + '#54'); // avatar letter + bot · status, then the number
    await expect(cardOf(page, COVER).locator('.who .dot')).toHaveAttribute('data-status', 'needs_you');
    await expect(cardOf(page, SEARCH).locator('.who')).toHaveText('SSen · Đang làm' + '#58');
    await expect(cardOf(page, SYNC).locator('.who')).toHaveText('LLan Anh · Đang đợi' + 'M127');
    await expect(cardOf(page, GUIDE).locator('.who')).toHaveText('SSen · Sắp làm'); // an item without a number
    await expect(page.locator('.card .num')).toHaveCount(11);
    // The words of the row are the small grey ones of the other views, the status among them.
    const looks = (node: Locator) => node.evaluate((n) => { const style = getComputedStyle(n); return [style.fontSize, style.fontWeight, style.color]; });
    expect(await looks(cardOf(page, COVER).locator('.who .st'))).toEqual(await looks(cardOf(page, COVER).locator('.who')));

    // An open project shows all its cards, and nothing else folds inside it.
    const library = column(page, 'project:Thư viện sách');
    await expect(library.locator('.card:visible')).toHaveCount(0);
    await row(page, 'Thư viện sách').click();
    await expect(library.locator('.card:visible')).toHaveCount(6);
    await expect(page.locator('.more')).toHaveCount(0);

    // The view is in the address: a reload keeps it.
    await page.reload();
    await expect(viewButton(page, 'project')).toHaveAttribute('aria-pressed', 'true');
    await expect(library.locator('.card:visible')).toHaveCount(6);

    // The other two views are a press away, each under its own address.
    await viewButton(page, 'status').click();
    await expect(sectionTitles(page)).toHaveText(IN_A_ROW);
    await expect(page).toHaveURL(baseUrl + '/');
    await viewButton(page, 'bot').click();
    expect(await rowNames(page)).toEqual(['Mai', 'Sen', 'Lan Anh', 'Không còn việc: 1 bot']);
    await expect(page).toHaveURL(/#bot$/);
    await viewButton(page, 'project').click();
    await expect(page).toHaveURL(/#project$/);
    await expect(page.locator('section.col')).toHaveCount(4);
  });

  test('cards of several bots stand in one project; a bot that was not read marks its cards there; two bots of one name are told apart', async ({ page }) => {
    const cookbook = { project: 'so-tay-nau-an', belongsTo: 'Sổ tay nấu ăn' };
    current = snapshotOf(
      [
        ...morning(),
        bot('Vy', [item('needs_you', 'Duyệt bản in thử', { number: 71, line: 'In 50 hay 100 cuốn?', ...cookbook }), item('done', 'Chụp ảnh món canh', { number: 70, ...cookbook })], {
          stale: true, error: 'timeout', readAt: NOW - 5 * MINUTE,
        }),
        bot('Mai', [item('planned', 'Soát chính tả phần món chay', { number: 3, ...cookbook })], { machine: 'Máy phụ' }),
      ],
      { state: 'partial' },
    );
    await show(page, 'project');
    const cookbookCards = column(page, 'project:Sổ tay nấu ăn').locator('.card');
    // Two questions to the owner come first, the newer first; the finished ones last, the newer first.
    await expect(cookbookCards.locator('h3')).toHaveText([
      COVER, 'Duyệt bản in thử', FILTER, 'Dịch 40 công thức sang tiếng Anh', 'Soát chính tả phần món chay', 'Sửa lỗi sai đơn vị gam và thìa', 'Chụp ảnh món canh',
    ]);
    await expect(column(page, 'project:Sổ tay nấu ăn').locator('.count')).toHaveText('5 việc');
    await expect(cookbookCards.locator('visible=true')).toHaveCount(7); // open, for it needs the owner

    // Old data is marked on the card, as in the other views; the strip names the bot.
    const old = cardOf(page, 'Duyệt bản in thử');
    await expect(old).toHaveClass(/\bold\b/);
    await expect(old.locator('.who')).toHaveText('VVy · Cần bạn' + '#71' + 'dữ liệu cũ');
    await expect(page.locator('#problem')).toHaveText('Chưa đọc được 1 bot: Vy. Việc của các bot này là dữ liệu cũ.');
    // Two bots are called Mai: the machine tells them apart, on the card too.
    await expect(cardOf(page, COVER).locator('.who')).toHaveText('MMai (máy này) · Cần bạn' + '#54');
    await expect(cardOf(page, 'Soát chính tả phần món chay').locator('.who')).toHaveText('MMai (Máy phụ) · Sắp làm' + 'M3');
  });

  test("the projects that need the owner first, then the rest, both in the server's order; a project without cards has no row; no card is lost, whatever the server names", async ({ page }) => {
    const titlesOf = (bots: BoardBot[]) => bots.flatMap((b) => b.items.map((i) => i.title)).sort();
    const bots = [...morning(), bot('Vy', [item('needs_you', 'Duyệt lịch tập tuần sau', { belongsTo: 'lich-tap' })])];
    const named = async (names: string[]) => {
      current = snapshotOf(bots, { projects: { names, unread: null } });
      await readNow(page);
    };
    // Another order than that of the cards, and than that of the alphabet; and two projects that have no card.
    current = snapshotOf(bots, { projects: { names: ['lich-tap', 'Vườn Xanh', 'Thư viện sách', 'Sổ tay nấu ăn', 'an-pha'], unread: null } });
    await show(page, 'project');
    expect(await rowNames(page)).toEqual(['lich-tap', 'Sổ tay nấu ăn', 'Thư viện sách', 'Chưa có project']);
    expect(await allTitles(page)).toEqual(titlesOf(bots));

    // The projects change their order, and nothing else does: the page follows.
    await named(['Sổ tay nấu ăn', 'Thư viện sách', 'lich-tap']);
    await expect.poll(() => rowNames(page)).toEqual(['Sổ tay nấu ăn', 'lich-tap', 'Thư viện sách', 'Chưa có project']);

    // A project the list does not name still has its row, before the cards without one: no card is dropped.
    await named(['lich-tap']);
    await expect.poll(() => rowNames(page)).toEqual(['lich-tap', 'Sổ tay nấu ăn', 'Thư viện sách', 'Chưa có project']);
    expect(await allTitles(page)).toEqual(titlesOf(bots));

    // A card without a project that needs the owner: its row is the last of the first part.
    bots.push(bot('Thu', [item('needs_you', 'Duyệt thư mời')]));
    await named(['lich-tap', 'Thư viện sách', 'Sổ tay nấu ăn']);
    await expect.poll(() => rowNames(page)).toEqual(['lich-tap', 'Sổ tay nấu ăn', 'Chưa có project', 'Thư viện sách']);
  });

  /** The made-up board with some items changed: the same items, under the same ids. */
  function change(over: Record<string, Partial<BoardItem>>): void {
    current = snapshotOf(current.bots.map((b) => ({ ...b, items: b.items.map((i) => ({ ...i, ...over[i.title] })) })));
  }
  const LIBRARY = 'Thư viện sách';
  const COOKBOOK = 'Sổ tay nấu ăn';

  test('only projects with work left are in the list; the finished ones are behind one last row; without any work left one line says so', async ({ page }) => {
    const done = (title: string, belongsTo: string | null) => item('done', title, { belongsTo });
    current = snapshotOf([bot('Mai', [
      item('planned', 'Việc còn lại', { belongsTo: LIBRARY }), done('Việc đã xong ở đó', LIBRARY),
      done('Xong một', 'an-pha'), done('Xong hai', COOKBOOK), done('Xong ba', COOKBOOK), done('Xong bốn', null),
    ])]);
    await show(page, 'project');
    expect(await rowNames(page)).toEqual([LIBRARY, 'Đã xong hết: 3 project']);
    const finished = row(page, 'Đã xong hết: 3 project');
    await expect(finished).toHaveAttribute('aria-expanded', 'false');

    // Its rows are rows like the others: closed, in the order of the server, the cards without a project last.
    await finished.click();
    expect(await rowNames(page)).toEqual([LIBRARY, 'Đã xong hết: 3 project', COOKBOOK, 'an-pha', 'Chưa có project']);
    expect(await openRows(page)).toEqual(['Đã xong hết: 3 project']);
    await row(page, COOKBOOK).click();
    await expect(page.locator('.card:visible h3')).toHaveText(['Xong hai', 'Xong ba']);
    expect(await outOfPlace(page)).toEqual({ numbers: 0, cards: 0, squeezed: 0 });
    expect(await violations(page)).toEqual([]);
    await openCard(page, 'Xong hai');
    await page.keyboard.press('Escape');

    // The last work is done too.
    change({ 'Việc còn lại': { status: 'done' } });
    await readNow(page);
    await expect(page.locator('.rows > .note')).toHaveText('Không có project nào còn việc.');
    await expect(row(page, 'Đã xong hết: 4 project')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.all')).toHaveCount(0);
    expect(await violations(page)).toEqual([]);

    // No card at all: the line alone. And with nothing finished there is no last row.
    current = snapshotOf([bot('Mai', [])], { projects: { names: [COOKBOOK], unread: null } });
    await readNow(page);
    await expect(page.locator('.row')).toHaveCount(0);
    await expect(page.locator('.rows > .note')).toBeVisible();
    current = snapshotOf(morning());
    await readNow(page);
    await expect(row(page, LIBRARY)).toBeVisible();
    await expect(page.locator('.rows > .note')).toHaveCount(0);
    await expect(page.locator('.row', { hasText: 'Đã xong hết' })).toHaveCount(0);
  });

  test('at the start only what needs the owner is open; what the owner opened or closed stays through a poll, another view and a reload', async ({ page }) => {
    await show(page, 'project');
    expect(await openRows(page)).toEqual([COOKBOOK]);
    await row(page, COOKBOOK).click();
    await row(page, LIBRARY).click();
    expect(await openRows(page)).toEqual([LIBRARY]);

    change({ [FILTER]: { line: 'Đang thử trên điện thoại' } });
    await readNow(page);
    await expect(cardOf(page, FILTER).locator('.line')).toHaveText('Đang thử trên điện thoại'); // drawn again
    expect(await openRows(page)).toEqual([LIBRARY]);

    // By bot what is open is another matter, and it stays in the same way.
    await viewButton(page, 'bot').click();
    expect(await openRows(page)).toEqual(['Mai']);
    await row(page, 'Mai').click();
    await row(page, 'Lan Anh').click();
    await viewButton(page, 'project').click();
    expect(await openRows(page)).toEqual([LIBRARY]);

    await page.reload();
    await expect(page.locator('.row')).toHaveCount(4);
    expect(await openRows(page)).toEqual([LIBRARY]);
    await viewButton(page, 'bot').click();
    expect(await openRows(page)).toEqual(['Lan Anh']);
    await viewButton(page, 'project').click();

    // The project that was opened is gone and comes back: no harm, and it is as it was left.
    const all = current;
    current = snapshotOf(all.bots.filter((b) => b.name !== 'Sen'));
    await page.reload();
    await expect(page.locator('.row')).toHaveCount(2);
    expect(await openRows(page)).toEqual([]);
    current = all;
    await readNow(page);
    await expect(page.locator('.row')).toHaveCount(4);
    expect(await openRows(page)).toEqual([LIBRARY]);
  });

  test('a card that newly needs the owner opens its project and its bot once, also a closed one, and in whatever view it is read', async ({ page }) => {
    await show(page, 'project');
    await row(page, LIBRARY).click();
    await row(page, LIBRARY).click(); // closed by the owner
    await row(page, COOKBOOK).click(); // closed, with a card that needs the owner already
    expect(await openRows(page)).toEqual([]);

    change({ [SEARCH]: { status: 'needs_you' } });
    await readNow(page);
    await expect(row(page, LIBRARY)).toHaveAttribute('aria-expanded', 'true');
    expect(await rowNames(page)).toEqual([LIBRARY, COOKBOOK, 'lich-tap', 'Chưa có project']);
    expect(await openRows(page)).toEqual([LIBRARY]); // the other card is not new

    // Once: closed again, it stays closed, through a poll with other news and a reload.
    await row(page, LIBRARY).click();
    change({ [SEARCH]: { status: 'needs_you', line: 'Tìm cả tên không dấu?' } });
    await readNow(page);
    await expect(cardOf(page, SEARCH).locator('.line')).toHaveText('Tìm cả tên không dấu?');
    expect(await openRows(page)).toEqual([]);
    await page.reload();
    await expect(page.locator('.row')).toHaveCount(4);
    expect(await openRows(page)).toEqual([]);

    // The board was restarted and has not read this bot yet: its card is not new when it is back.
    const read = current;
    current = snapshotOf(read.bots.map((b) => ({ ...b, readAt: null, items: [] })));
    await readNow(page);
    await expect(page.locator('.row')).toHaveCount(0);
    current = read;
    await readNow(page);
    await expect(page.locator('.row')).toHaveCount(4);
    expect(await openRows(page)).toEqual([]);

    // Answered, and asked again while another view is shown: new again.
    await viewButton(page, 'status').click();
    change({ [SEARCH]: { status: 'in_progress' } });
    await readNow(page);
    await expect(column(page, 'status:needs_you').locator('.card')).toHaveCount(1);
    change({ [SEARCH]: { status: 'needs_you' } });
    await readNow(page);
    await expect(column(page, 'status:needs_you').locator('.card')).toHaveCount(2);
    await viewButton(page, 'bot').click();
    expect(await openRows(page)).toEqual(['Mai', 'Sen']); // its bot is open too
    await viewButton(page, 'project').click();
    expect(await openRows(page)).toEqual([LIBRARY]);

    // Answered while it is read: it does not close under the reader; after a reload it is as at the start.
    change({ [SEARCH]: { status: 'in_progress' } });
    await readNow(page);
    await expect.poll(() => rowNames(page)).toEqual([COOKBOOK, LIBRARY, 'lich-tap', 'Chưa có project']);
    expect(await openRows(page)).toEqual([LIBRARY]);
    await page.reload();
    await expect(page.locator('.row')).toHaveCount(4);
    expect(await openRows(page)).toEqual([]);
  });

  test("one button above the list: 'Mở hết' opens every project with work left, 'Thu gọn hết' closes every row", async ({ page }) => {
    current = snapshotOf([...morning(), bot('Vy', [item('done', 'Đổi tên 300 tệp', { belongsTo: 'kho-anh' })])]);
    await show(page, 'project');
    const all = page.locator('.all');
    const working = [COOKBOOK, LIBRARY, 'lich-tap', 'Chưa có project'];
    await expect(all).toHaveText('Mở hết');
    expect((await all.boundingBox())!.y).toBeLessThan((await row(page, COOKBOOK).boundingBox())!.y);
    await all.click();
    await expect(all).toHaveText('Thu gọn hết');
    expect(await openRows(page)).toEqual(working); // the finished ones stay behind their row
    // One closed by hand: the button opens it again.
    await row(page, LIBRARY).click();
    await expect(all).toHaveText('Mở hết');
    await row(page, LIBRARY).click();
    await expect(all).toHaveText('Thu gọn hết');

    await row(page, 'Đã xong hết: 1 project').click();
    await row(page, 'kho-anh').click();
    await all.click();
    await expect(all).toHaveText('Mở hết');
    expect(await openRows(page)).toEqual([]);
    await row(page, 'Đã xong hết: 1 project').click();
    expect(await openRows(page)).toEqual(['Đã xong hết: 1 project']); // and what was open in it is closed

    // It is for the view it stands in.
    await viewButton(page, 'bot').click();
    expect(await openRows(page)).toEqual(['Mai']);
    await all.click();
    expect(await openRows(page)).toEqual(['Mai', 'Sen', 'Lan Anh']);
    await all.click();
    expect(await openRows(page)).toEqual([]);
    await viewButton(page, 'project').click();

    // Kept like a row the owner pressed.
    await all.click();
    await page.reload();
    await expect(all).toHaveText('Thu gọn hết');
    expect(await openRows(page)).toEqual([...working, 'Đã xong hết: 1 project']);
  });

  for (const kind of ['refused', 'broken', 'of another shape'] as const) {
    test(`without what the browser kept (${kind}) the page works the same`, async ({ page }) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(String(error)));
      await page.addInitScript((how) => {
        if (how === 'refused') Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('no', 'SecurityError'); } });
        else localStorage.setItem('giao-ban.rows', how === 'broken' ? '{"chosen":' : '{"chosen":[1,null],"asked":{"x":7,"y":null}}');
      }, kind);
      await show(page, 'project');
      expect(await openRows(page)).toEqual([COOKBOOK]);
      await row(page, LIBRARY).click();
      await row(page, COOKBOOK).click();
      await viewButton(page, 'bot').click();
      expect(await openRows(page)).toEqual(['Mai']);
      await viewButton(page, 'project').click();
      change({ [SYNC]: { status: 'needs_you' } });
      await readNow(page);
      await expect(row(page, 'lich-tap')).toHaveAttribute('aria-expanded', 'true');
      expect(await openRows(page)).toEqual(['lich-tap', LIBRARY]);
      await page.getByRole('button', { name: 'Mở hết' }).click();
      expect(await openRows(page)).toHaveLength(4);
      await page.reload(); // nothing was kept: as at the start
      await expect(page.locator('.row')).toHaveCount(4);
      expect(await openRows(page)).toEqual([COOKBOOK, 'lich-tap']);
      expect(problems).toEqual([]);
    });
  }

  test('by bot: a bot whose work is done goes behind the last row, and one that cannot be read any more comes back to the list; the keyboard stays with it', async ({ page }) => {
    await show(page, 'bot');
    expect(await rowNames(page)).toEqual(['Mai', 'Sen', 'Lan Anh', 'Không còn việc: 1 bot']);
    await row(page, 'Lan Anh').focus();
    change({ [SYNC]: { status: 'done' } });
    await readNow(page);
    await expect(row(page, 'Không còn việc: 2 bot')).toBeFocused();
    await row(page, 'Không còn việc: 2 bot').click();
    await row(page, 'Lan Anh').focus();
    // The other machine goes away: its bot is not a bot without work any more, whatever its old cards say.
    current = snapshotOf(current.bots.map((b) => (b.machine === null ? b : { ...b, stale: true, error: 'failed' as const, readAt: NOW - 26 * MINUTE })), { state: 'partial', away: ['Máy phụ'] });
    await readNow(page);
    await expect.poll(() => rowNames(page)).toEqual(['Mai', 'Sen', 'Lan Anh', 'Không còn việc: 1 bot', 'Cúc']);
    await expect(row(page, 'Lan Anh')).toBeFocused();
    await expect(row(page, 'Lan Anh').locator('.note.warn')).toHaveText(/^Chưa đọc được \(Orca báo lỗi\)\. Dữ liệu cũ, đọc lúc /);

    // Nobody has work left.
    current = snapshotOf([bot('Mai', [item('done', 'Xong một')]), bot('Cúc', [])]);
    await readNow(page);
    await expect(page.locator('.rows > .note')).toHaveText('Không có bot nào còn việc.');
    await expect(page.locator('.all')).toHaveCount(0);
    expect(await rowNames(page)).toEqual(['Không còn việc: 2 bot', 'Mai', 'Cúc']);
  });

  test('focus and scroll position stay when the data is read again, and a read that brings nothing new touches nothing', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    await show(page, 'project');
    await page.locator('.all').click();
    await row(page, LIBRARY).focus();
    await page.evaluate(() => window.scrollTo(0, 500));
    const place = () => page.evaluate(() => Math.round(window.scrollY));
    expect(await place()).toBe(500);

    // Nothing new: not one node of the board is touched.
    await page.evaluate(() => {
      const w = window as unknown as { touched: number };
      w.touched = 0;
      new MutationObserver((changes) => { w.touched += changes.length; }).observe(document.getElementById('board')!, { childList: true, subtree: true, attributes: true, characterData: true });
    });
    const answered = page.waitForResponse('**/api/board');
    current = { ...current, now: NOW + 30_000, lastGoodAt: NOW + 30_000, bots: current.bots.map((b) => ({ ...b, readAt: NOW + 30_000 })) };
    const readAt = await page.locator('#read-at').textContent();
    await readNow(page);
    await answered;
    await expect(page.locator('#read-at')).not.toHaveText(readAt!); // drawn
    expect(await page.evaluate(() => (window as unknown as { touched: number }).touched)).toBe(0);
    expect(await place()).toBe(500);

    // News: the rows are built again. The keyboard stays on the row, the page where it was.
    change({ [GUIDE]: { line: 'Thêm phần mượn sách' } });
    await readNow(page);
    await expect(cardOf(page, GUIDE).locator('.line')).toHaveText('Thêm phần mượn sách');
    await expect(row(page, LIBRARY)).toBeFocused();
    expect(await place()).toBe(500);
    // The same for a card in a project, and for the button above the list.
    await cardOf(page, SEARCH).getByRole('button').evaluate((node) => (node as HTMLElement).focus({ preventScroll: true }));
    change({ [GUIDE]: { line: null } });
    await readNow(page);
    await expect(cardOf(page, GUIDE).locator('.line')).toHaveCount(0);
    await expect(cardOf(page, SEARCH).getByRole('button')).toBeFocused();
    expect(await place()).toBe(500);
    await page.locator('.all').evaluate((node) => (node as HTMLElement).focus({ preventScroll: true }));
    change({ [GUIDE]: { line: 'Thêm phần trả sách' } });
    await readNow(page);
    await expect(cardOf(page, GUIDE).locator('.line')).toHaveText('Thêm phần trả sách');
    await expect(page.locator('.all')).toBeFocused();
    expect(await place()).toBe(500);

    // The project of the row is finished and goes behind the closed last row: the keyboard is there.
    await row(page, 'lich-tap').evaluate((node) => (node as HTMLElement).focus({ preventScroll: true }));
    change({ [SYNC]: { status: 'done' } });
    await readNow(page);
    await expect(row(page, 'Đã xong hết: 1 project')).toBeFocused();
  });

  test('a card that gets another project moves there by itself, and the keyboard stays with it', async ({ page }) => {
    await show(page, 'project');
    await openAllRows(page);
    await cardOf(page, GUIDE).getByRole('button').focus();
    await expect(column(page, 'no-project').locator('.card h3')).toHaveText([GUIDE]);

    // Its worker was asked where it runs meanwhile: the item has a project now.
    change({ [GUIDE]: { belongsTo: LIBRARY } });
    await readNow(page);
    await expect.poll(() => rowNames(page)).toEqual([COOKBOOK, LIBRARY, 'lich-tap']);
    await expect(row(page, LIBRARY).locator('.count')).toHaveText('6 việc');
    await expect(column(page, 'project:Thư viện sách').locator('.card h3').nth(1)).toHaveText(GUIDE);
    await expect(cardOf(page, GUIDE).getByRole('button')).toBeFocused();
    await expect(page.locator('.card')).toHaveCount(12);

    // Into a closed project: the keyboard stands on that row.
    await row(page, COOKBOOK).click();
    await cardOf(page, GUIDE).getByRole('button').focus();
    change({ [GUIDE]: { belongsTo: COOKBOOK } });
    await readNow(page);
    await expect(row(page, COOKBOOK)).toBeFocused();
    await expect(row(page, COOKBOOK)).toHaveAttribute('aria-expanded', 'false');
  });

  test('the other two views are what they were: what a card belongs to changes nothing in them', async ({ page }) => {
    const withProjects = eightBots(true);
    const without = snapshotOf(withProjects.bots.map((b) => ({ ...b, items: b.items.map((i) => ({ ...i, belongsTo: null })) })), { state: 'partial' });
    expect(without.projects.names).toEqual([]);
    expect(withProjects.projects.names).toHaveLength(4);

    const seen: Record<string, string[]> = { status: [], bot: [] };
    for (const snapshot of [withProjects, without, { ...withProjects, projects: { names: withProjects.projects.names, unread: 'last' as const } }]) {
      current = snapshot;
      for (const view of ['status', 'bot'] as const) {
        await show(page, view);
        seen[view]!.push([await boardHtml(page), await page.locator('#strip').evaluate((strip) => strip.outerHTML)].join('\n'));
      }
    }
    for (const view of ['status', 'bot'] as const) {
      expect(seen[view]![0]).toContain('kho-anh'); // the project text of these two views, as before
      expect(seen[view]![0]).not.toContain('Sổ tay nấu ăn');
      expect(seen[view]![1]).toBe(seen[view]![0]);
      expect(seen[view]![2]).toBe(seen[view]![0]);
    }
  });

  test('a table of projects that could not be read is said in the view by project, and only there', async ({ page }) => {
    const KEPT = 'Không đọc được bảng project, đang dùng bản trước.';
    const NONE = 'Không đọc được bảng project, chưa có bản nào dùng được.';
    const unread = (kind: 'last' | 'none' | null, bots = morning(), over: Partial<BoardSnapshot> = {}) => {
      current = snapshotOf(bots, { projects: { names: sectionsOf(bots), unread: kind }, ...over });
    };
    unread('last');
    await page.goto(baseUrl);
    await expect(page.locator('.card')).toHaveCount(12);
    await expect(page.locator('#problem')).toBeHidden();
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');

    await viewButton(page, 'project').click();
    await expect(page.locator('#problem')).toHaveText(KEPT);
    await expect(page.locator('#problem')).toHaveRole('status'); // a screen reader is told
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'partial');
    // The projects are those of the last good table: the board works as before.
    expect(await rowNames(page)).toEqual([COOKBOOK, LIBRARY, 'lich-tap', 'Chưa có project']);

    await viewButton(page, 'bot').click();
    await expect(page.locator('#problem')).toBeHidden();
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');
    await viewButton(page, 'status').click();
    await expect(page.locator('#problem')).toBeHidden();

    // No table was ever read: said in other words.
    await viewButton(page, 'project').click();
    unread('none');
    await readNow(page);
    await expect(page.locator('#problem')).toHaveText(NONE);

    // After what else is wrong, in whatever state the board is.
    const vy = bot('Vy', [item('waiting', 'Việc đọc từ hôm qua')], { stale: true, error: 'timeout', readAt: NOW - 5 * MINUTE });
    unread('last', [...morning(), vy], { state: 'partial' });
    await readNow(page);
    await expect(page.locator('#problem')).toHaveText('Chưa đọc được 1 bot: Vy. Việc của các bot này là dữ liệu cũ. ' + KEPT);
    unread('last', [vy], { state: 'old' });
    await readNow(page);
    await expect(page.locator('#problem')).toHaveText(
      'Không đọc được Orca. Dữ liệu dưới đây là của lần đọc cuối và đã cũ. Bảng tự thử lại sau mỗi 30 giây. ' + KEPT,
    );
    unread('none', [], { state: 'never', lastGoodAt: null, roster: { readAt: null, error: 'failed' } });
    await readNow(page);
    await expect(page.locator('#problem')).toHaveText('Chưa đọc được Orca; có thể Orca chưa chạy. Bảng tự thử lại sau mỗi 30 giây. ' + NONE);

    // The file is mended: the note goes by itself.
    unread(null);
    await readNow(page);
    await expect(page.locator('#problem')).toBeHidden();
    await expect(page.locator('#strip')).toHaveAttribute('data-state', 'ok');
  });

  test('with the keyboard only: Tab reaches the third button, Enter and Space press it and open and close a project, and a card opens and closes as in the other views', async ({ page, browserName }) => {
    // Safari gives the Tab key to buttons only with Option held, unless the user changed its setting.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    withFilterWork();
    await page.goto(baseUrl);
    await expect(page.locator('.card')).toHaveCount(12);

    await viewButton(page, 'bot').focus();
    await page.keyboard.press(tab);
    await expect(viewButton(page, 'project')).toBeFocused();
    expect(await viewButton(page, 'project').evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('solid'); // the focus is shown
    await page.keyboard.press('Enter');
    await expect(viewButton(page, 'project')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('section.col')).toHaveCount(4);
    await expect(viewButton(page, 'project')).toBeFocused(); // the keyboard stays where it pressed

    // Back and forth with Space.
    await page.keyboard.press('Shift+' + tab);
    await expect(viewButton(page, 'bot')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(viewButton(page, 'bot')).toHaveAttribute('aria-pressed', 'true');
    await expect(viewButton(page, 'project')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press(tab);
    await page.keyboard.press('Space');
    await expect(viewButton(page, 'project')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('section.col')).toHaveCount(4);

    // The next stop is the board, then 'Mở hết', then the rows, an open one with its cards.
    await page.keyboard.press(tab);
    await expect(page.locator('#board')).toBeFocused();
    await page.keyboard.press(tab);
    await expect(page.locator('.all')).toBeFocused();
    await page.keyboard.press(tab);
    const cookbook = row(page, COOKBOOK);
    await expect(cookbook).toBeFocused();
    expect(await cookbook.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('solid');
    const sign = () => cookbook.evaluate((node) => getComputedStyle(node, '::before').transform);
    const whenOpen = await sign();
    await page.keyboard.press('Enter');
    await expect(cookbook).toHaveAttribute('aria-expanded', 'false');
    expect(await sign()).not.toBe(whenOpen); // the sign on the row turns
    await expect(cardOf(page, FILTER)).toBeHidden();
    await page.keyboard.press(tab); // past the closed project
    await expect(row(page, LIBRARY)).toBeFocused();
    await page.keyboard.press('Shift+' + tab);
    await page.keyboard.press('Space');
    await expect(cookbook).toHaveAttribute('aria-expanded', 'true');
    await expect(cookbook).toBeFocused();
    const opener = cardOf(page, FILTER).getByRole('button');
    for (let n = 0; n < 40 && !(await opener.evaluate((node) => node === document.activeElement)); n++) await page.keyboard.press(tab);
    await expect(opener).toBeFocused();
    await expect(opener).toHaveAttribute('aria-haspopup', 'dialog');

    // Enter opens what is inside the item: the same detail as in the other views.
    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeVisible();
    await expect(page.locator('#detail-title')).toHaveText(FILTER);
    await expect(page.locator('#detail-meta')).toHaveText('#127' + 'Đang làm' + 'Mai · so-tay-nau-an');
    await expect(page.getByRole('button', { name: 'Đóng' })).toBeFocused();
    await expect(cardOf(page, FILTER)).toHaveClass(/\bcurrent\b/);
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    await expect(historyRows(page)).not.toHaveCount(0);

    // Esc closes, and the focus is back on the card, in the view it was opened from.
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(viewButton(page, 'project')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/#project$/);
  });

  test('a click on a card opens it; with a card open the view can be changed, and the detail stays', async ({ page }) => {
    withFilterWork();
    await show(page, 'project');
    await openCard(page, FILTER);
    await expect(fact(page, 'Xong khi')).toContainText('lọc được món chay');
    await expect(cardOf(page, FILTER)).toHaveClass(/\bcurrent\b/);
    // The number on a card is text to select here too: a click on it opens nothing else.
    await page.getByRole('button', { name: 'Đóng' }).click();
    await expect(panel(page)).toBeHidden();
    await page.mouse.click(...(await middleOf(numberOn(page, COVER))));
    expect(await selected(page)).toBe('#54');
    await expect(panel(page)).toBeHidden();

    // Its project is closed while it is open: 'Đóng' brings the keyboard back to the row.
    await openCard(page, FILTER);
    await row(page, COOKBOOK).click();
    await page.getByRole('button', { name: 'Đóng' }).click();
    await expect(panel(page)).toBeHidden();
    await expect(row(page, COOKBOOK)).toBeFocused();

    await row(page, 'lich-tap').click();
    await openCard(page, SYNC);
    await viewButton(page, 'status').click();
    await expect(page.locator('#detail-title')).toHaveText(SYNC);
    await expect(cardOf(page, SYNC)).toHaveClass(/\bcurrent\b/);
    await viewButton(page, 'project').click();
    await expect(page.locator('#detail-title')).toHaveText(SYNC);
    await expect(cardOf(page, SYNC)).toHaveClass(/\bcurrent\b/);
  });

  // The narrowest phone the three buttons must fit on.
  for (const scheme of ['light', 'dark'] as const) {
    test(`360 px wide, ${scheme}: three buttons in one row, each with its words on one line; columns and projects below each other; nothing scrolls sideways`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 360, height: 740 }, colorScheme: scheme, hasTouch: true });
      const page = await context.newPage();
      current = eightBots(true);
      try {
        for (const view of ['status', 'bot', 'project'] as const) {
          await show(page, view);
          const buttons = await page.locator('.views button').evaluateAll((nodes) => {
            const group = nodes[0]!.parentElement!.getBoundingClientRect();
            return nodes.map((node) => {
              const box = node.getBoundingClientRect();
              const words = document.createRange();
              words.selectNodeContents(node);
              return {
                top: Math.round(box.top),
                height: Math.round(box.height),
                inGroup: box.left >= group.left && box.right <= group.right,
                lines: new Set([...words.getClientRects()].map((line) => Math.round(line.top))).size,
                cut: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight,
              };
            });
          });
          expect(buttons).toHaveLength(3);
          expect(new Set(buttons.map((button) => button.top)).size).toBe(1); // one row
          for (const button of buttons) expect([view, button]).toEqual([view, { top: button.top, height: 44, inGroup: true, lines: 1, cut: false }]);
          // The row of buttons is inside the window, and so is everything else.
          const group = (await page.locator('.views').boundingBox())!;
          expect(group.x).toBeGreaterThanOrEqual(0);
          expect(group.x + group.width).toBeLessThanOrEqual(360);
          const seen = await layout(page);
          expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
          expect(seen.boardWidth).toBeLessThanOrEqual(seen.boardRoom);
          expect(rising(seen.tops.filter((top) => top > 0))).toBe(true); // 0: behind the closed last row
          expect(new Set(seen.lefts.filter((left) => left > 0)).size).toBe(1);
          // Every card in sight, also those behind '+N việc nữa': none reaches out of its section, no number out of its card.
          const closed = page.locator('.more[aria-expanded=false]');
          while ((await closed.count()) > 0) await closed.first().click();
          if (view !== 'status') await openAllRows(page);
          expect(await outOfPlace(page)).toEqual({ numbers: 0, cards: 0, squeezed: 0 });
          expect(await violations(page)).toEqual([]);
        }
        expect(await rowNames(page)).toEqual([COOKBOOK, 'Chưa có project', LIBRARY, 'kho-anh', 'lich-tap']);
        const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        expect(background).toBe(scheme === 'dark' ? 'rgb(14, 15, 19)' : 'rgb(245, 246, 248)');

        // A card opens over the whole screen, as from the other views.
        await openCard(page, 'Dọn kho ảnh cũ');
        await expect(page.locator('#detail-meta')).toHaveText('#15' + 'Đang làm' + 'Hoa · kho-anh');
        expect(await violations(page)).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  for (const scheme of ['light', 'dark'] as const) {
    test(`360 px wide, ${scheme}: a row with a long name and every status breaks into lines, and nothing is cut`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 360, height: 740 }, colorScheme: scheme, hasTouch: true });
      const page = await context.newPage();
      const long = 'mot-kho-ma-co-cai-ten-rat-dai-khong-co-khoang-trang-nao-ca';
      const many = (['needs_you', 'in_progress', 'waiting', 'planned', 'done'] as const).flatMap((status) =>
        Array.from({ length: 12 }, (_, n) => item(status, `Việc ${status} ${n}`, { belongsTo: long })));
      current = snapshotOf([bot('Mai', [...many, ...many.map((i) => ({ ...i, id: i.id + 'x', status: 'done' as const, belongsTo: long + '-cu' }))])]);
      try {
        await show(page, 'project');
        await page.locator('.row', { hasText: 'Đã xong hết' }).click();
        const reach = await page.locator('.row').evaluateAll((rows) => rows.map((one) => {
          const box = one.getBoundingClientRect();
          const words = [...one.querySelectorAll('.name, .count, .counts .st')].flatMap((part) => [...part.getClientRects()]);
          return {
            words: words.length > 0 && words.every((w) => w.left >= box.left && w.right <= box.right && w.top >= box.top && w.bottom <= box.bottom),
            cut: one.scrollWidth > one.clientWidth || one.scrollHeight > one.clientHeight,
            inWindow: box.left >= 0 && box.right <= window.innerWidth,
          };
        }));
        expect(reach).toEqual(Array(3).fill({ words: true, cut: false, inWindow: true }));
        await expect(page.locator('.row').first().locator('.counts .st')).toHaveText(['12 Cần bạn', '12 Đang làm', '12 Đang đợi', '12 Sắp làm', '12 Xong 24 giờ']);
        const seen = await layout(page);
        expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
        expect(seen.boardWidth).toBeLessThanOrEqual(seen.boardRoom);
        expect(await violations(page)).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  /**
   * The texts of a card's last row that run into each other, or out of their card. The words themselves
   * are measured, not their boxes: a text that does not wrap can be wider than the box it is in.
   */
  async function textsThatCollide(page: Page): Promise<string[]> {
    return page.evaluate(() =>
      [...document.querySelectorAll('.card .who')].flatMap((who) => {
        const card = who.closest('.card')!.getBoundingClientRect();
        const texts: { text: string; lines: DOMRect[] }[] = [];
        const walker = document.createTreeWalker(who, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(walker.currentNode);
          texts.push({ text: walker.currentNode.textContent!, lines: [...range.getClientRects()] });
        }
        const meet = (a: DOMRect, b: DOMRect) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        const out = texts.filter((t) => t.lines.length === 0 || t.lines.some((line) => line.left < card.left - 0.5 || line.right > card.right + 0.5));
        return [
          ...out.map((t) => `${who.textContent}: '${t.text}' is out of the card or not in sight`),
          ...texts.flatMap((a, at) => texts.slice(at + 1)
            .filter((b) => a.lines.some((x) => b.lines.some((y) => meet(x, y))))
            .map((b) => `${who.textContent}: '${a.text}' and '${b.text}'`)),
        ];
      }));
  }

  /** Short and long names, one of them not read, each with every status and with numbers of one to four digits, in `sections` projects. */
  function everyFoot(sections: number): BoardSnapshot {
    const statuses = ['planned', 'in_progress', 'waiting', 'needs_you', 'done'] as const;
    let nth = 0;
    const items = () => [7, 54, 348, 1234].flatMap((number) => statuses.map((status) => {
      nth += 1;
      return item(status, `Việc thử ${nth}`, { number, project: `kho-${nth % sections}`, belongsTo: `du-an-${nth % sections}` });
    }));
    const far = { machine: 'Máy phụ' };
    return snapshotOf([
      bot('Mai', items()),
      bot('Hoa', items(), far),
      bot('Linh', items(), far),
      bot('Người gác thư viện ban đêm', items(), far),
      bot('Nguyễnthịhoànganhthư', items(), { ...far, stale: true, error: 'timeout', readAt: NOW - 5 * MINUTE }),
    ], { state: 'partial' });
  }

  // The five columns by status are at their narrowest at 1100 px. The lists are at their narrowest on a phone.
  for (const scheme of ['light', 'dark'] as const) {
    test(`${scheme}: no text in the last row of a card runs into another, whatever the name, the status, the number and the window`, async ({ browser }) => {
      const context = await browser.newContext({ colorScheme: scheme });
      const page = await context.newPage();
      try {
        for (const [view, sections] of [['project', 11], ['status', 11], ['bot', 11]] as const) {
          current = everyFoot(sections);
          await show(page, view);
          // Every card in sight, also those behind '+N việc nữa' and in closed rows; they stay so when the window changes.
          await page.locator('.more').evaluateAll((buttons) => buttons.forEach((button) => (button as HTMLElement).click()));
          if (view !== 'status') await openAllRows(page);
          for (const width of [360, 390, 1100, 1280, 1440, 1920, 2560]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(page.locator('.card:visible')).toHaveCount(100);
            expect.soft(await textsThatCollide(page), `${view}, ${sections} projects, ${width} px`).toEqual([]);
            expect(await outOfPlace(page)).toEqual({ numbers: 0, cards: 0, squeezed: 0 });
            const seen = await layout(page);
            expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
            if (width <= 640) expect(seen.boardWidth).toBeLessThanOrEqual(seen.boardRoom);
          }
          expect(await violations(page)).toEqual([]);
        }
      } finally {
        await context.close();
      }
    });
  }

  /**
   * The open rows with cards, in the order of the page: how many cards stand in each line, and what is
   * wrong with where they stand. The cards must fill the lines in the order of the page, left to right.
   */
  async function linesOfCards(page: Page) {
    return page.evaluate(() => {
      const wrong: string[] = [];
      const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
      const groups = [...document.querySelectorAll('.rows .group:not(.finished) > .inside:not([hidden])')].filter((list) => list.getClientRects().length > 0);
      const lines = groups.map((list) => {
        const style = getComputedStyle(list);
        const box = list.getBoundingClientRect();
        const left = box.left + parseFloat(style.paddingLeft);
        const right = box.right - parseFloat(style.paddingRight);
        const rows: { card: DOMRect; foot: DOMRect; above: DOMRect }[][] = [];
        for (const node of list.querySelectorAll('.card')) {
          const who = node.querySelector('.who')!;
          const foot = document.createRange(); // what the last line holds, without the room above it
          foot.selectNodeContents(who);
          const one = { card: node.getBoundingClientRect(), foot: foot.getBoundingClientRect(), above: who.previousElementSibling!.getBoundingClientRect() };
          const line = rows.at(-1);
          if (line && near(line[0]!.card.top, one.card.top)) line.push(one);
          else rows.push([one]);
        }
        rows.forEach((line, nth) => {
          const say = (what: string) => wrong.push(`${list.previousElementSibling!.textContent}, line ${nth + 1}: ${what}`);
          if (!near(line[0]!.card.left, left)) say('does not begin at the left');
          if (line.length === rows[0]!.length && !near(line.at(-1)!.card.right, right)) say('a full line leaves room at the right');
          if (line.some((one) => !near(one.card.width, line[0]!.card.width))) say('not equally wide');
          if (line.some((one) => !near(one.card.height, line[0]!.card.height))) say('not equally high');
          if (line.some((one) => !near(one.card.bottom - one.foot.bottom, 13))) say('the last row of a card is not at its bottom'); // 12 px and the border
          const gaps = line.map((one) => one.foot.top - one.above.bottom);
          if (!near(Math.min(...gaps), 8)) say(`${Math.min(...gaps)} px above the last row of the fullest card`);
          line.slice(1).forEach((one, at) => { if (!near(one.card.left - line[at]!.card.right, 8)) say('not 8 px beside each other'); });
          if (nth > 0 && !near(line[0]!.card.top - rows[nth - 1]![0]!.card.bottom, 8)) say('not 8 px below the line before');
        });
        return rows.map((line) => line.length);
      });
      return { lines, wrong };
    });
  }

  /** Seven cards, two, one, and four that are done: the same in a bot and in a project of its own. Long and short texts and numbers. */
  function sevenTwoOneFour(): BoardSnapshot {
    const long = 'Đợi người ở kho gửi lại danh sách đã sửa, rồi so từng dòng với sổ cũ trước khi nhập vào máy và báo cho mọi người cùng biết';
    const some = (name: string, count: number, status: BoardItem['status']) =>
      bot(name, Array.from({ length: count }, (_, n) =>
        item(status, n % 3 === 1 ? `Việc ${n + 1} của ${name}, với một cái tên dài hơn hẳn các việc đứng bên cạnh nó` : `Việc ${n + 1} của ${name}`, {
          number: [7, 1234, 348][n % 3]!, line: n % 3 === 0 ? long : null, project: 'kho-sach-cu', belongsTo: `phan-${name}`,
        })), { machine: 'Máy phụ' });
    return snapshotOf([some('An', 7, 'waiting'), some('Bình', 2, 'in_progress'), some('Chi', 1, 'needs_you'), some('Dung', 4, 'done')]);
  }

  /** The cards of these rows (one, seven, two, and behind the last row four) in lines of at most `columns`, behind the last row `behind`. */
  const inLinesOf = (most: number, behind: number) => [[1, most], [7, most], [2, most], [4, behind]].map(([cards, columns]) => {
    const full = Array<number>(Math.floor(cards! / columns!)).fill(columns!);
    return cards! % columns! > 0 ? [...full, cards! % columns!] : full;
  });

  // [the window, columns, columns with the detail open; on a phone it covers the list]. What is behind the
  // last row has 26 px less, so near a limit it has a column less: at 1440 px beside the detail.
  for (const [width, columns, beside, behind] of [[390, 1, null, null], [1280, 2, 1, 1], [1440, 3, 2, 1], [1920, 3, 3, 3], [2560, 3, 3, 3]] as const) {
    test(`${width} px wide: the list takes the page, the cards of a row stand in ${columns} column(s)${beside ? `, ${beside} beside the detail` : ''}, equally high in a line`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      current = sevenTwoOneFour();
      for (const view of ['bot', 'project'] as const) {
        await show(page, view);
        await openAllRows(page);
        const check = async (most: number, last: number) => {
          expect(await linesOfCards(page)).toEqual({ lines: inLinesOf(most, last), wrong: [] });
          expect(await textsThatCollide(page)).toEqual([]);
          expect(await outOfPlace(page)).toEqual({ numbers: 0, cards: 0, squeezed: 0 });
          const seen = await layout(page);
          expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
          expect(seen.boardWidth).toBeLessThanOrEqual(seen.boardRoom);
          // The rows stay below each other, also those behind the last one.
          expect(rising(seen.tops)).toBe(true);
          const list = (await page.locator('.rows > .group').first().boundingBox())!;
          const { board } = await places(page);
          const side = width <= 640 ? 12 : 20;
          expect(Math.abs(list.x - (board.left + side))).toBeLessThanOrEqual(0.5);
          expect(Math.abs(list.x + list.width - (board.right - side))).toBeLessThanOrEqual(0.5);
        };
        await check(columns, columns);
        if (beside === null) continue;
        await openCard(page, 'Việc 3 của An');
        const { board, detail } = await places(page);
        expect(board.right).toBeLessThanOrEqual(detail.left);
        await check(beside, behind);
        expect(await violations(page)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(panel(page)).toBeHidden();
      }
    });
  }

  test('at every width between, with the detail and without, the cards fill their lines and there are never more than three columns', async ({ page }) => {
    current = sevenTwoOneFour();
    await show(page, 'project');
    await openAllRows(page);
    for (const open of [false, true]) {
      if (open) await openCard(page, 'Việc 3 của An');
      let before = 1;
      for (let width = 641; width <= 2600; width += 53) {
        await page.setViewportSize({ width, height: 900 });
        const { lines, wrong } = await linesOfCards(page);
        const columns = lines[1]![0]!;
        const behind = lines[3]![0]!;
        expect([width, wrong, lines]).toEqual([width, [], inLinesOf(columns, behind)]);
        expect([columns, columns - 1]).toContain(behind);
        expect(columns).toBeGreaterThanOrEqual(before); // a wider window never has fewer
        expect(columns).toBeLessThanOrEqual(3);
        expect(await textsThatCollide(page)).toEqual([]);
        expect(await outOfPlace(page)).toEqual({ numbers: 0, cards: 0, squeezed: 0 });
        before = columns;
      }
      expect(before).toBe(3);
    }
  });

  test('360 px wide: M with three digits stands beside the longest status, and a number without room there goes below it', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const title = 'Đếm lại sách trong kho';
    const foot = async () => cardOf(page, title).locator('.who').evaluate((who) => {
      const status = who.querySelector('.st')!.getBoundingClientRect(); // as wide as its words: they do not wrap
      const number = who.querySelector('.num')!.getBoundingClientRect();
      return { beside: number.top < status.bottom, gap: number.left - status.right };
    });
    current = snapshotOf([bot('Kim', [item('done', title, { number: 348, belongsTo: 'so-kho' })], { machine: 'Máy phụ' })]);
    await show(page, 'project');
    await openAllRows(page);
    const short = await foot();
    expect(short.beside).toBe(true);
    expect(short.gap).toBeGreaterThanOrEqual(7.5);

    current = snapshotOf([{ ...current.bots[0]!, mark: 'MACBOOKPROCỦATHU' }]);
    await readNow(page);
    await expect(numberOn(page, title)).toHaveText('MACBOOKPROCỦATHU348');
    expect((await foot()).beside).toBe(false);
  });

  // The pictures of the board in docs/ui/giao-ban/, with the made-up data of this file. Not a check: it runs only when asked to,
  // GIAO_BAN_PICTURES=docs/ui/giao-ban npx playwright test tests/ui/giao-ban.spec.ts -g "pictures of the board"
  test('pictures of the board, for the docs', async ({ browser }) => {
    const dir = process.env.GIAO_BAN_PICTURES;
    test.skip(!dir, 'only when GIAO_BAN_PICTURES names a folder');
    // The other machine is away: its bots keep their last items, marked as old.
    const away = () => {
      const bots = eightBots(false).bots.filter((b) => b.name !== 'Vy');
      const old = { stale: true, error: 'failed' as const, readAt: NOW - 26 * MINUTE };
      return snapshotOf(
        [
          ...bots.map((b) => (b.machine === null ? b : { ...b, ...old })),
          bot('Vy', [item('in_progress', 'Nhập điểm học kỳ một', { number: 33, project: 'so-diem-lop-hoc', belongsTo: 'so-diem-lop-hoc' })], { machine: 'Máy phụ', ...old }),
        ],
        { state: 'partial', away: ['Máy phụ'] },
      );
    };
    // By bot and by project: some with nothing left to do; closed as at the start when nothing needs the owner, and with a project open.
    const someDone = () => snapshotOf(eightBots(false).bots.filter((b) => b.name !== 'Vy' && b.name !== 'Hoa'));
    const shots = [
      { name: 'status-desktop-light', width: 1440, height: 900, scheme: 'light', view: 'status', board: () => snapshotOf(eightBots(true).bots.filter((b) => b.name !== 'Vy')) },
      { name: 'status-phone-dark', width: 390, height: 844, scheme: 'dark', view: 'status', board: () => snapshotOf(morning()) },
      { name: 'bot-desktop-dark-machine-away', width: 1440, height: 900, scheme: 'dark', view: 'bot', board: away },
      { name: 'bot-desktop-dark-machine-away-open', width: 1440, height: 900, scheme: 'dark', view: 'bot', board: away, press: 'Lan Anh' },
      { name: 'bot-phone-light', width: 390, height: 844, scheme: 'light', view: 'bot', board: someDone },
      { name: 'bot-phone-light-open', width: 390, height: 844, scheme: 'light', view: 'bot', board: someDone, press: 'Mai' },
      { name: 'project-desktop-light', width: 1440, height: 900, scheme: 'light', view: 'project', board: someDone },
      { name: 'project-desktop-light-open', width: 1440, height: 900, scheme: 'light', view: 'project', board: someDone, press: LIBRARY },
      { name: 'project-phone-dark', width: 390, height: 844, scheme: 'dark', view: 'project', board: someDone },
      { name: 'project-phone-dark-open', width: 390, height: 844, scheme: 'dark', view: 'project', board: someDone, press: COOKBOOK },
    ] as const;
    for (const shot of shots) {
      const context = await browser.newContext({ viewport: { width: shot.width, height: shot.height }, colorScheme: shot.scheme });
      const page = await context.newPage();
      current = shot.board();
      await show(page, shot.view);
      if ('press' in shot) await row(page, shot.press).click();
      await page.mouse.move(0, 0);
      // A phone: the whole page, as long as it is.
      await page.screenshot({ path: path.join(dir!, `${shot.name}.png`), fullPage: shot.width < 640 });
      await context.close();
    }
  });
});

test.describe('Giao ban board: the address of the tab', () => {
  /** The tab that is pressed, the end of the address, and whether a card is open. */
  async function expectAt(page: Page, view: keyof typeof VIEW_BUTTONS, hash: string, card = false): Promise<void> {
    await expect(page.locator('.views [aria-pressed=true]')).toHaveText(VIEW_BUTTONS[view]);
    await expect(page.locator('#detail')).toBeVisible({ visible: card });
    expect(new URL(page.url()).hash).toBe(hash);
    // The board itself is the one of that tab.
    const shown = { status: 'status:', bot: 'bot:', project: 'project:' }[view];
    await expect(page.locator(`section.col[data-col^="${shown}"]`).first()).toBeVisible();
  }
  const press = (page: Page, view: keyof typeof VIEW_BUTTONS) => page.getByRole('button', { name: VIEW_BUTTONS[view] }).click();
  /** What somebody does who types into the address of the open page. */
  const type = (page: Page, hash: string) => page.goto(`${baseUrl}/${hash}`);
  const openSomeCard = (page: Page) => page.locator('.card:visible .open').first().click();

  test('an address that is changed switches the tab, without a load; Back and Forward go through them', async ({ page }) => {
    await page.goto(baseUrl);
    await expectAt(page, 'status', '');
    await page.evaluate(() => { (window as unknown as { sameLoad: boolean }).sameLoad = true; });
    await type(page, '#bot');
    await expectAt(page, 'bot', '#bot');
    await type(page, '#project');
    await expectAt(page, 'project', '#project');
    await page.goBack();
    await expectAt(page, 'bot', '#bot');
    await page.goBack();
    await expectAt(page, 'status', '');
    await page.goForward();
    await expectAt(page, 'bot', '#bot');
    // The same out of the page itself, as a link or a bookmarklet would.
    await page.evaluate(() => { location.hash = 'project'; });
    await expectAt(page, 'project', '#project');
    expect(await page.evaluate(() => (window as unknown as { sameLoad?: boolean }).sameLoad)).toBe(true);
  });

  test('after a click on a tab Back goes to the tab before; a click on the tab one is on is no step', async ({ page }) => {
    await page.goto(baseUrl);
    await press(page, 'bot');
    await press(page, 'bot');
    await press(page, 'project');
    await expectAt(page, 'project', '#project');
    await page.goBack();
    await expectAt(page, 'bot', '#bot');
    await page.goBack();
    await expectAt(page, 'status', '');
    await page.goForward();
    await page.goForward();
    await expectAt(page, 'project', '#project');
    await press(page, 'status');
    await expectAt(page, 'status', '');
    await page.goBack();
    await expectAt(page, 'project', '#project');
  });

  test('with a card open Back closes the card and the tab stays; then Back goes to the tab before', async ({ page }) => {
    await page.goto(baseUrl);
    await press(page, 'bot');
    await openSomeCard(page);
    await expectAt(page, 'bot', '#bot', true);
    const title = await page.locator('#detail-title').textContent();
    await page.goBack();
    await expectAt(page, 'bot', '#bot');
    await page.goForward();
    await expectAt(page, 'bot', '#bot', true);
    await expect(page.locator('#detail-title')).toHaveText(title!);

    // The tab is changed beside the open card: it stays open.
    await press(page, 'project');
    await expectAt(page, 'project', '#project', true);
    await page.reload();
    await expectAt(page, 'project', '#project', true);
    await expect(page.locator('#detail-title')).toHaveText(title!);
    await page.goBack();
    await expectAt(page, 'project', '#project');
    await page.goBack();
    await expectAt(page, 'bot', '#bot');
    await page.goBack();
    await expectAt(page, 'status', '');
    await page.goForward();
    await page.goForward();
    await page.goForward();
    await expectAt(page, 'project', '#project', true);
    // 'Đóng' and Esc are the same step back.
    await page.keyboard.press('Escape');
    await expectAt(page, 'project', '#project');
    await page.goBack();
    await expectAt(page, 'bot', '#bot');
  });

  test('with a card open an address that is changed switches the tab and leaves the card open; Back closes it and the tab stays', async ({ page }) => {
    await page.goto(baseUrl);
    await openSomeCard(page);
    await expectAt(page, 'status', '', true);
    await type(page, '#bot');
    await expectAt(page, 'bot', '#bot', true);
    await page.goBack();
    await expectAt(page, 'bot', '#bot');
    await page.goForward();
    await expectAt(page, 'bot', '#bot', true);
    await page.locator('#detail-close').click();
    await expectAt(page, 'bot', '#bot');
  });

  test('opened straight at an address, loaded again, and at one the page does not know', async ({ page }) => {
    await page.goto(`${baseUrl}/#project`);
    await expectAt(page, 'project', '#project');
    await page.reload();
    await expectAt(page, 'project', '#project');
    await openSomeCard(page);
    await page.goBack();
    await expectAt(page, 'project', '#project');
    // Unknown: the first tab, the same as when the page is loaded there.
    await type(page, '#khong-co');
    await expectAt(page, 'status', '#khong-co');
    await page.reload();
    await expectAt(page, 'status', '#khong-co');
    await page.goBack();
    await expectAt(page, 'project', '#project');
  });

  test('rows that were opened or closed stay so, whichever way the tab is changed', async ({ page }) => {
    await page.goto(`${baseUrl}/#bot`);
    const before = await openRows(page);
    await row(page, 'Sen').click();
    const now = await openRows(page);
    expect(now).not.toEqual(before);
    await type(page, '#project');
    await expectAt(page, 'project', '#project');
    await page.goBack();
    await expectAt(page, 'bot', '#bot');
    expect(await openRows(page)).toEqual(now);
    await press(page, 'status');
    await page.goBack();
    expect(await openRows(page)).toEqual(now);
  });
});
