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
 *   - A text may name another card ('#45', 'M170', '[words](item:45)'). One on
 *     the board is found there. For one that is not, Orca is asked, but only
 *     when an open card names it, for few of them, one after the other, and
 *     the answer is kept for long: no request can choose what is read.
 *   - A file is named by a key too, made from its path. Where it is never
 *     leaves the server.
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
import type { Files, OpenedFile } from './files.js'
import type { CardRuns, Runs } from './runs.js'
import {
  SourceError,
  type DetailSource,
  type SourceAsk,
  type SourceDetail,
  type SourceEvent,
  type SourceFailure,
  type SourceMachine,
  type SourceNumbered,
  type SourcePr,
  type SourceStep,
  type SourceWorkerLog,
  type SourceWorkerState,
} from './source.js'

/** An answer younger than this is given again without asking Orca. The page asks every 10 s. */
export const FRESH_MS = 8_000

/** The same for a worker that has ended: its log does not change any more. */
export const ENDED_FRESH_MS = 60_000

/** The same for a card that is not on the board and was read because another names it. */
export const NAMED_FRESH_MS = 10 * 60_000

/** How many such cards one card can bring in; what it names beyond them stays text. */
export const MAX_NAMED = 12

/** How long the first answer about a card waits for them. Later ones come with the next answer. */
const NAMED_WAIT_MS = 1_000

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

/** Another card that a text of this one names, and that can be opened. */
export interface DetailMention {
  /** As it stands in the text, '#45' or 'M170'; '[words](item:45)' counts as '#45'. */
  name: string
  title: string
  /** Where it is on the board; null when it is closed for long and only this card leads to it. */
  card: { bot: string; id: string } | null
}

export interface DetailFile {
  /** Names the file in a request for it, whatever comes before it in the list. */
  key: string
  name: string
  at: number | null
  /** Whether it can be opened from here. */
  opens: boolean
}

export interface ItemDetail {
  doneMeans: string | null
  description: string | null
  /** What a report says, when it stands in the bot's comment. Not given when the description says it already. */
  report: string | null
  /**
   * What the item asks its owner now; null when it asks nothing. `id` is that
   * of the question (ItemAsk): the page puts buttons only beside the question
   * they answer. null when the history does not show it.
   */
  question: { id: string | null; context: string | null; questions: SourceAsk[] } | null
  wait: { text: string; at: number | null } | null
  /** When the bot looks at the item again by itself: the soonest time that is still ahead, else null. */
  wakesAt: number | null
  prs: SourcePr[]
  urls: string[]
  files: DetailFile[]
  /** The cards it links to, by their names ('#45'): `mentions` says which of them can be opened. */
  cards: string[]
  mentions: DetailMention[]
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
  /** Of a card that is not on the board, what the board would have said of it. */
  card?: { number: string; title: string; status: string; bot: string | null }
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
  /**
   * null: the item is not on the board. With `named`, the card that is not on
   * the board and that this item names so; null when it names none.
   */
  item(botKey: string, itemId: string, named?: string): Promise<ItemAnswer | null>
  /** A file of an item, by its key. null when the item has no such file, or it cannot be opened. */
  file(botKey: string, itemId: string, fileKey: string): Promise<OpenedFile | null>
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
  return asked ? { id: asked.id, ...asked.ask! } : { id: null, context: detail.questionLine, questions: [] }
}

/**
 * '#45' and 'M170', standing by themselves; also '#45' out of '(item:45)'.
 * What is no mark of a machine is sorted out by the board. board.js finds the
 * same names (MARKS there). One digit alone is no name: 'Script #2' counts
 * scripts. '(item:2)' says what it means.
 */
