/**
 * giao-ban-report.spec.ts — a report is read whole on the Giao ban board, in a
 * real browser: the cards it names, and its files.
 *  (its tables, lists and headings: giao-ban-tables.spec.ts)
 *  - '#45' opens the card, and Back leads to the same place in the report;
 *  - an attached page or picture opens in a tab of its own and can do nothing:
 *    no script, no request, no form, no way to press "Đã xem";
 *  - an attached .md is read in the panel, like the texts of a card.
 *
 * The page, the server, the board, the detail and the files are the real ones;
 * the bots are a made-up source. All names, titles and addresses are invented.
 *
 *   npx playwright test tests/ui/giao-ban-report.spec.ts --browser=chromium
 *   npx playwright test tests/ui/giao-ban-report.spec.ts --browser=webkit
 */
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, type Board } from '../../server/src/giao-ban/board';
import { createDetail } from '../../server/src/giao-ban/detail';
import { createFiles } from '../../server/src/giao-ban/files';
import { startBoardServer } from '../../server/src/giao-ban/http';
import { createSeen } from '../../server/src/giao-ban/seen';
import { SourceError, type SourceBot, type SourceDetail, type SourceItem } from '../../server/src/giao-ban/source';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../giao-ban');
const ZONE = 'Asia/Ho_Chi_Minh';
process.env.TZ = ZONE;
/** Tuesday 29 December 2026, 10:05, for the board and for every page. */
const NOW = new Date(2026, 11, 29, 10, 5).getTime();
const DAY = 24 * 60 * 60_000;
const UP = '0a1b2c3d-0000-4000-8000-00000000000a';
test.use({ timezoneId: ZONE });

const MAI: SourceBot = { id: 'mai', name: 'Mai', machine: null };
const LAN: SourceBot = { id: 'lan', name: 'Lan Anh', machine: { name: 'Máy phụ', on: 'may-phu' } };
const REPORT = 'Kết quả đo độ ẩm sáu luống rau';
const NEXT = 'Tưới thêm cho luống 4';
const AFAR = 'Đặt mua cảm biến độ ẩm';
const OLD = 'Lắp cảm biến cho sáu luống';

const TEXT = `Đã đo xong **sáu luống** trong tuần này; luống 4 khô hơn, xem #45.

## Kết quả từng luống

| Luống | Độ ẩm | Nhận xét | Việc cần làm tiếp theo |
|---|---:|---|---|
| Rau muống | 62% | Đủ ẩm, đất tơi, lá xanh đều cả luống | Giữ lịch tưới như hiện nay, đo lại vào thứ Sáu tuần sau |
| Cải thìa | 41% | Khô hơn hẳn các luống khác vì nằm sát mái tôn | Tưới thêm một lần vào buổi chiều, phủ rơm quanh gốc |
| Xà lách | 58% | Mã cảm biến cam-bien-do-am-dat-phien-ban-thu-ba | Không cần làm gì |

### Việc tiếp theo

- Tưới thêm cho luống 4:
  - buổi sáng trước 7 giờ
  - buổi chiều sau 17 giờ
- Mua cảm biến mới, xem M46 và [việc lắp lần trước](item:20)

1. Đo lại sau ba ngày
2. Gửi bảng mới

Số liệu gốc ở [trang của vườn](https://example.org/vuon-rau).`;

let dir: string;
let root: string;
let board: Board;
let server: Server;
let base: string;
let inside: Map<string, Partial<SourceDetail>>;
let items: Record<string, SourceItem[]>;
/** Another site: whatever an attached file would load lands here. */
let other: Server;
let loaded: string[];

const card = (id: string, number: number, title: string, over: Partial<SourceItem> = {}): SourceItem => ({
  id, number, title, status: 'in_progress', line: null, project: null, repos: [], workers: [], note: null, wakes: [], report: false, ask: null,
  updatedAt: NOW - number * 60_000, closedAt: null, ...over,
});
const insideOf = (id: string): SourceDetail => ({
  doneMeans: 'Chủ bấm Đã xem', description: null, asks: false, report: null, questionLine: null, wait: null, wakes: [],
  prs: [], urls: [], files: [], cards: [], workers: [], events: [], eventsCut: false, ...inside.get(id),
});
const file = (name: string, body: string) => {
  writeFileSync(path.join(root, UP, name), body);
  return { name, path: path.join(root, UP, name), at: NOW - 60_000 };
};

