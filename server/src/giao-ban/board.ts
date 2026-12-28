/**
 * board.ts — keeps the Giao ban board's data fresh, and says how old it is.
 *
 * Reading is split so that one slow or absent machine cannot hold back another:
 *
 *   - one loop reads the list of bots;
 *   - one loop per machine reads the items of that machine's bots, one bot
 *     after the other.
 *
 * A loop starts its next round only after the previous one has ended, so
 * reads never overlap within a loop. A read that fails changes nothing: the
 * bot keeps the items of its last good read and is marked as not read.
 *
 * Bots of another machine that disappear from the list while that machine
 * lists no bot at all are kept (the machine is taken to be away). They are
 * only dropped when the machine is listed without them, or when the board
 * restarts.
 *
 * Every item has a number, and each machine counts on its own. So a bot comes
 * with what stands before the numbers of its items: '#' on this Mac, letters
 * of the machine's name for another machine (machineMarks).
 *
 * For the view by project every item comes with the project it belongs to.
 * That is decided in projects.ts; here its reads of Orca are started, after a
 * round and never as a part of it.
 *
 * For what a waiting item waits for (waits.ts) the automations of a machine
 * are read in the same way: after a round, never as a part of it. A read that
 * fails keeps the last answer.
 */
import type { Moment } from './dates.js'
import type { Projects } from './projects.js'
import {
  SourceError,
  type AutomationSource,
  type BoardSource,
  type SourceBot,
  type SourceFailure,
  type SourceItem,
  type SourceMachine,
} from './source.js'
import { inWaitingOrder, onlyWatches, waitOf, type WaitsFor } from './waits.js'

/** Time between two rounds of a loop. With the page's own poll the board is at most ~45 s behind Orca. */
export const POLL_MS = 30_000

/** Closed items stay on the board this long. */
export const DONE_WINDOW_MS = 24 * 60 * 60 * 1000

export const STATUSES = ['planned', 'in_progress', 'waiting', 'needs_you', 'done'] as const
export type Status = (typeof STATUSES)[number]

export interface BoardItem {
  id: string
  /** The item's number on its own machine, shown after the bot's `mark`; null when the source gave none. */
  number: number | null
  title: string
  status: Status
  line: string | null
  project: string | null
  /** The project it stands under in the view by project (projects.ts); null when it has none. */
  belongsTo: string | null
  /** For a waiting item: whether it waits for somebody or for a day to come; null for any other. */
  waitsFor: WaitsFor | null
  /**
   * The next date of an item that waits or needs the owner: when its bot
   * wakes, or a date in its note; null when there is none ahead. `at` is the
   * beginning of the day when `hasHour` is false.
   */
  next: Moment | null
  /** Until when it has to be done, from its title or its note; null when they name no such date ahead, and for a done item. */
  due: Moment | null
  /** When it was closed (done) or last changed (open), ms since the epoch. */
  at: number
}

export interface BoardBot {
  /** Identity: machine + bot id. */
  key: string
  name: string
  /** Name of the other machine the bot lives on; null for this Mac. */
  machine: string | null
  /** What stands before the number of its items: '#' on this Mac, else the mark of its machine ('M'). */
  mark: string
  /** Last good read of this bot's items; null when it was never read. */
  readAt: number | null
  /** True when `items` is not what the source holds now: the last read failed, or is too long ago. */
  stale: boolean
  /** Why the last read failed; null when it did not. */
  error: SourceFailure | null
  items: BoardItem[]
}

export interface BoardSnapshot {
  /** Clock of the board when this was made; every other time is on the same clock. */
  now: number
  pollMs: number
  /**
   * never   — the bots have not been read yet (the source may not be running);
   * ok      — everything was read;
   * partial — something was not read (those bots are stale, or the bot list is);
   * old     — nothing could be read: all of it is old.
   */
  state: 'never' | 'ok' | 'partial' | 'old'
  /** Newest good read of any bot's items (of the bot list while there are no bots). */
  lastGoodAt: number | null
  /** The bot list: last good read, and why the newest read failed (null when it did not). */
  roster: { readAt: number | null; error: SourceFailure | null }
  /** Machines the source says it cannot reach. */
  away: string[]
  /** Items left out because their status is not one the board knows (cancelled ones are not counted). */
  unknownStatus: number
  /**
   * For the view by project: the projects that have an item, in the order of
   * their sections, and whether the table of projects cannot be read (the last
   * good one is in use, or there is none); null when it was read or none is set.
   */
  projects: { names: string[]; unread: 'last' | 'none' | null }
  /**
   * The waiting items of all bots in their two groups, each in its order: the
   * nearest next date first, those without one last, then the newest change.
   */
  waiting: Record<WaitsFor, ItemRef[]>
  bots: BoardBot[]
}

