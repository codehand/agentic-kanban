/**
 * giao-ban-tables.spec.ts — the tables, lists and headings in the texts of an
 * open card of the Giao ban board, in a real browser:
 *
 *  - in every text and for every kind of card, with nothing of a text lost;
 *  - what is no Markdown looks as it is written;
 *  - a table that is too wide scrolls in a frame of its own, also with the
 *    keyboard, and never the panel or the page;
 *  - 'Xem thêm' never cuts a row, a bold word or a link in two;
 *  - a long or odd text does not hang the page, and reading again changes
 *    nothing of what the reader has scrolled or selected.
 *
 * The page, the server, the board and the detail are the real ones; the bots
 * are a made-up source. All names, titles and addresses are invented.
 *
 *   npx playwright test tests/ui/giao-ban-tables.spec.ts --browser=chromium
 *   npx playwright test tests/ui/giao-ban-tables.spec.ts --browser=webkit
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, type Board } from '../../server/src/giao-ban/board';
import { createDetail } from '../../server/src/giao-ban/detail';
import { startBoardServer } from '../../server/src/giao-ban/http';
import { createSeen } from '../../server/src/giao-ban/seen';
import { type SourceBot, type SourceDetail, type SourceEvent, type SourceItem, type SourceStep } from '../../server/src/giao-ban/source';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../giao-ban');
const ZONE = 'Asia/Ho_Chi_Minh';
process.env.TZ = ZONE;
/** Tuesday 29 December 2026, 10:05, for the board and for every page. */
const NOW = new Date(2026, 11, 29, 10, 5).getTime();
const DAY = 24 * 60 * 60_000;
test.use({ timezoneId: ZONE });

const MAI: SourceBot = { id: 'mai', name: 'Mai', machine: null };
const REPORT = 'Kết quả đo độ ẩm sáu luống rau';
const ASKS = 'Chọn cách tưới cho mùa khô';
const WORK = 'Tưới thêm cho luống 4';

const TABLE = `| Luống | Độ ẩm | Nhận xét | Việc cần làm tiếp theo |
|---|---:|---|:---:|
| Rau muống | 62% | Đủ ẩm, đất tơi, lá xanh đều cả luống | Giữ lịch tưới như hiện nay, đo lại vào thứ Sáu tuần sau |
| Cải thìa | 41% | **Khô hơn hẳn** các luống khác vì nằm sát mái tôn | Tưới thêm một lần vào buổi chiều, phủ rơm quanh gốc |
| Xà lách | 58% | Mã cảm biến \`cam-bien-do-am-dat-phien-ban-thu-ba\` | Không cần làm gì |`;
const TEXT = `Đã đo xong **sáu luống** trong tuần này; luống 4 khô hơn.

## Kết quả từng luống

${TABLE}

### Việc tiếp theo

- Tưới thêm cho luống 4:
  - buổi sáng trước 7 giờ
  - buổi chiều sau 17 giờ
- Mua **cảm biến** mới bằng \`npm run mua\`

1. Đo lại sau ba ngày
2. Gửi bảng mới

Số liệu gốc ở [trang của vườn](https://example.org/vuon-rau).`;
const QUESTION = `Mùa khô tới, sáu luống cần tưới đều hơn. Có ba cách:

| Cách | Tiền | Việc của bạn mỗi ngày | Điều cần biết trước khi chọn |
|---|---:|---|---|
| Tưới tay | 0 đ | 30 phút, sáng và chiều | Dễ quên khi đi vắng |
| Ống nhỏ giọt | 850.000 đ | 5 phút xem ống có tắc không | Lắp trong một buổi, thay đầu nhỏ giọt mỗi năm |
| Hẹn giờ tự động | 1.900.000 đ | Không có | Cần ổ điện ngoài vườn |`;

let dir: string;
let board: Board;
let server: Server;
let base: string;
let inside: Map<string, Partial<SourceDetail>>;
let items: SourceItem[];
let steps: SourceStep[];
/** Errors of the page's own code. */
let broken: string[];