test.beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'giao-ban-report-ui-'));
  root = path.join(dir, 'agent-session-attachments');
  mkdirSync(path.join(root, UP), { recursive: true });
  inside = new Map<string, Partial<SourceDetail>>([
    ['bao-cao', { description: TEXT }],
    ['viec-45', { doneMeans: 'Luống 4 đủ ẩm', description: 'Theo báo cáo #44.' }],
    ['viec-20', { doneMeans: 'Sáu cảm biến chạy', description: 'Lắp theo #45, sau #19.' }],
  ]);
  items = {
    mai: [card('bao-cao', 44, REPORT, { status: 'needs_you', report: true }), card('viec-45', 45, NEXT)],
    lan: [card('viec-46', 46, AFAR)],
  };
  board = createBoard({
    source: { listBots: async () => ({ bots: [MAI, LAN], away: [] }), listItems: async (bot) => items[bot.id]! },
    seen: createSeen({ file: path.join(dir, 'seen.json') }), pollMs: 20, staleAfterMs: DAY, now: () => NOW,
  });
  board.start();
  const failing = async () => { throw new SourceError('failed', 'made up'); };
  const detail = createDetail({
    board,
    source: {
      showItem: async (_bot, id) => insideOf(id),
      showNumbered: async (_machine, number) => (number === 20
        ? { id: 'viec-20', title: OLD, status: 'done', closedAt: NOW - 30 * DAY, bot: 'Mai', detail: insideOf('viec-20') } : null),
      showWorker: failing, readWorker: failing,
    },
    files: createFiles(root),
    now: () => NOW,
    freshMs: 0,
  });
  server = await startBoardServer({
    port: 0, webDir: WEB_DIR, snapshot: () => board.snapshot(), detail,
    seen: { cards: () => board.seenCards(), mark: (...args) => board.mark(...args) },
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  loaded = [];
  other = createServer((req, res) => {
    loaded.push(`${req.method} ${req.url}`);
    res.end();
  });
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
  await expect.poll(() => board.snapshot().state).toBe('ok');
});
test.afterEach(async () => {
  board.stop();
  for (const one of [server, other]) {
    one.closeAllConnections();
    await new Promise<void>((done) => one.close(() => done()));
  }
  rmSync(dir, { recursive: true, force: true });
});

const panel = (page: Page) => page.locator('#detail');
const title = (page: Page) => page.locator('#detail-title');
const close = (page: Page) => page.locator('#detail-close');
const rich = (page: Page) => page.locator('#detail-facts .rich');
const cardLink = (page: Page, name: string) => rich(page).getByRole('button', { name, exact: true });

async function openReport(page: Page, name = REPORT): Promise<void> {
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

/** What scrolls sideways that must not: the page, the panel, the board. */
const sideways = (page: Page) => page.evaluate(() => [document.documentElement, document.querySelector('#detail')!, document.querySelector('#board')!]
  .filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.id || one.tagName));

async function violations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).options({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } }).include('#detail').analyze();
  return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

test.describe('the names in a text', () => {
  test('a text full of what is almost a name is drawn at once', async ({ page }) => {
    await openReport(page);
    const cut = (piece: string, before = '') => (before + piece.repeat(20_000)).slice(0, 20_000);
    const texts: Record<string, string> = {
      hashes: cut('#1'), capitals: cut('A', '- '), digits: cut('1', '#'), numbers: cut('#45 ', '- '), 'not closed': cut('[a](item:1', '- '), 'in a table': cut('| #45 | M46 |\n', '| a | b |\n|---|---|\n'),
    };
    for (const [name, text] of Object.entries(texts)) {
      inside.set('bao-cao', { description: `- ${name}\n\n${text}` });
      const started = Date.now();
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.locator('#detail-facts li').first()).toHaveText(name);
      expect([name, Date.now() - started < 4000]).toEqual([name, true]);
    }
  });

  test('what is folded holds nothing to press', async ({ page }) => {
    inside.set('viec-45', { description: TEXT });
    await openReport(page, NEXT);
    await expect(rich(page).locator('.to-card, a')).toHaveCount(0);
    await page.locator('#detail-facts .fold').click();
    await expect(rich(page).locator('h4')).toHaveText('Việc tiếp theo');
    await expect(cardLink(page, 'M46')).toBeVisible();
    await page.locator('#detail-facts .fold').click();
    await expect(rich(page).locator('h4')).toHaveCount(0);
  });
});

