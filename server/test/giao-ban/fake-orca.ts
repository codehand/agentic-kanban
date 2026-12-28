/**
 * fake-orca.ts — set up the made-up `orca` command (fake-orca.mjs) for a test,
 * and build made-up items in the shape the real command prints.
 *
 * All names and titles here are invented: the repository is public.
 */
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface FakeBot {
  id: string
  name: string
  server?: { name: string; on: string }
}

export interface Scenario {
  bots: FakeBot[]
  unreachable?: { name: string }[]
  list?: 'ok' | 'fail' | 'fail-stderr' | 'crash' | 'garbage' | 'hang'
  /** Keyed '<machine>|<bot name>'; machine is '' for this Mac. */
  items?: Record<string, unknown[]>
  modes?: Record<string, 'fail' | 'fail-stderr' | 'garbage' | 'hang' | 'other-bot'>
  machines?: Record<string, 'fail' | 'hang'>
  /** The history of an item, oldest first. Keyed '<machine>|<item uid>'. */
  events?: Record<string, unknown[]>
  /** How `bot item show` behaves for an item. Keyed '<machine>|<item uid>'. */
  shows?: Record<string, 'fail' | 'fail-stderr' | 'garbage' | 'hang' | 'gone' | 'other-item'>
  /** Keyed '<machine>|<worker handle>'. */
  workers?: Record<string, FakeWorker>
  /** What `automations list` answers. Keyed by the machine. */
  automations?: Record<string, unknown[]>
  automationsMode?: Record<string, 'fail' | 'fail-stderr' | 'crash' | 'garbage' | 'hang' | 'cut'>
  /** Every read of an item or a worker takes this long. */
  slowMs?: number
  /** What a refusal says, instead of 'made-up failure'. */
  says?: string
}

export interface FakeWorker {
  /** What `worker-show` answers besides the handle and whether it runs. */
  show?: Record<string, unknown>
  /** Its log, oldest first. */
  messages?: unknown[]
  live?: boolean
  mode?: 'fail' | 'fail-stderr' | 'garbage' | 'hang' | 'gone'
  /** More fields for the answer of `worker-read`. */
  read?: Record<string, unknown>
}

export interface FakeOrca {
  /** Path of the command, for createOrcaSource({ bin }). */
  bin: string
  dir: string
  set(scenario: Scenario): void
  /** Every call so far: its arguments and the names of the ORCA_* variables it saw. */
  calls(): { args: string[]; orcaEnv: string[] }[]
  /** When each finished read of an item or a worker started and ended. */
  spans(): { start: number; end: number }[]
  remove(): void
}

export function makeFakeOrca(scenario: Scenario): FakeOrca {
  const dir = mkdtempSync(join(tmpdir(), 'giao-ban-fake-orca-'))
  const bin = join(dir, 'orca')
  copyFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fake-orca.mjs'), bin)
  chmodSync(bin, 0o755)
  const set = (next: Scenario) => writeFileSync(join(dir, 'scenario.json'), JSON.stringify(next))
  set(scenario)
  return {
    bin,
    dir,
    set,
    calls() {
      const log = join(dir, 'calls.jsonl')
      if (!existsSync(log)) return []
      return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    },
    spans() {
      const log = join(dir, 'spans.jsonl')
      if (!existsSync(log)) return []
      return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  }
}

let serial = 0

/** One item as `orca bot item list --json` prints it; `over` replaces fields. */
export function item(over: Record<string, unknown> = {}): Record<string, unknown> {
  const number = ++serial
  const at = 1_700_000_000_000 + number
  return {
    uid: `item-${number}`,
    number,
    owner: { botId: 'bot-1', name: 'Mai' },
    assignee: { kind: 'bot', botId: 'bot-1', name: 'Mai' },
    title: `Việc số ${number}`,
    description: null,
    doneMeans: 'Xong khi có kết quả',
    status: 'planned',
    chat: { id: 'chat-1', kind: 'home', title: 'Home' },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    snoozedUntil: null,
    lastActivityAt: at,
    createdAt: at,
    updatedAt: at,
    closedAt: null,
    ...over,
  }
}

/** One entry of a history as `orca bot item show --json` prints it. Ids rise with every call. */
export function entry(kind: string, data: Record<string, unknown> = {}, over: Record<string, unknown> = {}): Record<string, unknown> {
  const number = ++serial
  return {
    id: `e${number}`,
    kind,
    actor: { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
    data,
    at: 1_700_000_000_000 + number * 60_000,
    ...over,
  }
}

/** An automation as `orca automations list --json` prints it, as far as it matters here: with what it is told to do. */
export function automation(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `Hẹn giờ ${id}`,
    prompt: 'Xem lại việc này',
    precheck: null,
    once: null,
    timezone: 'Asia/Ho_Chi_Minh',
    rrule: null,
    enabled: true,
    ...over,
  }
}

/** A link from an item to an automation, as `orca bot item list --json` prints it. */
export function automationLink(ref: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: 'automation', ref, name: `Hẹn giờ ${ref}`, active: true, ...over }
}

/** A link from an item to a worker, as `orca bot item show --json` prints it. */
export function workerLink(ref: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title: 'Nhiệm vụ giao cho worker',
    state: 'completed',
    agent: 'claude',
    host: null,
    startedAt: 1_700_000_000_000,
    settledAt: 1_700_000_600_000,
    report: null,
    reason: null,
    pr: null,
    ...over,
  }
}

/** One entry of a worker's log as `orca orchestration worker-read --json` prints it. */
export function message(role: string, blocks: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> {
  const number = ++serial
  return {
    id: `made-up-session:${number}`,
    timestamp: 1_700_000_000_000 + number * 1000,
    source: 'transcript',
    role,
    blocks,
    journalRevision: 1,
    ...over,
  }
}

/** The two blocks of a tool the worker used: the call with its input, and the result. */
export function toolUse(name: string, input: Record<string, unknown>, output = 'xong', state = 'completed'): unknown[] {
  const callId = `call-${++serial}`
  return [
    { type: 'tool-call', name, input, state, callId },
    { type: 'tool-result', callId, output, isError: state === 'failed' },
  ]
}

export function words(text: string): unknown[] {
  return [{ type: 'text', text }]
}