/** An item of the snapshot: the `key` of its bot and its own `id`. */
export interface ItemRef {
  bot: string
  id: string
}

interface BotState {
  bot: SourceBot
  items: SourceItem[]
  readAt: number | null
  error: SourceFailure | null
}

/** The automations of a machine. */
interface Automations {
  /** By id, whether it only watches something; null when they were never read. */
  watching: Map<string, boolean> | null
  reading: boolean
  error: SourceFailure | null
}

interface Loop {
  /** Start a round now, or right after the one that is running. */
  wake(): void
  stop(): void
}

export interface Board {
  start(): void
  stop(): void
  snapshot(): BoardSnapshot
  /**
   * The bot of an item that is on the board now, by the bot's key and the
   * item's id as the snapshot gives them; null for anything else. With it come
   * the names of that machine's bots by id. What is inside an item is only
   * ever read for an item found here.
   */
  find(botKey: string, itemId: string): { bot: SourceBot; names: Map<string, string> } | null
}

function reasonOf(err: unknown): SourceFailure {
  return err instanceof SourceError ? err.reason : 'failed'
}

/** '' for this Mac, else how the source addresses the machine. */
function machineOf(bot: SourceBot): string {
  return bot.machine?.on ?? ''
}

function keyOf(bot: SourceBot): string {
  return JSON.stringify([machineOf(bot), bot.id])
}

/** What stands before the number of an item of this Mac. */
const OWN_MARK = '#'

/** The letters of a name, in upper case. A name without one counts as the word for a machine. */
function lettersOf(name: string): string {
  return (name.normalize('NFC').toUpperCase().match(/\p{L}/gu) ?? ['MÁY']).join('')
}

const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * What stands before the number of an item of another machine (`M127`), by
 * how the source addresses the machine.
 *
 *  - The letters of a machine are the letters of its name, in upper case.
 *    Digits, spaces and signs are left out, so a mark of letters never ends
 *    in something that reads as part of the number.
 *  - The mark is the shortest beginning of those letters that the letters of
 *    no other machine begin with: one letter, and more while two machines
 *    share them. Letters that are the beginning of another machine's are
 *    taken whole (`MAN` beside `MANG`).
 *  - Machines with the same letters get the same beginning, then their place
 *    among themselves (by name, then by address) and a dash: `M1-127`.
 *
 * No two machines get the same mark, and no mark followed by a number reads
 * as another mark with another number. A mark changes only when a machine
 * that shares its first letters comes or goes. So give every machine that is
 * known, also one that does not answer now; `alsoNamed` are machines known by
 * name only: they get no mark, and those with a mark keep clear of them.
 */
export function machineMarks(machines: SourceMachine[], alsoNamed: string[] = []): Map<string, string> {
  const named = new Set(alsoNamed.filter((name) => !machines.some((machine) => machine.name === name)))
  const all: { name: string; on: string | null }[] = [...machines, ...[...named].map((name) => ({ name, on: null }))]
  const sameLetters = new Map<string, typeof all>()
  for (const machine of all) {
    const letters = lettersOf(machine.name)
    sameLetters.set(letters, [...(sameLetters.get(letters) ?? []), machine])
  }

  const marks = new Map<string, string>()
  for (const [letters, group] of sameLetters) {
    const one = [...letters] // letter by letter, not by half of one
    let head = letters
    for (let n = 1; n < one.length; n++) {
      const start = one.slice(0, n).join('')
      if (![...sameLetters.keys()].some((other) => other !== letters && other.startsWith(start))) {
        head = start
        break
      }
    }
    group.sort((a, b) => inOrder(a.name, b.name) || inOrder(a.on ?? '', b.on ?? ''))
    group.forEach((machine, place) => {
      if (machine.on !== null) marks.set(machine.on, group.length > 1 ? `${head}${place + 1}-` : head)
    })
  }
  return marks
}

/** A closed item leaves the board DONE_WINDOW_MS after it was closed. */
function closedLongAgo(item: SourceItem, at: number): boolean {
  return item.status === 'done' && (item.closedAt === null || item.closedAt <= at - DONE_WINDOW_MS)
}