const card = (id: string, number: number, title: string, over: Partial<SourceItem> = {}): SourceItem => ({
  id, number, title, status: 'in_progress', line: null, project: null, repos: [], workers: [], note: null, wakes: [], report: false, ask: null,
  updatedAt: NOW - number * 60_000, closedAt: null, ...over,
});
let serial = 0;
const happened = (kind: string, over: Partial<SourceEvent> = {}): SourceEvent => ({
  id: `e${(serial += 1)}`, at: NOW - 60_000 * (100 - serial), kind, actor: { kind: 'bot', botId: 'mai' }, from: null, to: null, text: null,
  ask: null, answers: null, images: 0, links: [], wait: null, fields: [], ...over,
});
const asking = (context: string, prompt = 'Bạn chọn cách nào?', detail: string | null = null): Partial<SourceDetail> => ({
  doneMeans: 'Bạn chọn một cách', asks: true,
  events: [happened('commented', { text: 'Cần bạn chọn.', ask: { context, questions: [{ prompt, options: [{ label: 'Ống nhỏ giọt', detail }, { label: 'Tưới tay', detail: null }], recommended: 0 }] } })],
});

test.beforeEach(async ({ page }) => {
  broken = [];
  page.on('pageerror', (error) => broken.push(`${error.message} ${error.stack}`));
  dir = mkdtempSync(path.join(tmpdir(), 'giao-ban-tables-ui-'));
  serial = 0;
  steps = [];
  inside = new Map<string, Partial<SourceDetail>>([['bao-cao', { description: TEXT }], ['hoi', asking(QUESTION)]]);
  items = [
    card('bao-cao', 44, REPORT, { status: 'needs_you', report: true }),
    card('hoi', 45, ASKS, { status: 'needs_you', line: 'Bạn chọn cách nào?' }),
    card('viec', 46, WORK),
  ];
  board = createBoard({
    source: { listBots: async () => ({ bots: [MAI], away: [] }), listItems: async () => items },
    seen: createSeen({ file: path.join(dir, 'seen.json') }), pollMs: 20, staleAfterMs: DAY, now: () => NOW,
  });
  board.start();
  const detail = createDetail({
    board,
    source: {
      showItem: async (_bot, id) => ({
        doneMeans: 'Chủ bấm Đã xem', description: null, asks: false, report: null, questionLine: null, wait: null, wakes: [],
        prs: [], urls: [], files: [], cards: [], workers: [], events: [], eventsCut: false, ...inside.get(id),
      }),
      showNumbered: async () => null,
      showWorker: async () => ({ model: null, live: true, idleMs: 0 }),
      readWorker: async () => ({ omitted: false, live: true, steps }),
    },
    now: () => NOW,
    freshMs: 0,
  });
  server = await startBoardServer({
    port: 0, webDir: WEB_DIR, snapshot: () => board.snapshot(), detail,
    seen: { cards: () => board.seenCards(), mark: (...args) => board.mark(...args) },
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await expect.poll(() => board.snapshot().state).toBe('ok');
});
test.afterEach(async () => {
  board.stop();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(dir, { recursive: true, force: true });
  expect(broken).toEqual([]);
});

const panel = (page: Page) => page.locator('#detail');
const fact = (page: Page, label: string) => page.locator('#detail-facts dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');
const rich = (page: Page) => page.locator('#detail-facts .rich');
const rowsOf = (table: Locator) => table.locator('tr').evaluateAll((rows) => rows.map((row) => [...(row as HTMLTableRowElement).cells].map((cell) => cell.textContent)));

async function open(page: Page, name = REPORT): Promise<void> {
  await page.addInitScript((now) => {
    const Real = Date;
    window.Date = class extends Real {
      constructor(...given: unknown[]) { super(...((given.length > 0 ? given : [now]) as [number])); }
      static now() { return now; }
    } as DateConstructor;
  }, NOW);
  await page.goto(base + '/');
  await page.locator('#board .card', { hasText: name }).locator('.open').click();
  await expect(page.locator('#detail-facts dt').first()).toBeVisible();
}
/** The page reads the open card again now, and has drawn what it got. */
async function readAgain(page: Page): Promise<void> {
  const answered = page.waitForResponse((got) => got.url().includes('/api/item'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await (await answered).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))));
}
/** The text of the open card is `text` now. */
async function show(page: Page, text: string): Promise<void> {
  inside.set('bao-cao', { description: text });
  await readAgain(page);
}

/** What scrolls sideways that must not: the page, the panel, the board. */
const sideways = (page: Page) => page.evaluate(() => [document.documentElement, document.querySelector('#detail')!, document.querySelector('#board')!]
  .filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.id || one.tagName));

async function violations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).options({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } }).include('#detail').analyze();
  return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

