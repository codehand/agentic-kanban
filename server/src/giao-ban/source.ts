/**
 * source.ts — where the Giao ban board reads its bots and their work items.
 *
 * The board only knows this interface. The one source today is the Orca
 * command line of this Mac (orca-source.ts); another source can be added
 * later without touching the board or the page.
 *
 * A source only reads. Nothing in this interface creates, changes or closes
 * anything.
 */

/** A machine other than this one: `name` is shown, `on` is how the source addresses it. */
export interface SourceMachine {
  name: string
  on: string
}

/** A bot. `machine` is null for a bot of this Mac. Two machines may reuse a name; `id` + machine is the identity. */
export interface SourceBot {
  id: string
  name: string
  machine: SourceMachine | null
}

export interface SourceRoster {
  bots: SourceBot[]
  /** Names of machines the source could not reach; their bots are missing from `bots`. */
  away: string[]
}

export interface SourceItem {
  id: string
  /** The number people call the item by. Each machine counts on its own. null when the source gave none. */
  number: number | null
  title: string
  /** As the source names it; the board shows the statuses it knows and leaves out the rest. */
  status: string
  /** The question for the owner, else what the item waits for, else null. */
  line: string | null
  /** Only from something sure (a repository the item links to); null when unknown. */
  project: string | null
  /** The repositories the item's links name, each once, in the order of the links: for the view by project. */
  repos: string[]
  /** The workers the item was handed to, in the order of its links: for the view by project. */
  workers: ItemWorker[]
  /**
   * The whole question of an item that needs its owner, else the whole note of
   * what it waits for; null when there is none. For its dates only (waits.ts).
   */
  note: string | null
  /** The automations that are on and will wake the item's bot, in the order of its links: for what it waits for. */
  wakes: ItemWake[]
  /** True for a report: it needs its owner only to be seen, and asks nothing. */
  report: boolean
  /** What the item asks its owner now, when the board may offer buttons for it; null for anything else. */
  ask: ItemAsk | null
  /** Milliseconds since the epoch. */
  updatedAt: number
  closedAt: number | null
}

/**
 * What an item asks, when its bot has said that it can be answered on the
 * board: one question or several, each with choices of which one is taken.
 */
export interface ItemAsk {
  /** ASK_ID: the id of the entry that asked it ('e2289'). A new question has a new one. */
  id: string
  questions: SourceAsk[]
}

/** The id of a question: that of the entry of the history that asked it. */
export const ASK_ID = /^e\d{1,15}$/

/** A worker of an item, as far as the list of items tells: enough to ask where it runs. */
export interface ItemWorker {
  /** The handle to read it with (its newest run). Never leaves the server. */
  ctx: string
  /** True when it has ended. */
  ended: boolean
}

/** An automation of an item, as far as the list of items tells. */
export interface ItemWake {
  /** Its id (SourceAutomation). Never leaves the server. */
  ref: string
  /** When it wakes the bot next, or did last; null when the source gives no time. */
  at: number | null
  /** True when something that happens starts it. */
  onEvent: boolean
}

/** An automation: when it runs, and nothing else of it. */
export interface SourceAutomation {
  id: string
  /** Its schedule: a cron line or an RRULE; null when it has none. */
  rrule: string | null
  /** True when it runs one time. */
  once: boolean
}

/** Why a read failed: no answer in time, an answer that says no, or an answer that cannot be read. */
export type SourceFailure = 'timeout' | 'failed' | 'bad-output'

export class SourceError extends Error {
  constructor(
    readonly reason: SourceFailure,
    message: string,
    /** The source's own word for a refusal ('not_found'), when it gave one. */
    readonly code: string | null = null,
  ) {
    super(message)
  }
}

export interface BoardSource {
  /** The bots that exist now. Rejects with a SourceError when they cannot be read. */
  listBots(): Promise<SourceRoster>
  /**
   * One bot's open items, and its items closed at or after `closedSince`
   * (older closed items may be left out). Rejects with a SourceError when the
   * bot cannot be read.
   */
  listItems(bot: SourceBot, closedSince: number): Promise<SourceItem[]>
}

/**
 * Where a worker runs: `repo` is the name of the repository its workspace
 * belongs to, null for a workspace that is no repository. That does not
 * change for as long as the worker exists.
 */
export interface WorkerPlace {
  repo: string | null
}

/** Reads for the view by project: a few per round of the board, never for a page that waits. A source only reads. */
export interface PlaceSource {
  /** null: the source names no workspace for the worker (yet). Rejects with a SourceError when it cannot be read. */
  workerPlace(machine: SourceMachine | null, ctx: string): Promise<WorkerPlace | null>
}

/** The automations of a machine, for what the waiting items wait for (waits.ts): once per round at most. */
export interface AutomationSource {
  /** Rejects with a SourceError that says nothing of the answer: what an automation is told to do is private. */
  listAutomations(machine: SourceMachine | null): Promise<SourceAutomation[]>
}

// ---- what is inside one item: read only while somebody has its card open ----
//
// Every field below is filled from an allow-list, one by one (orca-source.ts).
// Free text has passed mask.ts. Nothing of the source is passed through whole.

