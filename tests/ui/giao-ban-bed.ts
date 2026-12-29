/**
 * giao-ban-bed.ts — what the page specs of the two doors that write share: the
 * real page, server, board and files over a made-up source, a clock that the
 * test sets, and another web page that tries to press in the owner's place.
 *
 * All names, titles and host names are invented. The clock and the time zone
 * are fixed.
 */
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnswers } from '../../server/src/giao-ban/answers';
import { createBoard, type Board } from '../../server/src/giao-ban/board';
import { createDetail } from '../../server/src/giao-ban/detail';
import { startBoardServer } from '../../server/src/giao-ban/http';
import { createSeen } from '../../server/src/giao-ban/seen';
import { SourceError, type SourceBot, type SourceDetail, type SourceItem } from '../../server/src/giao-ban/source';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../giao-ban');
export const MINUTE = 60_000;
export const ZONE = 'Asia/Ho_Chi_Minh';
process.env.TZ = ZONE;
/** Tuesday 29 December 2026, 10:05, for the board and for every page. */
export const NOW = new Date(2026, 11, 29, 10, 5).getTime();
export const FULL = 'may-ban.example.ts.net'; // a made-up name of this Mac in a made-up tailnet
const EVIL = 'trang-la.example';

const MAI: SourceBot = { id: 'mai', name: 'Mai', machine: null };
const SEN: SourceBot = { id: 'sen', name: 'Sen', machine: null };
const LAN: SourceBot = { id: 'lan', name: 'Lan Anh', machine: { name: 'Máy phụ', on: 'may-phu' } };

let serial = 0;
export function card(title: string, over: Partial<SourceItem> = {}): SourceItem {
  serial += 1;
  return {
    id: `item-${serial}`, number: 100 + serial, title, status: 'planned', line: null, project: null, repos: [], workers: [],
    note: null, wakes: [], report: false, ask: null, updatedAt: NOW - serial * MINUTE, closedAt: null, ...over,
  };
}
export const report = (title: string, over: Partial<SourceItem> = {}) => card(title, { status: 'needs_you', report: true, ...over });

export class Bed {
  readonly dir = mkdtempSync(path.join(tmpdir(), 'giao-ban-ui-'));
  readonly seenFile = path.join(this.dir, 'seen.json');
  readonly answersFile = path.join(this.dir, 'answers.json');
  /** What Orca holds, by the id of the bot; an error is a read that fails. */
  cards: Record<string, SourceItem[] | Error> = {};
  /** What is inside a card, by its title. */
  inside = new Map<string, Partial<SourceDetail>>();
  /** The clock of the board. That of the pages stands at NOW. */
  clock = NOW;
  board!: Board;
  server!: Server;
  port = 0;
  /** Set by a test: the server holds its answers of an address back until this is done. */
  hold: { path: string; until: Promise<void> } | null = null;
  /** Every request that reached the board's server. */
  reached: { method: string; path: string; host: string; origin: string | undefined; status: number }[] = [];

  constructor() { serial = 0; }

  get baseUrl(): string { return `http://127.0.0.1:${this.port}`; }
  all(): SourceItem[] { return Object.values(this.cards).flatMap((list) => (list instanceof Error ? [] : list)); }
  idOf(title: string): string { return this.all().find((one) => one.title === title)!.id; }

