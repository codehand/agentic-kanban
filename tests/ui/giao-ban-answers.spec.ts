/**
 * giao-ban-answers.spec.ts — a question answered on the Giao ban board with a
 * button, in a real browser. The page, the server, the board and its file are
 * the real ones (giao-ban-bed.ts); the bots and their cards are made up.
 *
 *  - one question: its choices are buttons on the card; several: they are
 *    chosen in the open card and sent together; no button without the mark;
 *  - a press: the card is at work once the server has saved it, not before;
 *    'Hoàn tác' for 10 seconds; back in 'Cần bạn' when no bot took it;
 *  - what cannot be saved, two devices, a press while the page reads;
 *  - the open card: the buttons follow the question and stay in view;
 *  - the keyboard, the sizes with the longest words, no accessibility violation;
 *  - another web page open in the same browser cannot answer.
 *
 *   npx playwright test tests/ui/giao-ban-answers.spec.ts --browser=chromium
 *   npx playwright test tests/ui/giao-ban-answers.spec.ts --browser=webkit
 */
import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ItemAsk, SourceAsk, SourceDetail, SourceItem } from '../../server/src/giao-ban/source';
import { Bed, calm, card, focusIn, MINUTE, NOW, OtherPage, readNow, report, violations, ZONE } from './giao-ban-bed';

test.use({ timezoneId: ZONE });

const COVER = 'Chọn ảnh bìa cho sổ tay nấu ăn';
const PRINT = 'In thử sổ tay ở hai nhà in';
const LETTER = 'Duyệt bản nháp thư mời';
const LONG = 'Đặt lịch tưới cho vườn rau sân thượng';
const SOIL = 'Kết quả đo độ ẩm sáu luống rau';

const question = (prompt: string, options: (string | [string, string])[], recommended: number | null = null): SourceAsk => ({
  prompt, recommended, options: options.map((one) => (typeof one === 'string' ? { label: one, detail: null } : { label: one[0], detail: one[1] })),
});
const PHO = question('Dùng ảnh nào cho bìa?', [['Tô phở', 'ảnh sáng hơn, hợp khổ dọc'], 'Mâm cơm'], 0);
const PAPER = question('In thử trên giấy nào?', ['Giấy mỹ thuật', ['Giấy thường', 'rẻ hơn một nửa'], 'Cả hai'], 1);
const WHEN = question('Gửi bản in thử hôm nay?', ['Gửi hôm nay', 'Đợi sáng thứ Hai']);
/** The longest label and hint there are in real questions: 106 and 148 characters. */
const LABEL = 'Tưới hai lần mỗi ngày, sáng sớm và chiều muộn, riêng luống rau thơm gần tường thì tưới thêm một lần buổi trưa'.slice(0, 106);
const HINT = 'tốn thêm khoảng bốn mươi lít nước mỗi ngày, nhưng đất ở sân thượng khô rất nhanh vào mùa này và hai luống ngoài cùng đã héo lá từ hôm thứ Bảy vừa rồi'.slice(0, 148);
const WATER = question('Tưới vườn theo lịch nào từ tuần sau?', [[LABEL, HINT], ['Giữ lịch cũ', HINT], LABEL], 0);

let bed: Bed;

/** A card that asks, which its bot lets be answered here, and what is inside it. */
function asking(title: string, id: string, questions: SourceAsk[], over: Partial<SourceItem> = {}, more: Partial<SourceDetail> = {}, context = 'Đã xem qua hai phương án.'): SourceItem {
  const ask: ItemAsk = { id, questions };
  inside(title, id, questions, more, context);
  return card(title, { status: 'needs_you', line: questions.map((one) => one.prompt).join(' '), ask, ...over });
}
function inside(title: string, id: string, questions: SourceAsk[], more: Partial<SourceDetail> = {}, context = 'Đã xem qua hai phương án.'): void {
  bed.inside.set(title, {
    asks: true, doneMeans: 'Có câu trả lời', urls: ['https://example.org/so-tay'], ...more,
    events: [{ id, at: NOW - 20 * MINUTE, kind: 'commented', actor: { kind: 'bot', botId: 'mai' }, from: null, to: null, text: 'Hỏi về việc này.', ask: { context, questions }, answers: null, images: 0, links: [], wait: null, fields: [] }],
  });
}
function morning(): Record<string, SourceItem[]> {
  inside(LETTER, 'e30', [WHEN]);
  return {
    mai: [asking(COVER, 'e10', [PHO]), card('Thêm bộ lọc món chay', { status: 'in_progress' })],
    sen: [asking(PRINT, 'e20', [PAPER, WHEN]), card(LETTER, { status: 'needs_you', line: WHEN.prompt }), report(SOIL)],
    lan: [card('Đồng bộ lịch tập', { status: 'waiting', line: 'Đợi lượt chạy thử' })],
  };
}

test.beforeEach(async () => {
  bed = new Bed();
  bed.cards = morning();
  await bed.start();
});
test.afterEach(() => bed.remove());

