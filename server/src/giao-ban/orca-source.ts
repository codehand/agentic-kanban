/**
 * orca-source.ts — read the bots and their items from the Orca command line.
 *
 * Only these commands are ever run, all of them reads. For the board:
 *
 *   orca bot list --json
 *   orca bot item list --bot <name> --all --limit 100 --json
 *        [--environment <machine>] [--cursor <c>]
 *
 * after a round of the board, for what the waiting items wait for:
 *
 *   orca automations list --json [--environment <machine>]
 *
 * and, only while somebody has a card open, for what is inside that item:
 *
 *   orca bot item show <item> --json [--after <entry>] [--environment <machine>]
 *        (<item> is the id of a card, or the number of one that an open card names)
 *   orca orchestration worker-show --dispatch <worker> --json [--environment <machine>]
 *   orca orchestration worker-read --dispatch <worker> --source transcript --limit 50 --json
 *        [--environment <machine>]
 *
 * `worker-show` is also run for the view by project, a few per round of the
 * board: of its answer only the workspace is looked at then, and of that only
 * the name of the repository's folder (repoOfWorkspace).
 *
 * Of `automations list` only the id of an automation and when it runs are
 * taken. What it is told to do is private: nothing else of that answer is
 * kept, and a failed read says only how it failed, not what Orca said.
 *
 * Arguments go straight to the program (no shell), so names with spaces or
 * quotes are safe. Every command has a time limit; a command that passes it is
 * killed together with anything it started. Orca's data files are not
 * read here; the files attached to a card are opened by files.ts alone.
 *
 * The board has no login, so nothing Orca answers is passed on as it is:
 * every field that leaves this file is picked by name (an allow-list), and
 * free text goes through mask.ts. Of a worker's log only its own steps are
 * read: the name of a tool with its short description (for Read, Edit and
 * Write the base name of the file), and what the worker said. The command
 * text and every other tool input, tool results, the worker's thinking, its
 * assignment and mail, paths, and the ids of chats and worktrees are never
 * taken out of the answer.
 *
 * The item list comes newest change first, with the bot's totals per status.
 * Reading stops as soon as every open item has been seen and the rows are
 * older than the board's window for closed items, so a long history of closed
 * items is not read again on every poll.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mask } from './mask.js'
import {
  ASK_ID,
  SourceError,
  type AutomationSource,
  type BoardSource,
  type DetailSource,
  type ItemAsk,
  type ItemWake,
  type ItemWorker,
  type PlaceSource,
  type SourceAsk,
  type SourceAutomation,
  type SourceBot,
  type SourceDetail,
  type SourceEvent,
  type SourceFile,
  type SourceItem,
  type SourceMachine,
  type SourceOption,
  type SourcePr,
  type SourceRoster,
  type SourceStep,
  type SourceWorker,
  type SourceWorkerLog,
  type SourceWorkerState,
  type WorkerPlace,
} from './source.js'

export const DEFAULT_ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca'

/** Time limit of one command. A read of this Mac takes about 0.05 s, one of a paired machine under 1 s. */
export const COMMAND_TIMEOUT_MS = 10_000

/**
 * Time limit of one command for the detail of a card. Such a read takes
 * 0.03 to 0.3 s; somebody is looking at the page while it runs.
 */
export const DETAIL_TIMEOUT_MS = 4_000

/** Commands for details that run at one time, per machine. The board's own reads are not counted. */
export const DETAIL_AT_ONCE = 2

/** A history comes 50 entries per page, oldest first. One longer than this many pages is cut. */
const MAX_EVENT_PAGES = 20

/** Entries of a worker's log asked per read; Orca gives the newest 50 at most. */
const LOG_ROWS = 50

/** Files of one item that are listed. */
const MAX_FILES = 200

/** Free text longer than this is cut. */
const MAX_TEXT = 20_000

/** Rows asked per page; Orca gives at most 100. */
const PAGE_ROWS = 100

/** A list that has not ended after this many pages is treated as a failed read. */
const MAX_PAGES = 100

