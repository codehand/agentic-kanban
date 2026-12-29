/**
 * detail.ts — what is inside one item, for the card somebody has open.
 *
 * Nothing here runs by itself: Orca is asked only when a request for a detail
 * comes in, so only while a page shows one.
 *
 *   - Only an item that is on the board now is read, and of workers only
 *     those in that item's own links. The page names a worker, a step and
 *     a history entry by keys made here; Orca's handles never leave the
 *     server and are never taken from a request.
 *   - Equal requests share one read: a read that is running is joined, and an
 *     answer younger than FRESH_MS is given again as it is. Three pages on
 *     one card cost what one costs.
 *   - A read that fails changes nothing: the last good answer stays, with why
 *     the newest read failed. The board's own reads are not touched.
 *   - Orca gives only the newest part of a worker's log, and no way back to
 *     earlier entries. The steps seen while a card is open are kept here, so
 *     the page can go back through those.
 *   - What nobody asked for during KEEP_MS is forgotten, when the next request comes.
 *   - When the numbers of runs on another machine are read (runs.ts), a card
 *     gets those of its own runs with it. An address of the card that belongs
 *     to such a run is then not given as a link as well.
 */
import { createHash } from 'node:crypto'
import type { Board } from './board.js'
import type { CardRuns, Runs } from './runs.js'
import {
  SourceError,
  type DetailSource,
  type SourceAsk,
  type SourceDetail,
  type SourceEvent,
  type SourceFailure,
  type SourceMachine,
  type SourcePr,
  type SourceStep,
  type SourceWorkerLog,
  type SourceWorkerState,
} from './source.js'

/** An answer younger than this is given again without asking Orca. The page asks every 10 s. */
export const FRESH_MS = 8_000

/** The same for a worker that has ended: its log does not change any more. */
export const ENDED_FRESH_MS = 60_000

/** What nobody asked for this long is forgotten. */
export const KEEP_MS = 5 * 60_000

/** Steps of a worker given at first, and added by one 'Xem các bước trước'. */
export const STEPS_PAGE = 20

/** Steps kept per worker; the oldest go first. */
const MAX_STEPS = 2_000

export interface DetailWorker {
  /** Names the worker in a request for its steps. */
  key: string
  agent: string | null
  state: string | null
  startedAt: number | null
  settledAt: number | null
  /** Asked only for a worker that has not ended; null when Orca does not say. */
  live: boolean | null
  lastStepAt: number | null
}

export interface DetailEvent {
  /** Tells the entries apart for the page; made here, like the keys of workers and steps. */
  key: string
  at: number
  kind: string
  who: { kind: string; name: string | null }
  from: string | null
  to: string | null
  text: string | null
  /** Its text is the report, which stands above the history already: it is not given again. */
  isReport: boolean
  asks: boolean
  answers: boolean
  images: number
  links: SourceEvent['links']
  wait: SourceEvent['wait']
  fields: SourceEvent['fields']
}

export interface ItemDetail {
  doneMeans: string | null
  description: string | null
  /** What a report says, when it stands in the bot's comment. Not given when the description says it already. */
  report: string | null
  /** What the item asks its owner now; null when it asks nothing. */
  question: { context: string | null; questions: SourceAsk[] } | null
  wait: { text: string; at: number | null } | null
  /** When the bot looks at the item again by itself: the soonest time that is still ahead, else null. */
  wakesAt: number | null
  prs: SourcePr[]
  urls: string[]
  workers: DetailWorker[]
  /** Newest first. */
  events: DetailEvent[]
  eventsCut: boolean
  /** The runs a tool on another machine made for this item; null when it has none, or no such tool is set. */
  runs: CardRuns | null
  /** No numbers of runs were ever read, and a link of the item may be a run: it is still shown as a link. */
  runsNeverRead: boolean
}

export interface ItemAnswer {
  /** Clock of the board; every other time is on the same clock. */
  now: number
  /** Last good read; null when there was none. */
  readAt: number | null
  /** Why the newest read failed; null when it did not. With it, `detail` is of the read before. */
  error: SourceFailure | null
  detail: ItemDetail | null
}

export interface WorkerAnswer {
  now: number
  readAt: number | null
  error: SourceFailure | null
  /** Orca no longer knows this worker. */
  gone: boolean
  model: string | null
  live: boolean | null
  /** Newest first. */
  steps: SourceStep[]
  /** The server holds earlier steps than these. */
  more: boolean
  /** The log goes back further than the server has ever seen. */
  omitted: boolean
}

export interface DetailService {
  /** null: the item is not on the board. */
  item(botKey: string, itemId: string): Promise<ItemAnswer | null>
  /**
   * The steps of one worker of an item, from the newest down to the step
   * `from` (a step the page already shows), and with `more` a page beyond it.
   * null: the item is not on the board, or has no such worker.
   */
  worker(botKey: string, itemId: string, workerKey: string, from?: string, more?: boolean): Promise<WorkerAnswer | null>
}

