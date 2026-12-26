/**
 * made-up-mac.ts — a made-up Mac for the tests of scripts/giao-ban/launchagent.sh
 * (launchagent.test.ts and launchagent-rename.test.ts). The script is run for
 * real with bash, on:
 *
 *  - a made-up home folder and a made-up checkout (the script and a stand-in
 *    for the built board, fake-board.cjs);
 *  - a made-up `launchctl` (fake-launchctl.mjs) that really starts and stops
 *    the program of the plist, so a test sees what the board was started with;
 *  - a made-up `tailscale` (fake-tailscale.mjs) that keeps a serve config,
 *    writes and takes away under the name the Mac has now, as the real one
 *    does, and refuses every command but the four the script may run;
 *  - a PATH with these and a few plain tools, and nothing else: no real
 *    `tailscale` or `launchctl` can be reached, and the label is not the real one.
 *
 * All names are invented: a Mac called 'may-ban' in a tailnet called 'example'.
 */
import { afterAll, test as base, expect } from 'vitest'
import { execFile } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../../../scripts/giao-ban/launchagent.sh', import.meta.url))

export const LABEL = 'test.made-up.giao-ban'
export const SHORT = 'may-ban'
export const FULL = 'may-ban.example.ts.net'
export const NAMES = `${SHORT},${FULL}`

/** The plain tools the script uses; they are linked into the made-up PATH, which holds nothing else that is real. */
const TOOLS = ['awk', 'cat', 'curl', 'dirname', 'grep', 'id', 'mkdir', 'mktemp', 'pkill', 'rm', 'sed', 'seq', 'sleep']

/**
 * The made-up commands, written once and linked into the PATH of every Mac:
 * macOS checks a new program file the first time it runs, and that takes
 * longer than the command itself. Each finds its Mac through HOME.
 */
const COMMANDS = mkdtempSync(join(tmpdir(), 'giao-ban-commands-'))
const FAKES = '"$HOME/../fakes"'
for (const [name, body] of Object.entries({
  uname: 'echo Darwin',
  launchctl: `exec "${process.execPath}" ${FAKES}/fake-launchctl.mjs "$@"`,
  // The script must never open a link: if it tries, the test sees it.
  open: `echo "$@" >> ${FAKES}/opened`,
  // A small script around the real program, without `exec`: that is what the Mac app installs.
  tailscale: `"${process.execPath}" ${FAKES}/fake-tailscale.mjs "$@"`,
})) {
  writeFileSync(join(COMMANDS, name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(COMMANDS, name), 0o755)
}
afterAll(() => rmSync(COMMANDS, { recursive: true, force: true }))

/** The four tailscale commands the script may run. */
const MAY_RUN = /^(status --json|serve status --json|serve --bg --http=80 http:\/\/127\.0\.0\.1:\d+|serve --http=80 --set-path=\/ off)$/

export type ServeConfig = Record<string, unknown>
interface Tailscale {
  mode: 'ok' | 'stopped' | 'down' | 'hang' | 'asks'
  self: string
  serve: ServeConfig
}
interface Started {
  pid: number
  port: number
  hosts: string | null
  orcaBin: string | null
  cwd: string
}

/** The serve config that sends the / of port 80 to a port of this Mac, as Tailscale keeps it. */
export const entry = (port: number, more: Record<string, unknown> = {}): ServeConfig => ({
  TCP: { '80': { HTTP: true } },
  Web: { [`${FULL}:80`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` }, ...more } } },
})

/** The handlers of an entry whose / goes to a port of this Mac. */
export const to = (port: number) => ({ '/': { Proxy: `http://127.0.0.1:${port}` } })

/**
 * The serve config of port 80 with entries under several full names. Closed:
 * without TCP, which is what Tailscale keeps of a port it no longer answers on.
 */
export const serve = (webs: Record<string, Record<string, unknown>>, open = true): ServeConfig => ({
  ...(open ? { TCP: { '80': { HTTP: true } } } : {}),
  Web: Object.fromEntries(Object.entries(webs).map(([name, handlers]) => [`${name}:80`, { Handlers: handlers }])),
})

export function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => done(port))
    })
  })
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** One made-up Mac: its folders, its commands, and what a test may look at. */
export class Mac {
  readonly root = mkdtempSync(join(tmpdir(), 'giao-ban-script-'))
  readonly home = join(this.root, 'home')
  readonly checkout = join(this.root, 'checkout')
  readonly fakes = join(this.root, 'fakes')
  readonly bin = join(this.root, 'bin')
  readonly script = join(this.checkout, 'scripts/giao-ban/launchagent.sh')
  readonly logPath = join(this.home, 'Library/Logs', `${LABEL}.log`)
  private readonly plistPath = join(this.home, 'Library/LaunchAgents', `${LABEL}.plist`)