test.describe('what is shown', () => {
  test('headings, lists, a table, bold words, code and links', async ({ page }) => {
    await open(page);
    await expect(rich(page).locator('h3')).toHaveText('Kết quả từng luống');
    await expect(rich(page).locator('h4')).toHaveText('Việc tiếp theo');
    await expect(rich(page).locator('strong')).toHaveText(['sáu luống', 'Khô hơn hẳn', 'cảm biến']);
    await expect(rich(page).locator('td code')).toHaveText('cam-bien-do-am-dat-phien-ban-thu-ba');
    await expect(rich(page).locator('li code')).toHaveText('npm run mua');
    await expect(rich(page).locator('> ul > li')).toHaveCount(2);
    await expect(rich(page).locator('> ul > li > ul > li')).toHaveText(['buổi sáng trước 7 giờ', 'buổi chiều sau 17 giờ']);
    await expect(rich(page).locator('> ol > li')).toHaveText(['Đo lại sau ba ngày', 'Gửi bảng mới']);
    await expect(rich(page).getByRole('columnheader')).toHaveText(['Luống', 'Độ ẩm', 'Nhận xét', 'Việc cần làm tiếp theo']);
    await expect(rich(page).locator('tbody tr')).toHaveCount(3);
    expect(await rich(page).locator('tbody tr').first().locator('td').evaluateAll((all) => all.map((one) => getComputedStyle(one).textAlign))).toEqual(['left', 'right', 'left', 'center']);
    const link = rich(page).getByRole('link', { name: 'trang của vườn' });
    expect(await link.evaluate((one: HTMLAnchorElement) => [one.href, one.rel, one.target])).toEqual(['https://example.org/vuon-rau', 'noopener noreferrer', '_blank']);
    // The items stand in from the edge, the inner ones further.
    const left = (at: string) => rich(page).locator(at).first().evaluate((one) => one.getBoundingClientRect().left);
    expect(await left('> ul > li')).toBeGreaterThan((await left('> p')) + 10);
    expect(await left('> ul ul > li')).toBeGreaterThan((await left('> ul > li')) + 10);
  });

  test('in every text and for every kind of card', async ({ page }) => {
    const small = (word: string) => `| ${word} | b |\n|---|---|\n| 1 | 2 |`;
    inside.set('hoi', { ...asking(small('dẫn'), `Chọn gì?\n${small('hỏi')}`, small('chi tiết')), wait: { text: small('đợi'), at: null } });
    inside.set('viec', {
      doneMeans: small('xong'), description: small('mô tả'), wait: { text: small('đợi'), at: NOW },
      events: [
        happened('commented', { text: small('ghi chú') }), happened('status', { from: 'planned', to: 'waiting', text: small('chuyển') }),
        happened('edited', { fields: [{ name: 'description', to: small('sửa') }] }),
      ],
      workers: [{ ref: 'w-1', ctx: 'w-1', agent: 'claude', state: 'running', startedAt: NOW, settledAt: null, pr: null }],
    });
    steps = [{ key: 's1', at: NOW, kind: 'say', tool: null, state: null, text: small('worker nói') }];
    const heads = (at: string) => page.locator(`${at} th:first-child`).allTextContents();
    await open(page, ASKS);
    expect(await heads('#detail-facts')).toEqual(['dẫn', 'hỏi', 'chi tiết', 'đợi']);
    await expect(fact(page, 'Cần bạn trả lời').locator('.ask > .rich > p')).toHaveText('Chọn gì?');
    await expect(fact(page, 'Cần bạn trả lời').locator('.options > li').first()).toContainText('Ống nhỏ giọt (bot đề xuất)');
    await page.locator('#detail-close').click();
    await page.locator('#board .card', { hasText: WORK }).locator('.open').click();
    await expect(page.locator('#detail-facts th')).toHaveCount(6);
    expect(await heads('#detail-facts')).toEqual(['xong', 'mô tả', 'đợi']);
    expect(await heads('#panel-history')).toEqual(['sửa', 'chuyển', 'ghi chú']);
    await page.getByRole('tab', { name: 'Công cụ' }).click();
    await expect(page.locator('#panel-tools th').first()).toHaveText('worker nói');
    // A list in the history stands as a list, not in the two columns of a row of the history.
    inside.set('viec', { events: [happened('commented', { text: 'Còn:\n- một\n- hai' })] });
    await page.getByRole('tab', { name: 'Lịch sử' }).click();
    await readAgain(page);
    expect(await page.locator('#panel-history .rich li').evaluateAll((all) => all.map((one) => getComputedStyle(one).display))).toEqual(['list-item', 'list-item']);
    const bullets = (at: string) => page.locator(`${at} .rich li`).evaluateAll((all) => all.map((one) => getComputedStyle(one).listStyleType));
    expect(await bullets('#panel-history')).toEqual(['disc', 'disc']);
    inside.set('viec', { description: '- một\n  - hai\n    - ba' });
    await readAgain(page);
    expect(await bullets('#detail-facts')).toEqual(['disc', 'circle', 'square']);
  });

  test('of a table no cell is lost, whatever its rows hold', async ({ page }) => {
    await open(page);
    const table = rich(page).locator('table');
    await show(page, 'a | b | c\n:-- | :-: | --:\n1\\|1 | `x|y` | `` a`|b ``\n1 | 2\n1 | 2 | 3 | 4 | 5\n|| 2 |');
    expect(await rowsOf(table)).toEqual([['a', 'b', 'c', ''], ['1|1', 'x|y', ' a`|b ', ''], ['1', '2', ''], ['1', '2', '3', '4', '5'], ['', '2', '']]);
    expect(await table.locator('tr').nth(2).locator('td').last().evaluate((one: HTMLTableCellElement) => one.colSpan)).toBe(3);
    expect(await violations(page)).toEqual([]);
    await show(page, `| a |\n|---|\n${'| x '.repeat(60)}|`);
    expect((await rowsOf(table))[1]!.join(' | ')).toBe(Array(60).fill('x').join(' | '));
    // Words right before and after, and a table under an item of a list.
    await show(page, 'Trước\n| a |\n|---|\n| 1 |\nSau\n- một\n  | b |\n  |---|\n  | 2 |\n- hai');
    expect(await rich(page).evaluate((box) => [...box.children].map((one) => one.textContent!.replace(/^Bảng rộng.*→/, '')))).toEqual(['Trước', 'a1', 'Sau', 'một', 'b2', 'hai']);
    // With wrong syntax it stays the text it is.
    for (const odd of ['| a | b |\n| 1 | 2 |', '| a | b |\n|---|\n| 1 | 2 |', '| a | b |\n|---|-x-|\n| 1 | 2 |', '| a | b |\n\n|---|---|\n| 1 | 2 |', '|---|---|']) {
      await show(page, odd);
      await expect(fact(page, 'Mô tả').locator('table')).toHaveCount(0);
      expect(await fact(page, 'Mô tả').locator('.body').evaluate((one) => one.textContent)).toBe(odd);
    }
  });

  test('a text that is no Markdown looks as it is written', async ({ page }) => {
    const plain = [
      'Giá đất tăng 5%\n- theo Mai nói -\nnhưng chưa chắc', '#71 đã xong\n#72 chưa', '2026. Năm nay\n150. Giá mới', 'Tổng tiền là\n35. Còn lại sau',
      '-5 độ\n+84 912\n*lưu ý*', 'Dòng một\n\n\n  dòng hai   thụt vào\n\tdòng ba', '> trích\n---\na | b', '1.500.000 đ\n1,5 kg',
    ];
    await open(page);
    for (const text of plain) {
      await show(page, text);
      await expect(rich(page)).toHaveCount(0);
      const body = fact(page, 'Mô tả').locator('.body');
      expect(await body.evaluate((one) => [one.textContent, one.childElementCount, getComputedStyle(one).whiteSpace])).toEqual([text, 0, expect.stringMatching(/pre-wrap|break-spaces/)]);
    }
    // A line that is bold as a whole is a heading: one item under it is a list. One with a bold word in it is a sentence.
    for (const head of ['**Đang chờ bạn trả lời**', '**Đang chờ:**', '**Đang chờ**:']) {
      await show(page, `${head}\n- chọn cách tưới`);
      await expect(rich(page).locator('> ul > li')).toHaveText(['chọn cách tưới']);
    }
    for (const line of ['**Giá đất** tăng', '**Giá** và **đất**']) {
      await show(page, `${line}\n- theo Mai`);
      await expect(rich(page)).toHaveCount(0);
      expect(await fact(page, 'Mô tả').locator('.body').evaluate((one) => one.textContent)).toBe(`${line.replaceAll('**', '')}\n- theo Mai`);
    }
    // Numbers are those that are written.
    await show(page, '3. ba\n5. năm\n\nChữ.\n\n1. một\n1. hai\n1. ba');
    expect(await rich(page).locator('li').evaluateAll((all: HTMLLIElement[]) => all.map((one) => one.value))).toEqual([3, 5, 1, 0, 0]);
  });

  test('HTML in it and every address but http and https stay text, and nothing of it runs', async ({ page }) => {
    const odd = [
      '# <b>Đậm</b>', '- <img src=x onerror="window.hong=1"> một', '- [bấm](javascript:alert(1)) hai', '- [tệp](file:///etc/hosts) ba', '',
      '| <script>window.hong=1</script> | <img src=x onerror="window.hong=1"> |', '|---|---|', '| [x](data:text/html,<p>) | [y](javascript:alert(1)) |', '', '```', '<i>nghiêng</i>', '```', '', 'và **không đóng, <style>*{display:none}</style>',
    ].join('\n');
    inside.set('bao-cao', { description: odd });
    await open(page);
    await expect(rich(page).locator('h3')).toHaveText('<b>Đậm</b>');
    await expect(rich(page).locator('li')).toHaveText(['<img src=x onerror="window.hong=1"> một', '[bấm](javascript:alert(1)) hai', '[tệp](file:///etc/hosts) ba']);
    expect(await rowsOf(rich(page).locator('table'))).toEqual([['<script>window.hong=1</script>', '<img src=x onerror="window.hong=1">'], ['[x](data:text/html,<p>)', '[y](javascript:alert(1))']]);
    await expect(rich(page).locator('> p').last()).toHaveText('và **không đóng, <style>*{display:none}</style>');
    await expect(rich(page).locator('a, b, img, script, style, i')).toHaveCount(0);
    expect(await page.evaluate(() => (window as { hong?: number }).hong)).toBeUndefined();
  });
});