const urgent = (page: Page) => page.locator('.owner:not(.reports)');
const asks = (page: Page, title: string) => urgent(page).locator('.card', { hasText: title });
const choice = (page: Page, title: string, label: string) => asks(page, title).locator('.choice', { hasText: label });
const atWork = (page: Page) => page.locator('section.col[data-col="status:in_progress"]');
const toast = (page: Page) => page.locator('#toast');
const undo = (page: Page) => page.getByRole('button', { name: 'Hoàn tác' });
const panel = (page: Page) => page.locator('#detail');
const bar = (page: Page) => page.locator('#detail-answer');
const send = (page: Page) => page.getByRole('button', { name: 'Gửi', exact: true });
const saved = (): { uid: string; ask: string; choices: number[][]; undone?: true }[] => (existsSync(bed.answersFile) ? JSON.parse(readFileSync(bed.answersFile, 'utf8')).answers : []);
const live = () => saved().filter((one) => !one.undone).map((one) => [one.uid, one.ask, one.choices]);
const shown = (title: string) => bed.board.snapshot().bots.flatMap((bot) => bot.items).find((one) => one.title === title);
const chosen = (label: string) => `Bạn chọn: ${label}, lúc 10:05. Bot nhận trong khoảng 5 phút.`;
async function open(page: Page, title: string): Promise<void> {
  await page.locator('#board .card', { hasText: title }).first().locator('.open').click();
  await expect(page.locator('#detail-title')).toHaveText(title);
  await expect(page.locator('#detail-problem')).toBeHidden();
}

