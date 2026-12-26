#!/usr/bin/env node
/**
 * fake-orca.mjs — a made-up `orca` command for the Giao ban tests.
 *
 * A test copies this file into a temp directory (see fake-orca.ts) next to a
 * `scenario.json` that says what Orca holds; the test can rewrite that file
 * between two reads. Every call is appended to `calls.jsonl`.
 *
 * It answers the two commands the board runs, in the shape the real command
 * has: a JSON answer on stdout, also when the command is refused and exits
 * with code 1. The mode "fail-stderr" puts a refusal on stderr instead.
 *
 *   bot list --json
 *   bot item list --bot <name> --all --limit <n> --json [--environment <m>] [--cursor <c>]
 *
 * scenario.json:
 *   {
 *     "bots": [{ "id", "name", "server"?: { "name", "on" } }],
 *     "unreachable": [{ "name" }],
 *     "list": "ok" | "fail" | "fail-stderr" | "crash" | "garbage" | "hang",   how `bot list` behaves
 *     "items": { "<machine>|<bot name>": [item, ...] },  machine is '' for this Mac
 *     "modes": { "<machine>|<bot name>": "fail" | "fail-stderr" | "garbage" | "hang" | "other-bot" },
 *     "machines": { "<machine>": "fail" | "hang" }       every read of that machine
 *   }
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const scenario = JSON.parse(readFileSync(join(dir, 'scenario.json'), 'utf8'))
const args = process.argv.slice(2)

appendFileSync(
  join(dir, 'calls.jsonl'),
  JSON.stringify({ args, orcaEnv: Object.keys(process.env).filter((name) => name.startsWith('ORCA_')) }) + '\n',
)

/** The value after a flag, or undefined. */
function flag(name) {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}

// Exit only once the answer has left: a pipe is written in the background.
function answer(result) {
  process.stdout.write(JSON.stringify({ id: 'fake', ok: true, result, _meta: {} }, null, 2), () => process.exit(0))
}

function refuse(message, stream = process.stdout) {
  const body = { id: 'local', ok: false, error: { code: 'invalid_argument', message }, _meta: { runtimeId: null } }
  stream.write(JSON.stringify(body, null, 2), () => process.exit(1))
}

/** Act out a failure mode; false when there is none and the read goes on. */
function behave(mode) {
  if (mode === 'fail' || mode === 'fail-stderr') {
    refuse('made-up failure', mode === 'fail' ? process.stdout : process.stderr)
    return true
  }
  if (mode === 'crash') {
    process.stderr.write('made-up crash, not JSON\n', () => process.exit(3))
    return true
  }
  if (mode === 'garbage') {
    process.stdout.write('{"id":"fake","ok":true,"result":{"items":[', () => process.exit(0))
    return true
  }
  if (mode === 'hang') {
    // Never answer, and start a child that holds the output open, the way a
    // wrapper script around the real command would.
    const child = spawn('sleep', ['60'], { stdio: 'inherit' })
    writeFileSync(join(dir, 'hang.pids'), `${process.pid} ${child.pid}\n`)
    setInterval(() => {}, 1000)
    return true
  }
  return false
}

function listItems() {
  const machine = flag('--environment') ?? ''
  const name = flag('--bot')
  const key = `${machine}|${name}`
  if (behave(scenario.machines?.[machine]) || behave(scenario.modes?.[key])) return
  const bot = scenario.bots.find((b) => b.name === name && (b.server?.on ?? '') === machine)
  if (!bot) return refuse(`No bot named ${name}`)

  const all = [...(scenario.items?.[key] ?? [])].sort((a, b) => b.updatedAt - a.updatedAt) // newest change first
  const counts = {}
  for (const item of all) counts[item.status] = (counts[item.status] ?? 0) + 1
  const from = Number(flag('--cursor') ?? 0)
  const to = from + Number(flag('--limit') ?? 50)
  answer({
    botId: scenario.modes?.[key] === 'other-bot' ? 'another-id' : bot.id,
    botName: bot.name,
    items: all.slice(from, to),
    counts,
    ...(to < all.length ? { nextCursor: String(to) } : {}),
  })
}

const command = args.slice(0, args.findIndex((arg) => arg.startsWith('--'))).join(' ')
if (command === 'bot list') {
  if (!behave(scenario.list)) answer({ bots: scenario.bots, unreachable: scenario.unreachable ?? [] })
} else if (command === 'bot item list') {
  listItems()
} else {
  refuse(`fake orca: not a read the board may run: ${args.join(' ')}`)
}