  async start(at = 0): Promise<void> {
    const source = {
      listBots: async () => ({ bots: [MAI, SEN, LAN], away: [] }),
      listItems: async (bot: SourceBot) => {
        const mine = this.cards[bot.id] ?? [];
        if (mine instanceof Error) throw mine;
        return mine;
      },
    };
    this.board = createBoard({
      source, seen: createSeen({ file: this.seenFile }), answers: createAnswers({ file: this.answersFile }), pollMs: 20, staleAfterMs: 60 * MINUTE, now: () => this.clock,
    });
    this.board.start();
    const detail = createDetail({
      board: { find: (...args) => this.board.find(...args), lookup: (...args) => this.board.lookup(...args) },
      source: {
        showItem: async (_bot, id) => ({
          doneMeans: 'Chủ bấm Đã xem', description: null, asks: false, report: null, questionLine: null, wait: null, wakes: [],
          prs: [], urls: [], files: [], cards: [], workers: [], events: [], eventsCut: false, ...this.inside.get(this.all().find((one) => one.id === id)?.title ?? ''),
        }),
        showNumbered: async () => null,
        showWorker: async () => { throw new SourceError('failed', 'made up'); },
        readWorker: async () => { throw new SourceError('failed', 'made up'); },
      },
      now: () => this.clock,
      freshMs: 0,
    });
    this.server = await startBoardServer({
      port: at, webDir: WEB_DIR, snapshot: () => this.board.snapshot(), detail, extraHosts: [FULL],
      seen: { cards: () => this.board.seenCards(), mark: (...args) => this.board.mark(...args) },
      answers: { given: () => this.board.givenAnswers(), answer: (...args) => this.board.answer(...args) },
    });
    const [answer] = this.server.listeners('request') as ((req: unknown, res: unknown) => void)[];
    this.server.removeAllListeners('request');
    this.server.on('request', (req, res) => {
      res.on('finish', () => this.reached.push({ method: req.method!, path: req.url!.split('?')[0]!, host: req.headers.host ?? '', origin: req.headers.origin, status: res.statusCode }));
      if (this.hold && req.url!.startsWith(this.hold.path)) {
        // The answer is made now and given later.
        const end = res.end.bind(res);
        const { until } = this.hold;
        res.end = ((...given: unknown[]) => { void until.then(() => (end as (...all: unknown[]) => void)(...given)); return res; }) as typeof res.end;
      }
      answer!(req, res);
    });
    this.port = (this.server.address() as AddressInfo).port;
    await expect.poll(() => this.board.snapshot().state).toBe('ok');
  }

  async stop(): Promise<void> {
    this.board.stop();
    await closed(this.server);
  }
  async remove(): Promise<void> {
    await this.stop();
    rmSync(this.dir, { recursive: true, force: true });
  }

  async openBoard(page: Page, view: '' | '#bot' | '#project' = ''): Promise<void> {
    await standStill(page.context());
    await page.goto(this.baseUrl + '/' + view);
    await expect(page.locator('.cols, .list')).toBeVisible();
  }
}

async function closed(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

/** Only `Date` stands still; the timers run. */
async function standStill(context: BrowserContext): Promise<BrowserContext> {
  await context.addInitScript((now) => {
    const Real = Date;
    window.Date = class extends Real {
      constructor(...given: unknown[]) { super(...((given.length > 0 ? given : [now]) as [number])); }
      static now() { return now; }
    } as DateConstructor;
  }, NOW);
  return context;
}

export const readNow = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
export const focusIn = (page: Page) => page.evaluate(() => document.activeElement!.getAttribute('aria-label') ?? document.activeElement!.id + document.activeElement!.textContent!.slice(0, 60));
/** So long after a card has moved, another press on the same place is taken for the second half of a double one. */
export const calm = (page: Page) => page.waitForTimeout(550);

export async function violations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).options({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }).analyze();
  return results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

// ---- another web page, open in the same browser ----