test.describe('on the card', () => {
  test('one question has its choices as buttons, several have the way into the card, and one without the mark has neither', async ({ page }) => {
    await bed.openBoard(page);
    await expect(asks(page, COVER).locator('.line')).toHaveText(PHO.prompt);
    await expect(asks(page, COVER).locator('.choice')).toHaveText(['Tô phở (bot đề xuất)ảnh sáng hơn, hợp khổ dọc', 'Mâm cơm']);
    await expect(asks(page, COVER).getByRole('group', { name: PHO.prompt })).toBeVisible();
    await expect(asks(page, PRINT).locator('.choice')).toHaveCount(0);
    await expect(asks(page, LETTER).locator('button')).toHaveCount(1); // its title
    expect(await page.locator('button button').count()).toBe(0);
    await asks(page, PRINT).getByRole('button', { name: `Trả lời 2 câu hỏi: ${PRINT}` }).click();
    await expect(page.locator('#detail-title')).toHaveText(PRINT);
    await expect(send(page)).toBeVisible();
    await open(page, LETTER);
    await expect(panel(page)).toContainText('Trả lời trong Orca.');
    await expect(bar(page)).toBeHidden();
  });

  test('a press: the card stands in "Đang làm" with the choice, opens nothing, the numbers follow in every tab, and "Hoàn tác" brings it back', async ({ page }) => {
    await bed.openBoard(page);
    await expect(page.locator('.owner h2')).toHaveText(['Cần bạn 3', 'Báo cáo chưa xem 1']);
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(atWork(page).locator('.card', { hasText: COVER }).locator('.line')).toHaveText(chosen('Mâm cơm'));
    await expect(asks(page, COVER)).toHaveCount(0);
    await expect(page.locator('.owner h2')).toHaveText(['Cần bạn 2', 'Báo cáo chưa xem 1']);
    await expect(atWork(page).locator('.count')).toHaveText('2');
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('#toast-text[role=status]')).toHaveText(`Bạn chọn: Mâm cơm, cho “${COVER}”.`);
    expect(live()).toEqual([[bed.idOf(COVER), 'e10', [[1]]]]);
    await page.getByRole('button', { name: 'Theo bot' }).click();
    const row = page.locator('.group', { has: page.locator('.row', { hasText: 'Mai' }) });
    await expect(row.locator('.n').nth(0)).toHaveText('–');
    await expect(row.locator('.n').nth(1)).toHaveText('2 Đang làm');
    await row.locator('.row').click();
    await expect(row.locator('.line', { hasText: 'Bạn chọn' })).toHaveAttribute('title', chosen('Mâm cơm'));
    await page.getByRole('button', { name: 'Theo trạng thái' }).click();
    await undo(page).click();
    await expect(asks(page, COVER).locator('.choice')).toHaveCount(2);
    await expect(page.locator('#toast-text')).toHaveText(`Đã hoàn tác câu trả lời cho “${COVER}”.`);
    await expect(undo(page)).toBeHidden();
    expect(live()).toEqual([]);
    expect(saved()).toHaveLength(1);
  });

  test('"Hoàn tác" is there for about ten seconds; the answer stays after a reload and a restart, until Orca says something else', async ({ page }) => {
    await bed.openBoard(page);
    await choice(page, COVER, 'Tô phở').click();
    await expect(undo(page)).toBeVisible();
    await page.waitForTimeout(8500);
    await expect(undo(page)).toBeVisible();
    await expect(undo(page)).toBeHidden({ timeout: 3000 });
    const at = bed.port;
    await bed.stop();
    await bed.start(at);
    await page.reload();
    await expect(atWork(page).locator('.card', { hasText: COVER }).locator('.line')).toHaveText(chosen('Tô phở'));
    bed.cards.mai = [card(COVER, { id: bed.idOf(COVER), status: 'in_progress', line: null })];
    await expect.poll(() => shown(COVER)!.answered).toBeNull();
    await readNow(page);
    await expect(atWork(page).locator('.card', { hasText: COVER }).locator('.line')).toHaveCount(0);
  });

  test('no bot took it within 20 minutes: the card is back with a line that says so and its buttons, and a new press counts', async ({ page }) => {
    await bed.openBoard(page);
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(asks(page, COVER)).toHaveCount(0);
    bed.clock = NOW + 21 * MINUTE;
    await expect.poll(() => shown(COVER)!.status).toBe('needs_you');
    await readNow(page);
    await expect(asks(page, COVER).locator('.missed')).toHaveText('Bot chưa nhận câu trả lời lúc 10:05. Bấm lại, hoặc trả lời trong Orca.');
    await expect(undo(page)).toBeHidden();
    await expect(page.locator('.owner h2').first()).toHaveText('Cần bạn 3');
    await open(page, COVER);
    await expect(panel(page).locator('.missed')).toBeVisible();
    await page.locator('#detail-close').click();
    await choice(page, COVER, 'Tô phở').click();
    await expect(atWork(page).locator('.card', { hasText: COVER }).locator('.line')).toHaveText('Bạn chọn: Tô phở, lúc 10:26. Bot nhận trong khoảng 5 phút.');
    expect(live().map(([, , choices]) => choices)).toEqual([[[1]], [[0]]]);
  });

  test('is not shown as saved before it is; until then nothing else of the card can be pressed', async ({ page }) => {
    await bed.openBoard(page);
    let go = () => {};
    bed.hold = { path: '/api/answer', until: new Promise((done) => { go = done; }) };
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(choice(page, COVER, 'Mâm cơm')).toContainText('Đang lưu…');
    for (const label of ['Tô phở', 'Mâm cơm']) {
      await expect(choice(page, COVER, label)).toHaveAttribute('aria-disabled', 'true');
      await choice(page, COVER, label).click({ force: true });
    }
    await page.waitForTimeout(200);
    await expect(asks(page, COVER)).toBeVisible();
    await expect(page.locator('#toast-text')).toHaveText('');
    bed.hold = null;
    go();
    await expect(atWork(page).locator('.card', { hasText: COVER })).toBeVisible();
    expect(bed.reached.filter((one) => one.method === 'POST')).toHaveLength(1);
  });

  test('twice in a row is one press: the question that comes into the place of the first is not answered', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    bed.cards = { mai: [asking(COVER, 'e10', [PHO]), asking(LONG, 'e40', [PHO])] };
    await expect.poll(() => bed.board.snapshot().bots.flatMap((bot) => bot.items).length).toBe(2);
    await bed.openBoard(page);
    const box = (await choice(page, COVER, 'Mâm cơm').boundingBox())!;
    const again = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await choice(page, COVER, 'Mâm cơm').dblclick();
    await expect(asks(page, COVER)).toHaveCount(0);
    expect(Math.abs((await choice(page, LONG, 'Mâm cơm').boundingBox())!.y - box.y)).toBeLessThan(30);
    await again();
    await page.waitForTimeout(100);
    expect(saved()).toHaveLength(1);
    await calm(page);
    await choice(page, LONG, 'Mâm cơm').click(); // now it is meant
    await expect.poll(() => saved().length).toBe(2);
  });

  test('while the page reads the board: an answer from before the press does not bring the card back', async ({ page }) => {
    await bed.openBoard(page);
    let go = () => {};
    bed.hold = { path: '/api/board', until: new Promise((done) => { go = done; }) };
    const asked = page.waitForRequest('**/api/board');
    await readNow(page);
    await asked;
    await page.waitForTimeout(100);
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(asks(page, COVER)).toHaveCount(0);
    const old = page.waitForResponse('**/api/board');
    bed.hold = null;
    go();
    await (await old).finished();
    await page.waitForTimeout(200);
    await expect(asks(page, COVER)).toHaveCount(0);
  });

  test('two devices with different choices: the first press counts, the other is told, and both show the same', async ({ page, browser }) => {
    await bed.openBoard(page);
    const other = await (await browser.newContext({ timezoneId: ZONE })).newPage();
    await bed.openBoard(other);
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(asks(page, COVER)).toHaveCount(0);
    await choice(other, COVER, 'Tô phở').click();
    await expect(toast(other)).toHaveClass(/failed/);
    await expect(other.locator('#toast-text')).toHaveText(`Chưa lưu được câu trả lời cho “${COVER}”: việc này vừa đổi trên bảng.`);
    for (const one of [page, other]) await expect(atWork(one).locator('.card', { hasText: COVER }).locator('.line')).toHaveText(chosen('Mâm cơm'));
    expect(live()).toEqual([[bed.idOf(COVER), 'e10', [[1]]]]);
    // What one takes back the other sees.
    await calm(page);
    await undo(page).click();
    await expect(asks(page, COVER)).toBeVisible();
    await readNow(other);
    await expect(choice(other, COVER, 'Tô phở')).toBeVisible();
    await other.context().close();
  });

  test('that cannot be saved is said plainly, and the card stays with its buttons', async ({ page }) => {
    await bed.openBoard(page);
    writeFileSync(bed.answersFile, 'không phải JSON');
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(page.locator('#toast-text')).toHaveText(`Chưa lưu được câu trả lời cho “${COVER}”: máy Mac không ghi được vào tệp của bảng.`);
    await expect(toast(page)).toHaveClass(/failed/);
    await expect(asks(page, COVER).locator('.choice')).toHaveCount(2);
    await expect(page.locator('#problem')).toContainText('Không đọc được tệp ghi các câu trả lời');
    expect(readFileSync(bed.answersFile, 'utf8')).toBe('không phải JSON');
    expect(await violations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Đóng', exact: true }).click();
    await page.route('**/api/answer', (route) => route.abort());
    await calm(page);
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(page.locator('#toast-text')).toContainText('mất kết nối với bảng');
    await page.unroute('**/api/answer');
    rmSync(bed.answersFile);
    await calm(page);
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(atWork(page).locator('.card', { hasText: COVER })).toBeVisible();
    await expect(page.locator('#problem')).toBeHidden();
  });

  test('on a question that was answered in Orca, or replaced by another, meanwhile: said, nothing is written, and the card is as it is now', async ({ page }) => {
    await bed.openBoard(page);
    const id = bed.idOf(COVER);
    bed.cards.mai = [asking(COVER, 'e11', [WHEN], { id })];
    await expect.poll(() => shown(COVER)!.ask!.id).toBe('e11');
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(page.locator('#toast-text')).toContainText('việc này vừa đổi trên bảng');
    await expect(asks(page, COVER).locator('.choice')).toHaveText(['Gửi hôm nay', 'Đợi sáng thứ Hai']);
    bed.cards.mai = [card(COVER, { id, status: 'in_progress' })];
    await expect.poll(() => shown(COVER)!.status).toBe('in_progress');
    await calm(page);
    await choice(page, COVER, 'Gửi hôm nay').click();
    await expect(atWork(page).locator('.card', { hasText: COVER })).toBeVisible();
    await expect(asks(page, COVER)).toHaveCount(0);
    expect(saved()).toEqual([]);
  });

  test('with the keyboard only: the way back is one key away, a second Enter does nothing, and Tab goes on to the next card', async ({ page, browserName }) => {
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    await bed.openBoard(page);
    const on = () => page.evaluate(() => document.activeElement!.textContent);
    for (let n = 0; n < 40 && (await on()) !== 'Mâm cơm'; n++) await page.keyboard.press(tab);
    await page.keyboard.press('Enter');
    await expect(undo(page)).toBeFocused();
    await page.keyboard.press('Enter'); // the second half of a double press
    await page.waitForTimeout(200);
    expect(live()).toHaveLength(1);
    await calm(page);
    await page.keyboard.press('Enter');
    await expect(asks(page, COVER).locator('.open')).toBeFocused();
    expect(live()).toEqual([]);
    await calm(page);
    await page.keyboard.press(tab);
    await expect(choice(page, COVER, 'Tô phở')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(undo(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(asks(page, PRINT).locator('.open')).toBeFocused(); // the one that took its place
    expect(live().map(([, , choices]) => choices)).toEqual([[[0]]]);
    await expect(panel(page)).toBeHidden();
  });
});

test.describe('in the open card', () => {
  const CONTEXT = Array.from({ length: 40 }, (_, n) => `Dòng ${n + 1}: phương án này đã được đọc lại và ghi chú đầy đủ.`).join('\n');

  test('one question: the buttons come right after it and stay in view while a long text goes by', async ({ page }) => {
    const id = bed.idOf(COVER);
    for (const [width, height] of [[360, 640], [1440, 700]] as const) {
      await page.setViewportSize({ width, height });
      bed.cards.mai = [asking(COVER, 'e10', [PHO], { id }, {}, CONTEXT)];
      inside(COVER, 'e10', [PHO], {}, CONTEXT);
      const [event] = bed.inside.get(COVER)!.events!;
      bed.inside.get(COVER)!.events = [...Array.from({ length: 30 }, (_, n) => ({ ...event!, id: `e${n + 50}`, ask: null, text: `Ghi chú ${n + 1}.` })), event!];
      await bed.openBoard(page);
      await open(page, COVER);
      await expect(bar(page).locator('.choice')).toHaveCount(2);
      await expect(page.locator('#detail-facts dt')).toHaveText(['Xong khi', 'Cần bạn trả lời']);
      await expect(page.locator('#detail-rest dt')).toHaveText(['Liên kết']);
      await expect(page.locator('#detail-facts')).toContainText('Dòng 40');
      await expect(panel(page)).not.toContainText('Trả lời trong Orca');
      for (const place of [0, 0.3, 0.6, 1]) {
        await panel(page).evaluate((box, part) => { box.scrollTop = (box.scrollHeight - box.clientHeight) * part; }, place);
        for (const button of await bar(page).locator('.choice').all()) {
          await expect(button).toBeInViewport({ ratio: 1 });
          expect(await button.evaluate((one) => { const at = one.getBoundingClientRect(); return one.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)); })).toBe(true);
        }
        const [close, box] = [(await page.locator('.detail-bar').boundingBox())!, (await bar(page).boundingBox())!];
        expect(box.y).toBeGreaterThanOrEqual(close.y + close.height - 1.5); // never over 'Đóng'
        if (place === 0) expect(Math.abs(box.y + box.height - height)).toBeLessThan(1); // at the very edge: no line of the text under it
        if (place === 1) expect(Math.abs(box.y - close.y - close.height)).toBeLessThan(2);
      }
    }
  });

  test('a press there: the question stays with what was chosen, the panel keeps its width, and the way back', async ({ page }) => {
    await bed.openBoard(page);
    await open(page, COVER);
    const width = (await panel(page).boundingBox())!.width;
    await bar(page).locator('.choice', { hasText: 'Mâm cơm' }).press('Enter');
    await expect(undo(page)).toBeFocused();
    await expect(bar(page)).toBeHidden();
    await expect(panel(page).locator('.chosen')).toHaveText(chosen('Mâm cơm'));
    await expect(page.locator('#detail-meta')).toContainText('Đang làm');
    expect((await panel(page).boundingBox())!.width).toBe(width);
    await calm(page);
    await page.keyboard.press('Enter');
    await expect(bar(page).locator('.choice').first()).toBeFocused();
    expect(live()).toEqual([]);
  });

  test('several questions: "Gửi" works only when each has its choice, and sends them all at once', async ({ page }) => {
    await bed.openBoard(page);
    await open(page, PRINT);
    await expect(panel(page).getByRole('radiogroup')).toHaveCount(2);
    await expect(panel(page).getByRole('radio')).toHaveCount(5);
    for (const width of [390, 1440]) { // which choices belong to which question is seen by the space between them
      await page.setViewportSize({ width, height: 900 });
      const [first, own, second] = await panel(page).locator('.ask, .choices').evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map((at) => ({ top: at.top, bottom: at.bottom })));
      expect(second!.top - own!.bottom).toBeGreaterThanOrEqual(3 * (own!.top - first!.bottom));
    }
    await expect(panel(page).getByRole('radio', { checked: true })).toHaveCount(0); // the one the bot would take is named, not chosen
    await expect(bar(page)).toContainText('Còn 2 câu chưa chọn.');
    await send(page).click({ force: true });
    await panel(page).locator('.choice', { hasText: 'Cả hai' }).click();
    await expect(bar(page)).toContainText('Còn 1 câu chưa chọn.');
    await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
    await send(page).click({ force: true });
    await page.waitForTimeout(100);
    expect(bed.reached.filter((one) => one.method === 'POST')).toEqual([]);
    await panel(page).locator('.choice', { hasText: 'Gửi hôm nay' }).click();
    await panel(page).locator('.choice', { hasText: 'Đợi sáng thứ Hai' }).click(); // another one after all
    await expect(send(page)).not.toHaveAttribute('aria-disabled', 'true');
    await readNow(page);
    await expect(panel(page).getByRole('radio', { checked: true })).toHaveCount(2);
    await send(page).click();
    await expect(panel(page).locator('.chosen')).toHaveText(chosen('Cả hai; Đợi sáng thứ Hai'));
    await expect(atWork(page).locator('.card', { hasText: PRINT }).locator('.line')).toHaveText(chosen('Cả hai; Đợi sáng thứ Hai'));
    expect(live()).toEqual([[bed.idOf(PRINT), 'e20', [[2], [1]]]]);
    await calm(page);
    await undo(page).click();
    await expect(send(page)).toBeVisible();
    await expect(panel(page).getByRole('radio', { checked: true })).toHaveCount(2); // to be changed, not chosen all over again
    expect(live()).toEqual([]);
  });

  test('several questions with the keyboard only', async ({ page, browserName }) => {
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    await bed.openBoard(page);
    await asks(page, PRINT).locator('.to-answer').press('Enter');
    await expect(panel(page).getByRole('radio')).toHaveCount(5);
    await expect(page.locator('#detail-close')).toBeFocused();
    await page.keyboard.press(tab);
    await expect(panel(page).getByRole('radio').first()).toBeFocused();
    await page.keyboard.press('ArrowDown'); // chooses the next one
    await expect(panel(page).getByRole('radio', { name: /Giấy thường/ })).toBeChecked();
    await expect(panel(page).getByRole('radio', { name: /Giấy thường/ })).toBeFocused();
    await page.keyboard.press(tab);
    await page.keyboard.press('Space');
    await expect(panel(page).getByRole('radio', { name: 'Gửi hôm nay' })).toBeChecked();
    await page.keyboard.press(tab);
    await expect(send(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(undo(page)).toBeFocused();
    expect(live().map(([, , choices]) => choices)).toEqual([[[1], [0]]]);
    await page.keyboard.press('Tab');
    await expect(page.locator('#detail-close')).toBeFocused(); // back into the open card
  });

  test('a new question while the card is open: the buttons are those of the question that is shown, and nothing chosen for the old one is kept', async ({ page }) => {
    await bed.openBoard(page);
    await open(page, PRINT);
    await panel(page).locator('.choice', { hasText: 'Cả hai' }).click();
    // The card is read first, the board later: a new question without its buttons yet.
    inside(PRINT, 'e21', [WHEN, PAPER]);
    let go = () => {};
    bed.hold = { path: '/api/board', until: new Promise((done) => { go = done; }) };
    await page.evaluate(() => history.go(0));
    bed.hold = null;
    go();
    await expect(panel(page)).toContainText('Trả lời trong Orca.');
    await expect(bar(page)).toBeHidden();
    bed.cards.sen = [asking(PRINT, 'e21', [WHEN, PAPER], { id: bed.idOf(PRINT) })];
    await expect.poll(() => shown(PRINT)!.ask!.id).toBe('e21');
    await readNow(page);
    await expect(panel(page).locator('.choice').first()).toHaveText('Gửi hôm nay');
    await expect(bar(page)).toContainText('Còn 2 câu chưa chọn.');
    // And another one while the page stays as it is: the first choice for the last one is not one for this.
    await panel(page).locator('.choice', { hasText: 'Gửi hôm nay' }).click();
    await expect(bar(page)).toContainText('Còn 1 câu chưa chọn.');
    inside(PRINT, 'e22', [PAPER, WHEN]);
    bed.cards.sen = [asking(PRINT, 'e22', [PAPER, WHEN], { id: bed.idOf(PRINT) })];
    await expect.poll(() => shown(PRINT)!.ask!.id).toBe('e22');
    await readNow(page);
    await expect(panel(page).locator('.choice').first()).toHaveText('Giấy mỹ thuật', { timeout: 15_000 }); // the open card is read every 10 seconds
    await expect(bar(page)).toContainText('Còn 2 câu chưa chọn.');
    await expect(panel(page).getByRole('radio', { checked: true })).toHaveCount(0);
  });

  test('a failed press is said there too, over no button', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bed.openBoard(page);
    await open(page, COVER);
    writeFileSync(bed.answersFile, '{');
    await bar(page).locator('.choice').first().click();
    await expect(toast(page)).toHaveClass(/failed/);
    const [message, box] = [(await toast(page).boundingBox())!, (await bar(page).boundingBox())!];
    expect(message.y + message.height <= box.y || message.y >= box.y + box.height).toBe(true);
    await expect(bar(page).locator('.choice')).toHaveCount(2);
  });
});

