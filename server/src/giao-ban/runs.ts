/**
 * runs.ts — keep the numbers of the runs fresh, and say which runs belong to
 * a card.
 *
 *   - One loop asks the other machine (runs-source.ts), the next time
 *     RUNS_POLL_MS after the answer before: that machine renews its numbers
 *     about that often, so asking sooner brings nothing.
 *   - A read that fails changes nothing: the last answer with numbers stays,
 *     and a card says that its numbers are the last ones, and of when. So
 *     does an answer in which that machine says it could not read its tool,
 *     and one whose own time of reading is long ago.
 *   - An answer in which that machine has never read its tool holds no
 *     numbers, and does not replace the ones held here.
 *   - The last answer with numbers is kept in a small file of the user's own,
 *     so that a board that starts again while the other machine is off still
 *     has it. The file holds only what the check let through, and goes
 *     through the same check when it is read.
 *   - Which run belongs to a card is decided here, from the addresses the
 *     card links to in Orca: a run belongs when one of them holds the run's
 *     id or the id of its task, as a whole UUID. The page is given the runs
 *     of the card it has open, never the list.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { checkAnswer, UNKNOWN, type Run, type RunLogEntry, type RunsAnswer, type Unknown } from './runs-source.js'
import { SourceError, type SourceFailure } from './source.js'

/** Time between the end of one read and the start of the next. The other machine renews its numbers every 30 s. */
export const RUNS_POLL_MS = 30_000

/**
 * Numbers that the other machine itself read longer ago than this are called
 * the last ones, though its answer came. In step they are at most a minute
 * old (30 s there, 30 s here); twice that is out of step.
 */
export const RUNS_OLD_MS = 2 * 60_000

/** Why the numbers of a card are not of now: the read failed, that machine has a problem, or its own read is long ago. */
export type RunsOld = SourceFailure | 'unreachable' | 'refused' | Unknown | 'stale'

export interface CardLogEntry extends Omit<RunLogEntry, 'at'> {
  /** Milliseconds since the epoch. */
  at: number | Unknown
}

export interface CardRun extends Pick<Run, 'title' | 'state' | 'merge' | 'step' | 'round' | 'costUsd' | 'criteria' | 'reason' | 'url'> {
  /** Tells the runs apart for the page; made here, and says nothing about the run. */
  key: string
  /** Whole minutes it has run: to its end, else to the time the numbers were read. null before it starts. */
  minutes: number | Unknown | null
  /** Newest first. */
  log: CardLogEntry[]
}

/** One piece of work: the runs of one task, newest first. */
export interface CardJob {
  /** 1 for the piece of work that started first. */
  number: number
  runs: CardRun[]
}

/** The runs of one card, as the page shows them. */
export interface CardRuns {
  name: string
  where: string
  /** When the other machine read these numbers. */
  readAt: number
  /** null while the numbers are of now. */
  old: RunsOld | null
  /** The newest piece of work first. */
  jobs: CardJob[]
}

export interface CardLinks {
  /** null: the card has no runs. */
  runs: CardRuns | null
  /** An address that belongs to one of the card's runs: it is shown with the run, and not again as a link. */
  isRun(address: string): boolean
  /** No numbers were ever read, and an address of the card may be a run. */
  neverRead: boolean
}

export interface Runs {
  start(): void
  stop(): void
  /** The runs of a card, from the addresses it links to. */
  forCard(addresses: string[]): CardLinks
}

/** The file a board on `port` keeps its last numbers in: in the user's own Library, outside any checkout. */
export function keepFileOf(home: string, port: number): string {
  return join(home, 'Library', 'Application Support', 'giao-ban', `runs-${port}.json`)
}

/** Stands for an address in the file of kept numbers: numbers of another address are not taken over. */
export function keptFrom(url: URL): string {
  return createHash('sha256').update(url.href).digest('hex')
}

const WHOLE_UUID = /(?<![\w-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])/gi

/** Every whole UUID in a text: one that is a piece of a longer word does not count. */
function uuidsIn(text: string): string[] {
  return (text.match(WHOLE_UUID) ?? []).map((id) => id.toLowerCase())
}

function ms(at: string | null): number | null {
  return at === null || at === UNKNOWN ? null : Date.parse(at)
}

function minutesOf(run: Run, readAt: number): number | Unknown | null {
  if (run.startedAt === null) return null
  const [start, end] = [ms(run.startedAt), run.finishedAt === null ? readAt : ms(run.finishedAt)]
  return start === null || end === null || end < start ? UNKNOWN : Math.floor((end - start) / 60_000)
}

function cardRun(run: Run, readAt: number): CardRun {
  return {
    key: createHash('sha256').update(run.id).digest('hex').slice(0, 16),
    title: run.title,
    state: run.state,
    merge: run.merge,
    step: run.step,
    round: run.round,
    minutes: minutesOf(run, readAt),
    costUsd: run.costUsd,
    criteria: run.criteria,
    reason: run.reason,
    url: run.url,
    log: run.log.map((entry) => ({ ...entry, at: ms(entry.at) ?? UNKNOWN })),
  }
}

