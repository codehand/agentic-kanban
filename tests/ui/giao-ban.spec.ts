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
 * All names and titles are invented.
 *
 * Run, in the browser engine of Chrome and in that of an iPhone:
 *   npx playwright test tests/ui/giao-ban.spec.ts --browser=chromium
 *   npx playwright test tests/ui/giao-ban.spec.ts --browser=webkit
 */
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBoardServer } from '../../server/src/giao-ban/http';
import type { BoardBot, BoardItem, BoardSnapshot } from '../../server/src/giao-ban/board';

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

async function startServer(port = 0): Promise<void> {
  server = await startBoardServer({ port, webDir: WEB_DIR, snapshot: () => current });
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

    const more = planned.getByRole('button');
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
    await expect(column(page, 'status:needs_you').getByRole('button')).toHaveCount(0);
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
    await page.locator('section.col', { has: page.locator('h2', { hasText: 'Sen' }) }).getByRole('button').click(); // '+N việc nữa'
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
