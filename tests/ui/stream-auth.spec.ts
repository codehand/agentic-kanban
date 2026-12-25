/**
 * stream-auth.spec.ts — the web UI's live update stream is authenticated.
 *
 * GET /api/stream requires the bearer token. EventSource cannot send request
 * headers, so api.js reads the stream with fetch(). These tests pin, inside a
 * real browser page:
 *   1. the stream request carries `Authorization: Bearer <token>` and nothing
 *      token-like in its URL;
 *   2. the page reconnects after the stream drops (honouring `retry:`), and
 *      events delivered on the new connection still reach the board;
 *   3. a 401 is not retried.
 *
 * Mocked mode only: ds-server serves design-system/ and /api/* is routed.
 */
import { test, expect, type Page } from '@playwright/test';
import { startDsServer, seedToken, type DsServer } from './ds-server';

const PROJECT = 'opf-hub';
const TOKEN = 'stream-spec-token';

let server: DsServer;

test.beforeAll(async () => {
  server = await startDsServer();
});

test.afterAll(async () => {
  await server.close();
});

async function mockBoardApi(page: Page, tasks: Array<Record<string, unknown>>): Promise<void> {
  await seedToken(page, TOKEN);
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ projects: [{ id: 'p1', slug: PROJECT, name: PROJECT }] }),
    }),
  );
  await page.route('**/api/tasks?*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tasks }) }),
  );
}

const isStream = (url: URL): boolean => url.pathname.endsWith('/api/stream');

test.describe('Live update stream — authenticated (web UI)', () => {
  test('stream request sends the bearer token in the Authorization header, never in the URL', async ({ page }) => {
    await mockBoardApi(page, []);
    const seen: Array<{ url: string; authorization: string | undefined }> = [];
    await page.route(isStream, async (route) => {
      const req = route.request();
      seen.push({ url: req.url(), authorization: (await req.allHeaders())['authorization'] });
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
        body: 'retry: 600000\n\nevent: connected\ndata: {}\n\n',
      });
    });

    await page.goto(server.url(`${PROJECT}/index.html`));
    await expect.poll(() => seen.length, { timeout: 10_000 }).toBeGreaterThan(0);

    for (const s of seen) {
      expect(s.authorization).toBe(`Bearer ${TOKEN}`);
      expect(new URL(s.url).search).toBe('');
      expect(s.url).not.toContain(TOKEN);
    }
  });

  test('reconnects after the stream drops and keeps delivering events to the board', async ({ page }) => {
    const key = 'STREAM-RECONNECT-1';
    const tasks: Array<Record<string, unknown>> = [];
    await mockBoardApi(page, tasks);

    let connections = 0;
    await page.route(isStream, async (route) => {
      connections += 1;
      if (connections === 1) {
        // First connection: greeted, then the body ends (= dropped). A short
        // retry tells the page to reconnect quickly.
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
          body: 'retry: 100\n\nevent: connected\ndata: {}\n\n',
        });
        return;
      }
      // Later connections: deliver the event, then stay quiet for the test.
      tasks.length = 0;
      tasks.push({ key, title: 'after reconnect', state: 'TODO', updated_at: new Date().toISOString() });
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
        body:
          'retry: 600000\n\nevent: connected\ndata: {}\n\n' +
          `event: created\ndata: ${JSON.stringify({ project: PROJECT, key, title: 'after reconnect' })}\n\n`,
      });
    });

    await page.goto(server.url(`${PROJECT}/index.html`));
    await expect(page.locator('#col-todo').getByText(key)).toBeVisible({ timeout: 10_000 });
    expect(connections).toBeGreaterThanOrEqual(2);
  });

  test('a 401 on the stream is not retried', async ({ page }) => {
    await mockBoardApi(page, []);
    let connections = 0;
    await page.route(isStream, async (route) => {
      connections += 1;
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Invalid or revoked token' }),
      });
    });

    await page.goto(server.url(`${PROJECT}/index.html`));
    await expect.poll(() => connections, { timeout: 10_000 }).toBe(1);
    // Well past the default 3 s reconnect delay: still exactly one attempt.
    await page.waitForTimeout(4_000);
    expect(connections).toBe(1);
    const closed = await page.evaluate(
      () => (window as unknown as { __kanban_sse?: { readyState: number } }).__kanban_sse?.readyState,
    );
    expect(closed).toBe(2);
  });
});