test.describe("'Xem thêm'", () => {
  const work = (page: Page) => fact(page, 'Mô tả');
  async function folded(page: Page, text: string): Promise<void> {
    inside.set('viec', { description: text });
    await readAgain(page);
  }

  test('stands before a table or after a whole row, and opens all of it', async ({ page }) => {
    await open(page, WORK);
    const row = (n: number) => `| dòng ${n} | ${'chữ '.repeat(20).trim()} |`;
    const table = (count: number) => ['| a | b |', '|---|---|', ...Array.from({ length: count }, (_, n) => row(n + 1))].join('\n');
    // 320 characters: the head and three rows.
    await folded(page, table(30));
    await expect(work(page).locator('tbody tr')).toHaveCount(3);
    expect((await rowsOf(work(page).locator('table'))).at(-1)).toEqual(['dòng 3', 'chữ '.repeat(20).trim()]);
    await expect(work(page).locator('.rich > p')).toHaveText('…');
    await work(page).getByRole('button', { name: 'Xem thêm' }).click();
    await expect(work(page).locator('tbody tr')).toHaveCount(30);
    await expect(work(page).locator('.rich > p')).toHaveCount(0);
    await work(page).getByRole('button', { name: 'Thu gọn' }).click();
    await expect(work(page).locator('tbody tr')).toHaveCount(3);
    // No room for a row under the words: the table is left out as a whole.
    await folded(page, `${'mở đầu '.repeat(40)}\n\n${table(3)}`);
    await expect(work(page).locator('.rich')).toHaveText(`${'mở đầu '.repeat(40).trim()} …`, { useInnerText: false });
    await expect(work(page).locator('table')).toHaveCount(0);
    // One row that is too long by itself is shown whole.
    await folded(page, `| a |\n|---|\n| ${'dài '.repeat(200)}|\n| hai |`);
    await expect(work(page).locator('tbody tr')).toHaveCount(1);
    expect((await work(page).locator('td').textContent())!.length).toBe(799);
    // A short one is not folded.
    await folded(page, table(2));
    await expect(work(page).getByRole('button')).toHaveCount(0);
  });

  test('cuts no bold word and no link in two', async ({ page }) => {
    await open(page, WORK);
    const long = 'x'.repeat(300);
    await folded(page, `- ${long} **${'đậm '.repeat(30).trim()}** [một liên kết](https://example.org/a)\n- hai`);
    await expect(work(page).locator('li')).toHaveCount(1);
    await expect(work(page).locator('li')).toHaveText(`${long} đậm đậm đậm đậm đậm…`);
    await expect(work(page).locator('li strong')).toHaveText('đậm đậm đậm đậm đậm');
    await expect(work(page).locator('a')).toHaveCount(0);
    await folded(page, `- ${long}\n- **đậm lắm ở đây** và [một liên kết](https://example.org/a)`);
    await expect(work(page).locator('li')).toHaveText([long]);
    await work(page).getByRole('button', { name: 'Xem thêm' }).click();
    await expect(work(page).locator('li')).toHaveText([long, 'đậm lắm ở đây và một liên kết']);
    await expect(work(page).getByRole('link', { name: 'một liên kết' })).toHaveAttribute('href', 'https://example.org/a');
  });
});