test.describe('the cards it names', () => {
  test('open on the board, and Back leads to the same place in the report', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openReport(page);
    await expect(cardLink(page, '#45')).toHaveAttribute('title', NEXT);
    await cardLink(page, 'M46').scrollIntoViewIfNeeded();
    const place = await panel(page).evaluate((one) => one.scrollTop);
    await cardLink(page, 'M46').click();
    await expect(title(page)).toHaveText(AFAR);
    await expect(close(page)).toHaveText('‹ Quay lại #44');
    await expect(close(page)).toBeFocused();
    await page.goBack();
    await expect(title(page)).toHaveText(REPORT);
    await expect(cardLink(page, 'M46')).toBeFocused();
    expect(Math.abs((await panel(page).evaluate((one) => one.scrollTop)) - place)).toBeLessThan(2);
    await expect(close(page)).toHaveText('Đóng ✕');

    // With the keyboard, two cards on, and back with the button in the panel, then with Esc.
    await cardLink(page, '#45').press('Enter');
    await expect(title(page)).toHaveText(NEXT);
    await page.locator('#detail-facts').getByRole('button', { name: '#44', exact: true }).press('Enter');
    await expect(title(page)).toHaveText(REPORT);
    await expect(close(page)).toHaveText('‹ Quay lại #45');
    await close(page).click();
    await expect(title(page)).toHaveText(NEXT);
    await page.keyboard.press('Escape');
    await expect(title(page)).toHaveText(REPORT);
    await expect(cardLink(page, '#45')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await page.goForward();
    await expect(title(page)).toHaveText(REPORT);
  });

  test('one that is closed for long can be read from there, and only there', async ({ page }) => {
    await openReport(page);
    await cardLink(page, 'việc lắp lần trước').click();
    await expect(title(page)).toHaveText(OLD);
    await expect(page.locator('#detail-meta')).toHaveText('#20Đã xongMai');
    await expect(page.locator('#detail-mark button')).toHaveCount(0);
    const text = page.locator('#detail-facts dd').first();
    await expect(text).toHaveText('Lắp theo #45, sau #19.');
    await expect(text.getByRole('button')).toHaveText(['#45']); // 19 is no card
    await page.reload(); // a phone does that by itself
    await expect(title(page)).toHaveText(OLD);
    await expect(text).toHaveText('Lắp theo #45, sau #19.');
    await text.getByRole('button').click();
    await expect(title(page)).toHaveText(NEXT);
    await page.goBack();
    await expect(title(page)).toHaveText(OLD);
    await page.goBack();
    await expect(title(page)).toHaveText(REPORT);
    await expect(cardLink(page, 'việc lắp lần trước')).toBeFocused();

    // The report does not name it any more: it cannot be read any more.
    await cardLink(page, 'việc lắp lần trước').click();
    inside.set('bao-cao', { description: 'Không nhắc gì nữa.' });
    await expect(text).toBeVisible();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('#detail-problem')).toContainText('Việc này không còn đọc được từ đây');
  });

  test('a card that the item links to stands under its links, with its title', async ({ page }) => {
    inside.set('bao-cao', { description: 'Script #20 và Script #4.', cards: [45, 20, 999] });
    await openReport(page);
    const row = page.locator('#detail-facts dt', { hasText: 'Liên kết' }).locator('+ dd');
    await expect(row.locator('p')).toHaveText([`#45 ${NEXT}`, `#20 ${OLD}`, '#999']);
    await expect(row.getByRole('button')).toHaveText([`#45 ${NEXT}`, `#20 ${OLD}`]);
    await row.getByRole('button').last().press('Space');
    await expect(title(page)).toHaveText(OLD);
    await page.goBack();
    await expect(row.getByRole('button').last()).toBeFocused();
  });

  test('a long name of a card runs on in its sentence', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    inside.set('bao-cao', { description: 'Làm sau [việc tưới thêm cho luống bốn vào buổi chiều mùa khô](item:45) rồi báo lại.' });
    await openReport(page);
    const button = page.locator('#detail .to-card');
    const [lines, words] = await button.evaluate((one) => {
      const range = document.createRange();
      range.selectNodeContents(one.parentNode!.firstChild!);
      return [[...one.getClientRects()].map((box) => box.top), range.getBoundingClientRect().top];
    });
    expect(lines.length).toBeGreaterThan(1);
    expect(Math.abs(lines[0]! - words)).toBeLessThan(3); // it begins on the line of the words before it
  });

  test('a number that is no card, or is part of something else, stays text', async ({ page }) => {
    inside.set('bao-cao', { description: '- #999, PR #45, issue #45, kho/so-tay#45, a#45, #45a, #45-b, &#45; https://example.org/#45 và [#45](https://example.org/b)\n- (#45), #45.' });
    await openReport(page);
    await expect(rich(page).locator('.to-card')).toHaveText(['#45', '#45']);
    await expect(rich(page).locator('li').first().locator('.to-card')).toHaveCount(0);
    await expect(rich(page).locator('li').first().locator('a')).toHaveCount(2);
  });
});

