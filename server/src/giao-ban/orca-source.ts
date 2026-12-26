/**
 * orca-source.ts — read the bots and their items from the Orca command line.
 *
 * Only two commands are ever run, both of them reads:
 *
 *   orca bot list --json
 *   orca bot item list --bot <name> --all --limit 100 --json
 *        [--environment <machine>] [--cursor <c>]
 *
 * Arguments go straight to the program (no shell), so names with spaces or
 * quotes are safe. Every command has a time limit; a command that passes it is
 * killed together with anything it started. Orca's data files are never read.
 *
 * The item list comes newest change first, with the bot's totals per status.
 * Reading stops as soon as every open item has been seen and the rows are
 * older than the board's window for closed items, so a long history of closed
 * items is not read again on every poll.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import {
  SourceError,
  type BoardSource,
  type SourceBot,
  type SourceItem,
  type SourceMachine,
  type SourceRoster,
} from './source.js'

export const DEFAULT_ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca'

/** Time limit of one command. A read of this Mac takes about 0.05 s, one of a paired machine under 1 s. */
export const COMMAND_TIMEOUT_MS = 10_000

/** Rows asked per page; Orca gives at most 100. */
const PAGE_ROWS = 100

/** A list that has not ended after this many pages is treated as a failed read. */
const MAX_PAGES = 100

/** More output than this from one command is treated as unreadable. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024

const OPEN_STATUSES = ['planned', 'in_progress', 'waiting', 'needs_you']

export interface OrcaSource extends BoardSource {
  /** Kill the commands that are still running (for shutdown). */
  stop(): void
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function badOutput(what: string): SourceError {
  return new SourceError('bad-output', `Orca answered with an unexpected ${what}`)
}

/** First parts of a path that are pages of the forge itself, not the owner of a repository. */
const GITHUB_NOT_OWNERS = new Set([
  'apps', 'enterprises', 'features', 'marketplace', 'notifications', 'orgs',
  'search', 'settings', 'sponsors', 'topics', 'users',
])
const GITLAB_NOT_OWNERS = new Set([
  'admin', 'dashboard', 'explore', 'groups', 'help', 'profile', 'projects', 'search', 'users',
])

/** The repository a URL points into, for the two forges whose URL layout is known; else null. */
function repoOfUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  const parts = url.pathname.split('/').filter(Boolean)
  if (url.hostname === 'github.com') {
    if (parts.length < 2 || GITHUB_NOT_OWNERS.has(parts[0]!)) return null
    return parts[1]!.replace(/\.git$/, '')
  }
  if (url.hostname === 'gitlab.com') {
    // '/group[/subgroup]/project[/-/...]': the project is the last part before '/-/'.
    const dash = parts.indexOf('-')
    const path = dash === -1 ? parts : parts.slice(0, dash)
    if (path.length < 2 || GITLAB_NOT_OWNERS.has(path[0]!)) return null
    return path[path.length - 1]!.replace(/\.git$/, '')
  }
  return null
}