test.describe('long texts, and reading again', () => {
  test('a text made to be slow is drawn at once', async ({ page }) => {
    test.setTimeout(90_000);
    const cut = (piece: string, before = '') => (before + piece.repeat(20_000)).slice(0, 20_000);
    const texts: Record<string, string> = {
      deep: Array.from({ length: 190 }, (_, n) => `${' '.repeat(n)}- a`).join('\n'), 'hundreds of rows': cut('| một | hai | ba |\n', '| a | b | c |\n|---|---|---|\n'),
      fences: cut('```\n'), 'longer fences': Array.from({ length: 190 }, (_, n) => '`'.repeat(n + 3)).reverse().join('\n'), 'a row of thousands': cut('|', '|a|\n|-|\n|'),
      'a wide row and many short ones': `|a|\n|-|\n${'|x'.repeat(5000)}\n${'|y\n'.repeat(3000)}`, tables: cut('|a|\n|-|\n\n'), 'a head of thousands': `${'|a'.repeat(5000)}|\n${'|-'.repeat(5000)}|`,
      ticks: cut('`` ` ', '|a|\n|-|\n|'), brackets: cut('[', '# '), stars: cut('**a ', '- '), spaces: `#${cut(' ')}x`, items: cut('- a\n'), sentence: cut('a\n- b\nc\n'),
    };
    await open(page);
    for (const [name, text] of Object.entries(texts)) {
      inside.set('bao-cao', { description: `- ${name}\n\n${text}` });
      const started = Date.now();
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.locator('#detail-facts li').first()).toHaveText(name);
      await expect(page.locator('#detail-facts ul ul ul ul ul ul ul')).toHaveCount(0); // no deeper than six
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done)))); // what is done after the drawing too
      expect([name, Date.now() - started < 3000]).toEqual([name, true]);
    }
  });

  test('changes nothing of what is scrolled, selected or in focus while the text says the same', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    inside.set('bao-cao', { description: TEXT, wait: { text: 'Đợi đo', at: NOW } });
    await open(page);
    const frame = rich(page).locator('.frame');
    await frame.evaluate((one) => {
      (one as { mine?: boolean }).mine = true;
      one.scrollLeft = 60;
      getSelection()!.selectAllChildren(one.querySelector('td')!);
    });
    await frame.focus();
    const state = () => frame.evaluate((one) => [(one as { mine?: boolean }).mine, one.scrollLeft, String(getSelection()), document.activeElement === one]);
    const before = await state();
    expect(before).toEqual([true, 60, 'Rau muống', true]);
    await readAgain(page);
    expect(await state()).toEqual(before);
    // Another row of the card changes: this one stays what it is.
    inside.set('bao-cao', { description: TEXT, wait: { text: 'Đợi mưa', at: NOW }, urls: ['https://example.org/moi'] });
    await readAgain(page);
    await expect(page.locator('#detail-facts')).toContainText('Đợi mưa');
    expect(await state()).toEqual(before);
    // The text itself changes: it is drawn again, with the table where it was.
    inside.set('bao-cao', { description: `${TEXT}\n\nThêm một dòng.` });
    await readAgain(page);
    await expect(rich(page)).toContainText('Thêm một dòng.');
    expect(await state()).toEqual([undefined, 60, '', true]);
  });
});

