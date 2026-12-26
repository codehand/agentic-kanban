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
  title: string
  /** As the source names it; the board shows the statuses it knows and leaves out the rest. */
  status: string
  /** The question for the owner, else what the item waits for, else null. */
  line: string | null
  /** Only from something sure (a repository the item links to); null when unknown. */
  project: string | null
  /** Milliseconds since the epoch. */
  updatedAt: number
  closedAt: number | null
}

/** Why a read failed: no answer in time, an answer that says no, or an answer that cannot be read. */
export type SourceFailure = 'timeout' | 'failed' | 'bad-output'

export class SourceError extends Error {
  constructor(
    readonly reason: SourceFailure,
    message: string,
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