interface Slot<T> {
  value: T | null
  readAt: number | null
  error: SourceFailure | null
  /** Orca's word for the refusal, when the newest read was refused. */
  code: string | null
  freshUntil: number
  reading: Promise<void> | null
  usedAt: number
}

/** A key for the page that stands for one of Orca's handles and says nothing about it. */
function keyOf(handle: string): string {
  return createHash('sha256').update(handle).digest('hex').slice(0, 16)
}

/** Whether `whole` says all of `text`, however its lines are broken. */
function says(whole: string | null, text: string): boolean {
  const flat = (words: string) => words.replace(/\s+/g, ' ').trim()
  return whole !== null && flat(whole).includes(flat(text))
}

/** The question an item asks now: the newest entry that asks and has no answer yet. */
function openQuestion(detail: SourceDetail): ItemDetail['question'] {
  if (!detail.asks) return null
  const answered = new Set(detail.events.flatMap((event) => (event.answers === null ? [] : [event.answers])))
  const asked = [...detail.events].reverse().find((event) => event.ask !== null && !answered.has(event.id))
  return asked?.ask ?? { context: detail.questionLine, questions: [] }
}

export function createDetail(opts: {
  board: Pick<Board, 'find'>
  source: DetailSource
  /** The numbers of runs on another machine. Without it a card has none, and nothing about them is said. */
  runs?: Pick<Runs, 'forCard'>
  freshMs?: number
  endedFreshMs?: number
  keepMs?: number
  now?: () => number
  /** Called when a read starts or stops failing. Only what kind of read, and Orca's word for the failure. */
  onChange?: (what: string, failure: { reason: SourceFailure; code: string | null } | null) => void
}): DetailService {
  const { board, source } = opts
  const freshMs = opts.freshMs ?? FRESH_MS
  const endedFreshMs = opts.endedFreshMs ?? ENDED_FRESH_MS
  const keepMs = opts.keepMs ?? KEEP_MS
  const now = opts.now ?? Date.now

  const items = new Map<string, Slot<SourceDetail>>()
  const states = new Map<string, Slot<SourceWorkerState>>()
  const logs = new Map<string, Slot<SourceWorkerLog>>()

  function forget(): void {
    for (const slots of [items, states, logs] as Map<string, Slot<unknown>>[]) {
      for (const [key, slot] of slots) {
        if (slot.reading === null && slot.usedAt < now() - keepMs) slots.delete(key)
      }
    }
  }

  /**
   * The slot of `key`, read again when it is not fresh. A read that is
   * running is joined. `read` gets the value of the read before.
   */
  async function use<T>(
    slots: Map<string, Slot<T>>,
    key: string,
    what: string,
    read: (before: T | null) => Promise<T>,
    freshFor: (value: T) => number = () => freshMs,
  ): Promise<Slot<T>> {
    let slot = slots.get(key)
    if (!slot) {
      slot = { value: null, readAt: null, error: null, code: null, freshUntil: 0, reading: null, usedAt: 0 }
      slots.set(key, slot)
    }
    const mine = slot
    mine.usedAt = now()
    if (mine.reading === null && now() >= mine.freshUntil) {
      mine.reading = read(mine.value)
        .then(
          (value) => {
            if (mine.error !== null) opts.onChange?.(what, null)
            Object.assign(mine, { value, readAt: now(), error: null, code: null, freshUntil: now() + freshFor(value) })
          },
          (err: unknown) => {
            // Only the kind of failure is kept. What Orca said is not: it is never sent or logged.
            const reason = err instanceof SourceError ? err.reason : 'failed'
            const code = err instanceof SourceError ? err.code : null
            if (mine.error !== reason || mine.code !== code) opts.onChange?.(what, { reason, code })
            Object.assign(mine, { error: reason, code, freshUntil: now() + freshMs })
          },
        )
        .finally(() => {
          mine.reading = null
        })
    }
    if (mine.reading !== null) await mine.reading
    return mine
  }

  const machineKey = (machine: SourceMachine | null, ctx: string) => `${machine?.on ?? ''}\n${ctx}`

  function stateOf(machine: SourceMachine | null, ctx: string): Promise<Slot<SourceWorkerState>> {
    return use(
      states,
      machineKey(machine, ctx),
      'state of a worker',
      () => source.showWorker(machine, ctx),
      (state) => (state.live === false ? endedFreshMs : freshMs),
    )
  }

  function logOf(machine: SourceMachine | null, ctx: string): Promise<Slot<SourceWorkerLog>> {
    return use(
      logs,
      machineKey(machine, ctx),
      'log of a worker',
      async (before) => {
        const log = await source.readWorker(machine, ctx)
        if (before === null) return log
        // Orca gives the newest part only: put it after what was seen before.
        const steps = new Map(before.steps.map((step) => [step.key, step]))
        const joins = log.steps.some((step) => steps.has(step.key))
        // Nothing in common and more before it: steps in between were missed. Start again from here.
        if (log.steps.length > 0 && !joins && log.omitted) return log
        for (const step of log.steps) steps.set(step.key, step) // a step seen before keeps its place
        return { steps: [...steps.values()].slice(-MAX_STEPS), omitted: before.omitted, live: log.live }
      },
      (log) => (log.live === false ? endedFreshMs : freshMs),
    )
  }

  return {
    async item(botKey, itemId) {
      forget()
      const found = board.find(botKey, itemId)
      if (!found) return null
      const slot = await use(items, `${botKey}\n${itemId}`, 'detail of an item', () => source.showItem(found.bot, itemId))
      const detail = slot.value
      if (detail === null) return { now: now(), readAt: null, error: slot.error, detail: null }

      // Whether a worker still runs is asked only for one that has not ended.
      const workers = await Promise.all(
        detail.workers.map(async (worker): Promise<DetailWorker> => {
          const state = worker.settledAt === null ? await stateOf(found.bot.machine, worker.ctx) : null
          const idleMs = state?.value?.idleMs ?? null
          return {
            key: keyOf(worker.ref),
            agent: worker.agent,
            state: worker.state,
            startedAt: worker.startedAt,
            settledAt: worker.settledAt,
            live: state?.value?.live ?? null,
            lastStepAt: state && state.readAt !== null && idleMs !== null ? state.readAt - idleMs : null,
          }
        }),
      )
      // Chosen now, not when Orca was read: a time that has passed since then is not given any more.
      const ahead = detail.wakes.filter((at) => at > now())
      // The runs of this card, picked from the addresses it links to. Such an address is shown with its run only.
      const card = opts.runs?.forCard(detail.urls) ?? null
      const isLink = (address: string | null) => address === null || card === null || !card.isRun(address)
      const prs: SourcePr[] = []
      for (const pr of [...detail.prs, ...detail.workers.flatMap((worker) => (worker.pr ? [worker.pr] : []))]) {
        if (!prs.some((seen) => seen.repo === pr.repo && seen.number === pr.number && seen.url === pr.url)) prs.push(pr)
      }
      // A report and a description that say the same are shown once: the one that says more.
      const { report } = detail
      const description = report !== null && detail.description !== null && says(report, detail.description) ? null : detail.description
      return {
        now: now(),
        readAt: slot.readAt,
        error: slot.error,
        detail: {
          doneMeans: detail.doneMeans,
          description,
          report: report === null || says(description, report) ? null : report,
          question: openQuestion(detail),
          wait: detail.wait,
          wakesAt: ahead.length > 0 ? Math.min(...ahead) : null,
          prs,
          urls: detail.urls.filter(isLink),
          workers,
          events: [...detail.events].reverse().flatMap((event): DetailEvent[] => {
            const links = event.links.filter((linkOf) => linkOf.kind !== 'url' || isLink(linkOf.text))
            const isReport = report !== null && event.text !== null && says(event.text, report) && says(report, event.text)
            // An entry that linked runs and nothing else has nothing left to say.
            if (event.kind === 'linked' && event.links.length > 0 && links.length === 0) return []
            return [
              {
                key: keyOf(event.id),
                at: event.at,
                kind: event.kind,
                who: { kind: event.actor.kind, name: event.actor.botId === null ? null : (found.names.get(event.actor.botId) ?? null) },
                from: event.from,
                to: event.to,
                text: isReport ? null : event.text,
                isReport,
                asks: event.ask !== null,
                answers: event.answers !== null,
                images: event.images,
                links,
                wait: event.wait,
                fields: event.fields,
              },
            ]
          }),
          eventsCut: detail.eventsCut,
          runs: card?.runs ?? null,
          runsNeverRead: card?.neverRead ?? false,
        },
      }
    },

    async worker(botKey, itemId, workerKey, from, more) {
      forget()
      const found = board.find(botKey, itemId)
      if (!found) return null
      // Which workers the item has is Orca's own answer about the item (usually the one just given to the page).
      const item = await use(items, `${botKey}\n${itemId}`, 'detail of an item', () => source.showItem(found.bot, itemId))
      const empty = { now: now(), readAt: null, gone: false, model: null, live: null, steps: [], more: false, omitted: false }
      if (item.value === null) return { ...empty, error: item.error ?? 'failed' }
      const worker = item.value.workers.find((candidate) => keyOf(candidate.ref) === workerKey)
      if (!worker) return null

      const [state, log] = await Promise.all([
        stateOf(found.bot.machine, worker.ctx),
        logOf(found.bot.machine, worker.ctx),
      ])
      const newestFirst = [...(log.value?.steps ?? [])].reverse()
      const at = from === undefined ? -1 : newestFirst.findIndex((step) => step.key === from)
      const count = at === -1 ? STEPS_PAGE : at + 1 + (more ? STEPS_PAGE : 0)
      const gone = log.code === 'dispatch_not_found'
      return {
        now: now(),
        readAt: log.readAt,
        error: gone ? null : log.error,
        gone,
        model: state.value?.model ?? null,
        live: log.value?.live ?? state.value?.live ?? null,
        steps: newestFirst.slice(0, count),
        more: count < newestFirst.length,
        omitted: log.value?.omitted ?? false,
      }
    },
  }
}