  /** `port` is the port the board is installed on, unless a run says otherwise. */
  constructor(public port: number) {
    for (const dir of [this.home, join(this.checkout, 'scripts/giao-ban'), join(this.checkout, 'dist/giao-ban'), this.fakes, this.bin]) {
      mkdirSync(dir, { recursive: true })
    }
    copyFileSync(SCRIPT, this.script)
    chmodSync(this.script, 0o755)
    copyFileSync(join(HERE, 'fake-board.cjs'), join(this.checkout, 'dist/giao-ban/main.js'))
    for (const fake of ['fake-tailscale.mjs', 'fake-launchctl.mjs']) copyFileSync(join(HERE, fake), join(this.fakes, fake))

    for (const tool of TOOLS) {
      const real = ['/usr/bin', '/bin'].map((dir) => join(dir, tool)).find((path) => existsSync(path))
      if (!real) throw new Error(`${tool} was not found in /usr/bin or /bin`)
      symlinkSync(real, join(this.bin, tool))
    }
    for (const name of ['uname', 'launchctl', 'open']) symlinkSync(join(COMMANDS, name), join(this.bin, name))

    writeFileSync(join(this.fakes, 'tailscale.json'), JSON.stringify({ mode: 'ok', self: `${FULL}.`, serve: {} }))
    this.installTailscale(true)
  }

  /**
   * Give Tailscale one second instead of ten in this Mac's copy of the script,
   * for a test that waits for that limit.
   */
  waitOneSecond(): void {
    const text = readFileSync(this.script, 'utf8')
    expect(text).toContain('\nTAILSCALE_WAIT=10 ')
    writeFileSync(this.script, text.replace('\nTAILSCALE_WAIT=10 ', '\nTAILSCALE_WAIT=1 '))
  }

  /** Whether Tailscale is on this Mac at all: its command is on the PATH or not. */
  installTailscale(there: boolean): void {
    rmSync(join(this.bin, 'tailscale'), { force: true })
    if (there) symlinkSync(join(COMMANDS, 'tailscale'), join(this.bin, 'tailscale'))
  }

  run(command: string, env: Record<string, string> = {}): Promise<{ code: number | string | null; out: string; err: string }> {
    const all = { HOME: this.home, PATH: this.bin, NODE: process.execPath, GIAO_BAN_LABEL: LABEL, GIAO_BAN_PORT: String(this.port), ...env }
    return new Promise((done) => {
      execFile('/bin/bash', [this.script, command], { env: all, encoding: 'utf8', timeout: 60_000 }, (error, out, err) =>
        done({ code: error ? (error.code ?? null) : 0, out, err }),
      )
    })
  }

  /** Run a command that must work; gives what it printed. */
  async ok(command: string, env: Record<string, string> = {}): Promise<string> {
    const result = await this.run(command, env)
    expect([command, result.code, result.err]).toEqual([command, 0, ''])
    return result.out
  }

  plist(): string | null {
    return existsSync(this.plistPath) ? readFileSync(this.plistPath, 'utf8') : null
  }

  /** The names the LaunchAgent gives the board, or null. */
  plistHosts(): string | null {
    return /<key>GIAO_BAN_EXTRA_HOSTS<\/key><string>(.*)<\/string>/.exec(this.plist() ?? '')?.[1] ?? null
  }

  tailscale(): Tailscale {
    return JSON.parse(readFileSync(join(this.fakes, 'tailscale.json'), 'utf8'))
  }

  setTailscale(over: Partial<Tailscale>): void {
    writeFileSync(join(this.fakes, 'tailscale.json'), JSON.stringify({ ...this.tailscale(), ...over }))
  }

  /** The Mac gets another name in the tailnet. Tailscale keeps its serve config as it is. */
  rename(short: string): void {
    this.setTailscale({ self: `${short}.example.ts.net.` })
  }

  /** Every tailscale command the script ran so far. */
  calls(): string[] {
    const log = join(this.fakes, 'tailscale-calls.jsonl')
    if (!existsSync(log)) return []
    return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line).join(' '))
  }

  /** The tailscale commands that never answered: none of them may still run. */
  hung(): { pids: number[]; alive: number[] } {
    const pids = readFileSync(join(this.fakes, 'hang.pids'), 'utf8').trim().split('\n').map(Number)
    return { pids, alive: pids.filter(alive) }
  }

  launchd(): { loaded: Record<string, { pid: number }>; disabled: Record<string, boolean> } {
    const file = join(this.fakes, 'launchd.json')
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { loaded: {}, disabled: {} }
  }

  /** How the board that runs now was started; null when none runs. */
  board(): Started | null {
    const job = this.launchd().loaded[LABEL]
    if (!job) return null
    const started: Started = JSON.parse(readFileSync(join(this.checkout, 'started.json'), 'utf8'))
    return started.pid === job.pid && alive(job.pid) ? started : null
  }

  /** After a test: whatever it did, the script ran only the commands it may run, and opened nothing. */
  finish(): void {
    try {
      for (const call of this.calls()) expect(call).toMatch(MAY_RUN)
      expect(existsSync(join(this.fakes, 'opened'))).toBe(false)
    } finally {
      for (const job of Object.values(this.launchd().loaded)) if (alive(job.pid)) process.kill(job.pid, 'SIGKILL')
      rmSync(this.root, { recursive: true, force: true })
    }
  }
}

/** Every test gets a Mac of its own. */
export const it = base.extend<{ mac: Mac }>({
  // eslint-disable-next-line no-empty-pattern -- vitest reads the names a fixture asks for from this pattern
  mac: async ({}, use) => {
    const mac = new Mac(await freePort())
    await use(mac)
    mac.finish()
  },
})

export const serveOn = (mac: Mac) => mac.calls().filter((call) => call.startsWith('serve --bg'))
export const serveOff = (mac: Mac) => mac.calls().filter((call) => call.endsWith(' off'))
