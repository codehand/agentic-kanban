/**
 * runs-source.ts — read the numbers of the runs that a tool on another machine
 * makes for the items of the board.
 *
 * That machine gives them at one address, set with GIAO_BAN_RUNS_URL on this
 * Mac and written nowhere else:
 *
 *   GET <address>   JSON, version 1; the fields are listed in the README
 *
 * Only this one request is ever made, by the board's server; the page never
 * asks another machine. What comes back is treated as data of a stranger:
 *
 *   - the request has a time limit, the answer a size limit that counts while
 *     it is read, and a redirect is not followed;
 *   - an answer that is not JSON, not version 1 or not in the shape below is
 *     a failed read as a whole;
 *   - every field is picked by name (an allow-list) and checked: free text is
 *     cut and goes through mask.ts, a time must be a time, a number a number,
 *     an address http or https. A value outside the lists becomes 'unknown'
 *     and is shown as such; it never breaks the others. A run without an id
 *     and a log entry that is no entry are left out.
 *
 * What comes out of the check is again an answer of the same shape, and
 * checking it once more changes nothing: that is how the board keeps the last
 * one in a file and reads it back (runs.ts).
 */
import { request as overHttp } from 'node:http'
import { request as overHttps } from 'node:https'
import { mask } from './mask.js'
import { SourceError } from './source.js'

/** Time limit of the one request, from its start to the last byte. */
export const RUNS_TIMEOUT_MS = 10_000

/** An answer larger than this is not read to its end. The contract promises less. */
export const RUNS_MAX_BYTES = 1024 * 1024

/** Runs taken from one answer (the contract gives 100), and log entries from one run. */
const MAX_RUNS = 200
const MAX_LOG = 200

/** A value that is none of those the contract lists. The page shows it as "không rõ". */
export const UNKNOWN = 'unknown'
export type Unknown = typeof UNKNOWN

const STATES = ['queued', 'running', 'waiting', 'done', 'failed', 'cancelled'] as const
const MERGES = ['pending', 'merged', 'failed'] as const
export const STEPS = ['plan', 'code', 'build', 'test', 'judge', 'review', 'approval', 'merge'] as const
const REASONS = ['cancelled', 'expired', 'coding_failed', 'unverified', 'baseline_moved', 'merge_conflict', 'gate_red', 'error'] as const
const PROBLEMS = ['unreachable', 'refused'] as const
const KINDS = ['started', 'round', 'approved', 'rejected', 'merged', 'merge_failed', 'failed', 'cancelled'] as const
const STOPS = ['code', 'build', 'test', 'judge', 'review'] as const
const NEXTS = ['code', 'approval', 'end'] as const

export interface RunCriteria {
  pass: number
  total: number
}

/** One entry of a run's log. */
export interface RunLogEntry {
  /** UTC, as `Date.prototype.toISOString` writes it. */
  at: string | Unknown
  kind: (typeof KINDS)[number] | Unknown
  /** Who approved or rejected. Free text: cut and masked. */
  by: string | null
  round: number | Unknown | null
  /** The step that stopped a round. */
  stopped: (typeof STOPS)[number] | Unknown | null
  criteria: RunCriteria | Unknown | null
  /** Points a reviewer raised; null when the round did not get to the review. */
  findings: number | Unknown | null
  next: (typeof NEXTS)[number] | Unknown | null
}

export interface Run {
  /** A whole UUID, in small letters. A run without one is left out. */
  id: string
  /** The task the run belongs to: two runs of one task are one piece of work. A whole UUID, or null. */
  task: string | null
  /** The first line of what was asked. Free text: cut and masked, and never more than text. */
  title: string | null
  state: (typeof STATES)[number] | Unknown
  merge: (typeof MERGES)[number] | Unknown | null
  /** The step that runs now; null when none does. */
  step: (typeof STEPS)[number] | Unknown | null
  round: number | Unknown
  startedAt: string | Unknown | null
  finishedAt: string | Unknown | null
  costUsd: number | Unknown | null
  criteria: RunCriteria | Unknown | null
  reason: (typeof REASONS)[number] | Unknown | null
  /** Where the run can be looked at on its own machine: http or https only. */
  url: string | null
  /** Newest first. */
  log: RunLogEntry[]
}

