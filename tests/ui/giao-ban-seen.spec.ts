/**
 * giao-ban-seen.spec.ts — "Đã xem" on the Giao ban board, in a real browser.
 *
 * The page, the server, the board and the list of seen reports are the real
 * ones; the bots and their cards are a made-up source, and the list is a file
 * in a temp folder.
 *
 *  - the reports stand in a group of their own under what needs the owner,
 *    newest first, and are counted apart everywhere;
 *  - a press: the card stands in 'Xong 24 giờ' once the server has saved it,
 *    not before; 'Hoàn tác' for 10 seconds, and 'Đánh dấu chưa xem' inside
 *    the card; what cannot be saved is said and changes nothing;
 *  - a double press, two devices, a press while the page reads the board;
 *  - the keyboard, the places, the sizes, and no accessibility violation;
 *  - another web page open in the same browser cannot press it (the last part).
 *
 * All names, titles and host names are invented. The clock and the time zone
 * are fixed.
 *
 *   npx playwright test tests/ui/giao-ban-seen.spec.ts --browser=chromium
 *   npx playwright test tests/ui/giao-ban-seen.spec.ts --browser=webkit
 */
import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { SourceItem } from '../../server/src/giao-ban/source';
import { Bed, calm, card, focusIn, MINUTE, NOW, OtherPage, readNow, report, violations, ZONE } from './giao-ban-bed';

test.use({ timezoneId: ZONE });

const SOIL = 'Kết quả đo độ ẩm sáu luống rau';
const BOOKS = 'Đã nhập xong 200 đầu sách thiếu nhi';
const PRICE = 'Bảng giá hạt giống của ba nhà vườn';
const ASK = 'Chọn ảnh bìa cho sổ tay nấu ăn';
const REPORT_TEXT = `Đã đo xong sáu luống trong tuần này.\n\n${Array.from({ length: 14 }, (_, n) => `Lần ${n + 1}: luống ${(n % 6) + 1} đủ ẩm, chưa cần tưới thêm.`).join('\n')}\n\nLuống 4 khô hơn, sẽ đo lại sau ba ngày.`;

let bed: Bed;

/** Two cards that ask, three reports, and other work, over three bots. */
function morning(): Record<string, SourceItem[]> {
  return {
    mai: [
      card(ASK, { status: 'needs_you', line: 'Dùng ảnh tô phở hay ảnh mâm cơm?' }),
      report(SOIL, { line: 'Năm luống đủ ẩm, luống 4 khô hơn.', updatedAt: NOW - 20 * MINUTE }),
      card('Thêm bộ lọc món chay', { status: 'in_progress' }),
    ],
    sen: [
      report(BOOKS, { updatedAt: NOW - 5 * MINUTE }),
      card('Duyệt bản nháp thư mời', { status: 'needs_you', line: 'Gửi hôm nay hay sáng mai?' }),
      card('In mã vạch cho kệ số 3'),
    ],
    lan: [report(PRICE, { updatedAt: NOW - 50 * MINUTE, line: 'Rẻ nhất là nhà vườn thứ hai.' }), card('Đồng bộ lịch tập', { status: 'waiting', line: 'Đợi lượt chạy thử' })],
  };
}

test.beforeEach(async () => {
  bed = new Bed();
  bed.cards = morning();
  bed.inside = new Map([[SOIL, { report: REPORT_TEXT, description: 'Đo độ ẩm mỗi tuần một lần.' }]]);
  await bed.start();
});
test.afterEach(() => bed.remove());

const reports = (page: Page) => page.locator('.owner.reports');
const urgent = (page: Page) => page.locator('.owner:not(.reports)');
const reportCard = (page: Page, title: string) => reports(page).locator('.card', { hasText: title });
const seenButton = (page: Page, title: string) => reportCard(page, title).locator('.seen');
const done = (page: Page) => page.locator('section.col[data-col="status:done"]');
const toast = (page: Page) => page.locator('#toast');
const undo = (page: Page) => page.getByRole('button', { name: 'Hoàn tác' });
const saved = (): string[] => (existsSync(bed.seenFile) ? JSON.parse(readFileSync(bed.seenFile, 'utf8')).seen.map((one: { uid: string }) => one.uid) : []);
const idOf = (title: string) => bed.idOf(title);