/** The repository of a pull request, from its 'owner/repo#12' reference or else its URL. */
function repoOfPr(ref: unknown, url: unknown): string | null {
  const match = typeof ref === 'string' ? /^[^/\s]+\/([^/#\s]+)#\d+$/.exec(ref) : null
  if (match) return match[1]!
  return typeof url === 'string' ? repoOfUrl(url) : null
}

/**
 * The project of an item: the repositories its links name, and nothing else.
 * Titles, chats and file paths are not used, so an item without such a link
 * has no project rather than a guessed one.
 */
export function projectFromLinks(links: unknown): string | null {
  if (!Array.isArray(links)) return null
  const repos: string[] = []
  for (const link of links) {
    if (!isObject(link)) continue
    const ref = typeof link.ref === 'string' ? link.ref : ''
    const pr = isObject(link.pr) ? link.pr : {}
    let repo: string | null = null
    if (link.kind === 'url') repo = repoOfUrl(ref)
    else if (link.kind === 'file' && ref.startsWith('url:')) repo = repoOfUrl(ref.slice(4))
    else if (link.kind === 'pr') repo = repoOfPr(ref, pr.url)
    else if (link.kind === 'dispatch') repo = repoOfPr(pr.ref, pr.url) // the pull request a worker opened
    if (repo && !repos.includes(repo)) repos.push(repo)
  }
  return repos.length > 0 ? repos.join(', ') : null
}

/** The first line of a text, trimmed; null when there is none. */
function firstLine(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const line = value.trim().split('\n')[0]!.trim()
  return line === '' ? null : line
}

/**
 * What an item asks its owner. `question` holds the whole comment (`text`,
 * markdown), a plain summary of it (`gist`) and the questions themselves
 * (`decisions[].question`, one line each): the questions are shown, and
 * without any, the summary.
 */
function questionLine(question: unknown): string | null {
  if (!isObject(question)) return null
  const decisions = Array.isArray(question.decisions) ? question.decisions : []
  const asks = decisions.flatMap((decision: unknown) => (isObject(decision) ? [firstLine(decision.question)] : []))
  return asks.filter((ask) => ask !== null).join(' ') || firstLine(question.gist) || firstLine(question.text)
}

/** What an item waits for: `wait` is `{ text, at }`. */
function waitLine(wait: unknown): string | null {
  return isObject(wait) ? firstLine(wait.text) : null
}

function parseItem(row: unknown): SourceItem & { changedAt: number } {
  if (
    !isObject(row) ||
    typeof row.uid !== 'string' ||
    typeof row.title !== 'string' ||
    typeof row.status !== 'string' ||
    typeof row.updatedAt !== 'number' ||
    (row.closedAt !== null && typeof row.closedAt !== 'number')
  ) {
    throw badOutput('item')
  }
  const lastActivityAt = typeof row.lastActivityAt === 'number' ? row.lastActivityAt : 0
  return {
    id: row.uid,
    title: row.title,
    status: row.status,
    line: questionLine(row.question) ?? waitLine(row.wait),
    project: projectFromLinks(row.links),
    updatedAt: row.updatedAt,
    closedAt: row.closedAt,
    // The list is ordered by one of these two; the newer one is a safe bound for both.
    changedAt: Math.max(row.updatedAt, lastActivityAt),
  }
}

function parseMachine(server: unknown): SourceMachine | null {
  if (server === undefined || server === null) return null
  if (!isObject(server) || typeof server.name !== 'string' || typeof server.on !== 'string') {
    throw badOutput('bot')
  }
  return { name: server.name, on: server.on }
}

function parseRoster(result: Json): SourceRoster {
  if (!Array.isArray(result.bots)) throw badOutput('bot list')
  const bots = result.bots.map((bot: unknown): SourceBot => {
    if (!isObject(bot) || typeof bot.id !== 'string' || typeof bot.name !== 'string') throw badOutput('bot')
    return { id: bot.id, name: bot.name, machine: parseMachine(bot.server) }
  })
  const unreachable = Array.isArray(result.unreachable) ? result.unreachable : []
  const away = unreachable.map((server: unknown) => {
    if (!isObject(server) || typeof server.name !== 'string') throw badOutput('bot list')
    return server.name
  })
  return { bots, away }
}

export function createOrcaSource(opts: { bin?: string; timeoutMs?: number } = {}): OrcaSource {
  const bin = opts.bin ?? DEFAULT_ORCA_BIN
  const timeoutMs = opts.timeoutMs ?? COMMAND_TIMEOUT_MS
  const running = new Set<ChildProcess>()

  // Orca's own variables (set in a terminal that Orca opened) would make the
  // command answer for that terminal's context instead of this Mac's Orca.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ORCA_')))

  /** Kill a command and everything it started (it runs in a process group of its own). */
  function kill(child: ChildProcess): void {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }

  /** Run one Orca command and return the `result` of its JSON answer. */
  function run(args: string[]): Promise<Json> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      running.add(child)
      const out: Buffer[] = []
      const err: Buffer[] = []
      let size = 0

      const done = () => {
        clearTimeout(timer)
        running.delete(child)
      }
      // Give up at once: do not wait for the killed command to close its output.
      const giveUp = (error: SourceError) => {
        done()
        kill(child)
        child.stdout!.destroy()
        child.stderr!.destroy()
        reject(error)
      }
      const timer = setTimeout(
        () => giveUp(new SourceError('timeout', `no answer from Orca within ${timeoutMs} ms`)),
        timeoutMs,
      )
      const collect = (into: Buffer[]) => (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_OUTPUT_BYTES) giveUp(badOutput('amount of output'))
        else into.push(chunk)
      }
      child.stdout!.on('data', collect(out))
      child.stderr!.on('data', collect(err))

      child.on('error', (error) => {
        done()
        reject(new SourceError('failed', `Orca could not be run: ${error.message}`))
      })
      child.on('close', (code) => {
        done()
        const read = (chunks: Buffer[]): unknown => {
          try {
            return JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            return undefined
          }
        }
        /** What a refusal says. */
        const reason = (answer: unknown): string | undefined =>
          isObject(answer) && isObject(answer.error) && typeof answer.error.message === 'string'
            ? answer.error.message
            : undefined
        // A refused command exits non-zero. Its JSON answer is on stdout (Orca
        // is not running, a bot it does not know) or on stderr.
        const answer = read(out)
        if (code !== 0 || (isObject(answer) && answer.ok === false)) {
          return reject(new SourceError('failed', reason(answer) ?? reason(read(err)) ?? `Orca exited with ${code}`))
        }
        if (!isObject(answer) || answer.ok !== true || !isObject(answer.result)) return reject(badOutput('answer'))
        resolve(answer.result)
      })
    })
  }

  return {
    async listBots() {
      return parseRoster(await run(['bot', 'list', '--json']))
    },

    async listItems(bot, closedSince) {
      const items: SourceItem[] = []
      let openSeen = 0
      let cursor: string | undefined
      for (let page = 0; page < MAX_PAGES; page++) {
        const args = ['bot', 'item', 'list', '--bot', bot.name, '--all', '--limit', String(PAGE_ROWS), '--json']
        if (bot.machine) args.push('--environment', bot.machine.on)
        if (cursor !== undefined) args.push('--cursor', cursor)
        const result = await run(args)

        // The command takes a name; make sure the answer is about this very bot.
        if (result.botId !== bot.id) {
          throw new SourceError('failed', 'Orca answered for another bot of the same name')
        }
        if (!Array.isArray(result.items)) throw badOutput('item list')
        let lastChange = Infinity
        for (const row of result.items) {
          const { changedAt, ...item } = parseItem(row)
          items.push(item)
          lastChange = changedAt
          if (OPEN_STATUSES.includes(item.status)) openSeen++
        }

        if (typeof result.nextCursor !== 'string' || result.nextCursor === '') return items
        // Later rows changed even earlier: once they cannot hold an open item
        // or one closed inside the window, the remaining pages are not needed.
        const counts = isObject(result.counts) ? result.counts : null
        const openTotal = counts
          ? OPEN_STATUSES.reduce((sum, status) => sum + (typeof counts[status] === 'number' ? counts[status] : 0), 0)
          : Infinity
        if (openSeen >= openTotal && lastChange < closedSince) return items
        cursor = result.nextCursor
      }
      throw new SourceError('failed', `the item list did not end after ${MAX_PAGES} pages`)
    },

    stop() {
      for (const child of running) kill(child)
    },
  }
}