test.describe('the message of one card while another one is open', () => {
  /** What can be pressed in the open card and lies under the message, or is not in reach by scrolling, wherever the panel is scrolled to. */
  const covered = (page: Page) => page.evaluate(() => {
    const [box, message] = [document.querySelector('#detail')!, document.querySelector('#toast')!.getBoundingClientRect()];
    const all = [...box.querySelectorAll('button, a, .choice, [tabindex="0"]')].filter((one) => (one as HTMLElement).offsetParent !== null);
    const bad = new Set<string>();
    const seen = new Set<Element>();
    const before = box.scrollTop;
    for (let top = 0; ; top += 40) {
      box.scrollTop = top;
      for (const one of all) {
        const at = one.getBoundingClientRect();
        if (at.left < message.right && at.right > message.left && at.top < message.bottom && Math.min(at.bottom, box.getBoundingClientRect().bottom) > message.top + 0.5) bad.add('under it: ' + one.textContent);
        if (one.contains(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2))) seen.add(one);
      }
      if (top >= box.scrollHeight - box.clientHeight) break;
    }
    box.scrollTop = before;
    all.filter((one) => !seen.has(one)).forEach((one) => bad.add('never in reach: ' + one.textContent));
    return { bad: [...bad], pressable: all.length };
  });
  const LINES = Array.from({ length: 60 }, (_, n) => `Dòng ${n + 1}: đã đọc lại.`).join('\n');

  for (const [width, height] of [[360, 640], [390, 844], [860, 900], [1440, 900], [1920, 1080]] as const) {
    test(`${width} px: covers nothing that can be pressed there, with "Hoàn tác" and after it, and stays in reach of the keyboard`, async ({ page, browserName }) => {
      const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
      await page.setViewportSize({ width, height });
      const [one, two] = ['Chọn giấy gói quà', 'Chọn hoa cho bàn tiệc'];
      bed.cards.lan = [
        asking(LONG, 'e40', [WATER]), asking(one, 'e41', [PHO], {}, {}, LINES),
        // 'Gửi' stands at every height of the window in one of these.
        ...[0, 6, 12, 18, 24, 30].map((lines) => asking(`${two} ${lines}`, `e${lines + 50}`, [PAPER, WHEN], {}, {}, LINES.split('\n').slice(0, lines + 1).join('\n'))),
      ];
      await expect.poll(() => bed.board.snapshot().bots[2]!.items.length).toBe(8);
      const clear = async (title: string) => {
        await open(page, title);
        await expect(toast(page)).toHaveClass(/on/);
        await expect(toast(page)).toBeInViewport({ ratio: 1 });
        await expect.poll(async () => [title, (await covered(page)).bad]).toEqual([title, []]);
        expect((await covered(page)).pressable).toBeGreaterThan(4);
        const [message, box] = [(await toast(page).boundingBox())!, (await panel(page).boundingBox())!];
        expect([title, message.x + message.width <= box.x || message.y >= box.y + box.height - 0.5]).toEqual([title, true]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (width <= 640) await page.locator('#detail-close').click();
      };
      const titles = [LONG, one, `${two} 0`, `${two} 6`, `${two} 12`, `${two} 18`, `${two} 24`, `${two} 30`];
      // One round for each message: the page is asked anew, so that none is gone before the end.
      for (const part of [titles.slice(0, 4), titles.slice(4)]) {
        await bed.openBoard(page);
        await choice(page, COVER, 'Mâm cơm').click();
        await expect(undo(page)).toBeVisible();
        for (const title of part) await clear(title);
        await calm(page);
        await undo(page).click();
        await expect(page.locator('#toast-text')).toHaveText(`Đã hoàn tác câu trả lời cho “${COVER}”.`);
        for (const title of part) await clear(title);
        if (width > 640) await page.locator('#detail-close').click();
      }
      // With the keyboard, from the open card on.
      await choice(page, COVER, 'Mâm cơm').click();
      await expect(undo(page)).toBeVisible();
      await open(page, PRINT);
      await expect(page.locator('#detail-close')).toBeFocused();
      for (let n = 0; n < 12 && !(await undo(page).evaluate((node) => node === document.activeElement)); n += 1) await page.keyboard.press(tab);
      await expect(undo(page)).toBeFocused();
      await calm(page);
      await page.keyboard.press('Enter');
      await expect.poll(live).toEqual([]);
    });
  }

  for (const state of ['no message', 'a message standing', 'a message that went while a card was open just before'] as const) {
    test(`390 px, ${state}: a press right after a card was opened counts`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      bed.cards.lan = [asking(LONG, 'e40', [PHO])];
      await expect.poll(() => shown(LONG)?.status).toBe('needs_you');
      await bed.openBoard(page);
      if (state !== 'no message') {
        await choice(page, COVER, 'Mâm cơm').click();
        await expect(undo(page)).toBeVisible();
        await calm(page);
      }
      if (state.startsWith('a message that went')) await open(page, PRINT);
      // In the page itself: from here every step has to come well within the half second.
      const took = await page.evaluate(async ({ title, wait }) => {
        const until = async (is: () => unknown) => { while (!is()) await new Promise((done) => requestAnimationFrame(done)); };
        const click = (node: Element) => node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: 5, clientY: 5 }));
        const detail = document.querySelector<HTMLElement>('#detail')!;
        if (wait) {
          await until(() => !document.querySelector('#toast.on'));
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        }
        const from = performance.now();
        if (wait) {
          click(document.querySelector('#detail-close')!);
          await until(() => detail.hidden);
        }
        click([...document.querySelectorAll('.owner .card')].find((one) => one.textContent!.includes(title))!.querySelector('.open')!);
        await until(() => document.querySelector<HTMLElement>('#detail-answer .choice')?.offsetParent);
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        click(document.querySelector('#detail-answer .choice')!);
        return performance.now() - from;
      }, { title: LONG, wait: state.startsWith('a message that went') });
      expect(took).toBeLessThan(450);
      await expect.poll(() => live().map(([, ask, choices]) => [ask, choices])).toContainEqual(['e40', [[0]]]);
    });
  }

  test('on a phone the buttons move when it goes: a press just then is not taken for another choice, the next one is', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 640 });
    bed.cards.lan = [asking(LONG, 'e40', [PHO], {}, {}, LINES)];
    await expect.poll(() => shown(LONG)?.status).toBe('needs_you');
    await bed.openBoard(page);
    await choice(page, COVER, 'Mâm cơm').click();
    await expect(undo(page)).toBeVisible();
    await open(page, LONG);
    const before = (await bar(page).boundingBox())!.y;
    await page.evaluate(() => {
      new MutationObserver((_, watch) => {
        if (document.querySelector('#toast.on')) return;
        watch.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const button = document.querySelector('#detail-answer .choice')!;
          button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
          document.body.dataset.pressed = 'yes';
        }));
      }).observe(document.querySelector('#toast')!, { attributes: true });
    });
    await expect(page.locator('body')).toHaveAttribute('data-pressed', 'yes', { timeout: 15_000 });
    await calm(page);
    expect(live()).toHaveLength(1); // the one for the other card
    expect((await bar(page).boundingBox())!.y).toBeGreaterThan(before + 30);
    await bar(page).locator('.choice', { hasText: 'Tô phở' }).click();
    await expect.poll(() => live().length).toBe(2);
  });
});