/** More output than this from one command is treated as unreadable. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024

const OPEN_STATUSES = ['planned', 'in_progress', 'waiting', 'needs_you']

export interface OrcaSource extends BoardSource, DetailSource, PlaceSource, AutomationSource {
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

/** The repositories the links of an item name, each once, in the order of the links. */
export function reposFromLinks(links: unknown): string[] {
  if (!Array.isArray(links)) return []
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
  return repos
}

/**
 * The project of an item: the repositories its links name, and nothing else.
 * Titles, chats and file paths are not used, so an item without such a link
 * has no project rather than a guessed one.
 */
export function projectFromLinks(links: unknown): string | null {
  const repos = reposFromLinks(links)
  return repos.length > 0 ? repos.join(', ') : null
}

/**
 * The repository a workspace of Orca belongs to. A workspace is named
 * '<id>::<path>', and Orca keeps the checkouts of a repository in a folder of
 * its name: '…/orca/workspaces/<repo>/<name>' or '…/orca/projects/<repo>'.
 * That folder's name is the repository; nothing else of the path is taken.
 * null for anything else: a plain folder ('folder:<id>') is no repository.
 */
export function repoOfWorkspace(workspace: string): string | null {
  const at = workspace.indexOf('::')
  const found = at === -1 ? null : /[\\/]orca[\\/](?:workspaces|projects)[\\/]([^\\/]+)/.exec(workspace.slice(at + 2))
  // A name that the mask would change is none.
  return found ? plain(found[1], /^[^\p{Cc}]{1,100}$/u) : null
}

/** The workers an item was handed to, in the order of its links. One whose handle is none of Orca's is left out. */
function itemWorkers(links: unknown): ItemWorker[] {
  return (Array.isArray(links) ? links : []).flatMap((link: unknown) => {
    if (!isObject(link) || link.kind !== 'dispatch') return []
    const ctx = handle(link.latest) ?? handle(link.ref)
    return ctx === null ? [] : [{ ctx, ended: time(link.settledAt) !== null }]
  })
}

/** The automations of an item that are on, in the order of its links. */
function itemWakes(links: unknown): ItemWake[] {
  return (Array.isArray(links) ? links : []).flatMap((link: unknown) =>
    isObject(link) && link.kind === 'automation' && link.active === true && typeof link.ref === 'string'
      ? [{ ref: link.ref, at: time(link.wakesAt), onEvent: link.on !== undefined && link.on !== null }]
      : [],
  )
}

/** Of every automation its id and when it runs. One without an id is left out. */
function parseAutomations(result: Json): SourceAutomation[] {
  if (!Array.isArray(result.automations)) throw badOutput('list of automations')
  return result.automations.flatMap((row: unknown) =>
    isObject(row) && typeof row.id === 'string'
      ? [{ id: row.id, rrule: typeof row.rrule === 'string' ? row.rrule : null, once: isObject(row.once) || row.once === true }]
      : [],
  )
}

/** A line under the head of a table: '|---|:--:|'. */
const TABLE_EDGE = /^(?=.*\|)(?=.*-)[\s|:-]+$/

/** The first line of words of a text, trimmed: the lines of a table are none. null when there is none. */
function firstLine(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const lines = value.split('\n').map((line) => line.trim())
  let inTable = false
  for (const [i, line] of lines.entries()) {
    inTable = line.includes('|') && (inTable || line.startsWith('|') || TABLE_EDGE.test(lines[i + 1] ?? ''))
    if (line !== '' && !inTable) return line
  }
  return null
}

/** The summary Orca makes of a comment; null when the lines of a table were run together in it. */
function gistLine(gist: unknown): string | null {
  const line = firstLine(gist)
  return line === null || /-{2,}:?\s*\||\|\s*:?-{2,}/.test(line) ? null : line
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
  const said = unmarked(question.text)
  // The summary runs the lines of the text together: of a text with the mark it is not used.
  return asks.filter((ask) => ask !== null).join(' ') || (said === question.text && gistLine(question.gist)) || firstLine(said)
}

/**
 * What a bot writes, as a line of its own, into the context of a question
 * that may be answered with a button on the board. The line is for the board
 * alone: it is never shown.
 */
const ON_BOARD = 'Bấm được trên board'

