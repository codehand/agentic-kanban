/**
 * stream-reconnect.spec.ts — after the live update stream drops and comes
 * back, the web UI reloads its data.
 *
 * Events sent while a client was disconnected are not replayed, so a
 * reconnect alone must refresh the board and the "Awaiting You" badge — even
 * when no event arrives on the new connection. The first connection of a page
 * load must not cause an extra reload.
 *
 * Mocked mode only: ds-server serves design-system/ and /api/* is routed.
 */
import { test, expect, type Page } from '@playwright/test';
import { startDsServer, seedToken, type DsServer } from './ds-server';

const PROJECT = 'opf-hub';
const QUIET_STREAM = 'retry: 600000\n\nevent: connected\ndata: {}\n\n';

let server: DsServer;

test.beforeAll(async () => {
  server = await startDsServer();
});

test.afterAll(async () => {
  await server.close();
});

interface Mock {
  tasks: Array<Record<string, unknown>>;
  /** GET /api/tasks requests seen, split by whether they carry a state filter. */
  boardLoads: number;
  badgeLoads: number;
  streams: number;
}

async function mockApi(page: Page, streamBody: (connection: number, m: Mock) => string): Promise<Mock> {
  const m: Mock = { tasks: [], boardLoads: 0, badgeLoads: 0, streams: 0 };
  await seedToken(page);
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ projects: [{ id: 'p1', slug: PROJECT, name: PROJECT }] }),
    }),
  );
  await page.route('**/api/tasks?*', (route) => {
    const filtered = new URL(route.request().url()).searchParams.has('state');
    if (filtered) m.badgeLoads += 1;
    else m.boardLoads += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ tasks: filtered ? m.tasks.filter((t) => t.state === 'JUDGE_PASSED') : m.tasks }),
    });
  });
  await page.route(
    (url) => url.pathname.endsWith('/api/stream'),
    (route) => {
      m.streams += 1;
      return route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
        body: streamBody(m.streams, m),
      });
    },
  );
  return m;
}

test.describe('Live update stream — reload after reconnect (web UI)', () => {
  test('board and badge reload when the stream reconnects, without any event on the new connection', async ({ page }) => {
    const key = 'MISSED-1';
    const m = await mockApi(page, (connection, mock) => {
      if (connection === 1) {
        // First connection: greeted, then dropped. A short retry asks the page to reconnect quickly.
        return 'retry: 200\n\nevent: connected\ndata: {}\n\n';
      }
      // While the page was disconnected a task reached the human gate; its
      // events are gone. The new connection only greets.
      mock.tasks = [{ key, title: 'changed while disconnected', state: 'JUDGE_PASSED', updated_at: new Date().toISOString() }];
      return QUIET_STREAM;
    });

    await page.goto(server.url(`${PROJECT}/index.html`));

    await expect(page.locator('#col-judge_passed').getByText(key)).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('#rail-awaiting')).toHaveText('1');
    expect(m.streams).toBeGreaterThanOrEqual(2);
    // No toast: nothing specific was announced.
    await expect(page.locator('#toast')).toBeHidden();
  });

  test('the first connection of a page load does not trigger an extra reload', async ({ page }) => {
    const m = await mockApi(page, () => QUIET_STREAM);

    await page.goto(server.url(`${PROJECT}/index.html`));
    await expect(page.locator('#board-empty')).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => m.streams).toBe(1);
    await page.waitForTimeout(1_000);

    expect(m.boardLoads).toBe(1);
    expect(m.badgeLoads).toBe(1);
  });
});