test.describe('at every size', () => {
  for (const [width, height] of [[360, 640], [860, 900], [1440, 900]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${width} px, ${scheme}: names, files and the way back: one bar, nothing sideways, no violation`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE, hasTouch: width < 640 });
        try {
          const page = await context.newPage();
          inside.set('bao-cao', { description: TEXT, files: [file('so-do-vuon.html', 'x'), { name: `${'ten-rat-dai-'.repeat(12)}.xlsx`, path: '/x', at: NOW }] });
          items.mai![1] = card('viec-45', 45, NEXT, { status: 'needs_you', report: true }); // with a button beside the way back
          await expect.poll(() => board.snapshot().bots[0]!.items[1]!.report).toBe(true);
          await openReport(page);
          await expect(cardLink(page, '#45')).toBeVisible();
          expect(await sideways(page)).toEqual([]);
          expect(await violations(page)).toEqual([]);
          await cardLink(page, '#45').click();
          await expect(close(page)).toHaveText('‹ Quay lại #44');
          await expect(page.locator('#detail-mark .seen')).toBeVisible();
          expect((await page.locator('.detail-bar').boundingBox())!.height).toBeLessThan(65);
          expect(await sideways(page)).toEqual([]);
          expect(await violations(page)).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});

test.describe('its files', () => {
  test('are in a list of their own; one that cannot be opened is only named', async ({ page }) => {
    inside.set('bao-cao', { description: TEXT, files: [
      file('so-do.html', '<h1>Sơ đồ</h1>'), { name: 'goc.pdf', path: '/Users/chu-may/goc.pdf', at: null }, file('luong 4.png', 'x'),
    ], urls: ['https://example.org/ban-ve'] });
    await openReport(page);
    const row = page.locator('#detail-facts dt', { hasText: 'Tệp đính kèm' }).locator('+ dd');
    await expect(row.locator('p')).toHaveText(['so-do.html, 10:04', 'goc.pdf (mở trong Orca)', 'luong 4.png, 10:04']);
    expect(await row.locator('a').evaluateAll((all) => all.map((one) => [one.getAttribute('rel'), one.getAttribute('target'), new URL((one as HTMLAnchorElement).href).search])))
      .toEqual([0, 1].map(() => ['noopener noreferrer', '_blank', expect.stringMatching(/^\?bot=%5B%22%22%2C%22mai%22%5D&id=bao-cao&file=[0-9a-f]{16}$/)]));
    expect(await page.content()).not.toContain('chu-may');
    expect(await page.content()).not.toContain('agent-session-attachments');
  });

  test('a file that comes between the reading of the list and the press moves nothing: the one that was pressed opens, also of two with one name', async ({ page, context }) => {
    // A file that is linked has no time, and stands after those of the history.
    const linked = [1, 2].map((n) => {
      const folder = path.join(root, UP.slice(0, -1) + n);
      mkdirSync(folder);
      writeFileSync(path.join(folder, 'so-do.html'), `<h1>Sơ đồ ${n}</h1>`);
      return { name: 'so-do.html', path: path.join(folder, 'so-do.html'), at: null };
    });
    inside.set('bao-cao', { description: 'Xem tệp.', files: linked });
    await openReport(page);
    await page.route('**/api/item?*', (route) => route.abort()); // the list on the page stays as it was read
    inside.set('bao-cao', { description: 'Xem tệp.', files: [file('moi.html', '<h1>Tệp mới</h1>'), ...linked] });
    const links = page.getByRole('link', { name: 'so-do.html' });
    await expect(links).toHaveCount(2);
    const press = async (n: number) => (await Promise.all([context.waitForEvent('page'), links.nth(n - 1).click()]))[0];
    for (const n of [1, 2]) await expect((await press(n)).locator('h1')).toHaveText(`Sơ đồ ${n}`);
    // The first is no longer in the list: nothing opens in its place.
    inside.set('bao-cao', { description: 'Xem tệp.', files: [file('moi.html', '<h1>Tệp mới</h1>'), linked[1]!] });
    await expect((await press(1)).locator('body')).toContainText('not found');
    await expect((await press(2)).locator('h1')).toHaveText('Sơ đồ 2');
  });

  for (const kind of ['html', 'svg'] as const) {
    test(`an attached ${kind} that tries everything can do nothing`, async ({ page, context }) => {
      const out = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
      const body = JSON.stringify({ bot: '["","mai"]', id: 'bao-cao', seen: true });
      const script = `document.title='hong'; document.documentElement.setAttribute('data-hong','1'); fetch('${out}/fetch',{mode:'no-cors'}); fetch('${base}/api/mark',{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(body)}}); new Image().src='${out}/image'; navigator.sendBeacon('${out}/beacon'); location='${out}/away'`;
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>Sơ đồ</title><meta http-equiv="refresh" content="0;url=${out}/refresh"><base href="${out}/">
        <link rel="stylesheet" href="${out}/style"><link rel="preload" as="image" href="${out}/preload"><link rel="prefetch" href="${out}/prefetch"><link rel="icon" href="${out}/icon"><style>@import url(${out}/import); h1{color:rgb(1,2,3);background:url(${out}/background)} @font-face{font-family:x;src:url(${out}/font)} p{font-family:x}</style></head>
        <body onload="${script.replace(/"/g, '&quot;')}"><h1>Sơ đồ luống rau</h1><p>Chữ</p><script>${script}</script><script src="${out}/script"></script><script type="module" src="${out}/module"></script>
        <img src="${out}/img" onerror="${script.replace(/"/g, '&quot;')}"><img id="own" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
        <iframe src="${out}/iframe"></iframe><iframe srcdoc="<script>parent.document.title='hong'</script>"></iframe><object data="${out}/object"></object><embed src="${out}/embed"><video src="${out}/video" autoplay></video>
        <form id="f" action="${base}/api/mark" method="post" enctype="text/plain"><input name='${body.slice(0, -1)},"x":"' value='"}'><button>Gửi</button></form><form id="g" action="${out}/form" method="get"><button>Đi</button></form></body></html>`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="300" height="100" onload="${script.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"><style>@import url(${out}/import);</style><script>//<![CDATA[
        ${script}
        //]]></script><script xlink:href="${out}/script"/><image href="${out}/img" width="9" height="9"/><use href="${out}/use#a"/><foreignObject width="99" height="50"><iframe xmlns="http://www.w3.org/1999/xhtml" src="${out}/iframe"/></foreignObject><text y="20">Sơ đồ luống rau</text></svg>`;
      inside.set('bao-cao', { description: 'Xem tệp.', files: [file(`a.${kind}`, kind === 'html' ? html : svg)] });
      await openReport(page);
      const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: `a.${kind}` }).click()]);
      await expect(tab.getByText('Sơ đồ luống rau')).toBeVisible();
      if (kind === 'html') {
        // Its own look and its own pictures are there.
        await expect(tab.locator('h1')).toHaveCSS('color', 'rgb(1, 2, 3)');
        expect(await tab.locator('#own').evaluate((one: HTMLImageElement) => one.naturalWidth)).toBe(1);
        for (const name of ['Gửi', 'Đi']) await tab.getByRole('button', { name }).click();
      }
      await tab.waitForTimeout(700);
      expect(loaded).toEqual([]);
      expect(existsSync(path.join(dir, 'seen.json'))).toBe(false);
      expect(new URL(tab.url()).pathname).toBe('/api/file');
      expect(await tab.evaluate(() => [document.title, document.documentElement.hasAttribute('data-hong'), window.origin, window.opener])).toEqual([kind === 'html' ? 'Sơ đồ' : '', false, 'null', null]);
      // The other site itself is there: the same file without the rules reaches it.
      if (kind === 'html') {
        const free = await context.newPage();
        await free.setContent(`<img src="${out}/img">`);
        await expect.poll(() => loaded).toContain('GET /img');
      }
    });
  }

  test('a link in an attached page opens when the reader presses it, and only then', async ({ page, context }) => {
    const out = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    inside.set('bao-cao', { description: 'Xem tệp.', files: [file('a.html', `<!doctype html><meta charset="utf-8"><title>Sơ đồ</title>
      <a href="${out}/tab" target="_blank" ping="${out}/ping">tab</a> <a href="${out}/same">cùng chỗ</a>
      <a href="javascript:document.title='hong'">mã</a> <a href="javascript:document.title='hong'" target="_blank">mã tab</a>`)] });
    await openReport(page);
    const [tab] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'a.html' }).click()]);
    await expect(tab.getByText('cùng chỗ')).toBeVisible();
    await tab.getByText('mã', { exact: true }).click();
    await tab.getByText('mã tab').click();
    await tab.waitForTimeout(500);
    expect([await tab.title(), loaded]).toEqual(['Sơ đồ', []]);
    const [opened] = await Promise.all([context.waitForEvent('page', (one) => one.url().startsWith(out) || one.url() === 'about:blank' || one.url() === ''), tab.getByText('tab', { exact: true }).click()]);
    await opened.waitForURL(`${out}/tab`);
    // A page like any other, which knows nothing of where it was opened from.
    expect(await opened.evaluate(() => [window.opener, document.referrer, window.origin])).toEqual([null, '', out]);
    await tab.getByText('cùng chỗ').click();
    await tab.waitForURL(`${out}/same`);
    expect(await tab.evaluate(() => document.referrer)).toBe('');
    expect(loaded.filter((one) => !one.endsWith('/favicon.ico'))).toEqual(['GET /tab', 'GET /same']);
  });

  test('a picture and a text open too', async ({ page, context }) => {
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    writeFileSync(path.join(root, UP, 'a.gif'), gif);
    inside.set('bao-cao', { description: 'Xem tệp.', files: [{ name: 'a.gif', path: path.join(root, UP, 'a.gif'), at: null }, file('ghi-chu.txt', '# Độ ẩm\n<script>1</script>')] });
    await openReport(page);
    const open = async (name: string) => (await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name }).click()]))[0];
    const picture = await open('a.gif');
    await expect.poll(() => picture.locator('img').evaluate((one: HTMLImageElement) => one.naturalWidth)).toBe(1);
    await expect((await open('ghi-chu.txt')).locator('body')).toHaveText('# Độ ẩm\n<script>1</script>');
  });
});