const isMark = (line: string): boolean => {
  const words = line.trimEnd().normalize('NFC')
  return words === ON_BOARD || words === `${ON_BOARD}.`
}

/** A text of a bot without that line, and without the empty line that would be left double. */
function unmarked(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const lines: string[] = []
  let afterMark = false
  for (const line of value.split('\n')) {
    const before = lines[lines.length - 1]
    if (isMark(line)) afterMark = true
    else if (!(afterMark && line.trim() === '' && (before === undefined || before.trim() === ''))) {
      lines.push(line)
      afterMark = false
    }
  }
  return lines.join('\n')
}

/**
 * Whether the context of a question holds that line. `text` is the context,
 * then the questions with their choices as Orca writes them ('1. ' before
 * each of several); only what stands before the first question counts. A
 * question that is not found there has no context to look in.
 */
function isMarked(text: unknown, firstQuestion: string): boolean {
  if (typeof text !== 'string') return false
  const at = ['', '1. '].map((number) => `\n${text}`.indexOf(`\n${number}${firstQuestion}`)).filter((place) => place !== -1)
  return at.length > 0 && text.slice(0, Math.min(...at)).split('\n').some(isMark)
}

/**
 * What an item asks, for the buttons of the board. In `decisions` stands each
 * question with its choices in `replies`, and `multi` when several may be
 * taken at once. null, and so no button, for a question without the mark, one
 * that was answered in part, and one in which any part is not as it is known
 * here: the number of a choice must mean the same to the bot.
 */
function parseItemAsk(row: Json): ItemAsk | null {
  const { question } = row
  if (row.status !== 'needs_you' || !isObject(question)) return null
  if (question.partiallyAnswered !== undefined && question.partiallyAnswered !== false) return null
  if (typeof question.eventId !== 'string' || !ASK_ID.test(question.eventId)) return null
  if (!Array.isArray(question.decisions) || question.decisions.length === 0) return null
  const questions: SourceAsk[] = []
  for (const decision of question.decisions as unknown[]) {
    if (!isObject(decision) || (decision.multi !== undefined && decision.multi !== false)) return null
    const prompt = text(decision.question)
    if (prompt === null || !Array.isArray(decision.replies) || decision.replies.length === 0) return null
    const options: SourceOption[] = []
    let recommended: number | null = null
    for (const [index, reply] of (decision.replies as unknown[]).entries()) {
      const name = isObject(reply) ? text(reply.label) : null
      if (!isObject(reply) || name === null) return null
      if (reply.recommended === true) recommended ??= index
      options.push({ label: name, detail: text(reply.detail) })
    }
    questions.push({ prompt, options, recommended })
  }
  const [first] = question.decisions as Json[]
  return isMarked(question.text, first!.question as string) ? { id: question.eventId, questions } : null
}

/** What an item waits for: `wait` is `{ text, at }`. */
function waitLine(wait: unknown): string | null {
  return isObject(wait) ? firstLine(wait.text) : null
}

/**
 * The whole text for the dates of an item: its question when it needs its
 * owner, else what it waits for. The dates in the text of a report are what it
 * tells of, not when something has to be done.
 */
function itemNote(row: Json): string | null {
  const asked = row.status === 'needs_you' && !isReport(row) && isObject(row.question) ? text(row.question.text) : null
  return asked ?? (isObject(row.wait) ? text(row.wait.text) : null)
}

/** What a bot writes as `doneMeans` of a report, compared as the bots' own script does it. */
const SEEN_MEANS_DONE = 'chủ bấm đã xem'

/**
 * Whether an item asks its owner something. The comment that came with "needs
 * you" is always in `question`; what is asked in it is in `decisions`, which
 * Orca leaves out when there is nothing. Anything in another shape counts as
 * a question: better a card too many that asks than a question that is hidden.
 */
function asksSomething(question: unknown): boolean {
  if (question === null) return false
  if (!isObject(question) || (question.partiallyAnswered !== undefined && question.partiallyAnswered !== false)) return true
  return question.decisions !== undefined && !(Array.isArray(question.decisions) && question.decisions.length === 0)
}

