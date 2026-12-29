#!/usr/bin/env node
/**
 * fake-orca.mjs — a made-up `orca` command for the Giao ban tests.
 *
 * A test copies this file into a temp directory (see fake-orca.ts) next to a
 * `scenario.json` that says what Orca holds; the test can rewrite that file
 * between two reads. Every call is appended to `calls.jsonl`.
 *
 * It answers the commands the board runs, in the shape the real command has:
 * a JSON answer on stdout, also when the command is refused and exits with
 * code 1. The mode "fail-stderr" puts a refusal on stderr instead.
 *
 *   bot list --json
 *   bot item list --bot <name> --all --limit <n> --json [--environment <m>] [--cursor <c>]
 *   automations list --json [--environment <m>]
 *   bot item show <uid or number> --json [--after <entry>] [--environment <m>]
 *   orchestration worker-show --dispatch <ctx> --json [--environment <m>]
 *   orchestration worker-read --dispatch <ctx> --source transcript --limit <n> --json [--environment <m>]
 *
 * Like the real one, `item show` gives the history 50 entries a page, oldest
 * first, and `worker-read` only the newest entries of a log, with a cursor
 * that does not lead back to earlier ones.
 *
 * scenario.json:
 *   {
 *     "bots": [{ "id", "name", "server"?: { "name", "on" } }],
 *     "unreachable": [{ "name" }],
 *     "list": "ok" | "fail" | "fail-stderr" | "crash" | "garbage" | "hang",   how `bot list` behaves
 *     "items": { "<machine>|<bot name>": [item, ...] },  machine is '' for this Mac
 *     "modes": { "<machine>|<bot name>": "fail" | "fail-stderr" | "garbage" | "hang" | "other-bot" },
 *     "machines": { "<machine>": "fail" | "hang" },      every read of that machine
 *     "events": { "<machine>|<uid>": [entry, ...] },     the history of an item, oldest first
 *     "shows": { "<machine>|<uid>": "fail" | "garbage" | "hang" | "gone" | "other-item" },
 *     "workers": { "<machine>|<ctx>": {
 *       "show": { ... },                                 the answer of worker-show
 *       "messages": [message, ...],                      its log, oldest first
 *       "live": true | false,
 *       "mode": "fail" | "garbage" | "hang" | "gone"
 *     } },
 *     "automations": { "<machine>": [automation, ...] },
 *     "automationsMode": { "<machine>": "fail" | "fail-stderr" | "crash" | "garbage" | "hang" | "cut" },  "cut": the answer ends in the middle
 *     "slowMs": 300,                                     every read of an item or a worker takes this long
 *     "says": "<text>"                                   what a refusal says, instead of 'made-up failure'
 *   }
 *
 * Reads of an item or a worker also leave a line in `spans.jsonl` when they
 * end: when they started and ended, to see how many ran at one time.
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

function refuse(message, stream = process.stdout, code = 'invalid_argument') {
  const body = { id: 'local', ok: false, error: { code, message }, _meta: { runtimeId: null } }
  stream.write(JSON.stringify(body, null, 2), () => process.exit(1))
}

/** Act out a failure mode; false when there is none and the read goes on. */
function behave(mode) {
  if (mode === 'fail' || mode === 'fail-stderr') {
    refuse(scenario.says ?? 'made-up failure', mode === 'fail' ? process.stdout : process.stderr)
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

/** A read for the detail of a card: note when it ran, and take as long as the scenario says. */
function detailRead(read) {
  const start = Date.now()
  process.on('exit', () => appendFileSync(join(dir, 'spans.jsonl'), JSON.stringify({ start, end: Date.now() }) + '\n'))
  setTimeout(read, scenario.slowMs ?? 0)
}

const PAGE_OF_HISTORY = 50

function showItem(which) {
  const machine = flag('--environment') ?? ''
  const mine = Object.entries(scenario.items ?? {}).flatMap(([owner, items]) => (owner.startsWith(`${machine}|`) ? items : []))
  const uid = mine.find((candidate) => String(candidate.number) === which)?.uid ?? which
  const key = `${machine}|${uid}`
  const mode = scenario.shows?.[key]
  if (behave(scenario.machines?.[machine]) || behave(mode)) return
  const item = mine.find((candidate) => candidate.uid === uid)
  if (!item || mode === 'gone') return refuse(`No item ${uid}`, process.stdout, 'not_found')

  const number = (id) => Number(String(id).slice(1))
  const after = flag('--after')
  if (after !== undefined && !/^e\d+$/.test(after)) return refuse(`Not an entry: ${after}`)
  const later = (scenario.events?.[key] ?? []).filter((entry) => after === undefined || number(entry.id) > number(after))
  const page = later.slice(0, PAGE_OF_HISTORY)
  answer({
    item: mode === 'other-item' ? { ...item, uid: 'another-item' } : item,
    events: page,
    ...(later.length > page.length ? { nextCursor: page[page.length - 1].id } : {}),
  })
}

/** The worker of `--dispatch` on the machine of `--environment`; refused the way Orca refuses one it does not know. */
function worker(what) {
  const machine = flag('--environment') ?? ''
  const ctx = flag('--dispatch')
  const found = scenario.workers?.[`${machine}|${ctx}`]
  if (behave(scenario.machines?.[machine]) || behave(found?.mode)) return null
  if (!found || found.mode === 'gone') {
    refuse(`${what} ${ctx} is not known here.`, process.stdout, 'dispatch_not_found')
    return null
  }
  return found
}

function showWorker() {
  const found = worker('Dispatch')
  if (found) answer({ dispatchId: flag('--dispatch'), liveness: found.live ? 'live' : 'exited', ...found.show })
}

function readWorker() {
  const found = worker('Worker output for Dispatch')
  if (!found) return
  if (flag('--source') !== 'transcript') return refuse('fake orca: the board reads the transcript only')
  if (flag('--cursor') !== undefined) return refuse('The worker output source changed.', process.stdout, 'source_changed')
  const all = found.messages ?? []
  const messages = all.slice(-Math.min(Number(flag('--limit') ?? 50), 50)) // the newest, and never more than 50
  answer({
    dispatchId: flag('--dispatch'),
    source: 'transcript',
    provider: 'claude',
    transcript: {
      messages,
      nextCursor: 'made-up-cursor',
      limited: messages.length < all.length,
      returnedMessageCount: messages.length,
    },
    cursor: 'made-up-cursor',
    status: { worker: found.live ? 'ready' : 'succeeded', liveness: found.live ? 'live' : 'exited' },
    warnings: [],
    ...found.read,
  })
}

function listAutomations() {
  const machine = flag('--environment') ?? ''
  const mode = scenario.automationsMode?.[machine]
  if (behave(scenario.machines?.[machine]) || behave(mode)) return
  const automations = scenario.automations?.[machine] ?? []
  if (mode !== 'cut') return answer({ automations, items: automations, orphanCount: 0 })
  const text = JSON.stringify({ id: 'fake', ok: true, result: { automations }, _meta: {} })
  process.stdout.write(text.slice(0, -40), () => process.exit(0))
}

const command = args.slice(0, args.findIndex((arg) => arg.startsWith('--'))).join(' ')
if (command === 'bot list') {
  if (!behave(scenario.list)) answer({ bots: scenario.bots, unreachable: scenario.unreachable ?? [] })
} else if (command === 'bot item list') {
  listItems()
} else if (command === 'automations list') {
  detailRead(listAutomations)
} else if (args.length > 3 && command === `bot item show ${args[3]}`) {
  detailRead(() => showItem(args[3]))
} else if (command === 'orchestration worker-show') {
  detailRead(showWorker)
} else if (command === 'orchestration worker-read') {
  detailRead(readWorker)
} else {
  refuse(`fake orca: not a read the board may run: ${args.join(' ')}`)
}