test.describe('sizes and colours', () => {
  for (const [width, height] of [[360, 740], [390, 844], [860, 900], [1440, 900], [1920, 1080]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${width} px, ${scheme}: the longest label and hint are whole, nothing scrolls sideways, buttons for a finger, no violation`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE });
        const page = await context.newPage();
        const several = 'Lịch tưới và loại phân cho cả vườn trong ba tháng tới, kèm người trông vườn khi cả nhà đi vắng';
        bed.cards.lan = [asking(LONG, 'e40', [WATER]), asking(several, 'e50', [WATER, WATER])];
        await expect.poll(() => bed.board.snapshot().bots[2]!.items.length).toBe(2);
        const check = async (what: string) => {
          expect([what, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)]).toEqual([what, true]);
          const bad = await page.locator('#board *:visible, #toast.on *:visible, #detail *:visible').evaluateAll((all) => all
            .filter((node) => !node.matches('.said') && (node.getBoundingClientRect().right > innerWidth + 0.5 || node.getBoundingClientRect().left < -0.5)).length);
          expect([what, bad]).toEqual([what, 0]);
          const cut = await page.locator('.choice:visible, .choice *:visible, .answer:visible, .asks .card:has(.choice) .line, .missed:visible').evaluateAll((all) => all
            .filter((node) => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline').length);
          expect([what, cut]).toEqual([what, 0]);
          const low = await page.locator('.choice:visible, .send:visible, .to-answer:visible, #toast-button:visible').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
          for (const px of low) expect(px).toBeGreaterThanOrEqual(width <= 640 ? 44 : 34);
          expect([what, await violations(page)]).toEqual([what, []]);
        };
        try {
          await bed.openBoard(page);
          await expect(choice(page, LONG, LABEL).first()).toContainText(HINT);
          await check('cards');
          await open(page, LONG);
          await expect(bar(page).locator('.choice')).toHaveCount(3);
          await check('panel');
          await open(page, several).catch(() => undefined);
          if (width <= 640) {
            await page.locator('#detail-close').click();
            await open(page, several);
          }
          await panel(page).locator('.choice', { hasText: 'Giữ lịch cũ' }).first().click();
          await check('panel, several');
          await page.locator('#detail-close').click();
          await choice(page, LONG, LABEL).first().click();
          await expect(undo(page)).toBeVisible();
          await expect(atWork(page).locator('.card', { hasText: LONG }).locator('.line')).toHaveText(chosen(LABEL));
          await check('undo');
          bed.clock = NOW + 21 * MINUTE;
          await expect.poll(() => shown(LONG)!.status).toBe('needs_you');
          await readNow(page);
          await expect(asks(page, LONG).locator('.missed')).toBeVisible();
          await check('missed');
        } finally {
          await context.close();
        }
      });
    }
  }

  // The pictures in docs/ui/giao-ban/. Not a check: it runs only when asked to,
  // GIAO_BAN_PICTURES=docs/ui/giao-ban npx playwright test tests/ui/giao-ban-answers.spec.ts -g pictures
  test('pictures of the questions, for the docs', async ({ browser }) => {
    const folder = process.env.GIAO_BAN_PICTURES;
    test.skip(!folder, 'only when GIAO_BAN_PICTURES names a folder');
    test.setTimeout(300_000);
    for (const [width, height] of [[390, 844], [1440, 900], [1920, 1080]] as const) {
      for (const scheme of ['light', 'dark'] as const) {
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, timezoneId: ZONE });
        const page = await context.newPage();
        const shot = async (name: string, fullPage = false) => {
          await page.mouse.move(0, 0);
          await page.evaluate(() => (document.activeElement as HTMLElement).blur());
          await page.screenshot({ path: path.join(folder!, `answer-${name}-${width}-${scheme}.png`), fullPage });
        };
        rmSync(bed.answersFile, { force: true });
        bed.clock = NOW;
        bed.cards = morning();
        await expect.poll(() => [shown(COVER)?.id, shown(COVER)?.status]).toEqual([bed.idOf(COVER), 'needs_you']);
        await bed.openBoard(page);
        await shot('cards', true);
        await open(page, COVER);
        await expect(bar(page)).toBeVisible();
        await shot('panel-one');
        await page.locator('#detail-close').click();
        await open(page, PRINT);
        await panel(page).locator('.choice', { hasText: 'Giấy thường' }).click();
        await shot('panel-several');
        await page.locator('#detail-close').click();
        await choice(page, COVER, 'Tô phở').click();
        await expect(undo(page)).toBeVisible();
        await shot('undo', true);
        bed.clock = NOW + 21 * MINUTE;
        await expect.poll(() => shown(COVER)!.status).toBe('needs_you');
        await bed.openBoard(page);
        await page.reload();
        await expect(asks(page, COVER).locator('.missed')).toBeVisible();
        await shot('missed', true);
        await context.close();
      }
    }
  });
});

test.describe('another web page cannot answer', () => {
  let other: OtherPage;
  test.beforeEach(async () => {
    other = new OtherPage(bed);
    await other.start();
  });
  test.afterEach(() => other.stop());

  for (const place of OtherPage.PLACES) {
    test(`at ${place[0]}: fetch with and without no-cors, JSON, a form, a beacon, a page without an origin, an image: nothing is written`, async ({ browser }) => {
      const press = { bot: bed.board.snapshot().bots[0]!.key, id: bed.idOf(COVER), ask: 'e10', choices: [[1]] };
      const { page, board } = await other.triesAll(browser, place, '/api/answer', press);
      try {
        expect(existsSync(bed.answersFile)).toBe(false);
        expect(shown(COVER)!.status).toBe('needs_you');
        // The board's own page, in the same browser and at the same address, can.
        await page.goto(board);
        await choice(page, COVER, 'Mâm cơm').click();
        await expect(atWork(page).locator('.card', { hasText: COVER })).toBeVisible();
        expect(live()).toEqual([[press.id, press.ask, press.choices]]);
      } finally {
        await page.context().close();
      }
    });
  }
});