/** A report: the owner has nothing to answer, only to say that they have seen it. */
function isReport(row: Json): boolean {
  return (
    row.status === 'needs_you' &&
    !asksSomething(row.question) &&
    typeof row.doneMeans === 'string' &&
    row.doneMeans.trim().replace(/\.$/, '').toLowerCase() === SEEN_MEANS_DONE
  )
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
    // Anything but a positive whole number is no number: the item is shown without one.
    number: typeof row.number === 'number' && Number.isSafeInteger(row.number) && row.number > 0 ? row.number : null,
    title: mask(row.title),
    status: row.status,
    line: text(questionLine(row.question) ?? waitLine(row.wait)),
    project: text(projectFromLinks(row.links)),
    repos: reposFromLinks(row.links).flatMap((repo) => text(repo) ?? []),
    workers: itemWorkers(row.links),
    note: itemNote(row),
    wakes: itemWakes(row.links),
    report: isReport(row),
    ask: parseItemAsk(row),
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


// ---- what is inside one item ----

/**
 * How Orca writes an attached file that is no picture into the text of a
 * comment: '@"<path>"' (without quotes when the path has no space in it).
 * One without its closing quote was cut, by Orca's summary for one: its path goes too.
 */
const ATTACHED = /@"((?:~?\/|[A-Za-z]:\\)[^"\n]+)("?)|@([^\s"@]{0,1000}[\\/]agent-session-attachments[\\/][^\s"@]+)/g

const baseName = (path: string): string => path.split(/[\\/]/).pop()!

/** The files a text names in that way. */
function filesIn(value: unknown, at: number | null): SourceFile[] {
  if (typeof value !== 'string') return []
  return [...value.matchAll(ATTACHED)].flatMap((found) => (found[2] === '' ? [] : fileAt(found[1] ?? found[3], at)))
}

function fileAt(path: unknown, at: number | null): SourceFile[] {
  const name = typeof path === 'string' ? text(baseName(path), 200) : null
  return name === null ? [] : [{ name, path: path as string, at }]
}

/** Free text for the page: a file by its name only, masked, then cut at `max`. null when there is none. */
function text(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const named = value.replace(ATTACHED, (_whole, quoted?: string, end?: string, bare?: string) =>
    end === '' ? 'tệp đính kèm' : baseName((quoted ?? bare)!))
  const masked = mask(named.trim())
  return masked.length > max ? `${masked.slice(0, max)}…` : masked
}

/**
 * A short value of Orca's own that is sent as it is: it must fit `shape`, so
 * it is never free text, and must not be in the shape of a token either.
 */
function plain(value: unknown, shape: RegExp): string | null {
  return typeof value === 'string' && shape.test(value) && mask(value) === value ? value : null
}

/** A word of Orca's own (a status, a kind, a state). */
function word(value: unknown): string | null {
  return plain(value, /^[a-z][a-z_]{0,30}$/)
}

/** A name of a program or a model: one word, with digits, dots and dashes. */
function label(value: unknown): string | null {
  return plain(value, /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,60}$/)
}

function time(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** An address the page may link to: http or https and nothing else, without a login in it. */
function webUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  url.username = ''
  url.password = ''
  return mask(url.href)
}

/**
 * A handle of Orca's (an item, a worker, a history entry) that may be given
 * back to a command as one argument: it cannot be taken for a flag.
 */
function handle(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) ? value : null
}