/** A checked answer. It has the shape of the contract, with nothing in it that is not listed here. */
export interface RunsAnswer {
  version: 1
  /** What the tool is called, and the machine it runs on. Free text: cut and masked. */
  name: string
  where: string
  /** When that machine last read its tool; null when it never has. */
  readAt: string | null
  /** Why it cannot read its tool now; with it, `runs` and `readAt` are of its last good read. */
  problem: (typeof PROBLEMS)[number] | Unknown | null
  /** Newest first. */
  runs: Run[]
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function badAnswer(what: string): SourceError {
  return new SourceError('bad-output', `the numbers of the runs came with an unexpected ${what}`)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** A whole UUID, in small letters; null for anything else, also for a piece of one. */
function uuid(value: unknown): string | null {
  const id = typeof value === 'string' ? value.toLowerCase() : ''
  return UUID.test(id) ? id : null
}

/** Free text: trimmed, masked, then cut. null when there is none. */
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const masked = mask(value.trim())
  return masked.length > max ? `${masked.slice(0, max)}…` : masked
}

/** One of `list`; null stays null (and so does a field that is not there); anything else is unknown. */
function oneOf<T extends string>(value: unknown, list: readonly T[]): T | Unknown | null {
  if (value === null || value === undefined) return null
  return list.find((known) => known === value) ?? UNKNOWN
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/

/** A time in UTC with its 'Z', written the one way `toISOString` writes it. */
function time(value: unknown): string | Unknown | null {
  if (value === null || value === undefined) return null
  const at = typeof value === 'string' && TIME.test(value) ? Date.parse(value) : NaN
  return Number.isFinite(at) ? new Date(at).toISOString() : UNKNOWN
}

/** A whole number from 0 up, and not an absurd one. */
function count(value: unknown): number | Unknown | null {
  if (value === null || value === undefined) return null
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000 ? value : UNKNOWN
}

function money(value: unknown): number | Unknown | null {
  if (value === null || value === undefined) return null
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000_000 ? value : UNKNOWN
}

function criteria(value: unknown): RunCriteria | Unknown | null {
  if (value === null || value === undefined) return null
  const [pass, total] = isObject(value) ? [count(value.pass), count(value.total)] : [null, null]
  return typeof pass === 'number' && typeof total === 'number' && pass <= total ? { pass, total } : UNKNOWN
}

/**
 * An address a page may link to: http or https and nothing else, without a
 * login in it. One that holds something in the shape of a key is no address
 * to show.
 */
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
  return mask(url.href) === url.href ? url.href : null
}

function checkLogEntry(row: Json): RunLogEntry {
  return {
    at: time(row.at) ?? UNKNOWN,
    kind: oneOf(row.kind, KINDS) ?? UNKNOWN,
    by: text(row.by, 60),
    round: count(row.round),
    stopped: oneOf(row.stopped, STOPS),
    criteria: criteria(row.criteria),
    findings: count(row.findings),
    next: oneOf(row.next, NEXTS),
  }
}

function checkRun(row: Json, id: string): Run {
  const log: unknown[] = Array.isArray(row.log) ? row.log.slice(0, MAX_LOG) : []
  return {
    id,
    task: uuid(row.task),
    title: text(row.title, 300),
    state: oneOf(row.state, STATES) ?? UNKNOWN,
    merge: oneOf(row.merge, MERGES),
    step: oneOf(row.step, STEPS),
    round: count(row.round) ?? UNKNOWN,
    startedAt: time(row.startedAt),
    finishedAt: time(row.finishedAt),
    costUsd: money(row.costUsd),
    criteria: criteria(row.criteria),
    reason: oneOf(row.reason, REASONS),
    url: webUrl(row.url),
    log: log.flatMap((entry) => (isObject(entry) ? [checkLogEntry(entry)] : [])),
  }
}

/**
 * What the other machine answered, field by field. Throws a SourceError
 * ('bad-output') when it is not an answer of version 1 at all.
 */
export function checkAnswer(raw: unknown): RunsAnswer {
  if (!isObject(raw) || raw.version !== 1) throw badAnswer('version')
  const name = text(raw.name, 60)
  const where = text(raw.where, 60)
  const readAt = time(raw.readAt)
  if (name === null || where === null || readAt === UNKNOWN || !Array.isArray(raw.runs)) throw badAnswer('shape')
  const runs: Run[] = []
  for (const row of raw.runs.slice(0, MAX_RUNS)) {
    const id = isObject(row) ? uuid(row.id) : null
    // Without an id of its own a run cannot belong to a card. The same id twice: the first, which is the newer.
    if (isObject(row) && id !== null && !runs.some((run) => run.id === id)) runs.push(checkRun(row, id))
  }
  return { version: 1, name, where, readAt, problem: oneOf(raw.problem, PROBLEMS), runs }
}

/**
 * The address of GIAO_BAN_RUNS_URL; null when none is set. Anything that is
 * not a plain http or https address is an error, not a setting that is left
 * out: the board would look as if the other machine had no runs.
 */
export function parseRunsUrl(value: string | undefined): URL | null {
  if (value === undefined || value.trim() === '') return null
  let url: URL | null = null
  try {
    url = new URL(value.trim())
  } catch {
    // not an address at all
  }
  const wrong = !url
    ? 'is not an address'
    : url.protocol !== 'http:' && url.protocol !== 'https:'
      ? 'must be an http or https address'
      : url.username !== '' || url.password !== ''
        ? 'must not hold a name or a password'
        : url.search !== '' || url.hash !== ''
          ? 'must not hold a "?" or a "#"'
          : null
  // The address itself is not repeated: this text goes into a log.
  if (wrong !== null) throw new Error(`GIAO_BAN_RUNS_URL ${wrong} (for example http://machine/runs.json)`)
  return url
}

/**
 * Ask the address once. Rejects with a SourceError: 'timeout' when the whole
 * answer is not there in time, 'failed' when the machine cannot be reached
 * or answers anything but 200 (a redirect too: it is not followed),
 * 'bad-output' when the answer is too large, not JSON or not in the shape.
 */
export function readRuns(
  url: URL,
  opts: { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal } = {},
): Promise<RunsAnswer> {
  const timeoutMs = opts.timeoutMs ?? RUNS_TIMEOUT_MS
  const maxBytes = opts.maxBytes ?? RUNS_MAX_BYTES
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? overHttps : overHttp
    // A connection of its own for every read: nothing is kept open between two reads.
    const req = send(url, { method: 'GET', agent: false, headers: { Accept: 'application/json' }, signal: opts.signal })
    let settled = false
    const fail = (error: SourceError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.destroy()
      reject(error)
    }
    const timer = setTimeout(() => fail(new SourceError('timeout', `no answer within ${timeoutMs} ms`)), timeoutMs)
    req.on('error', () => fail(new SourceError('failed', 'the machine could not be reached')))
    req.on('response', (res) => {
      if (res.statusCode !== 200) return fail(new SourceError('failed', `the machine answered with status ${res.statusCode}`))
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) fail(new SourceError('bad-output', `the answer is larger than ${maxBytes} bytes`))
        else chunks.push(chunk)
      })
      res.on('end', () => {
        if (settled) return
        let answer: RunsAnswer
        try {
          answer = checkAnswer(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (err) {
          return fail(err instanceof SourceError ? err : new SourceError('bad-output', 'the answer is not JSON'))
        }
        settled = true
        clearTimeout(timer)
        resolve(answer)
      })
      // Cut off before its end.
      res.on('close', () => fail(new SourceError('failed', 'the answer was cut off')))
    })
    req.end()
  })
}
