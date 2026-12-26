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
 *  - 'Theo bot': one column per bot, also for a bot without items; a bot that
 *    was not read says so and never looks like a bot without work;
 *  - the page updates by itself, shows when the data was read, says plainly
 *    when it is old, and keeps it on screen when the board cannot be reached;
 *  - text with HTML in it is shown as text;
 *  - every request goes to the page's own origin and is a GET;
 *  - on a phone (up to 640 px wide) the columns are below each other, what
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
function item(status: BoardItem['status'], title: string, over: Partial<BoardItem> = {}): BoardItem {
  serial += 1;
  return { id: `item-${serial}`, title, status, line: null, project: null, at: NOW - serial * MINUTE, ...over };
}

function bot(name: string, items: BoardItem[], over: Partial<BoardBot> = {}): BoardBot {
  const machine = over.machine ?? null;
  return { key: JSON.stringify([machine ?? '', name]), name, machine, readAt: NOW, stale: false, error: null, items, ...over };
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
    bots,
    ...over,
  };
}

/** A board like a real morning: four bots, one of them on another machine, one without work. */
function morning(): BoardBot[] {
  return [
    bot('Mai', [
      item('needs_you', 'Chọn ảnh bìa cho sổ tay nấu ăn', { line: 'Dùng ảnh tô phở hay ảnh mâm cơm?', project: 'so-tay-nau-an' }),
      item('in_progress', 'Thêm bộ lọc món chay', { project: 'so-tay-nau-an' }),
      item('waiting', 'Dịch 40 công thức sang tiếng Anh', { line: 'Đợi người dịch gửi lại bản sửa', project: 'so-tay-nau-an' }),
      item('done', 'Sửa lỗi sai đơn vị gam và thìa', { project: 'so-tay-nau-an' }),
    ]),
    bot('Sen', [
      item('planned', 'Viết hướng dẫn cho thủ thư'),
      item('planned', 'Nhập 200 đầu sách thiếu nhi', { project: 'thu-vien-sach' }),
      item('planned', 'In mã vạch cho kệ số 3', { project: 'thu-vien-sach' }),
      item('planned', 'Nhắc hạn trả sách qua thư', { project: 'thu-vien-sach' }),
      item('planned', 'Thống kê sách mượn theo tháng', { project: 'thu-vien-sach' }),
      item('in_progress', 'Tìm sách theo tên tác giả', { project: 'thu-vien-sach' }),
      item('done', 'Sửa lỗi trùng thẻ bạn đọc', { project: 'thu-vien-sach' }),
    ]),
    bot('Cúc', []),
    bot('Lan Anh', [item('waiting', 'Đồng bộ lịch tập với đồng hồ', { line: 'Đợi lượt chạy thử đêm nay', project: 'lich-tap' })], {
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
    freshMs: 0, // every request of the page reads the made-up source: a test changes it and sees the page follow
    endedFreshMs: 0,
  });
}
let detail: DetailService;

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
  detail = makeDetail();
});

