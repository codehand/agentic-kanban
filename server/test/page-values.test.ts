/**
 * page-values.test.ts — values are shown on the pages of the web UI as text.
 *
 * Each test fetches a page and its scripts from a running server and runs them
 * with a small stand-in for the DOM that records the HTML the page builds. The
 * tests/ui specs cover the same pages in a real browser, but not in CI.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { Server } from 'node:http'
import { createContext, runInContext } from 'node:vm'
import { openMemoryDb, type Db } from '../src/db/connection.js'
import { runMigrations } from '../src/db/migrate.js'
import { createHttpServer } from '../src/http/server.js'
import { listenLocal } from './listen-local.js'

/** Holds every character that means something in HTML or in an attribute. */
const VALUE = `<i title="a">b</i>'&"`

let db: Db
let server: Server
let baseUrl: string

beforeAll(async () => {
  db = openMemoryDb()
  runMigrations(db)
  server = createHttpServer(db)
  baseUrl = await listenLocal(server)
})

afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()))
  db.close()
})

/** Stand-in for a DOM element: remembers its text and the HTML put into it. */
class FakeElement {
  [key: string]: unknown
  dataset: Record<string, string> = {}
  style = {}
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false }
  lastElementChild?: FakeElement
  private html = ''
  private text = ''
  get innerHTML(): string { return this.html }
  set innerHTML(html: string) { this.html = html; this.lastElementChild = new FakeElement() }
  get textContent(): string { return this.text }
  set textContent(value: unknown) {
    this.text = String(value)
    // What a browser gives back for a text node: quotes are left as they are.
    this.html = this.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  insertAdjacentHTML(_where: string, html: string): void { this.html += html }
  appendChild(child: FakeElement): FakeElement { this.children.push(child); return child }
  children: FakeElement[] = []
  parentNode = { insertBefore() {} }
  setAttribute(): void {}
  getAttribute(): null { return null }
  addEventListener(): void {}
  querySelector(): null { return null }
  querySelectorAll(): never[] { return [] }
  contains(): boolean { return false }
}

interface Page { byId: (id: string) => FakeElement; body: FakeElement }

/** Load `url` from the server and run its scripts, with `data` as the API's answers. */
async function open(url: string, data: { projects: unknown[]; tasks?: unknown[] }): Promise<Page> {
  const { pathname, search } = new URL(url, baseUrl)
  const html = await (await fetch(`${baseUrl}${url}`)).text()

  const elements = new Map<string, FakeElement>()
  const byId = (id: string): FakeElement => {
    if (!elements.has(id)) elements.set(id, new FakeElement())
    return elements.get(id)!
  }
  const body = new FakeElement()
  const answers: Record<string, unknown> = {
    listProjects: { projects: data.projects },
    listTasks: { tasks: data.tasks ?? [] },
  }
  const window: Record<string, unknown> = {
    document: {
      body, documentElement: new FakeElement(), readyState: 'complete', getElementById: byId,
      createElement: () => new FakeElement(),
      addEventListener() {}, querySelector: () => new FakeElement(), querySelectorAll: () => [],
    },
    location: { pathname, search, hash: '', origin: baseUrl, replace() {} },
    history: { replaceState() {} },
    localStorage: { getItem: () => 'a-token', setItem() {}, removeItem() {} },
    __kanban_api: Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, async () => answer])),
    addEventListener() {}, setTimeout() {}, setInterval() {}, clearTimeout() {}, clearInterval() {},
    MutationObserver: class { observe() {} },
    URL, URLSearchParams, console,
  }
  window.window = window
  const context = createContext(window)

  for (const [, src, inline] of html.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)) {
    // Not run: the API client (answered above) and scripts of other hosts.
    if (src && (!src.startsWith('/') || src === '/api.js' || src === '/theme.js')) continue
    const code = src ? await (await fetch(`${baseUrl}${src}`)).text() : inline!
    if (code.includes('tailwind.config')) continue
    runInContext(code, context)
  }
  await new Promise((done) => setTimeout(done, 20)) // the answers of the API are promises
  return { byId, body }
}

describe('values are shown on the pages as text', () => {
  it('the project name of the address, in the side bar', async () => {
    const page = await open(`/${encodeURIComponent('<i title="a">b')}/projects.html`, { projects: [] })
    expect(page.byId('rail').innerHTML).toContain('aria-label="Switch project: &lt;i title=&quot;a&quot;&gt;b"')
    expect(page.byId('rail').innerHTML).not.toContain('<i title')
  })

  it('the key of a task that was just created', async () => {
    const page = await open(`/demo/new-task.html?created=${encodeURIComponent(VALUE)}`, { projects: [{ slug: 'demo' }] })
    const toast = page.body.children.at(-1)!
    expect(toast.innerHTML).not.toContain('<i title')
    expect(toast.lastElementChild!.textContent).toBe(`Task ${VALUE} created.`)
  })

  it('the names on the page of projects', async () => {
    const page = await open('/demo/projects.html', { projects: [{ slug: 'demo', name: VALUE }, { slug: VALUE, name: 'x' }] })
    const grid = page.byId('projects-grid').innerHTML
    expect(grid.match(/&lt;i title="a"&gt;b&lt;\/i&gt;/g)).toHaveLength(2)
    expect(grid).not.toContain('<i title')
  })

  it('the key of a card on the board', async () => {
    const page = await open('/demo/index.html', { projects: [{ slug: 'demo' }], tasks: [{ key: VALUE, title: 'T', state: 'TODO' }] })
    const card = page.byId('col-todo').innerHTML
    expect(card).toContain(' data-key="&lt;i title=&quot;a&quot;&gt;b&lt;/i&gt;&#39;&amp;&quot;"')
    // The handler is the same text for every card: no value is part of it.
    expect(card.match(/<article[^>]* onclick="([^"]*)"/)![1]).toBe('window.__openDrawer(this.dataset.project, this.dataset.key)')
  })
})

describe('every response', () => {
  it.each(['/index.html', '/api/projects', '/mcp', '/healthz', '/missing.txt', '/%'])('%s: type not guessed, not framed', async (path) => {
    const res = await fetch(`${baseUrl}${path}`)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })
})