const NAME = /\(item:(\d{1,9})\)|(?<![\p{L}\p{N}_/#&.-])(?:#|[\p{Lu}\p{Lo}]{1,20}(?:\d{1,3}-)?)\d{2,9}(?![\p{L}\p{N}_-])/gu

/** 'PR #12', 'issue #12': a number of the forge, not of a card. */
const OF_THE_FORGE = /(?:^|[^\p{L}])(?:PR|MR|pull request|merge request|issue)s?\s?$/iu

const cardsOf = (detail: SourceDetail): string[] => detail.cards.map((number) => `#${number}`)

/** Every card an item links to or its texts name, once. What the page shows as a link is for the page to say. */
function namesIn(detail: SourceDetail): string[] {
  const asks = (ask: SourceEvent['ask']) => (ask ? [ask.context, ...ask.questions.flatMap((one) => [one.prompt, ...one.options.flatMap((option) => [option.label, option.detail])])] : [])
  const texts = [
    detail.description, detail.report, detail.doneMeans, detail.questionLine, detail.wait?.text,
    ...[...detail.events].reverse().flatMap((event) => [event.text, ...asks(event.ask), ...event.fields.map((field) => field.to)]),
  ]
  const names = new Set(cardsOf(detail)) // first: what is linked counts before what is only named
  for (const text of texts) {
    for (const found of (text ?? '').matchAll(NAME)) {
      if (found[1]) names.add(`#${found[1]}`)
      else if (!OF_THE_FORGE.test(text!.slice(Math.max(0, found.index - 20), found.index))) names.add(found[0])
    }
  }
  return [...names]
}

export function createDetail(opts: {
  board: Pick<Board, 'find' | 'lookup'>
  source: DetailSource
  /** The numbers of runs on another machine. Without it a card has none, and nothing about them is said. */
  runs?: Pick<Runs, 'forCard'>
  /** The files of this Mac. Without it every file is named only. */
  files?: Files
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
  const numbered = new Map<string, Slot<{ item: SourceNumbered | null }>>()

  function forget(): void {
    for (const slots of [items, states, logs, numbered] as Map<string, Slot<unknown>>[]) {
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

  type Found = NonNullable<ReturnType<Board['find']>>
  type Named = NonNullable<ReturnType<Board['lookup']>>

  const itemOf = (found: Found, botKey: string, itemId: string) =>
    use(items, `${botKey}\n${itemId}`, 'detail of an item', () => source.showItem(found.bot, itemId))

  /** The cards an item names, by their name: those on the board, and the first few that are not. */
  function namedBy(botKey: string, itemId: string, detail: SourceDetail): { on: DetailMention[]; off: [string, Named][] } {
    const on: DetailMention[] = []
    const off: [string, Named][] = []
    for (const name of namesIn(detail)) {
      const named = board.lookup(botKey, name)
      if (!named) continue
      if (named.card) {
        const { bot, id, title } = named.card
        if (bot !== botKey || id !== itemId) on.push({ name, title, card: { bot, id } })
      } else if (off.length < MAX_NAMED) off.push([name, named])
    }
    return { on, off }
  }

  /** A card that is not on the board: one closed for long. Any other comes onto the board by itself, or is none. */
  async function closed({ machine, number }: Named): Promise<{ slot: Slot<unknown>; item: SourceNumbered | null }> {
    const slot = await use(
      numbered,
      machineKey(machine, String(number)),
      'a card that another names',
      async () => ({ item: await source.showNumbered(machine, number) }),
      () => NAMED_FRESH_MS,
    )
    const item = slot.value?.item ?? null
    return { slot, item: item && (item.status === 'done' || item.status === 'canceled') ? item : null }
  }

  /** What the texts of an item lead to. Only an open card brings in cards that are not on the board. */
  async function mentionsOf(botKey: string, itemId: string, detail: SourceDetail, open: boolean): Promise<DetailMention[]> {
    const { on, off } = namedBy(botKey, itemId, detail)
    if (!open || off.length === 0) return on
    const read: DetailMention[] = []
    const reading = (async () => {
      for (const [name, named] of off) {
        const { item } = await closed(named)
        if (item) read.push({ name, title: item.title, card: null })
      }
    })()
    let timer: NodeJS.Timeout | undefined
    await Promise.race([reading, new Promise<void>((done) => (timer = setTimeout(done, NAMED_WAIT_MS)))])
    clearTimeout(timer)
    return [...on, ...read]
  }

  /** What is given of an item, besides what is asked anew for a card on the board. */
  function shown(
    detail: SourceDetail,
    names: Map<string, string>,
    more: Pick<ItemDetail, 'workers' | 'files' | 'mentions'>,
  ): ItemDetail {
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
      doneMeans: detail.doneMeans,
      description,
      report: report === null || says(description, report) ? null : report,
      question: openQuestion(detail),
      wait: detail.wait,
      wakesAt: ahead.length > 0 ? Math.min(...ahead) : null,
      prs,
      cards: cardsOf(detail),
      urls: detail.urls.filter(isLink),
      ...more,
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
            who: { kind: event.actor.kind, name: event.actor.botId === null ? null : (names.get(event.actor.botId) ?? null) },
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
    }
  }

  return {
    async item(botKey, itemId, name) {
      forget()
      const found = board.find(botKey, itemId)
      if (!found) return null
      const slot = await itemOf(found, botKey, itemId)
      const detail = slot.value
      if (name !== undefined) {
        // Never what the request says: a card is given only when this one, open and read, names it.
        const named = found.open && detail ? namedBy(botKey, itemId, detail).off.find(([as]) => as === name)?.[1] : undefined
        const { slot: read, item } = named ? await closed(named) : { slot, item: null }
        if (!named || !item) return null
        const workers = item.detail.workers.map((worker): DetailWorker => ({
          key: keyOf(worker.ref), agent: worker.agent, state: worker.state,
          startedAt: worker.startedAt, settledAt: worker.settledAt, live: false, lastStepAt: null,
        }))
        return {
          now: now(),
          readAt: read.readAt,
          error: read.error,
          card: { number: named.label, title: item.title, status: item.status, bot: item.bot },
          detail: shown(item.detail, found.names, {
            workers,
            files: item.detail.files.map(({ name: as, path, at }) => ({ key: keyOf(path), name: as, at, opens: false })),
            // Seen from a card of the same machine, so that '#45' means the same as in its own text. It leads to the board only.
            mentions: named.machine?.on === found.bot.machine?.on ? await mentionsOf(botKey, item.id, item.detail, false) : [],
          }),
        }
      }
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
      const [files, mentions] = await Promise.all([
        Promise.all(detail.files.map(async ({ name: as, path, at }): Promise<DetailFile> => ({
          key: keyOf(path), name: as, at, opens: found.bot.machine === null && opts.files !== undefined && (await opts.files.opens(path)),
        }))),
        mentionsOf(botKey, itemId, detail, found.open),
      ])
      return {
        now: now(),
        readAt: slot.readAt,
        error: slot.error,
        detail: shown(detail, found.names, { workers, files, mentions }),
      }
    },

    async file(botKey, itemId, fileKey) {
      forget()
      const found = board.find(botKey, itemId)
      if (!found || found.bot.machine !== null || !opts.files) return null
      const file = (await itemOf(found, botKey, itemId)).value?.files.find((one) => keyOf(one.path) === fileKey)
      return file ? opts.files.read(file.path) : null
    },

    async worker(botKey, itemId, workerKey, from, more) {
      forget()
      const found = board.find(botKey, itemId)
      if (!found) return null
      // Which workers the item has is Orca's own answer about the item (usually the one just given to the page).
      const item = await itemOf(found, botKey, itemId)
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