test.describe('the reports', () => {
  test('stand in a group of their own under what needs an answer, newest first; only they have the button', async ({ page }) => {
    await bed.openBoard(page);
    await expect(page.locator('.owner h2')).toHaveText(['Cần bạn 2', 'Báo cáo chưa xem 3']);
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, SOIL, PRICE]);
    await expect(reports(page).locator('.seen')).toHaveText(['Đã xem', 'Đã xem', 'Đã xem']);
    await expect(page.locator('#board .seen')).toHaveCount(3);
    // The two groups have one grid: the same places from left to right, over the whole width.
    const lefts = (group: ReturnType<typeof reports>) => group.locator('.asks').evaluate((node) => { const box = node.getBoundingClientRect(); return [box.left, box.right]; });
    expect((await lefts(reports(page))).map((x, n) => Math.abs(x - (n ? 1410 : 31)) < 3)).toEqual([true, true]);
    // A button of its own: in no other button, and with the title in its name.
    expect(await page.locator('button button').count()).toBe(0);
    await expect(page.getByRole('button', { name: `Đã xem: ${SOIL}` })).toBeVisible();
    // The comment of a report is said, and not as a question.
    await expect(reportCard(page, SOIL).locator('.line')).toHaveText('Năm luống đủ ẩm, luống 4 khô hơn.');
  });

  test('are counted apart in the tables, and leave "Không có việc nào cần bạn." right', async ({ page }) => {
    for (const view of ['#bot', '#project'] as const) {
      await bed.openBoard(page, view);
      await expect(page.locator('.owner h2')).toHaveText(['Cần bạn 2', 'Báo cáo chưa xem 3']);
      await expect(page.locator('.head .k')).toHaveCount(6);
    }
    await bed.openBoard(page, '#bot');
    const row = (name: string) => page.locator('.row', { hasText: name });
    await expect(row('Mai').locator('.n').first()).toHaveText('1 Cần bạn');
    await expect(row('Mai').locator('.n-reports')).toHaveText('1 báo cáo');
    await expect(row('Lan Anh').locator('.n').first()).toHaveText('–'); // a report alone is nothing that needs an answer
    await expect(row('Lan Anh').locator('.n-reports')).toHaveText('1 báo cáo');
    bed.cards.lan = [];
    bed.cards.mai = [report(SOIL)];
    bed.cards.sen = [];
    await expect.poll(() => bed.board.snapshot().bots.flatMap((bot) => bot.items).length).toBe(1);
    await bed.openBoard(page);
    await expect(page.locator('.owner').first()).toHaveText('Không có việc nào cần bạn.');
    await expect(page.locator('.owner h2')).toHaveText(['Báo cáo chưa xem 1']);
    bed.cards.mai = [];
    await expect.poll(() => bed.board.snapshot().bots.flatMap((bot) => bot.items).length).toBe(0);
    await readNow(page);
    await expect(reports(page)).toHaveCount(0);
  });
});