test.describe('an attached .md', () => {
  const LONG = 'Ghi chép từng ngày đo trong vườn, viết đủ dài để phải cuộn xuống mới tới các tệp.\n\n'.repeat(40);
  const fileRich = (page: Page) => page.locator('#detail-file .rich');
  const toFile = (page: Page, name = 'so-tay.md') => page.locator('#detail-facts').getByRole('link', { name, exact: true });
  const problem = (page: Page) => page.locator('#detail-problem');
  const attach = (body: string, name = 'so-tay.md') => inside.set('bao-cao', { description: LONG, files: [file('khac.txt', 'x'), file(name, body)] });
  const top = (page: Page) => panel(page).evaluate((one) => one.scrollTop);
  /** The place in the card, with the link to the file in sight. */
  const goDown = async (page: Page) => {
    await toFile(page).scrollIntoViewIfNeeded();
    expect(await top(page)).toBeGreaterThan(300);
    return top(page);
  };

  for (const [width, height] of [[360, 640], [390, 844], [1440, 900]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${width} px, ${scheme}: is read in the panel, and every way back leads to the same place`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE, hasTouch: width < 640 });
        try {
          const page = await context.newPage();
          attach(TEXT);
          await openReport(page);
          const at = await goDown(page);
          for (const [there, back] of [['press', 'button'], ['Enter', 'Escape'], ['Enter', 'Back']] as const) {
            if (there === 'press') await toFile(page).click();
            else {
              await expect(toFile(page)).toBeFocused();
              await page.keyboard.press('Enter');
            }
            await expect(title(page)).toHaveText('so-tay.md');
            await expect(page.locator('#detail-meta')).toContainText('#44');
            await expect(close(page)).toHaveText('‹ Quay lại #44');
            await expect(close(page)).toBeFocused();
            await expect(fileRich(page).locator('h3')).toHaveText('Kết quả từng luống');
            await expect(fileRich(page).locator('h4')).toHaveText('Việc tiếp theo');
            await expect(fileRich(page).locator('ul ul li')).toHaveCount(2);
            await expect(fileRich(page).locator('ol li')).toHaveCount(2);
            await expect(fileRich(page).locator('td')).toHaveCount(12);
            await expect(fileRich(page).locator('strong, b').first()).toHaveText('sáu luống');
            await expect(fileRich(page).getByRole('link', { name: 'trang của vườn' })).toHaveAttribute('href', 'https://example.org/vuon-rau');
            // Nothing of the card stands beside it.
            await expect(page.locator('#detail-facts')).toBeHidden();
            await expect(page.getByRole('tab')).toHaveCount(0);
            expect(await top(page)).toBe(0);
            expect(await sideways(page)).toEqual([]);
            if (there === 'press') {
              expect(await violations(page)).toEqual([]);
              // The table can be read: it scrolls in its own frame, and no column is squeezed.
              const frame = fileRich(page).locator('.frame');
              expect(await frame.evaluate((one) => one.scrollWidth > one.clientWidth + 1)).toBe(width < 640);
              if (width < 640) {
                await expect(fileRich(page).locator('.hint')).toBeVisible();
                await frame.focus();
                for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight');
                await expect.poll(() => frame.evaluate((one) => one.scrollLeft > 0 && one.scrollLeft + one.clientWidth >= one.scrollWidth - 1)).toBe(true);
              }
              expect(await fileRich(page).locator('td:nth-child(3)').first().evaluate((one) => one.getBoundingClientRect().width)).toBeGreaterThan(140); // 16 characters
            }
            if (back === 'button') await close(page).click();
            else if (back === 'Escape') await page.keyboard.press('Escape');
            else await page.goBack();
            await expect(title(page)).toHaveText(REPORT);
            await expect(toFile(page)).toBeFocused();
            await expect(page.locator('#detail-file')).toBeEmpty();
            expect(Math.abs((await top(page)) - at)).toBeLessThan(2);
          }
          await page.keyboard.press('Escape');
          await expect(panel(page)).toBeHidden();
        } finally {
          await context.close();
        }
      });
    }
  }

  test('nothing in it runs or loads: HTML stays text', async ({ page }) => {
    const out = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    const bad = [
      `<script>document.title='hong'; fetch('${out}/script')</script>`, `<img src="${out}/img" onerror="document.title='hong'">`,
      `<iframe src="${out}/iframe"></iframe>`, `<style>@import url(${out}/style); body{display:none}</style>`, `<svg onload="document.title='hong'">`,
      `[mã](javascript:document.title='hong')`, `[dữ liệu](data:text/html,<script>1</script>)`, `[tệp](file:///etc/hosts)`, `[cùng máy](/api/board)`, '&lt;b&gt;',
    ];
    attach([...bad, `![ảnh](${out}/markdown.png)`, `# ${bad[1]}`, `- ${bad[1]}`, `|${bad[1]}|b|`, '|---|---|', `|${bad[0]}|c|`].join('\n\n').replace(/\|\n\n\|/g, '|\n|'));
    await openReport(page);
    const before = await page.title();
    await toFile(page).click();
    for (const one of bad) await expect(fileRich(page).locator('p', { hasText: one }).first()).toBeVisible();
    await expect(fileRich(page).getByRole('link', { name: 'ảnh' })).toHaveAttribute('href', `${out}/markdown.png`); // a picture is a link: it loads when it is pressed
    for (const place of ['h3', 'li', 'th']) await expect(fileRich(page).locator(place).first()).toContainText('<img src=');
    await expect(fileRich(page).locator('script, img, iframe, style, svg')).toHaveCount(0);
    for (const to of await fileRich(page).locator('a').evaluateAll((all) => all.map((one) => (one as HTMLAnchorElement).href))) expect(to).toMatch(/^https?:/);
    await page.waitForTimeout(300);
    expect([await page.title(), loaded]).toEqual([before, []]);
  });

  test('the file as it is stays one press away, masked, and a key held down opens it at once', async ({ page, context }) => {
    const body = '# Sổ tay\n\nGhi ở /Users/chu-may/vuon.txt';
    attach(body);
    await openReport(page);
    const newTab = async (press: () => Promise<void>) => (await Promise.all([context.waitForEvent('page'), press()]))[0];
    const held = await newTab(() => toFile(page).click({ modifiers: ['ControlOrMeta'] }));
    await expect(held.locator('body')).toContainText('# Sổ tay');
    await expect(title(page)).toHaveText(REPORT);
    await toFile(page).click();
    await expect(fileRich(page)).toContainText('Ghi ở ~/vuon.txt');
    const raw = page.locator('#detail-file').getByRole('link', { name: 'Mở tệp gốc' });
    expect([await raw.getAttribute('rel'), await raw.getAttribute('target')]).toEqual(['noopener noreferrer', '_blank']);
    const tab = await newTab(() => raw.click());
    await expect(tab.locator('body')).toHaveText('# Sổ tay\n\nGhi ở ~/vuon.txt');
    await expect(title(page)).toHaveText('so-tay.md');
  });

  test('a card it names opens, and Back leads to the file, then to the card', async ({ page }) => {
    attach(`${LONG}Xem #45, M46, [việc tưới](item:45), chính nó #44, việc cũ #20 và số #999.`);
    await openReport(page);
    const at = await goDown(page);
    await toFile(page).click();
    await expect(fileRich(page).getByRole('button')).toHaveText(['#45', 'M46', 'việc tưới']); // the others are not on the board, or are this card
    const named = fileRich(page).getByRole('button', { name: 'việc tưới' });
    await named.scrollIntoViewIfNeeded();
    const inFile = await top(page);
    expect(inFile).toBeGreaterThan(300);
    await named.click();
    await expect(title(page)).toHaveText(NEXT);
    await expect(page.locator('#detail-facts')).toBeVisible();
    await expect(close(page)).toHaveText('‹ Quay lại tệp');
    await close(page).click();
    await expect(title(page)).toHaveText('so-tay.md');
    await expect(named).toBeFocused();
    expect(Math.abs((await top(page)) - inFile)).toBeLessThan(2);
    await page.reload();
    await expect(title(page)).toHaveText('so-tay.md');
    await expect(fileRich(page).getByRole('button')).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(title(page)).toHaveText(REPORT);
    await expect(toFile(page)).toBeFocused();
    expect(Math.abs((await top(page)) - at)).toBeLessThan(2);
  });

  test.describe('among several of one name', () => {
    /** Version `n` of so-tay.md, in a folder of its own as Orca keeps it. A file that is linked has no time. */
    const version = (n: number, at: number | null) => {
      const folder = path.join(root, UP.slice(0, -1) + n);
      mkdirSync(folder, { recursive: true });
      const where = path.join(folder, 'so-tay.md');
      writeFileSync(where, `# Bản ${n}\n\n${LONG}Xem #45.`);
      return { name: 'so-tay.md', path: where, at };
    };
    const list = (...files: ReturnType<typeof version>[]) => inside.set('bao-cao', { description: LONG, files: [file('khac.txt', 'x'), ...files] });
    const heading = (page: Page) => fileRich(page).locator('h3');
    const raw = (page: Page) => page.locator('#detail-file').getByRole('link', { name: 'Mở tệp gốc' });
    const rawText = async (page: Page) => (await page.request.get(await raw(page).evaluate((one: HTMLAnchorElement) => one.href))).text();
    const look = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    const HOUR = 60 * 60_000;

    test('the one that was pressed opens, also when the first answer has no detail yet, and after a reload', async ({ page }) => {
      list(version(1, NOW - 3 * HOUR), version(2, NOW - 2 * HOUR), version(3, NOW - HOUR), version(4, NOW - HOUR));
      await openReport(page);
      for (const [n, time] of [[2, '08:05'], [4, '09:05'], [3, '09:05']] as const) {
        let empty = 0;
        await page.route('**/api/item?*', async (route) => {
          empty += 1;
          if (empty > 1) return route.continue();
          return route.fulfill({ json: { now: NOW, readAt: null, error: 'timeout', detail: null } }); // as just after the server started
        });
        await toFile(page).nth(n - 1).click();
        await expect(problem(page)).toContainText('Đang thử lại');
        await look(page);
        await expect(heading(page)).toHaveText(`Bản ${n}`);
        await expect(page.locator('#detail-meta time')).toHaveText(time);
        expect(await rawText(page)).toContain(`# Bản ${n}\n`);
        await page.reload();
        await expect(heading(page)).toHaveText(`Bản ${n}`);
        await expect(page.locator('#detail-meta time')).toHaveText(time);
        await page.unroute('**/api/item?*');
        await page.keyboard.press('Escape');
        await expect(toFile(page).nth(n - 1)).toBeFocused();
      }
    });

    test('a new comment moves a linked one on: it is still the one that opens, also of one name and time, and the one behind the raw link', async ({ page, context }) => {
      const [one, two] = [version(1, null), version(2, null)];
      list(one, two);
      await openReport(page);
      // The comment comes after the list was drawn: the place that was pressed now holds another version.
      list(version(3, null), one, two);
      await toFile(page).nth(1).click();
      await expect(heading(page)).toHaveText('Bản 2');
      await expect(page.locator('#detail-meta time')).toHaveCount(0);
      // Another one, while it is read: the reader stays where they are.
      const named = fileRich(page).getByRole('button', { name: '#45' });
      await named.focus();
      const at = await top(page);
      expect(at).toBeGreaterThan(300);
      list(version(3, null), version(4, NOW), one, two);
      await Promise.all([page.waitForResponse('**/api/item?*'), look(page)]);
      await expect(problem(page)).toBeEmpty();
      await expect(heading(page)).toHaveText('Bản 2');
      await expect(named).toBeFocused();
      expect(Math.abs((await top(page)) - at)).toBeLessThan(2);
      const [tab] = await Promise.all([context.waitForEvent('page'), raw(page).click()]);
      await expect(tab.locator('body')).toContainText('# Bản 2');
    });

    test('when it is no longer in the list, none is opened', async ({ page }) => {
      const [one, two] = [version(1, null), version(2, null)];
      list(one, two);
      await openReport(page);
      list(version(3, null), one);
      await toFile(page).nth(1).click();
      await expect(problem(page)).toContainText('Không mở được tệp này');
      await expect(page.locator('#detail-file')).toBeEmpty();
      await page.keyboard.press('Escape');
      await expect(toFile(page)).toHaveCount(2);
      await toFile(page).nth(1).click();
      await expect(heading(page)).toHaveText('Bản 1');
      // While it is read: what was read stays, without a way to a file that may be another one.
      list(version(3, null), two);
      await look(page);
      await expect(problem(page)).toContainText('Tệp gốc không còn mở được từ đây');
      await expect(heading(page)).toHaveText('Bản 1');
      await expect(raw(page)).toHaveCount(0);
    });
  });

  const spoil: Record<string, (where: string) => void> = {
    gone: (where) => rmSync(where),
    'too large': (where) => truncateSync(where, 21 * 1024 * 1024),
    refused: (where) => { rmSync(where); symlinkSync('/etc/hosts', where); },
  };
  for (const [what, change] of Object.entries(spoil)) {
    test(`one that is ${what} by now says so, and the way back works`, async ({ page }) => {
      attach('# Sổ tay');
      await openReport(page);
      await goDown(page);
      // Between the look at the list and the press; the list is read again, so also in the middle of that.
      let first = true;
      await page.route('**/api/file?*', async (route) => {
        if (first) change(path.join(root, UP, 'so-tay.md'));
        first = false;
        await route.continue();
      });
      await toFile(page).click();
      for (const round of [1, 2]) {
        await expect(problem(page)).toContainText('Không mở được tệp này');
        await expect(fileRich(page)).toHaveCount(0);
        expect(await violations(page)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(title(page)).toHaveText(REPORT);
        await expect(problem(page)).toBeEmpty();
        if (round === 1) await page.goForward(); // by now the list itself says that it does not open
      }
    });
  }

  test('one that cannot be read because the board does not answer is read when it does', async ({ page }) => {
    attach('# Sổ tay');
    await openReport(page);
    await page.route('**/api/file?*', (route) => route.abort());
    await toFile(page).click();
    await expect(problem(page)).toContainText('mất kết nối với bảng. Đang thử lại');
    await page.unroute('**/api/file?*');
    await expect(fileRich(page).locator('h3')).toHaveText('Sổ tay', { timeout: 15_000 });
    await expect(problem(page)).toBeEmpty();
  });

  test('a long one shows its beginning in whole rows, says so and leads to the rest; an empty one says that', async ({ page }) => {
    attach('| Luống | Độ ẩm |\n|---|---|\n' + '| Rau muống | 62% |\n'.repeat(20_000));
    await openReport(page);
    await toFile(page).click();
    await expect(page.locator('#detail-file > p')).toHaveText(['Tệp dài, ở đây chỉ hiện phần đầu. Mở tệp gốc', '… Phần còn lại chỉ có trong tệp gốc. Mở tệp gốc']);
    const cells = await fileRich(page).locator('td').evaluateAll((all) => [all.length, all.at(-1)!.textContent]);
    expect(cells[0]).toBeGreaterThan(5000);
    expect(cells[0]).toBeLessThanOrEqual(10_000);
    expect(cells[1]).toBe('62%');
    await close(page).click();
    writeFileSync(path.join(root, UP, 'so-tay.md'), '\n');
    await toFile(page).click();
    await expect(page.locator('#detail-file')).toHaveText('Mở tệp gốcTệp này trống.');
  });
});

// The pictures in docs/ui/giao-ban/. Not a check: it runs only when asked to,
// GIAO_BAN_PICTURES=docs/ui/giao-ban npx playwright test tests/ui/giao-ban-report.spec.ts -g pictures
test('pictures of a report that is read, for the docs', async ({ browser }) => {
  const folder = process.env.GIAO_BAN_PICTURES;
  test.skip(!folder, 'only when GIAO_BAN_PICTURES names a folder');
  test.setTimeout(300_000);
  inside.set('bao-cao', { description: TEXT, files: [file('so-do-vuon.html', 'x'), file('luong-4.png', 'x'), file('so-tay-do-am.md', TEXT), { name: 'so-lieu-goc.xlsx', path: '/x', at: NOW - 60_000 }], urls: ['https://example.org/vuon-rau'] });
  for (const [width, height] of [[390, 844], [860, 1000], [1440, 900], [1920, 1080]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE });
      const page = await context.newPage();
      const shot = async (name: string) => {
        await page.mouse.move(0, 0);
        await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        await page.screenshot({ path: path.join(folder!, `read-${name}-${width}-${scheme}.png`) });
      };
      await openReport(page);
      await panel(page).evaluate((one) => { one.scrollTop = one.scrollHeight; });
      await shot('end');
      await cardLink(page, '#45').click();
      await expect(title(page)).toHaveText(NEXT);
      await shot('named');
      await close(page).click();
      await page.getByRole('link', { name: 'so-tay-do-am.md' }).click();
      await expect(page.locator('#detail-file table')).toBeVisible();
      await shot('md');
      await context.close();
    }
  }
});
