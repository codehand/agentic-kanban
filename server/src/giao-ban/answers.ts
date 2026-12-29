/**
 * answers.ts — what the owner has answered on the board, for the bots to fetch.
 *
 * Orca lets only the bot that owns a card write to it, so the board does not
 * tell Orca. It keeps every press in a file of its own (kept-file.ts):
 *
 *   {"version":1,"answers":[{"uid":"…","machine":null,"ask":"e2289","choices":[[0]],
 *     "at":<ms>,"device":"100.64.0.7","undone":true}]}
 *
 * The id of the card, its machine as the source addresses it (null for this
 * Mac), the id of the question, the number of the choice for each question of
 * it, when it was pressed, the address it came from (a note for the owner:
 * nothing is decided by it, and the board never gives it out), and `undone`
 * once it was taken back. No title, no text.
 *
 *   - An answer belongs to one question (`ask`). A new question of the same
 *     card has another id, and no answer.
 *   - The last press on a question counts. One that was taken back leaves
 *     the question without an answer, also when there was an earlier one.
 *   - A press stays for KEPT_MS, whatever becomes of its card, and then goes.
 */
import { createKeptFile, keptIn, type FileProblem } from './kept-file.js'

/** So long a press can be taken back. Only after that the bots are given it. */
export const UNDO_MS = 15_000

/** A question that is still open so long after the press was not answered: the bot did not fetch it. */
export const TAKEN_MS = 20 * 60_000

/** How long a press is kept. */
export const KEPT_MS = 90 * 24 * 60 * 60_000

export interface AnswerEntry {
  uid: string
  /** How the source addresses the machine of the card; null for this Mac. */
  machine: string | null
  /** The question: the id of the entry that asked it. */
  ask: string
  /** For each question of it the choices, counted from 0. */
  choices: number[][]
  /** When it was pressed, ms since the epoch. */
  at: number
  /** The address of the device, when `tailscale serve` named one. Never given out. */
  device: string | null
  undone: boolean
}

export interface Answers {
  /** The answer to a question now: its last press, unless that was taken back. */
  get(machine: string | null, uid: string, ask: string): AnswerEntry | null
  /** The answers to all questions, the older ones first. */
  list(): AnswerEntry[]
  problem(): FileProblem | null
  /** Put a press down. False when that is not on the disk. */
  add(press: Omit<AnswerEntry, 'undone'>): boolean
  /** Take the answer to a question back. False when that is not on the disk. */
  undo(machine: string | null, uid: string, ask: string): boolean
  /** A round is over: look at the file again, and let go what was pressed too long before `now`. */
  tidy(now: number): void
}

/** The file a board on `port` keeps the answers in. */
export function answersFileOf(home: string, port: number): string {
  return keptIn(home, `answers-${port}.json`)
}

export function isChoices(value: unknown): value is number[][] {
  return Array.isArray(value) && value.every((of) => Array.isArray(of) && of.every((n) => Number.isSafeInteger(n) && n >= 0))
}

/** The presses of a file, the oldest first. Throws when it is not exactly in the shape above. */
function parse(text: string): AnswerEntry[] {
  const file = JSON.parse(text) as { version?: unknown; answers?: unknown } | null
  if (typeof file !== 'object' || file === null || file.version !== 1 || !Array.isArray(file.answers)) throw new Error('shape')
  return (file.answers as (Record<string, unknown> | null)[]).map((row) => {
    if (typeof row !== 'object' || row === null) throw new Error('shape')
    const { uid, machine, ask, choices, at, device, undone = false, ...more } = row
    if (
      typeof uid !== 'string' ||
      (machine !== null && typeof machine !== 'string') ||
      typeof ask !== 'string' ||
      !isChoices(choices) ||
      typeof at !== 'number' ||
      (device !== null && typeof device !== 'string') ||
      typeof undone !== 'boolean' ||
      Object.keys(more).length > 0
    ) {
      throw new Error('shape')
    }
    return { uid, machine, ask, choices, at, device, undone }
  })
}

function textOf(presses: AnswerEntry[]): string {
  const answers = presses.map(({ undone, ...press }) => (undone ? { ...press, undone } : press))
  return JSON.stringify({ version: 1, answers })
}

export function createAnswers(opts: {
  file: string
  /** Called when the file stops or starts being usable. */
  onChange?: (problem: FileProblem | null) => void
}): Answers {
  const kept = createKeptFile<AnswerEntry[]>({ ...opts, empty: () => [], parse, textOf })

  const keyOf = (one: Pick<AnswerEntry, 'machine' | 'uid' | 'ask'>) => JSON.stringify([one.machine, one.uid, one.ask])
  /** The last press on each question. */
  const last = (presses: AnswerEntry[]) => new Map(presses.map((one) => [keyOf(one), one]))

  return {
    get(machine, uid, ask) {
      const press = last(kept.value()).get(keyOf({ machine, uid, ask }))
      return press && !press.undone ? press : null
    },
    list: () => [...last(kept.value()).values()].filter((press) => !press.undone).sort((a, b) => a.at - b.at),
    problem: kept.problem,
    add: (press) => kept.change((all) => void all.push({ ...press, undone: false })),
    undo: (machine, uid, ask) =>
      kept.change((all) => {
        const press = last(all).get(keyOf({ machine, uid, ask }))
        if (press) press.undone = true
      }),
    tidy(now) {
      kept.change((all) => {
        all.splice(0, all.length, ...all.filter((one) => one.at > now - KEPT_MS))
      })
    },
  }
}