/** The other page, and what stands in for the names: the browser asks it for every made-up host, and it goes to the board or to the other page. */
export class OtherPage {
  private readonly evil = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Trang lạ</title><p>Một trang web khác');
  });
  private readonly proxy: Server;

  constructor(private readonly bed: Bed) {
    this.proxy = createServer((req, res) => {
      const url = new URL(req.url!);
      const to = url.hostname === EVIL || url.port === String(portOf(this.evil)) ? portOf(this.evil) : url.hostname === FULL || url.port === String(bed.port) ? bed.port : null;
      if (to === null) { res.writeHead(502); res.end(); return; }
      const on = httpRequest({ host: '127.0.0.1', port: to, method: req.method, path: url.pathname + url.search, headers: { ...req.headers, host: url.host } }, (back) => {
        res.writeHead(back.statusCode!, back.headers);
        back.pipe(res);
      });
      on.on('error', () => res.destroy());
      req.pipe(on);
    });
  }

  async start(): Promise<void> {
    for (const one of [this.evil, this.proxy]) await new Promise<void>((done) => one.listen(0, '127.0.0.1', done));
  }
  async stop(): Promise<void> {
    for (const one of [this.evil, this.proxy]) await closed(one);
  }

  /** From where the other page tries, and under which address of the board. */
  static readonly PLACES = [
    ['127.0.0.1, from another port of this Mac', 'local', 'port'],
    ['127.0.0.1, from another site', 'local', 'site'],
    ['the name in the tailnet, from another site', 'name', 'site'],
  ] as const;

  /**
   * The other page tries everything a page can do to send `press` to a door
   * of the board. The browser asked first and was told no, it may not read an
   * answer, and what came to the board all the same was refused.
   * Gives back that page, and the address of the board, to go on with.
   */
  async triesAll(browser: Browser, [, target, from]: (typeof OtherPage.PLACES)[number], door: string, press: Record<string, unknown>): Promise<{ page: Page; board: string }> {
    const context = await browser.newContext({ proxy: { server: `http://127.0.0.1:${portOf(this.proxy)}` }, timezoneId: ZONE });
    const page = await (await standStill(context)).newPage();
    const board = target === 'local' ? this.bed.baseUrl : `http://${FULL}`;
    await page.goto(from === 'port' ? `http://127.0.0.1:${portOf(this.evil)}/` : `http://${EVIL}/`);
    await expect(page).toHaveTitle('Trang lạ');
    this.bed.reached = [];
    const outcome = await attack(page, board + door, press);
    expect(outcome.json).toBe('TypeError'); // the browser asked, and the answer was no
    expect(outcome.plain).toBe('TypeError'); // it may not read the answer
    // The requests did come to the board, which refused them: not the browser alone kept them away.
    const { reached } = this.bed;
    const posts = reached.filter((one) => one.method === 'POST');
    expect(posts.length).toBeGreaterThanOrEqual(5);
    expect(posts.every((one) => one.path === door && one.status === 403 && one.origin !== board)).toBe(true);
    expect(reached.filter((one) => one.method !== 'POST').map((one) => one.status).filter((status) => status !== 405)).toEqual([]);
    expect(reached.some((one) => one.method === 'OPTIONS')).toBe(true);
    return { page, board };
  }
}

const portOf = (one: Server) => (one.address() as AddressInfo).port;

/** The other page tries everything a page can do. What it is told matters less than what the board has saved. */
async function attack(page: Page, target: string, press: Record<string, unknown>): Promise<Record<string, string>> {
  return page.evaluate(async ({ target, press }) => {
    const body = JSON.stringify(press);
    const outcome: Record<string, string> = {};
    const attempt = async (name: string, init: RequestInit) => {
      try {
        const res = await fetch(target, { method: 'POST', body, signal: AbortSignal.timeout(5000), ...init });
        outcome[name] = `${res.type} ${res.status}`;
      } catch (err) {
        outcome[name] = (err as Error).name;
      }
    };
    await attempt('plain', {});
    await attempt('no-cors', { mode: 'no-cors' });
    await attempt('no-cors text/plain', { mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, credentials: 'include' });
    await attempt('no-cors json', { mode: 'no-cors', headers: { 'Content-Type': 'application/json' } }); // the browser drops this type
    await attempt('json', { headers: { 'Content-Type': 'application/json' } }); // the browser asks first (OPTIONS)
    navigator.sendBeacon(target, new Blob([body], { type: 'text/plain' }));
    const frame = (name: string) => {
      const node = document.body.appendChild(document.createElement('iframe'));
      node.name = name;
      return node;
    };
    // A form whose text/plain body reads as JSON.
    const into = frame('form');
    const form = document.body.appendChild(document.createElement('form'));
    Object.assign(form, { method: 'POST', enctype: 'text/plain', action: target, target: 'form' });
    const field = form.appendChild(document.createElement('input'));
    field.name = body.slice(0, -1) + ',"x":"';
    field.value = '"}';
    const loaded = new Promise((done) => { into.addEventListener('load', done); setTimeout(done, 1500); });
    form.submit();
    await loaded;
    // The same from a page without an origin ("Origin: null").
    const sandbox = frame('sandbox');
    sandbox.setAttribute('sandbox', 'allow-scripts allow-forms');
    sandbox.srcdoc = `<script>fetch(${JSON.stringify(target)}, { method: 'POST', mode: 'no-cors', body: ${JSON.stringify(body)} }).finally(() => parent.postMessage('done', '*'))</${'script'}>`;
    await new Promise((done) => { addEventListener('message', done); setTimeout(done, 1500); });
    // GET, by an image and by a frame.
    const query = '?' + new URLSearchParams(Object.entries(press).map(([name, value]) => [name, String(value)]));
    await new Promise((done) => {
      const image = new Image();
      image.onload = image.onerror = done;
      setTimeout(done, 1500);
      image.src = target + query;
    });
    frame('get').src = target + query;
    await new Promise((done) => setTimeout(done, 300));
    return outcome;
  }, { target, press });
}