/** A pull request, as the source last saw it. */
export interface SourcePr {
  /** 'owner/repo'. */
  repo: string | null
  number: number | null
  /** http or https only. */
  url: string | null
  title: string | null
  /** open, merged, closed… as the source names it. */
  state: string | null
  /** success, failure, pending… */
  checks: string | null
  review: string | null
}

/** A worker an item was handed to. */
export interface SourceWorker {
  /** The worker's first handle: the same for as long as the item links to it. Never leaves the server. */
  ref: string
  /** The handle to read it with (its newest run). Never leaves the server. */
  ctx: string
  agent: string | null
  /** working, completed, stopped… */
  state: string | null
  startedAt: number | null
  settledAt: number | null
  pr: SourcePr | null
}

export interface SourceOption {
  label: string
  detail: string | null
}

/** One question to the owner, with what can be answered. */
export interface SourceAsk {
  prompt: string
  options: SourceOption[]
  /** Index of the option the bot would take; null when it names none. */
  recommended: number | null
}

/** One entry of an item's history. */
export interface SourceEvent {
  /** The entry's place in the history ('e41'). */
  id: string
  at: number
  /** made, status, commented, linked, wait_ended, edited… */
  kind: string
  /** Who did it: a bot (by its id), the owner, or the source itself. */
  actor: { kind: string; botId: string | null }
  /** A change of status. */
  from: string | null
  to: string | null
  /** A comment, or the note of a change of status. */
  text: string | null
  /** A comment that asks the owner something: what leads up to the questions, and the questions. */
  ask: { context: string | null; questions: SourceAsk[] } | null
  /** A comment that answers a question: the id of the entry that asked. */
  answers: string | null
  /** Pictures attached to a comment: how many, never the pictures or where they are. */
  images: number
  /** What was linked: a worker, a pull request, an address, a timer. */
  links: { kind: 'worker' | 'pr' | 'url' | 'timer' | 'other'; text: string | null }[]
  /** A wait that ended: its name and how (deadline, cancelled). */
  wait: { name: string | null; ending: string | null } | null
  /** Fields that were edited, with their new text. */
  fields: { name: string; to: string | null }[]
}

/** A file attached to an item. */
export interface SourceFile {
  name: string
  /** Where it is on the item's machine. Never leaves the server. */
  path: string
  /** When it was attached; null when the source does not say. */
  at: number | null
}

export interface SourceDetail {
  doneMeans: string | null
  description: string | null
  /** True while the item asks its owner something. */
  asks: boolean
  /** The whole text of a report that stands in its comment; null when there is none, or when the item is no report. */
  report: string | null
  /** That question in one line, for when the history holds no entry with its options. */
  questionLine: string | null
  wait: { text: string; at: number | null } | null
  /**
   * When the bot looks at the item again by itself: the time of every timer
   * that is on. The source keeps a timer that has run as on, with its old
   * time, so some of these may be past.
   */
  wakes: number[]
  prs: SourcePr[]
  /** Other addresses the item links to: http and https only. */
  urls: string[]
  /** In the order they were attached, so that the place of one does not change when another comes. */
  files: SourceFile[]
  /** The numbers of other cards of the same machine that the item links to. */
  cards: number[]
  workers: SourceWorker[]
  /** The whole history, oldest first. */
  events: SourceEvent[]
  /** True when the history was longer than the source reads: the newest entries are missing. */
  eventsCut: boolean
}

/** Whether a worker still runs, and with what. */
export interface SourceWorkerState {
  model: string | null
  /** True while its program runs; null when the source does not say. */
  live: boolean | null
  /** How long before the read its last step was; null when the source does not say. */
  idleMs: number | null
}

/** One step of a worker: a tool it used, or something it said. */
export interface SourceStep {
  /** Made by the server from the entry's place in the log; says nothing about it. */
  key: string
  at: number
  kind: 'tool' | 'say'
  /** The tool's name. */
  tool: string | null
  /** running, completed, failed. */
  state: string | null
  /** For a tool its own short description, or the base name of the file; for 'say' the worker's words. */
  text: string | null
}

export interface SourceWorkerLog {
  /** Oldest first. The source gives the newest part of a log only. */
  steps: SourceStep[]
  /** True when the log is longer than what was read. */
  omitted: boolean
  live: boolean | null
}

/** An item that was read by its number. */
export interface SourceNumbered {
  id: string
  title: string
  status: string
  closedAt: number | null
  /** Name of its bot. */
  bot: string | null
  detail: SourceDetail
}

/** Reads of one item, for the detail of a card. A source only reads. */
export interface DetailSource {
  showItem(bot: SourceBot, itemId: string): Promise<SourceDetail>
  /** The item with a number, which counts per machine; null when there is none. */
  showNumbered(machine: SourceMachine | null, number: number): Promise<SourceNumbered | null>
  showWorker(machine: SourceMachine | null, ctx: string): Promise<SourceWorkerState>
  readWorker(machine: SourceMachine | null, ctx: string): Promise<SourceWorkerLog>
}
