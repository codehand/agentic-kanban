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
}

export interface FakeOrca {
  /** Path of the command, for createOrcaSource({ bin }). */
  bin: string
  dir: string
  set(scenario: Scenario): void
  /** Every call so far: its arguments and the names of the ORCA_* variables it saw. */
  calls(): { args: string[]; orcaEnv: string[] }[]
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