/**
 * The runs as pieces of work: two runs of one task are one. They are numbered
 * by when they started, one that has not started last; the newest piece of
 * work comes first, and in it the newest run.
 */
function jobsOf(runs: Run[], readAt: number): CardJob[] {
  // `runs` comes newest first: of two that started at the same time, or not yet, the earlier in it is the newer.
  const newerFirst = (a: Run, b: Run) => (ms(b.startedAt) ?? Infinity) - (ms(a.startedAt) ?? Infinity) || runs.indexOf(a) - runs.indexOf(b)
  const byTask = new Map<string, Run[]>()
  for (const run of runs) {
    const task = run.task ?? run.id
    byTask.set(task, [...(byTask.get(task) ?? []), run])
  }
  const jobs = [...byTask.values()].map((own) => own.sort(newerFirst))
  // A piece of work started when its first run did: the last one in its own list.
  jobs.sort((a, b) => newerFirst(a.at(-1)!, b.at(-1)!))
  return jobs.map((own, index) => ({ number: jobs.length - index, runs: own.map((run) => cardRun(run, readAt)) }))
}

export function createRuns(opts: {
  /** Ask the other machine once (readRuns). */
  read: () => Promise<RunsAnswer>
  /** Where the last answer with numbers is kept, and what stands for the address it came from. */
  keep?: { file: string; from: string }
  pollMs?: number
  oldAfterMs?: number
  now?: () => number
  /** Called when the read starts or stops failing. Only the kind of failure. */
  onChange?: (failure: SourceFailure | null) => void
}): Runs {
  const pollMs = opts.pollMs ?? RUNS_POLL_MS
  const oldAfterMs = opts.oldAfterMs ?? RUNS_OLD_MS
  const now = opts.now ?? Date.now

  /** The last answer that held numbers. */
  let last: RunsAnswer | null = null
  /** Why the newest read failed, and what the newest answer said was wrong on its side. */
  let failure: SourceFailure | null = null
  let problem: RunsAnswer['problem'] = null
  let saved = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = true

  function load(): void {
    if (!opts.keep) return
    try {
      const kept: unknown = JSON.parse(readFileSync(opts.keep.file, 'utf8'))
      if (typeof kept !== 'object' || kept === null) return
      const { version, from, answer } = kept as Record<string, unknown>
      if (version !== 1 || from !== opts.keep.from) return
      const checked = checkAnswer(answer)
      if (checked.readAt !== null) last = checked
    } catch {
      // No file, or not one this board wrote: start without.
    }
  }

  /** Written whole under another name and then put in place: a reader never sees half a file. */
  async function save(answer: RunsAnswer): Promise<void> {
    if (!opts.keep) return
    const text = JSON.stringify({ version: 1, from: opts.keep.from, answer })
    if (text === saved) return
    const half = `${opts.keep.file}.${process.pid}.tmp`
    try {
      await mkdir(dirname(opts.keep.file), { recursive: true, mode: 0o700 })
      await rm(half, { force: true })
      await writeFile(half, text, { mode: 0o600 })
      await rename(half, opts.keep.file)
      saved = text
    } catch {
      // The numbers stay in memory; the next good read tries the file again.
    }
  }

  async function round(): Promise<void> {
    try {
      const answer = await opts.read()
      if (stopped) return
      if (failure !== null) opts.onChange?.(null)
      failure = null
      // Never read over there: nothing in it to take, and nothing to give up for it.
      problem = answer.problem ?? (answer.readAt === null ? UNKNOWN : null)
      if (answer.readAt !== null) {
        last = answer
        await save(answer)
      }
    } catch (err) {
      if (stopped) return
      const reason = err instanceof SourceError ? err.reason : 'failed'
      if (reason !== failure) opts.onChange?.(reason)
      failure = reason
    }
  }

  return {
    start() {
      if (!stopped) return
      stopped = false
      load()
      const run = async () => {
        await round()
        if (!stopped) timer = setTimeout(run, pollMs)
      }
      void run()
    },

    stop() {
      stopped = true
      clearTimeout(timer)
    },

    forCard(addresses) {
      const none = { runs: null, isRun: () => false }
      const linked = new Set(addresses.flatMap(uuidsIn))
      if (last === null || last.readAt === null) return { ...none, neverRead: linked.size > 0 }
      const own = last.runs.filter((run) => linked.has(run.id) || (run.task !== null && linked.has(run.task)))
      if (own.length === 0) return { ...none, neverRead: false }
      const ids = new Set(own.flatMap((run) => (run.task === null ? [run.id] : [run.id, run.task])))
      const readAt = Date.parse(last.readAt)
      return {
        runs: {
          name: last.name,
          where: last.where,
          readAt,
          // Chosen now: numbers that were of now when they came are not for ever.
          old: failure ?? problem ?? (now() - readAt > oldAfterMs ? 'stale' : null),
          jobs: jobsOf(own, readAt),
        },
        isRun: (address) => uuidsIn(address).some((id) => ids.has(id)),
        neverRead: false,
      }
    },
  }
}