/** Make the page ask its server now instead of at its next 10 s poll. */
async function readNow(page: Page): Promise<void> {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

const column = (page: Page, id: string) => page.locator(`section.col[data-col="${id}"]`);
const visibleTitles = (page: Page, id: string) => column(page, id).locator('.card:visible h3').allTextContents();

/**
 * Open the board in one of its two views. The view is chosen with its button:
 * a `#bot` in the address is read when the page loads, and going from one
 * address of the page to the other does not load it again.
 */
async function show(page: Page, view: 'status' | 'bot'): Promise<void> {
  await page.goto(baseUrl);
  const button = page.getByRole('button', { name: view === 'bot' ? 'Theo bot' : 'Theo trạng thái' });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('section.col').first()).toBeVisible();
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
    bot('Vy', [item('waiting', 'Việc đọc từ hôm qua')], { stale: true, error: 'timeout', readAt: NOW - 26 * 60 * MINUTE }),
    bot('Thu', [item('needs_you', 'Duyệt bản nháp thư mời', { line: 'Gửi hôm nay hay sáng mai?' }), item('planned', 'Soạn danh sách khách')]),
    bot('Hoa', [item('in_progress', 'Dọn kho ảnh cũ', { project: 'kho-anh' })]),
    bot('Đào', [item('done', 'Đổi tên 300 tệp', { project: 'kho-anh' })]),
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
    await expect(asks.locator('.who')).toHaveText('MMai · so-tay-nau-an'); // avatar letter + bot · project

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

  test("'Theo bot': a column per bot, and a bot that was not read never looks like one without work", async ({ page }) => {
    current = snapshotOf(
      [
        ...morning(),
        bot('Vy', [item('waiting', 'Việc đọc từ hôm qua')], { machine: 'Máy phụ', stale: true, error: 'timeout', readAt: NOW - 26 * 60 * MINUTE }),
        bot('Thu', [], { machine: 'Máy phụ', stale: true, error: 'failed', readAt: null }),
        bot('Hoa', [], { readAt: null }),
        bot('Mai', [item('planned', 'Việc của Mai ở máy phụ')], { machine: 'Máy phụ' }),
      ],
      { state: 'partial' },
    );
    await page.goto(baseUrl);
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await expect(page.getByRole('button', { name: 'Theo bot' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/#bot$/);

    // Two bots are called Mai: the machine tells them apart.
    await expect(page.locator('section.col h2')).toHaveText([
      'Mai (máy này)', 'Sen', 'Cúc', 'Lan Anhmáy Máy phụ', 'Vymáy Máy phụ', 'Thumáy Máy phụ', 'Hoa', 'Mai (Máy phụ)máy Máy phụ',
    ]);

    // Inside a column: what needs the owner first, what is done last; the status is on the card.
    const mai = page.locator('section.col').first();
    await expect(mai.locator('.card h3')).toHaveText(['Chọn ảnh bìa cho sổ tay nấu ăn', 'Thêm bộ lọc món chay', 'Dịch 40 công thức sang tiếng Anh', 'Sửa lỗi sai đơn vị gam và thìa']);
    await expect(mai.locator('.card .who').first()).toHaveText('Cần bạn · so-tay-nau-an');
    await expect(mai.locator('.count')).toHaveText('3'); // open items; the finished one is not counted

    // Read, and nothing to do.
    const cuc = page.locator('section.col', { has: page.locator('h2', { hasText: 'Cúc' }) });
    await expect(cuc.locator('.note')).toHaveText('Không có việc');
    await expect(cuc.locator('.count')).toHaveText('0');

    // Not read this time: old items, marked, with the time of the read they come from.
    const vy = page.locator('section.col', { has: page.locator('h2', { hasText: 'Vy' }) });
    await expect(vy.locator('.note')).toHaveText(/^Chưa đọc được \(hết thời gian chờ\)\. Dữ liệu cũ, đọc lúc \d\d\/\d\d \d\d:\d\d$/);
    await expect(vy.locator('.card.old .who')).toHaveText('Đang đợidữ liệu cũ');
    await expect(vy.locator('.count')).toHaveCount(0); // the number it had is old too

    // Never read: no '0', no 'Không có việc'.
    const thu = page.locator('section.col', { has: page.locator('h2', { hasText: 'Thu' }) });
    await expect(thu.locator('.note')).toHaveText('Chưa đọc được lần nào (Orca báo lỗi)');
    await expect(thu.locator('.count')).toHaveCount(0);
    await expect(thu).not.toContainText('Không có việc');
    const hoa = page.locator('section.col', { has: page.locator('h2', { hasText: 'Hoa' }) });
    await expect(hoa.locator('.note')).toHaveText('Đang đọc…');
    await expect(hoa.locator('.count')).toHaveCount(0);

    // The strip names the bots that were not read.
    await expect(page.locator('#problem')).toHaveText('Chưa đọc được 2 bot: Vy, Thu. Việc của các bot này là dữ liệu cũ.');

    // Back to the status view: the old card is marked there too.
    await page.getByRole('button', { name: 'Theo trạng thái' }).click();
    await expect(page.locator('section.col')).toHaveCount(5);
    await expect(column(page, 'status:waiting').locator('.card.old .who')).toHaveText('VVydữ liệu cũ');

    // The view is in the address: a reload keeps it.
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await page.reload();
    await expect(page.locator('section.col')).toHaveCount(8);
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

    // A bot that is new in Orca has its column without a reload too.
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
        bot(hostile, [item('waiting', hostile, { line: hostile, project: hostile })], { machine: hostile, stale: true, error: 'failed' }),
        bot(hostile, [], { key: 'other' }),
      ],
      { state: 'partial', away: [hostile] },
    );
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });

    for (const view of ['status', 'bot'] as const) {
      await show(page, view);
      await expect(page.locator('section.col')).toHaveCount(view === 'bot' ? 2 : 5);
      await expect(page.locator('.card h3')).toHaveText(hostile);
      await expect(page.locator('.card .line')).toHaveText(hostile);
      await expect(page.locator('.card .who')).toContainText(hostile);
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
    await page.getByRole('button', { name: 'Theo bot' }).click();
    await page.locator('section.col', { has: page.locator('h2', { hasText: 'Sen' }) }).locator('.more').click(); // '+N việc nữa'
    await page.getByRole('button', { name: 'Theo trạng thái' }).click();
    await readNow(page);
    await expect(page.locator('.card')).toHaveCount(12);

    const allowed = new Set(['/', '/board.css', '/board.js', '/api/board', '/favicon.ico'].map((p) => `GET ${baseUrl}${p}`));
    expect(requests.filter((request) => !allowed.has(request))).toEqual([]);
    expect(requests).toContain(`GET ${baseUrl}/api/board`);
    expect(problems).toEqual([]);
  });

  // ---- sizes: two phones upright, a phone on its side, a small and a large window ----

  for (const [width, height] of [[440, 956], [390, 844]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const needsYou of [true, false]) {
        test(`phone ${width}x${height}, ${scheme}, ${needsYou ? 'with' : 'without'} work in Cần bạn: columns below each other, what needs the owner first`, async ({ browser }) => {
          const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: true });
          const page = await context.newPage();
          current = eightBots(needsYou);
          try {
            await show(page, 'status');
            let seen = await layout(page);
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

            await show(page, 'bot');
            await expect(page.locator('section.col')).toHaveCount(8);
            seen = await layout(page);
            expect(rising(seen.tops)).toBe(true);
            expect(new Set(seen.lefts).size).toBe(1);
            expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
            for (const px of [...(await heights(page, '.views button')), ...(await heights(page, '.more'))]) {
              expect(px).toBeGreaterThanOrEqual(44);
            }
            expect(await violations(page)).toEqual([]);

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

  // [width, height, a touch screen, all eight bots fit]
  for (const [width, height, touch, eightFit] of [[956, 440, true, false], [1100, 800, false, false], [1920, 1080, false, true]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const needsYou of [true, false]) {
        test(`${width}x${height}, ${scheme}, ${needsYou ? 'with' : 'without'} work in Cần bạn: all columns in one row, and only the board scrolls sideways`, async ({ browser }) => {
          const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, hasTouch: touch });
          const page = await context.newPage();
          current = eightBots(needsYou);
          try {
            await show(page, 'status');
            let seen = await layout(page);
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

            await show(page, 'bot');
            await expect(page.locator('section.col')).toHaveCount(8);
            seen = await layout(page);
            expect(new Set(seen.tops).size).toBe(1);
            expect(rising(seen.lefts)).toBe(true);
            expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
            if (eightFit) expect(seen.boardWidth).toBe(seen.boardRoom);
            else expect(seen.boardWidth).toBeGreaterThan(seen.boardRoom);
            expect(await violations(page)).toEqual([]);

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

  test('a ninth bot at 1920 px stays in the row: the board scrolls, the page does not', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    current = snapshotOf([...eightBots(true).bots, bot('Mận', [item('planned', 'Việc của bot thứ chín')])]);
    await show(page, 'bot');
    await expect(page.locator('section.col')).toHaveCount(9);
    const seen = await layout(page);
    expect(new Set(seen.tops).size).toBe(1);
    expect(seen.boardWidth).toBeGreaterThan(seen.boardRoom);
    expect(seen.pageWidth).toBeLessThanOrEqual(seen.windowWidth);
    await context.close();
  });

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
    await page.setViewportSize({ width: 1100, height: 800 });
    current = eightBots(true);
    await show(page, 'bot');
    await page.evaluate(() => { document.getElementById('board')!.scrollLeft = 400; });
    expect(await scrolled()).toEqual([400, 0]);
    current = snapshotOf([...eightBots(true).bots, bot('Mận', [item('planned', 'Việc vừa thêm')])]);
    await readNow(page);
    await expect(page.locator('.card h3', { hasText: 'Việc vừa thêm' })).toHaveCount(1); // drawn again
    expect(await scrolled()).toEqual([400, 0]);

    // The other view has other columns: it starts at the first one.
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
    await page.setViewportSize({ width: 1100, height: 800 });
    current = eightBots(true);
    await show(page, 'bot');
    const board = page.locator('#board');

    // After the view switch, the next stop of the Tab key is the board itself.
    await page.getByRole('button', { name: 'Theo bot' }).focus();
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

const cardOf = (page: Page, title: string) => page.locator('.card', { has: page.getByRole('button', { name: title, exact: true }) });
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

    await expect(page.locator('#detail-meta')).toHaveText('Đang làmMai · so-tay-nau-an');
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

    await expect(page.locator('#detail-meta')).toHaveText('Cần bạnMai · so-tay-nau-an');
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
    await page.getByRole('button', { name: 'Theo bot' }).focus();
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
    await expect(page.locator('section.col')).toHaveCount(4); // 'Theo bot', as before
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
    expect(await shownIn(historyRows(page).nth(1).locator('.body'))).toEqual({
      text: [
        'https://example.org/ngan-hang (https://example.net/khac)',
        'example.org (https://example.net/khac)',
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
    await expect(page.locator('#detail-meta')).toHaveText('Đang làmMai · so-tay-nau-an');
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
    current = snapshotOf([bot(hostile, [item('needs_you', hostile, { line: hostile, project: hostile })])]);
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
            const targets = ['#detail-close', '.tabs button', '#panel-tools .earlier'];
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
