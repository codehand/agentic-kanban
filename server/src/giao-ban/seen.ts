/**
 * seen.ts — which reports the owner has seen: the only thing the board writes.
 *
 * Orca lets only the bot that owns a card write to it, so the board does not
 * tell Orca. It keeps a file of its own, one per port, for the user alone:
 *
 *   {"version":1,"seen":[{"uid":"…","machine":null,"at":<ms>,"closed":true}]}
 *
 * The id of the card, its machine as the source addresses it (null for this
 * Mac), when it was seen, and `closed` once Orca has closed the card. Nothing
 * else: no title, no text.
 *
 *   - The file is the truth. It is read again before every change, written
 *     whole under another name and then put in place. Nothing counts as seen
 *     before it is on the disk.
 *   - A file that is there and cannot be used is never written over. The board
 *     goes on with what it knew, says so, and saves nothing until the file is
 *     usable again (or gone): it looks at every round.
 *   - What a round finds out (closed, not a report any more, gone) holds at
 *     once, also when it cannot be written. It is then written later.
 *   - An entry goes only when its card was really read. A card counts as gone
 *     when it is missing in two rounds in a row in which every bot of its
 *     machine was read, with a new list of bots for each.
 *
 * Reading and writing are synchronous: the file is small, and two presses can
 * never come between each other.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface SeenEntry {
  uid: string
  /** How the source addresses the machine of the card; null for this Mac. */
  machine: string | null
  /** When the owner pressed the button, ms since the epoch. */
  at: number
  /** Orca has closed the card: the entry only says when it was seen, and ends when the card is opened again. */
  closed: boolean
}

/** unreadable — the file is there and cannot be used; unwritable — a change could not be put on the disk. */
export type SeenProblem = 'unreadable' | 'unwritable'

/**
 * What a read says of a card: still a report nobody answers for; closed in
 * the last 24 hours; or anything else (it asks something now, it is at work
 * again, it was closed long ago).
 */
export type CardFact = 'report' | 'closed' | 'other'

export interface Seen {
  get(machine: string | null, uid: string): SeenEntry | undefined
  list(): SeenEntry[]
  problem(): SeenProblem | null
  /** Put a card down as seen at `at`, or with null as not seen. False when that is not on the disk. */
  mark(machine: string | null, uid: string, at: number | null): boolean
  /** The cards of one bot were read. */
  learn(machine: string | null, facts: Map<string, CardFact>): void
  /**
   * A round of a machine is over. `found` are all its cards, or null when not
   * everything was read. `roster` tells one read of the list of bots from another.
   */
  endRound(machine: string | null, found: Set<string> | null, roster: number): void
}

/** The file a board on `port` keeps the seen reports in, beside its numbers of runs (runs.ts). */
export function seenFileOf(home: string, port: number): string {
  return join(home, 'Library', 'Application Support', 'giao-ban', `seen-${port}.json`)
}

type Entries = Map<string, SeenEntry>

const keyOf = (machine: string | null, uid: string): string => JSON.stringify([machine, uid])

/** The entries of a file. Throws when it is not exactly in the shape above. */
function parse(text: string): Entries {
  const file = JSON.parse(text) as { version?: unknown; seen?: unknown } | null
  if (typeof file !== 'object' || file === null || file.version !== 1 || !Array.isArray(file.seen)) throw new Error('shape')
  const entries: Entries = new Map()
  for (const row of file.seen as (Record<string, unknown> | null)[]) {
    if (typeof row !== 'object' || row === null) throw new Error('shape')
    const { uid, machine, at, closed = false, ...more } = row
    if (
      typeof uid !== 'string' ||
      (machine !== null && typeof machine !== 'string') ||
      typeof at !== 'number' ||
      typeof closed !== 'boolean' ||
      Object.keys(more).length > 0
    ) {
      throw new Error('shape')
    }
    entries.set(keyOf(machine, uid), { uid, machine, at, closed })
  }
  return entries
}

function textOf(entries: Entries): string {
  const seen = [...entries.values()].map(({ closed, ...entry }) => (closed ? { ...entry, closed } : entry))
  return JSON.stringify({ version: 1, seen })
}

export function createSeen(opts: {
  file: string
  /** Called when the file stops or starts being usable. */
  onChange?: (problem: SeenProblem | null) => void
}): Seen {
  const { file } = opts
  let entries: Entries = new Map()
  let problem: SeenProblem | null = null
  /** What was found out and is not on the disk yet. */
  const pending = new Map<string, 'drop' | 'close'>()
  /** Cards that were missing in the last whole round, with the list of bots of that round. */
  const missing = new Map<string, number>()

  function load(): Entries {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
      throw err
    }
    return parse(text)
  }

  function write(text: string): void {
    const half = `${file}.${process.pid}.tmp`
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    rmSync(half, { force: true })
    try {
      const fd = openSync(half, 'wx', 0o600)
      try {
        writeFileSync(fd, text)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(half, file)
    } catch (err) {
      rmSync(half, { force: true })
      throw err
    }
  }

  function setProblem(next: SeenProblem | null): void {
    if (next !== problem) opts.onChange?.(next)
    problem = next
  }

  function settle(into: Entries): void {
    for (const [key, what] of pending) {
      const entry = into.get(key)
      if (what === 'drop') into.delete(key)
      else if (entry) into.set(key, { ...entry, closed: true })
    }
  }

  /** Take what the file holds, change it, and put it back when that is something else. False: nothing was saved. */
  function change(edit: (entries: Entries) => void = () => {}): boolean {
    let next: Entries
    try {
      next = load()
    } catch {
      setProblem('unreadable')
      return false
    }
    const before = textOf(next)
    settle(next)
    edit(next)
    const after = textOf(next)
    try {
      if (after !== before) write(after)
    } catch {
      setProblem('unwritable')
      return false
    }
    entries = next
    pending.clear()
    setProblem(null)
    return true
  }

  /** Something was found out: it holds now, and goes to the disk when that works. */
  function found(facts: [string, 'drop' | 'close'][]): void {
    for (const [key, what] of facts) pending.set(key, what)
    settle(entries)
    change()
  }

  const ofMachine = (machine: string | null) => [...entries].filter(([, entry]) => entry.machine === machine)

  change()

  return {
    get: (machine, uid) => entries.get(keyOf(machine, uid)),
    list: () => [...entries.values()],
    problem: () => problem,

    mark(machine, uid, at) {
      const key = keyOf(machine, uid)
      return change((all) => {
        if (at === null) all.delete(key)
        else all.set(key, { uid, machine, at, closed: false })
      })
    },

    learn(machine, facts) {
      change() // the file may be usable again
      found(
        ofMachine(machine).flatMap(([key, entry]): [string, 'drop' | 'close'][] => {
          const fact = facts.get(entry.uid)
          if (fact === undefined) return []
          if (fact === 'closed') return entry.closed ? [] : [[key, 'close']]
          // A report that was closed and is open again has not been seen again.
          return fact === 'report' && !entry.closed ? [] : [[key, 'drop']]
        }),
      )
    },

    endRound(machine, all, roster) {
      const gone: [string, 'drop'][] = []
      for (const [key, entry] of ofMachine(machine)) {
        const last = missing.get(key)
        if (all === null || all.has(entry.uid)) missing.delete(key)
        else if (last === undefined) missing.set(key, roster)
        else if (last !== roster) {
          missing.delete(key)
          gone.push([key, 'drop'])
        }
      }
      if (gone.length > 0) found(gone)
    },
  }
}