function parsePr(pr: unknown, ref?: unknown): SourcePr | null {
  const facts = isObject(pr) ? pr : {}
  const named = [facts.ref, ref].flatMap((name) => {
    const match = typeof name === 'string' ? /^([^/\s#]+\/[^/\s#]+)#(\d{1,9})$/.exec(name) : null
    return match ? [match] : []
  })[0]
  if (!isObject(pr) && !named) return null
  return {
    repo: named ? text(named[1], 200) : null,
    number: time(facts.number) ?? (named ? Number(named[2]) : null),
    url: webUrl(facts.url),
    title: text(facts.title, 300),
    state: word(facts.state),
    checks: word(facts.checks),
    review: word(facts.review),
  }
}

function parseAsk(ask: unknown): SourceEvent['ask'] {
  if (!isObject(ask)) return null
  const questions = (Array.isArray(ask.questions) ? ask.questions : []).flatMap((question: unknown): SourceAsk[] => {
    const prompt = isObject(question) ? text(question.prompt, 2000) : null
    if (!isObject(question) || prompt === null) return []
    const options = (Array.isArray(question.options) ? question.options : []).flatMap((option: unknown) => {
      const name = isObject(option) ? text(option.label, 500) : null
      return isObject(option) && name !== null ? [{ label: name, detail: text(option.detail, 2000) }] : []
    })
    const pick = question.recommended
    return [
      {
        prompt,
        options,
        recommended: typeof pick === 'number' && Number.isInteger(pick) && pick >= 0 && pick < options.length ? pick : null,
      },
    ]
  })
  return { context: text(unmarked(ask.context)), questions }
}

/** What an entry says was linked: 'dispatch:<worker>', 'pr:owner/repo#12', 'url:https://…', 'automation:<id>'. */
function parseEventLinks(data: Json): SourceEvent['links'] {
  const timers = new Map<string, string | null>()
  for (const timer of Array.isArray(data.automations) ? data.automations : []) {
    if (isObject(timer) && typeof timer.id === 'string') timers.set(timer.id, text(timer.name, 200))
  }
  return (Array.isArray(data.links) ? data.links : []).map((link: unknown): SourceEvent['links'][number] => {
    const [, kind, rest] = (typeof link === 'string' ? /^([a-z]+):([\s\S]*)$/.exec(link) : null) ?? []
    if (kind === 'dispatch') return { kind: 'worker', text: null } // which worker is not for the page
    if (kind === 'pr') return { kind: 'pr', text: text(rest, 200) }
    if (kind === 'url') return { kind: 'url', text: webUrl(rest) }
    if (kind === 'automation') return { kind: 'timer', text: timers.get(rest!) ?? null }
    return { kind: 'other', text: null }
  })
}

function parseEvent(row: unknown): SourceEvent {
  if (!isObject(row) || handle(row.id) === null || typeof row.at !== 'number') throw badOutput('history')
  const data = isObject(row.data) ? row.data : {}
  const actor = isObject(row.actor) ? row.actor : {}
  const kind = word(row.kind) ?? 'other'
  const ending = isObject(data.ending) ? data.ending : {}
  const fields = isObject(data.fields) ? data.fields : {}
  return {
    id: handle(row.id)!,
    at: row.at,
    kind,
    actor: { kind: word(actor.kind) ?? 'other', botId: typeof actor.botId === 'string' ? actor.botId : null },
    from: word(data.from),
    to: kind === 'made' ? word(data.status) : word(data.to),
    text: kind === 'commented' ? text(unmarked(data.text)) : kind === 'status' ? text(data.note) : null,
    ask: kind === 'commented' ? parseAsk(data.ask) : null,
    answers: kind === 'commented' ? handle(data.answers) : null,
    images: Array.isArray(data.images) ? data.images.length : 0, // how many; never the files or where they are
    links: parseEventLinks(data),
    wait: kind === 'wait_ended' ? { name: text(data.name, 200), ending: word(ending.kind) } : null,
    fields: Object.entries(fields).flatMap(([name, change]) =>
      plain(name, /^[A-Za-z]{1,30}$/) !== null && isObject(change) ? [{ name, to: text(change.to) }] : [],
    ),
  }
}

/** The number of the card a link leads to: Orca writes it as a file with the ref 'item:<number>'. */
function cardIn(link: Json): number | null {
  const found = link.kind === 'file' && typeof link.ref === 'string' ? /^item:(\d{1,9})$/.exec(link.ref) : null
  return found ? Number(found[1]) : null
}

/** The item's links, each kind into its own list. A link of a kind that is not known is left out. */
function parseLinks(links: unknown): Pick<SourceDetail, 'prs' | 'urls' | 'cards' | 'workers' | 'wakes'> {
  const out: Pick<SourceDetail, 'prs' | 'urls' | 'cards' | 'workers' | 'wakes'> = { prs: [], urls: [], cards: [], workers: [], wakes: [] }
  for (const link of Array.isArray(links) ? links : []) {
    if (!isObject(link)) continue
    if (link.kind === 'pr') {
      const pr = parsePr(link.pr, link.ref)
      if (pr) out.prs.push(pr)
    } else if (link.kind === 'url') {
      const url = webUrl(link.ref)
      if (url && !out.urls.includes(url)) out.urls.push(url)
    } else if (link.kind === 'file' && typeof link.ref === 'string' && link.ref.startsWith('url:')) {
      const url = webUrl(link.ref.slice(4))
      if (url && !out.urls.includes(url)) out.urls.push(url)
    } else if (cardIn(link) !== null) {
      const number = cardIn(link)!
      if (!out.cards.includes(number)) out.cards.push(number)
    } else if (link.kind === 'dispatch') {
      const ref = handle(link.ref)
      if (ref === null) continue
      const worker: SourceWorker = {
        ref,
        ctx: handle(link.latest) ?? ref,
        agent: label(link.agent),
        state: word(link.state),
        startedAt: time(link.startedAt),
        settledAt: time(link.settledAt),
        pr: parsePr(link.pr),
      }
      out.workers.push(worker)
    } else if (link.kind === 'automation' && link.active === true) {
      // Also a time that is past: which one counts is chosen when the page asks (detail.ts).
      const at = time(link.wakesAt)
      if (at !== null) out.wakes.push(at)
    }
  }
  return out
}

/** Every file of an item once: those of its history, oldest first, then the linked ones and those its description names. */
function parseFiles(item: Json, rows: unknown[]): SourceFile[] {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
  const files = [
    ...rows.flatMap((row) => {
      if (!isObject(row) || !isObject(row.data)) return []
      const at = time(row.at)
      return [
        ...list(row.data.images).flatMap((image) => (isObject(image) ? fileAt(image.path, at) : [])),
        ...filesIn(row.data.text, at),
        ...filesIn(row.data.note, at),
        ...(isObject(row.data.ask) ? filesIn(row.data.ask.context, at) : []),
      ]
    }),
    ...list(item.links).flatMap((link) =>
      isObject(link) && link.kind === 'file' && typeof link.ref === 'string' && !link.ref.startsWith('url:') && cardIn(link) === null ? fileAt(link.ref, null) : [],
    ),
    ...filesIn(item.description, null),
    ...(isObject(item.wait) ? filesIn(item.wait.text, null) : []),
  ]
  const seen = new Set<string>()
  return files.filter((file) => !seen.has(file.path) && seen.add(file.path)).slice(0, MAX_FILES)
}

function parseDetail(item: unknown, rows: unknown[], events: SourceEvent[], eventsCut: boolean): SourceDetail {
  if (!isObject(item)) throw badOutput('item')
  const wait = isObject(item.wait) ? text(item.wait.text) : null
  return {
    doneMeans: text(item.doneMeans),
    description: text(item.description),
    asks: isObject(item.question) && !isReport(item),
    questionLine: text(questionLine(item.question)),
    report: isReport(item) && isObject(item.question) ? text(unmarked(item.question.text)) : null,
    wait: wait === null ? null : { text: wait, at: time((item.wait as Json).at) },
    ...parseLinks(item.links),
    files: parseFiles(item, rows),
    events,
    eventsCut,
  }
}

const AGO_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** Orca says when a worker's last step was in words: 'just now', '3m ago', '2h ago'. */
function idleMs(value: unknown): number | null {
  if (value === 'just now') return 0
  const match = typeof value === 'string' ? /^(\d{1,6})([smhd]) ago$/.exec(value) : null
  return match ? Number(match[1]) * AGO_MS[match[2]!]! : null
}

function liveness(value: unknown): boolean | null {
  return value === 'live' ? true : value === 'exited' ? false : null
}

function parseWorkerState(result: Json): SourceWorkerState {
  const settings = isObject(result.settings) ? result.settings : {}
  const runtime = isObject(settings.runtime) ? settings.runtime : {}
  const configured = isObject(settings.configured) ? settings.configured : {}
  return {
    model: label(runtime.model) ?? label(configured.model),
    live: liveness(result.liveness),
    idleMs: idleMs(result.lastActivity),
  }
}

/** Tools whose input has a short description, written by the worker for a reader. */
const DESCRIBED_TOOLS = new Set(['Bash'])
/** Tools that work on one file: its base name is shown, never its path or content. */
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write'])

/**
 * What a step of a tool says besides its name. Of the tool's input exactly one
 * field is ever looked at, and only for a tool listed above: any other tool
 * has its name and nothing else.
 */
function toolText(name: unknown, input: unknown): string | null {
  if (typeof name !== 'string' || !isObject(input)) return null
  if (DESCRIBED_TOOLS.has(name)) return text(input.description, 300)
  if (FILE_TOOLS.has(name) && typeof input.file_path === 'string') {
    return text(input.file_path.split(/[\\/]/).pop(), 120)
  }
  return null
}

/** A key for a step, for the page to tell steps apart: says nothing about the log entry it is made from. */
function stepKey(messageId: string, block: number): string {
  return createHash('sha256').update(`${messageId}\n${block}`).digest('hex').slice(0, 16)
}

function parseLog(result: Json): SourceWorkerLog {
  const transcript = isObject(result.transcript) ? result.transcript : null
  if (!transcript || !Array.isArray(transcript.messages)) throw badOutput('worker log')
  const steps: SourceStep[] = []
  for (const message of transcript.messages) {
    // Only what the worker itself did and said ('assistant'). Its thinking
    // ('reasoning'), its assignment and mail ('user') and anything else are
    // skipped whole.
    if (!isObject(message) || message.role !== 'assistant') continue
    if (typeof message.id !== 'string' || typeof message.timestamp !== 'number') throw badOutput('worker log')
    const blocks: unknown[] = Array.isArray(message.blocks) ? message.blocks : []
    blocks.forEach((block, index) => {
      if (!isObject(block)) return
      const key = stepKey(message.id as string, index)
      const at = message.timestamp as number
      if (block.type === 'tool-call') {
        const tool = plain(block.name, /^[A-Za-z][A-Za-z0-9_.:-]{0,80}$/)
        steps.push({ key, at, kind: 'tool', tool, state: word(block.state), text: toolText(block.name, block.input) })
      } else if (block.type === 'text') {
        const said = text(block.text, 4000)
        if (said !== null) steps.push({ key, at, kind: 'say', tool: null, state: null, text: said })
      }
      // A tool's result ('tool-result') and every other kind of block: never read.
    })
  }
  return {
    steps,
    omitted: transcript.limited === true,
    live: liveness(isObject(result.status) ? result.status.liveness : undefined),
  }
}

/** Let at most `max` of the tasks given to it run at one time; the others wait their turn. */
function gate(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0
  const waiting: (() => void)[] = []
  return async (task) => {
    if (running < max) running++
    else await new Promise<void>((turn) => waiting.push(turn)) // the place is handed over, not given back
    try {
      return await task()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}

export function createOrcaSource(
  opts: { bin?: string; timeoutMs?: number; detailTimeoutMs?: number; detailAtOnce?: number } = {},
): OrcaSource {
  const bin = opts.bin ?? DEFAULT_ORCA_BIN
  const timeoutMs = opts.timeoutMs ?? COMMAND_TIMEOUT_MS
  const detailTimeoutMs = opts.detailTimeoutMs ?? DETAIL_TIMEOUT_MS
  const running = new Set<ChildProcess>()
  const gates = new Map<string, ReturnType<typeof gate>>() // machine → the gate of its detail commands
  let stopped = false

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
  function run(args: string[], limitMs = timeoutMs): Promise<Json> {
    return new Promise((resolve, reject) => {
      if (stopped) return reject(new SourceError('failed', 'the board is stopping'))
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
        () => giveUp(new SourceError('timeout', `no answer from Orca within ${limitMs} ms`)),
        limitMs,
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
        /** What a refusal says, and Orca's word for it ('not_found'). */
        const refusal = (answer: unknown): { message: string; code: string | null } | undefined =>
          isObject(answer) && isObject(answer.error) && typeof answer.error.message === 'string'
            ? { message: answer.error.message, code: word(answer.error.code) }
            : undefined
        // A refused command exits non-zero. Its JSON answer is on stdout (Orca
        // is not running, a bot it does not know) or on stderr.
        const answer = read(out)
        if (code !== 0 || (isObject(answer) && answer.ok === false)) {
          const said = refusal(answer) ?? refusal(read(err))
          return reject(new SourceError('failed', said?.message ?? `Orca exited with ${code}`, said?.code ?? null))
        }
        if (!isObject(answer) || answer.ok !== true || !isObject(answer.result)) return reject(badOutput('answer'))
        resolve(answer.result)
      })
    })
  }

  /** One command for the detail of a card: a few at a time per machine, with the short time limit. */
  function detail(machine: SourceMachine | null, args: string[]): Promise<Json> {
    const on = machine?.on ?? ''
    let turn = gates.get(on)
    if (!turn) gates.set(on, (turn = gate(opts.detailAtOnce ?? DETAIL_AT_ONCE)))
    return turn(() => run(machine ? [...args, '--environment', machine.on] : args, detailTimeoutMs))
  }

  /** A handle on its way into a command: one that Orca cannot have given is refused here. */
  function known(value: string): string {
    if (handle(value) === null) throw new SourceError('failed', 'not a handle of Orca')
    return value
  }

  /** An item with its whole history. `is`: whether Orca answered about the one that was meant. */
  async function show(machine: SourceMachine | null, which: string, is: (item: Json) => boolean): Promise<{ item: Json; detail: SourceDetail }> {
    const rows: unknown[] = []
    const events: SourceEvent[] = []
    let after: string | null = null
    for (let page = 0; ; page++) {
      const result = await detail(machine, [
        'bot', 'item', 'show', known(which), '--json', ...(after === null ? [] : ['--after', after]),
      ])
      if (!isObject(result.item) || !is(result.item) || !Array.isArray(result.events)) {
        throw badOutput('item')
      }
      rows.push(...result.events)
      events.push(...result.events.map(parseEvent))
      // The next page starts after the entry Orca names; without one this was the last.
      after = typeof result.nextCursor === 'string' && result.nextCursor !== '' ? known(result.nextCursor) : null
      if (after === null || page + 1 >= MAX_EVENT_PAGES) return { item: result.item, detail: parseDetail(result.item, rows, events, after !== null) }
    }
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

    async showItem(bot, itemId) {
      return (await show(bot.machine, itemId, (item) => item.uid === itemId)).detail
    },

    async showNumbered(machine, number) {
      try {
        const { item, detail } = await show(machine, String(number), (one) => one.number === number)
        const { id, title, status, closedAt } = parseItem(item)
        return { id, title, status, closedAt, bot: isObject(item.owner) ? text(item.owner.name, 200) : null, detail }
      } catch (err) {
        if (err instanceof SourceError && err.code === 'not_found') return null
        throw err
      }
    },

    async showWorker(machine, ctx) {
      return parseWorkerState(await detail(machine, ['orchestration', 'worker-show', '--dispatch', known(ctx), '--json']))
    },

    async readWorker(machine, ctx) {
      return parseLog(
        await detail(machine, [
          'orchestration', 'worker-read', '--dispatch', known(ctx),
          '--source', 'transcript', '--limit', String(LOG_ROWS), '--json',
        ]),
      )
    },

    // In the queue of the detail commands, with their time limit: a card that is open waits for a place at most.
    async workerPlace(machine, ctx): Promise<WorkerPlace | null> {
      const result = await detail(machine, ['orchestration', 'worker-show', '--dispatch', known(ctx), '--json'])
      return typeof result.workspace === 'string' ? { repo: repoOfWorkspace(result.workspace) } : null
    },

    // In the same queue. Orca's own words never get out of here: they could hold what an automation is told to do.
    async listAutomations(machine) {
      try {
        return parseAutomations(await detail(machine, ['automations', 'list', '--json']))
      } catch (err) {
        throw new SourceError(err instanceof SourceError ? err.reason : 'failed', 'the automations could not be read')
      }
    },

    stop() {
      stopped = true
      for (const child of running) kill(child)
    },
  }
}