test.describe('at every size', () => {
  for (const [width, height] of [[360, 640], [390, 844], [860, 900], [1440, 900], [1920, 1080]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${width} px, ${scheme}: a table that can be read, one bar, nothing else goes sideways, no violation`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE, hasTouch: width < 640 });
        try {
          const page = await context.newPage();
          await open(page, ASKS);
          for (const name of [ASKS, REPORT]) {
            if (name === REPORT) {
              await page.locator('#detail-close').click();
              await page.locator('#board .card', { hasText: REPORT }).locator('.open').click();
            }
            const frame = rich(page).locator('.frame');
            await expect(frame).toHaveCount(1);
            // The text of a report or a question is whole and has the whole width, and on a wide window more of it.
            await expect(frame.locator('tbody tr')).toHaveCount(3);
            await expect(page.locator('#detail-facts .fold')).toHaveCount(0);
            const [box, whole] = [(await page.locator('#detail-facts dd.wide').boundingBox())!, (await panel(page).boundingBox())!];
            expect(box.width).toBeGreaterThan(whole.width - 45);
            if (width >= 1440) expect(whole.width).toBeGreaterThanOrEqual(700);
            expect(await sideways(page)).toEqual([]);
            expect((await frame.boundingBox())!.x).toBeCloseTo((await rich(page).boundingBox())!.x, 0); // in line with the text
            // Every column has room for words: no cell is a tower of letters.
            for (const row of await frame.locator('tr').all()) {
              const wide = await row.locator('th, td').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().width));
              expect(Math.min(wide[2]!, wide[3]!)).toBeGreaterThan(130);
              expect(Math.min(...wide)).toBeGreaterThan(50);
            }
            const scrolls = await frame.evaluate((one) => one.scrollWidth > one.clientWidth + 1);
            if (width < 640) expect(scrolls).toBe(true);
            if (width >= 1440) expect(scrolls).toBe(false);
            await expect(rich(page).locator('.hint')).toBeVisible({ visible: scrolls });
            expect(await violations(page)).toEqual([]);
            if (scrolls) {
              // The keyboard goes to it and moves it; at its end nothing says that there is more.
              await expect(page.getByRole('group', { name: /^Bảng (Luống|Cách), / })).toHaveAttribute('tabindex', '0');
              await expect(rich(page).locator('.table')).toHaveClass(/cut-off/);
              await frame.focus();
              await expect(frame).toBeFocused();
              await page.keyboard.press('ArrowRight');
              await expect.poll(() => frame.evaluate((one) => one.scrollLeft)).toBeGreaterThan(0);
              await frame.evaluate((one) => { one.scrollLeft = one.scrollWidth; });
              await expect(rich(page).locator('.table')).not.toHaveClass(/cut-off/);
              expect(await sideways(page)).toEqual([]);
            } else await expect(frame).not.toHaveAttribute('tabindex');
          }

          // At the end of the text both buttons are there, on one line.
          await panel(page).evaluate((one) => { one.scrollTop = one.scrollHeight; });
          for (const step of ['seen', 'unsee']) {
            const [button, close] = [page.locator(`#detail-mark .${step}`), page.locator('#detail-close')];
            await expect(button).toBeInViewport({ ratio: 1 });
            await expect(close).toBeInViewport({ ratio: 1 });
            const [one, two] = [(await button.boundingBox())!, (await close.boundingBox())!];
            expect(Math.abs(one.y + one.height / 2 - two.y - two.height / 2)).toBeLessThan(2);
            expect(one.x + one.width).toBeLessThanOrEqual(two.x);
            expect((await page.locator('.detail-bar').boundingBox())!.height).toBeLessThan(65);
            if (width < 640) for (const it of [one, two]) expect(it.height).toBeGreaterThanOrEqual(44);
            if (step === 'seen') await button.click();
          }
          await expect(page.locator('#detail-meta')).toContainText('Đã xem 10:05');
          expect(await sideways(page)).toEqual([]);
          await page.locator('#detail-close').click();
          await expect(panel(page)).toBeHidden();
          expect(await sideways(page)).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});

// The pictures in docs/ui/giao-ban/. Not a check: it runs only when asked to,
// GIAO_BAN_PICTURES=docs/ui/giao-ban npx playwright test tests/ui/giao-ban-tables.spec.ts -g pictures
test('pictures of tables, for the docs', async ({ browser }) => {
  const folder = process.env.GIAO_BAN_PICTURES;
  test.skip(!folder, 'only when GIAO_BAN_PICTURES names a folder');
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const [name, title] of [['report', REPORT], ['question', ASKS]] as const) {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE });
        const page = await context.newPage();
        await open(page, title);
        await expect(rich(page).locator('.frame')).toBeVisible();
        await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        await page.mouse.move(0, 0);
        await page.screenshot({ path: path.join(folder!, `table-${name}-${width}-${scheme}.png`) });
        await context.close();
      }
    }
  }
});