test.describe('a press', () => {
  test('moves the card to "Xong 24 giờ" with its time, opens nothing, and "Hoàn tác" brings it back', async ({ page }) => {
    await bed.openBoard(page);
    await seenButton(page, SOIL).click();
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, PRICE]);
    await expect(page.locator('.owner h2')).toHaveText(['Cần bạn 2', 'Báo cáo chưa xem 2']);
    const card = done(page).locator('.card', { hasText: SOIL });
    await expect(card.locator('.when')).toHaveText('Đã xem 10:05');
    await expect(page.locator('#detail')).toBeHidden();
    expect(saved()).toEqual([idOf(SOIL)]);
    // Said to a screen reader as well: the text stands in a live region that is always there.
    await expect(page.locator('#toast-text[role=status]')).toHaveText(`Đã xem “${SOIL}”.`);
    await calm(page);
    await undo(page).click();
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, SOIL, PRICE]);
    await expect(done(page).locator('.card')).toHaveCount(0);
    await expect(undo(page)).toBeHidden();
    expect(saved()).toEqual([]);
  });

  test('"Hoàn tác" is there for about ten seconds; the card stays seen after that, after a reload, and after a restart of the board', async ({ page }) => {
    await bed.openBoard(page);
    await seenButton(page, BOOKS).click();
    await expect(undo(page)).toBeVisible();
    await page.waitForTimeout(8500);
    await expect(undo(page)).toBeVisible();
    await expect(undo(page)).toBeHidden({ timeout: 3000 });
    await expect(page.locator('#toast-text')).toHaveText('');
    await page.reload();
    await expect(done(page).locator('.card', { hasText: BOOKS })).toBeVisible();
    const at = bed.port;
    await bed.stop();
    await bed.start(at);
    await page.reload();
    await expect(done(page).locator('.card', { hasText: BOOKS }).locator('.when')).toHaveText('Đã xem 10:05');
    await expect(reports(page).locator('h3')).toHaveText([SOIL, PRICE]);
  });

  test('twice in a row is one press: the report that comes into the place of the first is not seen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    bed.cards.mai = [report(SOIL, { id: idOf(SOIL), updatedAt: NOW - 20 * MINUTE })]; // cards of one height, one under the other
    bed.cards.sen = [report(BOOKS, { id: idOf(BOOKS), updatedAt: NOW - 5 * MINUTE })];
    await expect.poll(() => bed.board.snapshot().bots.flatMap((bot) => bot.items).length).toBe(4);
    await bed.openBoard(page);
    const box = (await seenButton(page, BOOKS).boundingBox())!;
    const again = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await seenButton(page, BOOKS).dblclick();
    await expect(done(page).locator('.card')).toHaveCount(1);
    // The slower second half of a double press, when the button of the next report stands there already.
    expect(Math.abs((await seenButton(page, SOIL).boundingBox())!.y - box.y)).toBeLessThan(5);
    await again();
    await page.waitForTimeout(100);
    expect(saved()).toEqual([idOf(BOOKS)]);
    await expect(page.locator('#detail')).toBeHidden();
    await calm(page);
    await again(); // now it is meant
    await expect(reports(page).locator('h3')).toHaveText([PRICE]);
    expect(saved()).toHaveLength(2);
  });

  test('is not shown as saved before the server has saved it, and is not taken twice meanwhile', async ({ page }) => {
    await bed.openBoard(page);
    let go = () => {};
    bed.hold = { path: '/api/mark', until: new Promise((done) => { go = done; }) };
    await seenButton(page, SOIL).click();
    await expect(seenButton(page, SOIL)).toHaveText('Đang lưu…');
    await expect(seenButton(page, SOIL)).toHaveAttribute('aria-disabled', 'true');
    await seenButton(page, SOIL).click({ force: true });
    await page.waitForTimeout(200);
    await expect(done(page).locator('.card')).toHaveCount(0);
    await expect(page.locator('#toast-text')).toHaveText('');
    bed.hold = null;
    go();
    await expect(done(page).locator('.card', { hasText: SOIL })).toBeVisible();
    expect(bed.reached.filter((one) => one.method === 'POST')).toHaveLength(1);
  });

  test('while the page reads the board: an answer from before the press does not bring the card back', async ({ page }) => {
    await bed.openBoard(page);
    let go = () => {};
    bed.hold = { path: '/api/board', until: new Promise((done) => { go = done; }) };
    const asked = page.waitForRequest('**/api/board');
    await readNow(page);
    await asked;
    await page.waitForTimeout(100); // the server has made its answer: three reports
    await seenButton(page, SOIL).click();
    await expect(done(page).locator('.card', { hasText: SOIL })).toBeVisible();
    const old = page.waitForResponse('**/api/board');
    bed.hold = null;
    go();
    await (await old).finished();
    await page.waitForTimeout(200);
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, PRICE]);
  });

  test('on two devices at once ends in one state on both; what one takes back the other sees', async ({ page, browser }) => {
    await bed.openBoard(page);
    const other = await (await browser.newContext({ timezoneId: ZONE })).newPage();
    await bed.openBoard(other);
    await Promise.all([seenButton(page, SOIL).click(), seenButton(other, SOIL).click()]);
    for (const one of [page, other]) await expect(done(one).locator('.card', { hasText: SOIL })).toBeVisible();
    expect(saved()).toEqual([idOf(SOIL)]);
    await calm(page);
    await Promise.all([undo(page).click(), undo(other).click()]);
    for (const one of [page, other]) {
      await expect(reports(one).locator('h3')).toHaveText([BOOKS, SOIL, PRICE]);
      await expect(toast(one)).not.toHaveClass(/failed/); // the second one is told no failure: the card is as it was meant to be
    }
    expect(saved()).toEqual([]);
    await other.context().close();
  });

  test('that cannot be saved is said plainly, and the card stays', async ({ page }) => {
    await bed.openBoard(page);
    writeFileSync(bed.seenFile, 'không phải JSON');
    await seenButton(page, SOIL).click();
    await expect(page.locator('#toast-text')).toHaveText(`Chưa lưu được “Đã xem” cho “${SOIL}”: máy Mac không ghi được vào tệp của bảng.`);
    await expect(toast(page)).toHaveClass(/failed/);
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, SOIL, PRICE]);
    await expect(done(page).locator('.card')).toHaveCount(0);
    await expect(page.locator('#problem')).toContainText('Không đọc được tệp ghi các báo cáo đã xem');
    expect(readFileSync(bed.seenFile, 'utf8')).toBe('không phải JSON');
    expect(await violations(page)).toEqual([]);
    // It stays until it is closed, or until the press succeeds.
    await page.getByRole('button', { name: 'Đóng', exact: true }).click();
    await expect(page.locator('#toast-text')).toHaveText('');
    // The board cannot be reached at all.
    await page.route('**/api/mark', (route) => route.abort());
    await calm(page);
    await seenButton(page, SOIL).click();
    await expect(page.locator('#toast-text')).toContainText('mất kết nối với bảng');
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, SOIL, PRICE]);
    await page.unroute('**/api/mark');
    rmSync(bed.seenFile);
    await calm(page);
    await seenButton(page, SOIL).click();
    await expect(page.locator('#toast-text')).toHaveText(`Đã xem “${SOIL}”.`);
    await expect(page.locator('#problem')).toBeHidden();
  });

  test('on a card that has changed meanwhile: said, and the card is shown as it is now', async ({ page }) => {
    await bed.openBoard(page);
    bed.cards.mai = [card(SOIL, { id: idOf(SOIL), status: 'needs_you', line: 'Đo tiếp chứ?' })];
    await expect.poll(() => bed.board.snapshot().bots[0]!.items.length).toBe(1);
    await seenButton(page, SOIL).click();
    await expect(page.locator('#toast-text')).toContainText('việc này vừa đổi trên bảng');
    await expect(urgent(page).locator('.card', { hasText: SOIL })).toBeVisible();
    expect(saved()).toEqual([]);
  });

  test('open rows, the place and the open card stay as they are', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 500 });
    await bed.openBoard(page, '#bot');
    await page.locator('.row', { hasText: 'Mai' }).click();
    await page.locator('.row', { hasText: 'Sen' }).click();
    await page.locator('.list .card', { hasText: 'Thêm bộ lọc món chay' }).getByRole('button').click();
    await expect(page.locator('#detail-title')).toHaveText('Thêm bộ lọc món chay');
    await page.evaluate(() => scrollTo(0, 60));
    const box = (await seenButton(page, SOIL).boundingBox())!;
    await page.mouse.click(box.x + 5, box.y + 5); // not `click()`: it may scroll by itself
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, PRICE]);
    expect(await page.evaluate(() => scrollY)).toBe(60);
    await expect(page.locator('.row[aria-expanded=true]')).toHaveCount(2);
    await expect(page.locator('#detail-title')).toHaveText('Thêm bộ lọc món chay');
    // In the table it is one of the finished works now.
    const mai = page.locator('.group', { has: page.locator('.row', { hasText: 'Mai' }) });
    await expect(mai.locator('.n-reports')).toHaveCount(0);
    await expect(mai.locator('.n').last()).toHaveText('1 Xong');
    await mai.locator('.more').click();
    await expect(mai.locator('.dones .when')).toHaveText('Đã xem 10:05');
  });

  test('with the keyboard only: the way back is one key away, a second Enter does nothing, and Tab goes on to the next report', async ({ page, browserName }) => {
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    await bed.openBoard(page);
    for (let n = 0; n < 40 && (await focusIn(page)) !== `Đã xem: ${SOIL}`; n++) await page.keyboard.press(tab);
    expect(await focusIn(page)).toBe(`Đã xem: ${SOIL}`);
    await page.keyboard.press('Enter');
    await expect(undo(page)).toBeFocused();
    await page.keyboard.press('Enter'); // the second half of a double press
    await page.waitForTimeout(200);
    expect(saved()).toEqual([idOf(SOIL)]);
    await calm(page);
    await page.keyboard.press('Enter');
    await expect(reportCard(page, SOIL).locator('.open')).toBeFocused(); // back to the card
    expect(saved()).toEqual([]);
    await calm(page);
    await page.keyboard.press(tab);
    await page.keyboard.press('Space');
    await expect(undo(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(reportCard(page, PRICE).locator('.open')).toBeFocused(); // the one that took its place
    // The last ones: from the message to the report that is left, and without any to the board.
    await calm(page);
    await seenButton(page, PRICE).press('Enter');
    await expect(undo(page)).toBeFocused();
    await expect(undo(page)).toBeHidden({ timeout: 12_000 });
    await expect(reportCard(page, BOOKS).locator('.open')).toBeFocused();
    await seenButton(page, BOOKS).press('Enter');
    await expect(undo(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#board')).toBeFocused();
    expect(saved()).toHaveLength(3);
    await expect(page.locator('#detail')).toBeHidden();
  });
});

test.describe('inside the card', () => {
  const panel = (page: Page) => page.locator('#detail');
  const mark = (page: Page) => page.locator('#detail-mark');
  const open = async (page: Page, title: string) => {
    await reportCard(page, title).locator('.open').click();
    await expect(page.locator('#detail-title')).toHaveText(title);
    await expect(page.locator('#detail-problem')).toBeHidden();
  };

  test('the report is shown whole and not as a question, with the description beside it', async ({ page }) => {
    bed.inside.get(SOIL)!.events = [{
      id: 'e1', at: NOW - 20 * MINUTE, kind: 'commented', actor: { kind: 'bot', botId: 'mai' }, from: null, to: null, text: REPORT_TEXT, ask: null,
      answers: null, images: 0, links: [], wait: null, fields: [],
    }];
    await bed.openBoard(page);
    await open(page, SOIL);
    await expect(page.locator('#detail-facts dt')).toHaveText(['Báo cáo', 'Mô tả', 'Xong khi']);
    const text = page.locator('#detail-facts dd').first();
    await expect(text).toContainText('Lần 14: luống 2 đủ ẩm');
    await expect(text).toContainText('sẽ đo lại sau ba ngày.');
    await expect(text.locator('button')).toHaveCount(0); // nothing is folded away
    await expect(panel(page)).not.toContainText('Trả lời trong Orca');
    await expect(page.locator('#detail-meta')).toContainText('Báo cáo chưa xem');
    // The same text is not said again below.
    await expect(page.locator('#panel-history .log li')).toHaveText('09:45Mai gửi báo cáo (nội dung ở trên)');
    expect(((await panel(page).textContent())!.match(/sẽ đo lại sau ba ngày/g) ?? []).length).toBe(1);
  });

  test('a long description is shown whole and above "Xong khi", the history does not repeat it, and the button stays in view', async ({ page }) => {
    // 20 000 characters, the most the server gives of a text.
    const long = Array.from({ length: 400 }, (_, n) => `Dòng ${n + 1}: luống rau này đủ ẩm, chưa cần tưới thêm.`).join('\n').slice(0, 19_950).trimEnd() + '\nDòng cuối cùng của báo cáo.';
    const older = 'Bản cũ của mô tả. '.repeat(40).trim();
    const edit = (id: string, name: string, to: string) => ({
      id, at: NOW - 5 * MINUTE, kind: 'edited', actor: { kind: 'bot', botId: 'mai' }, from: null, to: null, text: null, ask: null,
      answers: null, images: 0, links: [], wait: null, fields: [{ name, to }],
    });
    bed.inside.set(SOIL, { description: long, events: [
      edit('e1', 'description', older),
      { ...edit('e2', '', ''), kind: 'commented', text: long, fields: [] },
      { ...edit('e3', '', ''), kind: 'commented', text: 'Dòng cuối cùng của báo cáo.', fields: [] }, // short words that are in the report too are not the report
      edit('e4', 'description', long.replace(/\n/g, ' \n')),
    ] });
    bed.inside.set(ASK, { description: long, events: [edit('e5', 'description', long)] });
    await page.setViewportSize({ width: 360, height: 640 });
    await bed.openBoard(page);
    await reportCard(page, SOIL).locator('.open').click();
    const text = page.locator('#detail-facts dd').first();
    await expect(page.locator('#detail-facts dt')).toHaveText(['Mô tả', 'Xong khi']);
    expect(await text.innerText()).toBe(long);
    await expect(page.locator('#detail-facts .fold')).toHaveCount(0);
    const rows = page.locator('#panel-history li > div');
    await expect(rows).toHaveText([
      'Mai sửa mô tả (nội dung ở trên)', /^Mai ghi chúDòng cuối cùng của báo cáo\.$/, 'Mai gửi báo cáo (nội dung ở trên)', /^Mai sửa mô tảBản cũ .*…Xem thêm$/,
    ]);

    // At the end of the text the one button is still in view, over the text, high enough for a finger, and it can be pressed.
    const button = page.locator('#detail-mark button');
    for (const place of [0, 0.5, 1]) {
      await page.locator('#detail').evaluate((box, part) => { box.scrollTop = (box.scrollHeight - box.clientHeight) * part; }, place);
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(await button.evaluate((one) => {
        const at = one.getBoundingClientRect();
        return document.elementFromPoint(at.x + at.width / 2, at.y + 2) === one;
      })).toBe(true);
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      if (place > 0) expect(await page.evaluate(() => document.elementFromPoint(200, 1)!.className)).toBe('detail-bar'); // no line of the text above it
    }
    await expect(page.locator('#detail').getByRole('button', { name: /^Đã xem/ })).toHaveCount(1);
    expect(await page.locator('#detail').evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
    expect(await violations(page)).toEqual([]);
    const before = (await rows.last().boundingBox())!.y;
    await button.click();
    await expect(page.locator('#detail-mark .unsee')).toBeInViewport({ ratio: 1 });
    expect(Math.abs((await rows.last().boundingBox())!.y - before)).toBeLessThan(1); // what is read stays where it is
    // Seen, it is still a report.
    expect(await text.innerText()).toBe(long);
    await expect(rows.first()).toHaveText('Mai sửa mô tả (nội dung ở trên)');

    // A card that asks keeps the fold, under 'Xong khi', and its history as it was.
    await page.locator('#detail-close').click();
    await urgent(page).locator('.card', { hasText: ASK }).locator('.open').click();
    await expect(page.locator('#detail-facts dt')).toHaveText(['Xong khi', 'Mô tả']);
    await expect(page.locator('#detail-facts .fold')).toHaveText('Xem thêm');
    await expect(rows).toHaveText([/^Mai sửa mô tảDòng 1: .*…Xem thêm$/s]);
  });

  test('has the button, and after it "Đánh dấu chưa xem" for as long as Orca has not closed the card', async ({ page }) => {
    await bed.openBoard(page);
    await open(page, SOIL);
    await mark(page).getByRole('button', { name: `Đã xem: ${SOIL}` }).press('Enter');
    await expect(mark(page)).toHaveText('Đánh dấu chưa xem');
    await expect(page.locator('#detail-meta')).toContainText('Đã xem 10:05');
    await expect(mark(page).getByRole('button')).toBeFocused();
    await expect(page.locator('#detail-title')).toHaveText(SOIL); // the card stays open
    await expect(page.locator('#detail-meta')).toContainText('Xong 24 giờ');
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, PRICE]);
    await page.keyboard.press('Enter'); // the second half of a double press
    await page.waitForTimeout(200);
    expect(saved()).toEqual([idOf(SOIL)]);
    await calm(page);
    await page.keyboard.press('Enter');
    await expect(mark(page)).toHaveText('Đã xem');
    await expect(page.locator('#toast-text')).toHaveText(`Đã đánh dấu chưa xem “${SOIL}”.`);
    await expect(reports(page).locator('h3')).toHaveText([BOOKS, SOIL, PRICE]);
    expect(saved()).toEqual([]);
    await calm(page);
    await page.keyboard.press('Enter');
    await expect(mark(page)).toHaveText('Đánh dấu chưa xem');
    await expect(page.locator('#detail-meta')).toContainText('Đã xem 10:05');
    // The bot closes it in Orca: it was seen, and that is not to be taken back here any more.
    bed.cards.mai = [card(SOIL, { id: idOf(SOIL), status: 'done', closedAt: NOW })];
    await expect.poll(() => bed.board.snapshot().bots[0]!.items[0]!.seen?.undo).toBe(false);
    await readNow(page);
    await expect(mark(page)).toBeEmpty();
    await expect(page.locator('#detail-meta')).toContainText('Đã xem 10:05');
    await expect(undo(page)).toBeHidden();
    await expect(done(page).locator('.when')).toHaveText('Đã xem 10:05');
  });

  test('a card that asks has no button; a failed press is said there too', async ({ page }) => {
    await bed.openBoard(page);
    await urgent(page).locator('.card', { hasText: ASK }).locator('.open').click();
    await expect(page.locator('#detail-title')).toHaveText(ASK);
    await expect(mark(page)).toBeEmpty();
    await open(page, PRICE);
    writeFileSync(bed.seenFile, '{');
    await mark(page).getByRole('button').click();
    await expect(toast(page)).toHaveClass(/failed/);
    await expect(mark(page)).toHaveText('Đã xem');
  });
});

test.describe('sizes and colours', () => {
  for (const [width, height] of [[360, 740], [390, 844], [860, 900], [1440, 900], [1920, 1080]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${width} px, ${scheme}: the group, the message, the panel: nothing scrolls sideways, buttons for a finger, no violation`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE });
        const page = await context.newPage();
        (bed.cards.sen as SourceItem[]).push(report('Bản dịch bốn mươi công thức sang tiếng Anh đã soát hai lượt, kèm danh sách những chỗ còn phải hỏi lại người viết', { updatedAt: NOW }));
        await expect.poll(() => bed.board.snapshot().bots[1]!.items.length).toBe(4);
        const check = async (what: string) => {
          expect([what, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)]).toEqual([what, true]);
          expect([what, await page.locator('#board *:visible, #toast.on, #toast.on *:visible, #detail-mark *:visible').evaluateAll((all) =>
            all.filter((node) => !node.matches('.said') && (node.getBoundingClientRect().right > innerWidth + 0.5 || node.getBoundingClientRect().left < -0.5)).length)]).toEqual([what, 0]);
          if (width <= 640) {
            for (const px of await page.locator('.seen:visible, .unsee:visible, #toast-button:visible').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height))) expect(px).toBeGreaterThanOrEqual(44);
          }
          expect([what, await violations(page)]).toEqual([what, []]);
        };
        try {
          for (const view of ['', '#bot', '#project'] as const) {
            await bed.openBoard(page, view);
            await check(`group ${view}`);
          }
          await bed.openBoard(page);
          await seenButton(page, SOIL).click();
          await expect(undo(page)).toBeVisible();
          await check('undo');
          await reportCard(page, PRICE).locator('.open').click();
          await expect(page.locator('#detail-mark .seen')).toBeVisible();
          await check('panel');
          await calm(page);
          await page.locator('#detail-mark .seen').click();
          await expect(page.locator('#detail-mark .unsee')).toBeVisible();
          await check('panel, seen');
        } finally {
          await context.close();
        }
      });
    }
  }

  // The pictures in docs/ui/giao-ban/. Not a check: it runs only when asked to,
  // GIAO_BAN_PICTURES=docs/ui/giao-ban npx playwright test tests/ui/giao-ban-seen.spec.ts -g pictures
  test('pictures of the reports, for the docs', async ({ browser }) => {
    const folder = process.env.GIAO_BAN_PICTURES;
    test.skip(!folder, 'only when GIAO_BAN_PICTURES names a folder');
    test.setTimeout(300_000);
    for (const [width, height] of [[390, 844], [860, 1000], [1440, 900], [1920, 1080]] as const) {
      for (const scheme of ['light', 'dark'] as const) {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE });
        const page = await context.newPage();
        const shot = async (name: string, fullPage = false) => {
          await page.mouse.move(0, 0);
          await page.evaluate(() => (document.activeElement as HTMLElement).blur());
          await page.screenshot({ path: path.join(folder!, `reports-${name}-${width}-${scheme}.png`), fullPage });
        };
        rmSync(bed.seenFile, { force: true });
        bed.cards = morning();
        await expect.poll(() => bed.board.snapshot().bots.flatMap((bot) => bot.items).filter((one) => one.report).map((one) => one.id).sort()).toEqual([SOIL, BOOKS, PRICE].map(idOf).sort());
        await bed.openBoard(page);
        await shot('with-urgent', true);
        await seenButton(page, SOIL).click();
        await expect(undo(page)).toBeVisible();
        await shot('undo');
        await calm(page);
        await undo(page).click();
        await expect(reportCard(page, SOIL)).toBeVisible();
        await bed.openBoard(page);
        await reportCard(page, SOIL).locator('.open').click();
        await expect(page.locator('#detail-facts dt')).toHaveText(['Báo cáo', 'Mô tả', 'Xong khi']);
        await shot('panel');
        bed.inside.set(SOIL, { description: [REPORT_TEXT, REPORT_TEXT, REPORT_TEXT].join('\n\n') });
        await bed.openBoard(page);
        await page.goto(bed.baseUrl + '/?');
        await reportCard(page, SOIL).locator('.open').click();
        await expect(page.locator('#detail-facts dt')).toHaveText(['Mô tả', 'Xong khi']);
        await page.locator('#detail').evaluate((box) => { box.scrollTop = 500; });
        await shot('long');
        bed.inside.set(SOIL, { report: REPORT_TEXT, description: 'Đo độ ẩm mỗi tuần một lần.' });
        writeFileSync(bed.seenFile, 'hỏng');
        await bed.openBoard(page);
        await page.goto(bed.baseUrl + '/?'); // without the card that was open
        await seenButton(page, SOIL).click();
        await expect(toast(page)).toHaveClass(/failed/);
        await shot('failed');
        rmSync(bed.seenFile);
        for (const list of Object.values(bed.cards) as SourceItem[][]) list.splice(0, list.length, ...list.filter((one) => one.status !== 'needs_you' || one.report));
        await expect.poll(() => [bed.board.snapshot().seenProblem, bed.board.snapshot().bots.flatMap((bot) => bot.items).filter((one) => one.status === 'needs_you' && !one.report).length]).toEqual([null, 0]);
        await page.reload();
        await expect(page.locator('.owner').first()).toHaveText('Không có việc nào cần bạn.');
        await shot('only', true);
        await context.close();
      }
    }
  });
});

// ---- another web page, open in the same browser ----

test.describe('another web page cannot press it', () => {
  let other: OtherPage;
  test.beforeEach(async () => {
    other = new OtherPage(bed);
    await other.start();
  });
  test.afterEach(() => other.stop());

  for (const place of OtherPage.PLACES) {
    test(`at ${place[0]}: fetch with and without no-cors, JSON, a form, a beacon, a page without an origin, an image: nothing is written`, async ({ browser }) => {
      const press = { bot: bed.board.snapshot().bots[0]!.key, id: idOf(SOIL), seen: true };
      const { page, board } = await other.triesAll(browser, place, '/api/mark', press);
      try {
        expect(existsSync(bed.seenFile)).toBe(false);
        expect(bed.board.snapshot().bots[0]!.items.find((one) => one.id === press.id)!.status).toBe('needs_you');
        // The board's own page, in the same browser and at the same address, can.
        await page.goto(board);
        await seenButton(page, SOIL).click();
        await expect(done(page).locator('.card', { hasText: SOIL })).toBeVisible();
        expect(saved()).toEqual([press.id]);
      } finally {
        await page.context().close();
      }
    });
  }
});