export function createBoard(opts: {
  source: BoardSource
  /** Which project an item belongs to. Without it no item has one. */
  projects?: Projects
  /** Which wake-ups only watch something. Without it, or before it is read, every one that no event starts is a date. */
  automations?: AutomationSource
  pollMs?: number
  /**
   * A bot whose last good read is older than this is shown as old even
   * without a failed read (the Mac slept, or a read is taking far too long).
   * Default: three rounds.
   */
  staleAfterMs?: number
  now?: () => number
  /** Called when a read starts or stops failing (not on every failed round). */
  onChange?: (what: string, error: unknown) => void
}): Board {
  const { source } = opts
  const pollMs = opts.pollMs ?? POLL_MS
  const now = opts.now ?? Date.now
  const staleAfterMs = opts.staleAfterMs ?? 3 * pollMs

  const bots = new Map<string, BotState>() // in the order the source lists them
  const loops = new Map<string, Loop>() // machine → the loop that reads its bots
  const automations = new Map<string, Automations>() // machine → its automations
  let rosterLoop: Loop | null = null
  let rosterReadAt: number | null = null
  let rosterError: SourceFailure | null = null
  let away: string[] = []
  let stopped = true

  /** Run `round` now and then again `pollMs` after each end. `round` must not reject. */
  function startLoop(round: () => Promise<void>): Loop {
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    let again = false
    let ended = false
    const run = async () => {
      running = true
      do {
        again = false
        await round()
      } while (again && !ended)
      running = false
      if (!ended) timer = setTimeout(run, pollMs)
    }
    void run()
    return {
      wake() {
        if (running) again = true
        else if (!ended) {
          clearTimeout(timer)
          void run()
        }
      },
      stop() {
        ended = true
        clearTimeout(timer)
      },
    }
  }

  function report(what: string, before: SourceFailure | null, err: unknown): void {
    const after = err === null ? null : reasonOf(err)
    if (after !== before) opts.onChange?.(what, err)
  }

  /** Read the automations of a machine, in the background. Nothing waits for it. */
  async function readAutomations(machine: SourceMachine | null): Promise<void> {
    if (!opts.automations) return
    const on = machine?.on ?? ''
    let mine = automations.get(on)
    if (!mine) automations.set(on, (mine = { watching: null, reading: false, error: null }))
    if (mine.reading) return
    mine.reading = true
    let failed: unknown = null
    try {
      const list = await opts.automations.listAutomations(machine)
      mine.watching = new Map(list.map((one) => [one.id, onlyWatches(one)]))
    } catch (err) {
      failed = err
    }
    mine.reading = false
    if (stopped) return
    report(`automations of ${machine?.name ?? 'this Mac'}`, mine.error, failed)
    mine.error = failed === null ? null : reasonOf(failed)
  }

  async function readMachine(machine: string): Promise<void> {
    const states = [...bots.values()].filter((s) => machineOf(s.bot) === machine)
    let read = false
    for (const state of states) {
      if (stopped) return
      try {
        const items = await source.listItems(state.bot, now() - DONE_WINDOW_MS)
        report(`items of ${state.bot.name}`, state.error, null)
        state.items = items
        state.readAt = now()
        state.error = null
        read = true
      } catch (err) {
        if (stopped) return // the read was cut off by the shutdown, not by a failure
        report(`items of ${state.bot.name}`, state.error, err)
        state.error = reasonOf(err)
      }
    }
    // Where the workers of the items on the board run, for the view by project. Only started
    // here: the round does not wait for it, and a machine that gave no answer is not asked.
    if (read) {
      const onBoard = (item: SourceItem) => STATUSES.some((s) => s === item.status) && !closedLongAgo(item, now())
      opts.projects?.learn(states[0]!.bot.machine, states.flatMap((state) => state.items.filter(onBoard)))
      void readAutomations(states[0]!.bot.machine)
    }
  }

  async function readRoster(): Promise<void> {
    let roster
    try {
      roster = await source.listBots()
    } catch (err) {
      if (stopped) return
      report('bot list', rosterError, err)
      rosterError = reasonOf(err)
      return
    }
    if (stopped) return
    report('bot list', rosterError, null)
    rosterReadAt = now()
    rosterError = null
    away = roster.away

    const listed = new Set<string>()
    const listedMachines = new Set<string>()
    const machinesWithNewBots = new Set<string>()
    for (const bot of roster.bots) {
      const key = keyOf(bot)
      listed.add(key)
      listedMachines.add(machineOf(bot))
      const state = bots.get(key)
      if (state) state.bot = bot
      else {
        bots.set(key, { bot, items: [], readAt: null, error: null })
        machinesWithNewBots.add(machineOf(bot))
      }
    }
    for (const [key, state] of bots) {
      if (listed.has(key)) continue
      // Gone from this Mac's list: removed. Gone from another machine's list:
      // removed only if that machine is listed at all, else the machine is away.
      if (!state.bot.machine || listedMachines.has(machineOf(state.bot))) bots.delete(key)
    }

    const machines = new Set([...bots.values()].map((state) => machineOf(state.bot)))
    for (const machine of machines) {
      const loop = loops.get(machine)
      if (!loop) loops.set(machine, startLoop(() => readMachine(machine)))
      else if (machinesWithNewBots.has(machine)) loop.wake() // do not let a new bot wait a whole round
    }
    for (const [machine, loop] of loops) {
      if (machines.has(machine)) continue
      loop.stop()
      loops.delete(machine)
    }
  }

  function snapshot(): BoardSnapshot {
    const at = now()
    let unknownStatus = 0
    // Every machine the board knows, also one that is away: a mark must not change because a machine does not answer.
    const machines = new Map<string, SourceMachine>()
    for (const { bot } of bots.values()) if (bot.machine) machines.set(bot.machine.on, bot.machine)
    const marks = machineMarks([...machines.values()], away)
    const shown: { made: BoardItem; machine: SourceMachine | null; item: SourceItem }[] = []
    const out = [...bots.entries()].map(([key, state]): BoardBot => {
      const { bot } = state
      const items: BoardItem[] = []
      for (const item of state.items) {
        const status = STATUSES.find((s) => s === item.status)
        if (!status) {
          if (item.status !== 'canceled') unknownStatus++
          continue
        }
        if (closedLongAgo(item, at)) continue
        const made: BoardItem = {
          id: item.id,
          number: item.number,
          title: item.title,
          status,
          line: item.line,
          project: item.project,
          belongsTo: null,
          ...waitOf(status, item, automations.get(machineOf(bot))?.watching ?? null, at),
          at: status === 'done' ? item.closedAt! : item.updatedAt,
        }
        items.push(made)
        shown.push({ made, machine: bot.machine, item })
      }
      items.sort((a, b) => b.at - a.at)
      return {
        key,
        name: bot.name,
        machine: bot.machine?.name ?? null,
        mark: bot.machine ? marks.get(bot.machine.on)! : OWN_MARK,
        readAt: state.readAt,
        stale: state.error !== null || (state.readAt !== null && state.readAt < at - staleAfterMs),
        error: state.error,
        items,
      }
    })

    // All items at once: which sections there are is a matter of all of them.
    const placed = opts.projects?.place(shown) ?? { of: [], names: [], unread: null }
    placed.of.forEach((project, n) => {
      shown[n]!.made.belongsTo = project
    })

    const waiting = out
      .flatMap((bot) => bot.items.map((item) => ({ bot: bot.key, item })))
      .sort((a, b) => inWaitingOrder(a.item, b.item))
    const group = (waitsFor: WaitsFor): ItemRef[] =>
      waiting.flatMap(({ bot, item }) => (item.waitsFor === waitsFor ? [{ bot, id: item.id }] : []))

    const notRead = out.filter((bot) => bot.stale).length
    const reads = out.flatMap((bot) => (bot.readAt === null ? [] : [bot.readAt]))
    return {
      now: at,
      pollMs,
      state:
        rosterReadAt === null
          ? 'never'
          : (out.length > 0 ? notRead === out.length : rosterError !== null)
            ? 'old'
            : notRead > 0 || rosterError !== null
              ? 'partial'
              : 'ok',
      lastGoodAt: reads.length > 0 ? Math.max(...reads) : rosterReadAt,
      roster: { readAt: rosterReadAt, error: rosterError },
      away,
      unknownStatus,
      projects: { names: placed.names, unread: placed.unread },
      waiting: { somebody: group('somebody'), day: group('day') },
      bots: out,
    }
  }

  return {
    start() {
      if (!stopped) return
      stopped = false
      rosterLoop = startLoop(readRoster)
    },
    stop() {
      stopped = true
      rosterLoop?.stop()
      for (const loop of loops.values()) loop.stop()
      loops.clear()
    },
    snapshot,
    find(botKey, itemId) {
      const state = bots.get(botKey)
      const item = state?.items.find((i) => i.id === itemId)
      if (!state || !item || !STATUSES.some((s) => s === item.status) || closedLongAgo(item, now())) return null
      const sameMachine = [...bots.values()].filter((other) => machineOf(other.bot) === machineOf(state.bot))
      return { bot: state.bot, names: new Map(sameMachine.map((other) => [other.bot.id, other.bot.name])) }
    },
  }
}
