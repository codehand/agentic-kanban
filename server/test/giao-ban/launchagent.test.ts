/**
 * launchagent.test.ts — scripts/giao-ban/launchagent.sh, run for real with
 * bash, on a made-up Mac:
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
 * What is held:
 *  - `phone-on` writes the two names of the Mac into the LaunchAgent, points
 *    port 80 of serve at the board and prints the address; `phone-off` undoes both;
 *  - `install` for a new version keeps the phone as it was, also on a new port;
 *  - `off` and `remove` take the serve entry away, and `install` after `off`
 *    brings the phone back;
 *  - only the board's own entry is ever written or taken away: with port 80
 *    used for something else the script stops and leaves it as it is;
 *  - after the Mac is renamed in the tailnet, the entry counts under the new
 *    name only: switching on adds it, switching off closes the port, and when
 *    something else on the port is in the way the script says what is left;
 *  - without Tailscale, or while it does not run, the board installs and runs
 *    as usual; when the entry cannot be taken away the script says so, names
 *    the command that finishes the job, and fails;
 *  - a question of Tailscale is never answered: the script stops and shows it;
 *  - `runs-on` writes the address of the runs of a tool on another machine
 *    into the LaunchAgent, and only a plain http or https one (a word that
 *    starts with a dash is no address, and is not handed to node as one of
 *    its own options); `install` keeps it; `runs-off` takes it away; the
 *    numbers the board kept are deleted by `runs-off` and `remove`, and those
 *    of another board are not;
 *  - `projects-on` writes the whole path of the file with the table of
 *    projects into the LaunchAgent, and only of a file that is there;
 *    `install` keeps it; `projects-off` takes it away; no command ever
 *    changes or deletes the file, which is the owner's;
 *  - the LaunchAgent is written whole or not at all: when the new one cannot
 *    be written, whatever the reason, the old one stays as it is, byte for
 *    byte and with its mode, and the board runs on.
 *
 * The tests run one after the other, and each walks through several commands
 * on one made-up Mac: every run of the script starts a handful of processes,
 * and tests elsewhere that time a process must not be slowed down by them.
 *
 * All names are invented: a Mac called 'may-ban' in a tailnet called 'example'.
 */
import { afterAll, describe, test as base, expect, vi } from 'vitest'
import { execFile } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

vi.setConfig({ testTimeout: 90_000 })

const HERE = fileURLToPath(new URL('.', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../../../scripts/giao-ban/launchagent.sh', import.meta.url))

const LABEL = 'test.made-up.giao-ban'
const SHORT = 'may-ban'
const FULL = 'may-ban.example.ts.net'
const NAMES = `${SHORT},${FULL}`

/** The plain tools the script uses; they are linked into the made-up PATH, which holds nothing else that is real. */
const TOOLS = ['awk', 'cat', 'cp', 'curl', 'dirname', 'grep', 'id', 'mkdir', 'mktemp', 'mv', 'pgrep', 'rm', 'rmdir', 'sed', 'seq', 'sleep']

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

type ServeConfig = Record<string, unknown>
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
  runsUrl: string | null
  projectsFile: string | null
  cwd: string
}

/** The serve config that sends the / of port 80 to a port of this Mac, as Tailscale keeps it. */
const entry = (port: number, more: Record<string, unknown> = {}): ServeConfig => ({
  TCP: { '80': { HTTP: true } },
  Web: { [`${FULL}:80`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` }, ...more } } },
})

/** The handlers of an entry whose / goes to a port of this Mac. */
const to = (port: number) => ({ '/': { Proxy: `http://127.0.0.1:${port}` } })

/**
 * The serve config of port 80 with entries under several full names. Closed:
 * without TCP, which is what Tailscale keeps of a port it no longer answers on.
 */
const serve = (webs: Record<string, Record<string, unknown>>, open = true): ServeConfig => ({
  ...(open ? { TCP: { '80': { HTTP: true } } } : {}),
  Web: Object.fromEntries(Object.entries(webs).map(([name, handlers]) => [`${name}:80`, { Handlers: handlers }])),
})

function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => done(port))
    })
  })
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** One made-up Mac: its folders, its commands, and what a test may look at. */
class Mac {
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

  /**
   * `command` may come with what follows it on the command line: 'runs-on http://…'. As a
   * list it is the words themselves, for one with a space in it.
   */
  run(command: string | string[], env: Record<string, string> = {}): Promise<{ code: number | string | null; out: string; err: string }> {
    const all = { HOME: this.home, PATH: this.bin, NODE: process.execPath, GIAO_BAN_LABEL: LABEL, GIAO_BAN_PORT: String(this.port), ...env }
    const words = typeof command === 'string' ? command.split(' ') : command
    return new Promise((done) => {
      execFile('/bin/bash', [this.script, ...words], { env: all, encoding: 'utf8', timeout: 60_000 }, (error, out, err) =>
        done({ code: error ? (error.code ?? null) : 0, out, err }),
      )
    })
  }

  /** Run a command that must work; gives what it printed. */
  async ok(command: string | string[], env: Record<string, string> = {}): Promise<string> {
    const result = await this.run(command, env)
    expect([command, result.code, result.err]).toEqual([command, 0, ''])
    return result.out
  }

  plist(): string | null {
    return existsSync(this.plistPath) ? readFileSync(this.plistPath, 'utf8') : null
  }

  /** The mode of the plist, and what else stands in its folder (a file left half-written would be there). */
  plistMode(mode?: number): number {
    if (mode !== undefined) chmodSync(this.plistPath, mode)
    return statSync(this.plistPath).mode & 0o777
  }

  agentsFolder(mode?: number): string[] {
    const folder = join(this.home, 'Library/LaunchAgents')
    if (mode !== undefined) chmodSync(folder, mode)
    return readdirSync(folder)
  }

  /**
   * Put a made-up program in the place of a plain tool of this Mac, or with
   * no `body` the real one back. `body` is a sh script; `$REAL` in it is the
   * real tool. It must name every other program by its whole path.
   */
  tool(name: string, body?: string): void {
    const real = ['/usr/bin', '/bin'].map((dir) => join(dir, name)).find((path) => existsSync(path))!
    rmSync(join(this.bin, name))
    if (body === undefined) return symlinkSync(real, join(this.bin, name))
    writeFileSync(join(this.bin, name), `#!/bin/sh\nREAL=${real}\n${body}\n`)
    chmodSync(join(this.bin, name), 0o755)
  }

  /** The names the LaunchAgent gives the board, or null. */
  plistHosts(): string | null {
    return /<key>GIAO_BAN_EXTRA_HOSTS<\/key><string>(.*)<\/string>/.exec(this.plist() ?? '')?.[1] ?? null
  }

  /** The numbers of runs that a board on `port` keeps, as a file of this Mac; `write` puts one there, as that board would. */
  keptRuns(port: number, write = false): string {
    const file = join(this.home, 'Library/Application Support/giao-ban', `runs-${port}.json`)
    if (write) {
      mkdirSync(join(this.home, 'Library/Application Support/giao-ban'), { recursive: true })
      writeFileSync(file, '{}')
    }
    return file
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
const it = base.extend<{ mac: Mac }>({
  // eslint-disable-next-line no-empty-pattern -- vitest reads the names a fixture asks for from this pattern
  mac: async ({}, use) => {
    const mac = new Mac(await freePort())
    await use(mac)
    mac.finish()
  },
})

const serveOn = (mac: Mac) => mac.calls().filter((call) => call.startsWith('serve --bg'))
const serveOff = (mac: Mac) => mac.calls().filter((call) => call.endsWith(' off'))

describe('without the phone', () => {
  it('install, a new version, off and remove work as before, and Tailscale is not asked anything', async ({ mac }) => {
    const out = await mac.ok('install', { GIAO_BAN_ORCA_BIN: '/made up/orca & <co>' })
    expect(out).toContain(`The Giao ban board is running: http://127.0.0.1:${mac.port}`)
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: null, orcaBin: '/made up/orca & <co>', cwd: expect.stringContaining('checkout') })
    expect(mac.plist()).not.toContain('GIAO_BAN_EXTRA_HOSTS')

    await mac.ok('install')
    expect(await mac.ok('off')).toContain('is off and stays off after a restart')
    expect([mac.board(), mac.launchd().disabled[LABEL]]).toEqual([null, true])
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: null, orcaBin: null })
    expect(await mac.ok('remove')).toContain('The Giao ban board is removed')
    expect([mac.plist(), existsSync(mac.logPath), mac.board(), mac.launchd().disabled[LABEL]]).toEqual([null, false, null, false])

    expect(mac.calls()).toEqual([])
    expect(mac.tailscale().serve).toEqual({})
  })

  it('prints how it is used when no command is given', async ({ mac }) => {
    const { code, out } = await mac.run('')
    expect(code).toBe(2)
    for (const command of ['install', 'phone-on', 'phone-off', 'runs-on <address>', 'runs-off', 'projects-on <file>', 'projects-off', 'off', 'remove']) {
      expect(out).toContain(`launchagent.sh ${command}`)
    }
    expect(out.trimEnd().endsWith('It needs the built board: run `pnpm build` first.')).toBe(true) // the head of the script, whole and no more
  })
})

describe('the runs of a tool on another machine', () => {
  const ADDRESS = 'http://may-xuong.example/runs.json'

  it('runs-on gives the board the address; install keeps it, also on a new port; runs-off takes it away and deletes the numbers it kept', async ({ mac }) => {
    expect((await mac.run(`runs-on ${ADDRESS}`)).err).toContain('The board is not installed yet')
    await mac.ok('install')
    const first = mac.board()!
    expect(first.runsUrl).toBeNull()
    expect(mac.plist()).not.toContain('GIAO_BAN_RUNS_URL')

    expect(await mac.ok(`runs-on ${ADDRESS}`)).toContain('reads the runs at that address every 30 seconds')
    expect(mac.board()).toMatchObject({ port: mac.port, runsUrl: ADDRESS, hosts: null })
    expect(mac.board()!.pid).not.toBe(first.pid) // started again, with the address
    // The address is in the LaunchAgent and nowhere else the script writes.
    expect(mac.plist()).toContain(`<key>GIAO_BAN_RUNS_URL</key><string>${ADDRESS}</string>`)
    expect(existsSync(mac.logPath) ? readFileSync(mac.logPath, 'utf8') : '').not.toContain('may-xuong')

    // A new version, and then a new port: the address stays, and the numbers kept under the old port go.
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ port: mac.port, runsUrl: ADDRESS })
    const [oldPort, newPort] = [mac.port, await freePort()]
    const [oldFile, otherBoard] = [mac.keptRuns(oldPort, true), mac.keptRuns(1, true)]
    mac.port = newPort
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ port: newPort, runsUrl: ADDRESS })
    expect([existsSync(oldFile), existsSync(otherBoard)]).toEqual([false, true])

    // Another address replaces the first.
    await mac.ok('runs-on https://may-khac.example:8443/so-lieu/runs.json')
    expect(mac.board()!.runsUrl).toBe('https://may-khac.example:8443/so-lieu/runs.json')
    expect(mac.plist()!.match(/GIAO_BAN_RUNS_URL/g)).toHaveLength(1)

    const kept = mac.keptRuns(newPort, true)
    const before = mac.board()!.pid
    expect(await mac.ok('runs-off')).toContain('no longer reads the runs')
    expect(mac.board()).toMatchObject({ port: newPort, runsUrl: null })
    expect(mac.board()!.pid).not.toBe(before)
    expect(mac.plist()).not.toContain('GIAO_BAN_RUNS_URL')
    // Its own numbers are deleted; those of another board on this Mac are not.
    expect([existsSync(kept), existsSync(otherBoard)]).toEqual([false, true])
    const again = mac.board()!.pid
    expect(await mac.ok('runs-off')).toContain('was not reading runs')
    expect(mac.board()!.pid).toBe(again) // nothing to change: not started again
    expect(mac.calls()).toEqual([]) // and Tailscale has no part in any of it
  })

  it('runs-on takes a plain http or https address only, says so, and changes nothing else', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok(`runs-on ${ADDRESS}`)
    const before = [mac.plist(), mac.board()!.pid]
    const refused = [
      '',
      'may-xuong.example/runs.json',
      'runs.json',
      'ftp://may-xuong.example/runs.json',
      'file:///tmp/runs.json',
      'javascript:alert(1)',
      'http://ten:mat-khau@may-xuong.example/runs.json',
      'http://may-xuong.example/runs.json?khoa=1',
      'http://may-xuong.example/runs.json#doan',
      // A word that node would take for an option of its own: it is a wrong address like any other.
      '--help',
      '-h',
      '--version',
      '-v',
      '--',
      '-p',
      '--check',
      '-',
      '-e',
      '--eval=process.exit(0)',
      '-r',
    ]
    for (const address of refused) {
      const { code, out, err } = await mac.run(`runs-on ${address}`.trim())
      expect([address, code, out]).toEqual([address, 1, ''])
      expect(err).toContain('Nothing was changed: the address must be a plain http or https address')
      expect(err.trim().split('\n')).toHaveLength(3) // the three lines of the script, and no word of node or awk
      // The plist byte for byte, and the board not started again.
      expect([address, mac.plist(), mac.board()!.pid]).toEqual([address, ...before])
    }
    expect(mac.agentsFolder()).toEqual([`${LABEL}.plist`])
  })

  it('the LaunchAgent is written whole or not at all: when the new one cannot be written the old one stays, with its mode, and the board runs on', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    await mac.ok(`runs-on ${ADDRESS}`)
    // A plist that the owner closed to others keeps that through every change.
    expect(mac.plistMode(0o600)).toBe(0o600)
    await mac.ok('runs-on http://may-khac.example/runs.json')
    await mac.ok('phone-off')
    await mac.ok('phone-on')
    await mac.ok('install')
    expect(mac.plistMode()).toBe(0o600)
    expect(mac.board()).toMatchObject({ hosts: NAMES, runsUrl: 'http://may-khac.example/runs.json' })

    const before = [mac.plist(), mac.plistMode(), mac.board()!.pid]
    const unchanged = async (command: string, why: string) => {
      const { code, out, err } = await mac.run(command)
      expect([why, command, code, out]).toEqual([why, command, 1, ''])
      expect(err).toContain('The LaunchAgent could not be written')
      expect([why, command, mac.plist(), mac.plistMode(), mac.board()?.pid]).toEqual([why, command, ...before])
      expect(mac.agentsFolder()).toEqual([`${LABEL}.plist`]) // nothing half-written is left beside it
    }
    const half = '/usr/bin/head -c 300' // the first 300 bytes and no more, as on a disk that is full

    // The program that puts a value into the plist breaks off half-way.
    mac.tool('awk', `${half}; echo "awk: write error" >&2; exit 2`)
    await unchanged(`runs-on ${ADDRESS}`, 'awk breaks off')
    await unchanged('phone-on', 'awk breaks off')
    mac.tool('awk')
    // The one that takes a value out does.
    mac.tool('grep', `if [ "$1" = "-v" ]; then ${half} "$3"; exit 2; fi; exec "$REAL" "$@"`)
    await unchanged('runs-off', 'grep breaks off')
    mac.tool('grep')
    // The new plist is made, and cannot be put beside the old one whole: the copy breaks off, with and without saying so.
    for (const exit of [1, 0]) {
      mac.tool('cat', `case "$1" in */plist) ${half} "$1"; exit ${exit} ;; esac; exec "$REAL" "$@"`)
      await unchanged(`runs-on ${ADDRESS}`, `the copy breaks off and ends with ${exit}`)
      await unchanged('runs-off', `the copy breaks off and ends with ${exit}`)
      await unchanged('install', `the copy breaks off and ends with ${exit}`)
    }
    mac.tool('cat')
    // Nothing can be written into the folder of the plist at all.
    mac.agentsFolder(0o555)
    await unchanged(`runs-on ${ADDRESS}`, 'the folder cannot be written')
    await unchanged('runs-off', 'the folder cannot be written')
    await unchanged('phone-on', 'the folder cannot be written')
    await unchanged('install', 'the folder cannot be written')
    mac.agentsFolder(0o755)

    // With everything in order again, the same commands work.
    await mac.ok(`runs-on ${ADDRESS}`)
    expect(mac.board()).toMatchObject({ hosts: NAMES, runsUrl: ADDRESS })
    expect(mac.plistMode()).toBe(0o600)
  })

  it('an address with characters that mean something in a plist reaches the board whole, and stays whole through install', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('runs-on http://may-xuong.example/a&b/<c>/runs.json')
    const whole = 'http://may-xuong.example/a&b/%3Cc%3E/runs.json'
    expect(mac.board()!.runsUrl).toBe(whole)
    expect(mac.plist()).toContain('<string>http://may-xuong.example/a&amp;b/%3Cc%3E/runs.json</string>')
    await mac.ok('install')
    await mac.ok('install')
    expect(mac.board()!.runsUrl).toBe(whole)
  })

  it('a board that is off takes the address with the next install; off keeps address and numbers, remove deletes the numbers and leaves what the owner has pressed', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('off')
    await mac.ok(`runs-on ${ADDRESS}`)
    expect(mac.board()).toBeNull() // not switched on by it
    await mac.ok('install')
    expect(mac.board()!.runsUrl).toBe(ADDRESS)

    const [kept, otherBoard] = [mac.keptRuns(mac.port, true), mac.keptRuns(1, true)]
    await mac.ok('off')
    expect(existsSync(kept)).toBe(true)
    await mac.ok('install')
    expect(mac.board()!.runsUrl).toBe(ADDRESS)
    const seen = mac.keptRuns(mac.port).replace('runs-', 'seen-')
    writeFileSync(seen, '{"version":1,"seen":[]}')
    const answers = mac.keptRuns(mac.port).replace('runs-', 'answers-')
    writeFileSync(answers, '{"version":1,"answers":[]}')
    const said = await mac.ok('remove')
    expect(said).toContain(`The list of the reports you have seen stays: ${seen}`)
    expect(said).toContain(`The answers you gave on the board stay: ${answers}`)
    expect(readFileSync(answers, 'utf8')).toBe('{"version":1,"answers":[]}')
    rmSync(answers)
    expect(readFileSync(seen, 'utf8')).toBe('{"version":1,"seen":[]}')
    rmSync(seen)
    expect([existsSync(kept), existsSync(otherBoard), mac.plist()]).toEqual([false, true, null])
    // With no board left on this Mac, the folder goes too.
    rmSync(otherBoard)
    await mac.ok('install')
    mac.keptRuns(mac.port, true)
    await mac.ok('remove')
    expect(existsSync(join(mac.home, 'Library/Application Support/giao-ban'))).toBe(false)
  })

  it('the phone and the runs do not touch each other', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    await mac.ok(`runs-on ${ADDRESS}`)
    expect(mac.board()).toMatchObject({ hosts: NAMES, runsUrl: ADDRESS })
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ hosts: NAMES, runsUrl: ADDRESS })
    await mac.ok('phone-off')
    expect(mac.board()).toMatchObject({ hosts: null, runsUrl: ADDRESS })
    await mac.ok('phone-on')
    await mac.ok('runs-off')
    expect(mac.board()).toMatchObject({ hosts: NAMES, runsUrl: null })
    expect(mac.tailscale().serve).toEqual(entry(mac.port))
  })
})

describe('the table of projects', () => {
  const TABLE = '{ "projects": [ { "name": "Vườn Xanh", "repos": ["vuon-xanh"] } ] }\n'
  /** A table of the owner's, somewhere in the home folder of this Mac. */
  function tableIn(mac: Mac, name = 'bang-du-an.json'): string {
    const file = join(mac.home, name)
    writeFileSync(file, TABLE)
    return file
  }
  const untouched = (file: string) => [existsSync(file) && readFileSync(file, 'utf8'), statSync(file).mtimeMs]

  it('projects-on gives the board the file; install keeps it, also on a new port; projects-off takes it away; the file is never touched', async ({ mac }) => {
    const file = tableIn(mac)
    const before = untouched(file)
    expect((await mac.run(`projects-on ${file}`)).err).toContain('The board is not installed yet')
    await mac.ok('install')
    const first = mac.board()!
    expect(first.projectsFile).toBeNull()
    expect(mac.plist()).not.toContain('GIAO_BAN_PROJECTS_FILE')

    expect(await mac.ok(`projects-on ${file}`)).toContain('takes its projects from that file')
    expect(mac.board()).toMatchObject({ port: mac.port, projectsFile: file, hosts: null, runsUrl: null })
    expect(mac.board()!.pid).not.toBe(first.pid) // started again, with the file
    expect(mac.plist()).toContain(`<key>GIAO_BAN_PROJECTS_FILE</key><string>${file}</string>`)

    // A new version, a new port, off and on again: the file stays.
    await mac.ok('install')
    expect(mac.board()!.projectsFile).toBe(file)
    mac.port = await freePort()
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ port: mac.port, projectsFile: file })
    await mac.ok('off')
    await mac.ok('install')
    expect(mac.board()!.projectsFile).toBe(file)

    // Another file replaces the first.
    const other = tableIn(mac, 'bang-khac.json')
    const otherBefore = untouched(other)
    await mac.ok(`projects-on ${other}`)
    expect(mac.board()!.projectsFile).toBe(other)
    expect(mac.plist()!.match(/GIAO_BAN_PROJECTS_FILE/g)).toHaveLength(1)

    const running = mac.board()!.pid
    expect(await mac.ok('projects-off')).toContain('uses no table of projects any more. The file is left as it is.')
    expect(mac.board()).toMatchObject({ port: mac.port, projectsFile: null })
    expect(mac.board()!.pid).not.toBe(running)
    expect(mac.plist()).not.toContain('GIAO_BAN_PROJECTS_FILE')
    const again = mac.board()!.pid
    expect(await mac.ok('projects-off')).toContain('was not using a table of projects')
    expect(mac.board()!.pid).toBe(again) // nothing to change: not started again

    // Whatever was done, also remove: both files are as the owner left them.
    await mac.ok(`projects-on ${file}`)
    await mac.ok('remove')
    expect([mac.plist(), untouched(file), untouched(other)]).toEqual([null, before, otherBefore])
    expect(mac.calls()).toEqual([]) // and Tailscale has no part in any of it
  })

  it('projects-on takes a file that is there, and only that: it says so, and changes nothing else', async ({ mac }) => {
    const file = tableIn(mac)
    await mac.ok('install')
    await mac.ok(`projects-on ${file}`)
    const before = [mac.plist(), mac.board()!.pid]
    mkdirSync(join(mac.home, 'thu-muc'))
    writeFileSync(join(mac.home, 'co\\gach.json'), TABLE)
    const refused = [
      [],
      [''],
      [join(mac.home, 'khong-co.json')],
      [join(mac.home, 'thu-muc')],
      [join(mac.home, 'co\\gach.json')], // a backslash: a line of the plist would not carry it as it is
      ['khong-co.json'],
      // A word that node would take for an option of its own is the name of a file that is not there.
      ['--help'],
      ['-v'],
      ['--'],
      ['-e'],
      ['--eval=process.exit(0)'],
    ]
    for (const words of refused) {
      const { code, out, err } = await mac.run(['projects-on', ...words])
      expect([words, code, out]).toEqual([words, 1, ''])
      expect(err).toContain('Nothing was changed: give the JSON file with the table of projects')
      expect(err.trim().split('\n')).toHaveLength(3) // the three lines of the script, and no word of node
      expect([words, mac.plist(), mac.board()!.pid]).toEqual([words, ...before])
    }
    expect(mac.agentsFolder()).toEqual([`${LABEL}.plist`])
  })

  it('a path with a space, with signs that mean something in a plist, or given from where the file is, reaches the board whole and stays whole through install', async ({ mac }) => {
    await mac.ok('install')
    const odd = tableIn(mac, 'bảng dự án & <thử> $HOME `x` "y".json')
    await mac.ok(['projects-on', odd])
    expect(mac.board()!.projectsFile).toBe(odd)
    expect(mac.plist()).toContain('bảng dự án &amp; &lt;thử&gt; $HOME `x` "y".json</string>')
    await mac.ok('install')
    await mac.ok('install')
    expect(mac.board()!.projectsFile).toBe(odd)
    expect(readFileSync(odd, 'utf8')).toBe(TABLE)

    // A path from the folder the command is run in becomes the whole path.
    const file = tableIn(mac)
    await mac.ok(['projects-on', relative(process.cwd(), file)])
    expect(mac.board()!.projectsFile).toBe(file)
  })

  it('a board that is off takes the file with the next install; the phone and the runs are not touched by it', async ({ mac }) => {
    const file = tableIn(mac)
    await mac.ok('install')
    await mac.ok('phone-on')
    await mac.ok('runs-on http://may-xuong.example/runs.json')
    await mac.ok('off')
    await mac.ok(`projects-on ${file}`)
    expect(mac.board()).toBeNull() // not switched on by it
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ hosts: NAMES, runsUrl: 'http://may-xuong.example/runs.json', projectsFile: file })
    await mac.ok('runs-off')
    await mac.ok('phone-off')
    expect(mac.board()).toMatchObject({ hosts: null, runsUrl: null, projectsFile: file })
    await mac.ok('phone-on')
    await mac.ok('projects-off')
    expect(mac.board()).toMatchObject({ hosts: NAMES, runsUrl: null, projectsFile: null })
    expect(readFileSync(file, 'utf8')).toBe(TABLE)
  })

  it('when the LaunchAgent cannot be written, projects-on and projects-off leave it as it was, and the board runs on', async ({ mac }) => {
    const file = tableIn(mac)
    await mac.ok('install')
    await mac.ok(`projects-on ${file}`)
    const before = [mac.plist(), mac.board()!.pid]
    mac.agentsFolder(0o555)
    for (const command of [`projects-on ${tableIn(mac, 'bang-khac.json')}`, 'projects-off']) {
      const { code, out, err } = await mac.run(command)
      expect([command, code, out]).toEqual([command, 1, ''])
      expect(err).toContain('The LaunchAgent could not be written')
      expect([command, mac.plist(), mac.board()?.pid]).toEqual([command, ...before])
    }
    mac.agentsFolder(0o755)
    expect(mac.agentsFolder()).toEqual([`${LABEL}.plist`])
    await mac.ok('projects-off')
    expect(mac.board()!.projectsFile).toBeNull()
  })
})

describe('phone-on and phone-off', () => {
  it('phone-on: the names of the Mac go into the LaunchAgent, port 80 of serve goes to the board, the address is printed; phone-off undoes it', async ({ mac }) => {
    await mac.ok('install')
    const before = mac.board()!
    let out = await mac.ok('phone-on')

    expect(mac.plistHosts()).toBe(NAMES)
    // The board was started again, with the names.
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: NAMES })
    expect(mac.board()!.pid).not.toBe(before.pid)
    expect(alive(before.pid)).toBe(false)
    expect(mac.tailscale().serve).toEqual(entry(mac.port))
    expect(mac.calls()).toEqual([
      'status --json',
      'serve status --json',
      `serve --bg --http=80 http://127.0.0.1:${mac.port}`,
      'serve status --json',
    ])
    expect(out).toContain(`http://${SHORT}/`)
    expect(out).toContain(`http://${FULL}/`)
    expect(out).toContain('phone-off')

    // Again: nothing to add, and the entry is not written a second time.
    await mac.ok('phone-on')
    expect(serveOn(mac)).toHaveLength(1)
    expect(mac.tailscale().serve).toEqual(entry(mac.port))

    out = await mac.ok('phone-off')
    expect(out).toContain('The phone is off')
    expect(mac.tailscale().serve).toEqual({})
    expect(mac.plistHosts()).toBeNull()
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: null })
    expect(mac.calls().slice(-3)).toEqual(['serve status --json', 'serve --http=80 --set-path=/ off', 'serve status --json'])

    // Off twice is fine.
    expect(await mac.ok('phone-off')).toContain('The phone was not on')
    expect(serveOff(mac)).toHaveLength(1)
  })

  it('phone-on needs an installed board, and keeps what the board was installed with', async ({ mac }) => {
    const early = await mac.run('phone-on')
    expect(early.code).toBe(1)
    expect(early.err).toContain('install` first')
    expect([mac.calls(), mac.plist()]).toEqual([[], null])

    await mac.ok('install', { GIAO_BAN_ORCA_BIN: '/made-up/orca' })
    // The port is the one of the installed board, also when another is asked for now.
    await mac.ok('phone-on', { GIAO_BAN_PORT: String(mac.port + 1) })
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: NAMES, orcaBin: '/made-up/orca' })
    expect(mac.tailscale().serve).toEqual(entry(mac.port))
  })

  it('phone-off for a board that is switched off does not start it', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    await mac.ok('off')
    await mac.ok('phone-off')
    expect([mac.board(), mac.plistHosts(), mac.launchd().disabled[LABEL]]).toEqual([null, null, true])
    // And install then brings the board back without the phone.
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ hosts: null })
    expect(mac.tailscale().serve).toEqual({})
  })
})

describe('install, off and remove of a board with the phone on', () => {
  it('install for a new version keeps the phone on: the same entry, and a new port', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')

    const out = await mac.ok('install')
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: NAMES })
    expect(mac.tailscale().serve).toEqual(entry(mac.port))
    expect(serveOn(mac)).toHaveLength(1) // not written again
    expect(out).toContain(`http://${SHORT}/`)

    // A new port: the old entry goes away before the board leaves its old port.
    const newPort = await freePort()
    await mac.ok('install', { GIAO_BAN_PORT: String(newPort) })
    expect(mac.board()).toMatchObject({ port: newPort, hosts: NAMES })
    expect(mac.tailscale().serve).toEqual(entry(newPort))
    expect(mac.calls().slice(-5)).toEqual([
      'serve status --json',
      'serve --http=80 --set-path=/ off',
      'serve status --json',
      `serve --bg --http=80 http://127.0.0.1:${newPort}`,
      'serve status --json',
    ])
  })

  it('off takes the entry away and keeps the choice, install brings the phone back, remove takes it away for good', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')

    let out = await mac.ok('off')
    expect(out).toContain('Its address in your tailnet is closed too')
    expect(mac.tailscale().serve).toEqual({})
    expect([mac.board(), mac.launchd().disabled[LABEL], mac.plistHosts()]).toEqual([null, true, NAMES])

    out = await mac.ok('install')
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: NAMES })
    expect(mac.tailscale().serve).toEqual(entry(mac.port))
    expect(mac.launchd().disabled[LABEL]).toBe(false)
    expect(out).toContain(`http://${FULL}/`)

    out = await mac.ok('remove')
    expect(out).toContain('Its address in your tailnet is closed too')
    expect(mac.tailscale().serve).toEqual({})
    expect([mac.plist(), existsSync(mac.logPath), mac.board()]).toEqual([null, false, null])

    // A board installed after that starts without the phone.
    await mac.ok('install')
    expect(mac.board()).toMatchObject({ hosts: null })
    expect(mac.tailscale().serve).toEqual({})
  })
})

describe('a Mac that was renamed in the tailnet', () => {
  // Tailscale keeps an entry under the full name the Mac had when the entry was
  // made, and writes and takes away under the present name only (its source,
  // 1.106.6: ipn/serve.go, cmd/tailscale/cli/serve_v2.go). The Mac of these
  // tests gets its entry as may-ban and is then called may-moi.
  const MOI = 'may-moi.example.ts.net'
  const kept = `Tailscale keeps an entry of the board under a name this Mac had before\n(${FULL})`

  it('install and phone-on add the entry for the new name and print the new address; phone-off closes the port', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.rename('may-moi')

    let out = await mac.ok('install')
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(mac.port), [MOI]: to(mac.port) }))
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: `may-moi,${MOI}` })
    expect(out).toContain('http://may-moi/')
    expect(out).toContain(`http://${MOI}/`)
    expect(out).not.toContain(SHORT)
    expect(serveOn(mac)).toHaveLength(2)

    // phone-on finds the entry of the new name and writes nothing.
    out = await mac.ok('phone-on')
    expect(out).toContain('http://may-moi/')
    expect(serveOn(mac)).toHaveLength(2)

    // phone-off takes the entry of the present name away, and Tailscale closes the port
    // with it. The entry under the old name stays in its config: the script says so.
    out = await mac.ok('phone-off')
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(mac.port) }, false))
    expect(out).toContain('The phone is off')
    expect(out).toContain(kept)
    expect(mac.calls().slice(-4)).toEqual(['status --json', 'serve status --json', 'serve --http=80 --set-path=/ off', 'serve status --json'])
    out = await mac.ok('phone-off')
    expect(out).toContain('The phone was not on')
    expect(out).toContain(kept)
    expect(serveOff(mac)).toHaveLength(1)

    // The Mac takes its first name back. The entry under that name is not in use
    // while the port is closed, so it does not count: phone-on writes it.
    mac.rename(SHORT)
    out = await mac.ok('phone-on')
    expect(mac.tailscale().serve).toEqual(entry(mac.port))
    expect(out).toContain(`http://${FULL}/`)
    expect(serveOn(mac)).toHaveLength(3)
  })

  it('phone-off, off and remove with the entry under the old name only: it is written under the present name and taken away, which closes the port', async ({ mac }) => {
    await mac.ok('install')
    const done = { 'phone-off': 'The phone is off', off: 'Its address in your tailnet is closed too', remove: 'Its address in your tailnet is closed too' }
    for (const command of ['phone-off', 'off', 'remove'] as const) {
      mac.rename(SHORT)
      mac.setTailscale({ serve: {} })
      await mac.ok(command === 'remove' ? 'install' : 'phone-on') // after `off`, install brings the phone back
      expect(mac.tailscale().serve).toEqual(entry(mac.port))
      mac.rename('may-moi')
      const before = mac.calls().length

      const out = await mac.ok(command)
      expect([command, mac.tailscale().serve]).toEqual([command, serve({ [FULL]: to(mac.port) }, false)])
      expect([command, mac.calls().slice(before)]).toEqual([
        command,
        ['status --json', 'serve status --json', `serve --bg --http=80 http://127.0.0.1:${mac.port}`, 'serve --http=80 --set-path=/ off', 'serve status --json'],
      ])
      expect(out).toContain(done[command])
      expect(out).toContain(kept)
    }
  })

  it('with something else on the port too, nothing is touched: phone-on stops, and off, remove and phone-off say what is left and fail', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.rename('may-moi')
    const program = { Proxy: 'http://127.0.0.1:3000' }
    const others: Record<string, ServeConfig> = {
      'another path under the old name': serve({ [FULL]: { ...to(mac.port), '/tai-lieu': program } }),
      'another name the Mac had': serve({ [FULL]: to(mac.port), 'may-xua.example.ts.net': to(3000) }),
      'the / of the present name': serve({ [FULL]: to(mac.port), [MOI]: to(3000) }),
      'another path under the present name': serve({ [FULL]: to(mac.port), [MOI]: { '/tai-lieu': program } }),
      'a serve in the foreground': { ...serve({ [FULL]: to(mac.port) }, false), Foreground: { 'made-up-session': serve({ [MOI]: to(3000) }) } },
    }
    const left = (err: string, finish: string) => {
      expect(err).toContain('NOT DONE')
      expect(err).toContain(`Mac had before (${FULL})`)
      expect(err).toContain(`still gets to 127.0.0.1:${mac.port}`)
      expect(err).toContain('is used for something else too')
      expect(err).toContain(`GIAO_BAN_LABEL=${LABEL} GIAO_BAN_PORT=${mac.port} ${mac.script} ${finish}`)
    }

    let other: ServeConfig = {}
    for (const what of Object.keys(others)) {
      other = others[what]
      mac.setTailscale({ serve: other })
      const on = await mac.run('phone-on')
      expect([what, on.code]).toEqual([what, 1])
      expect(on.err).toContain('The phone was not switched on, and nothing was changed: port 80 of `tailscale serve` on this Mac is used for something else')

      const off = await mac.run('off')
      expect([what, off.code]).toEqual([what, 1])
      expect(off.out).toContain('is off and stays off after a restart')
      expect(off.out).not.toContain('closed too')
      left(off.err, 'off')
      expect([what, mac.tailscale().serve]).toEqual([what, other])
    }

    const removed = await mac.run('remove')
    expect(removed.code).toBe(1)
    expect(removed.out).toContain('The Giao ban board is removed')
    left(removed.err, 'phone-off')
    const off = await mac.run('phone-off')
    expect(off.code).toBe(1)
    expect(off.out).not.toContain('The phone')
    left(off.err, 'phone-off')
    expect(mac.tailscale().serve).toEqual(other)
    expect([serveOn(mac), serveOff(mac)]).toEqual([[`serve --bg --http=80 http://127.0.0.1:${mac.port}`], []]) // the one of phone-on

    // Once nothing else uses the port, phone-off finishes the job.
    mac.setTailscale({ serve: serve({ [FULL]: to(mac.port) }) })
    const out = await mac.ok('phone-off')
    expect(out).toContain('The phone is off')
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(mac.port) }, false))
  })

  it('install on a new port: the entry under the old name goes to the port the board leaves, so the phone stays off', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.rename('may-moi')

    const newPort = await freePort()
    const { code, out, err } = await mac.run('install', { GIAO_BAN_PORT: String(newPort) })
    expect(code).toBe(1)
    expect(out).toContain(`The Giao ban board is running: http://127.0.0.1:${newPort}`)
    expect(out).not.toContain('http://may-moi/')
    expect(err).toContain(`The phone part is not on: Tailscale keeps an entry of the board under a name this Mac had before (${FULL})`)
    expect(err).toContain(`It goes to port ${mac.port}, which the board has left`)
    // The port is closed, and no entry was written for the new port: it would open the old one again.
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(mac.port) }, false))
    expect(serveOn(mac)).not.toContain(`serve --bg --http=80 http://127.0.0.1:${newPort}`)
    expect(mac.board()).toMatchObject({ port: newPort, hosts: `may-moi,${MOI}` })

    // Later too: what goes to the old port is not the board's any more.
    const again = await mac.run('phone-on')
    expect(again.code).toBe(1)
    expect(again.err).toContain('is used for something else')
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(mac.port) }, false))
  })

  it('off, then install on a new port: the phone comes back; after a rename it stays off, for the entry under the old name goes to the port the board leaves', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')

    // Without a rename nothing is kept: the phone comes back on the new port.
    await mac.ok('off')
    const second = await freePort()
    let out = await mac.ok('install', { GIAO_BAN_PORT: String(second) })
    expect(mac.tailscale().serve).toEqual(entry(second))
    expect(out).toContain(`http://${SHORT}/`)

    // Renamed, and off: the port is closed, and the entry under the old name is not in use.
    mac.rename('may-moi')
    out = await mac.ok('off')
    expect(out).toContain(kept)
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(second) }, false))

    // An entry for a third port would put it in use again, to the port the board has left.
    const third = await freePort()
    const { code, out: installed, err } = await mac.run('install', { GIAO_BAN_PORT: String(third) })
    expect(code).toBe(1)
    expect(installed).toContain(`The Giao ban board is running: http://127.0.0.1:${third}`)
    expect(installed).not.toContain('http://may-moi/')
    expect(err).toContain(`The phone part is not on: Tailscale keeps an entry of the board under a name this Mac had before (${FULL})`)
    expect(err).toContain(`It goes to port ${second}, which the board has left`)
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(second) }, false))
    expect(serveOn(mac)).not.toContain(`serve --bg --http=80 http://127.0.0.1:${third}`)
    expect(mac.board()).toMatchObject({ port: third, hosts: `may-moi,${MOI}` })
  })

  it('the Mac takes its first name back while port 80 of serve forwards TCP: the entry under that name does not count, and phone-on stops', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.rename('may-moi')
    await mac.ok('phone-off')
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(mac.port) }, false))

    // Somebody forwards TCP on port 80 of serve, and then the Mac is called may-ban again.
    const forward = { ...serve({ [FULL]: to(mac.port) }, false), TCP: { '80': { TCPForward: '127.0.0.1:2222' } } }
    mac.setTailscale({ serve: forward })
    mac.rename(SHORT)
    const before = mac.board()!
    const written = serveOn(mac).length

    const { code, out, err } = await mac.run('phone-on')
    expect(code).toBe(1)
    expect(out).not.toContain(`http://${SHORT}/`)
    expect(err).toContain('The phone was not switched on, and nothing was changed: port 80 of `tailscale serve` on this Mac is used for something else')
    expect(mac.tailscale().serve).toEqual(forward)
    expect([mac.plistHosts(), mac.board()!.pid, serveOn(mac).length]).toEqual([null, before.pid, written])
  })

  it("the present name has the board's / and another path, beside the entry under the old name: phone-on has nothing to write; phone-off takes the / away, leaves the path, and says that the old entry is still open", async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.rename('may-moi')
    const path = { '/tai-lieu': { Proxy: 'http://127.0.0.1:3000' } }
    mac.setTailscale({ serve: serve({ [FULL]: to(mac.port), [MOI]: { ...to(mac.port), ...path } }) })

    const out = await mac.ok('phone-on')
    expect(out).toContain('http://may-moi/')
    expect(serveOn(mac)).toHaveLength(1) // the one before the rename

    const off = await mac.run('phone-off')
    expect(off.code).toBe(1)
    expect(off.out).not.toContain('The phone')
    expect(off.err).toContain('NOT DONE')
    expect(off.err).toContain(`Mac had before (${FULL})`)
    expect(off.err).toContain(`still gets to 127.0.0.1:${mac.port}`)
    expect(off.err).toContain('is used for something else too')
    expect(off.err).toContain(`GIAO_BAN_LABEL=${LABEL} GIAO_BAN_PORT=${mac.port} ${mac.script} phone-off`)
    // The / of the present name is gone and the path is left: with it the port stays open, for the old name too.
    expect(mac.tailscale().serve).toEqual(serve({ [FULL]: to(mac.port), [MOI]: path }))
    expect(mac.calls().slice(-4)).toEqual(['status --json', 'serve status --json', 'serve --http=80 --set-path=/ off', 'serve status --json'])
    // The board has forgotten the names: whoever still comes in under the old one gets no data from it.
    expect([mac.plistHosts(), mac.board()!.hosts]).toEqual([null, null])
  })
})

describe('port 80 of serve used for something else', () => {
  const others: Record<string, ServeConfig> = {
    'its / goes to another program': entry(3000),
    'it forwards TCP': { TCP: { '80': { TCPForward: '127.0.0.1:2222' } } },
    'it has another path only': { TCP: { '80': { HTTP: true } }, Web: { [`${FULL}:80`]: { Handlers: { '/tai-lieu': { Proxy: 'http://127.0.0.1:3000' } } } } },
    'a serve in the foreground has it': { Foreground: { 'made-up-session': entry(3000) } },
  }

  it('phone-on stops, says so, and changes nothing', async ({ mac }) => {
    await mac.ok('install')
    const before = mac.board()!
    for (const [what, other] of Object.entries(others)) {
      mac.setTailscale({ serve: other })
      const { code, err } = await mac.run('phone-on')
      expect([what, code]).toEqual([what, 1])
      expect(err).toContain('The phone was not switched on, and nothing was changed: port 80 of `tailscale serve` on this Mac is used for something else')
      expect([what, mac.tailscale().serve]).toEqual([what, other])
      expect([mac.plistHosts(), mac.board()!.pid]).toEqual([null, before.pid])
    }
    expect([serveOn(mac), serveOff(mac)]).toEqual([[], []])
  })

  it("phone-off, off and remove leave an entry alone that is not the board's", async ({ mac }) => {
    await mac.ok('install')
    for (const command of ['phone-off', 'off', 'remove']) {
      mac.setTailscale({ serve: {} })
      await mac.ok(command === 'remove' ? 'install' : 'phone-on') // after `off`, install brings the phone back
      expect(mac.tailscale().serve).toEqual(entry(mac.port))
      // Somebody pointed port 80 at another program since.
      mac.setTailscale({ serve: entry(3000) })
      await mac.ok(command)
      expect([command, mac.tailscale().serve]).toEqual([command, entry(3000)])
    }
    expect(serveOff(mac)).toEqual([])
  })

  it('phone-off takes away the / of the board and leaves another path of the port; install says when the port was taken since', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    const other = { '/tai-lieu': { Proxy: 'http://127.0.0.1:3000' } }
    mac.setTailscale({ serve: entry(mac.port, other) })
    await mac.ok('phone-off')
    expect(mac.tailscale().serve).toEqual({ TCP: { '80': { HTTP: true } }, Web: { [`${FULL}:80`]: { Handlers: other } } })

    // A board with the phone on, and port 80 taken by another program since: the
    // board is installed, the script says that the phone part is not on, and fails.
    mac.setTailscale({ serve: {} })
    await mac.ok('phone-on')
    mac.setTailscale({ serve: entry(3000) })
    const { code, out, err } = await mac.run('install')
    expect(code).toBe(1)
    expect(out).toContain('The Giao ban board is running')
    expect(err).toContain('The phone part is not on: port 80 of `tailscale serve` on this Mac is used for something else')
    expect(mac.tailscale().serve).toEqual(entry(3000))
    expect(serveOn(mac)).toHaveLength(2) // the two of phone-on
    // The choice stays, for the next install.
    expect(mac.board()).toMatchObject({ port: mac.port, hosts: NAMES })
  })
})

describe('Tailscale missing, not running or switched off', () => {
  const states: [string, (mac: Mac) => void, string][] = [
    ['missing', (mac) => mac.installTailscale(false), 'there is no `tailscale` command on PATH'],
    ['not running', (mac) => mac.setTailscale({ mode: 'down' }), 'Tailscale does not answer: failed to connect to local Tailscale service'],
    ['switched off', (mac) => mac.setTailscale({ mode: 'stopped' }), 'Tailscale is not connected (its state is Stopped)'],
  ]
  const back = (mac: Mac) => {
    mac.installTailscale(true)
    mac.setTailscale({ mode: 'ok' })
  }

  it('phone-on fails, says why, and changes nothing', async ({ mac }) => {
    await mac.ok('install')
    const before = mac.board()!
    for (const [what, make, why] of states) {
      make(mac)
      const { code, err } = await mac.run('phone-on')
      expect([what, code]).toEqual([what, 1])
      expect(err).toContain(`The phone was not switched on, and nothing was changed: ${why}`)
      expect([mac.plistHosts(), mac.board()!.pid, mac.tailscale().serve]).toEqual([null, before.pid, {}])
      back(mac)
    }
  })

  it('install of a board with the phone on works as usual, and only says that the phone part is not on', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    for (const [what, make, why] of states) {
      make(mac)
      const { code, out, err } = await mac.run('install')
      expect([what, code]).toEqual([what, 0])
      expect(out).toContain(`The Giao ban board is running: http://127.0.0.1:${mac.port}`)
      expect(err).toContain(`The phone part is not on: ${why}`)
      // The choice and the names stay: Tailscale keeps its entry, and it works again when Tailscale does.
      expect(mac.board()).toMatchObject({ port: mac.port, hosts: NAMES })
      expect(mac.tailscale().serve).toEqual(entry(mac.port))
      back(mac)
    }
    expect(serveOn(mac)).toHaveLength(1) // the one of phone-on
  })
})

describe('when the entry cannot be taken away', () => {
  it('off: the board is off, the script says what is left and how to finish, and fails; off again finishes the job', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    const states: [() => void, string][] = [
      [() => mac.setTailscale({ mode: 'down' }), 'Tailscale does not answer: failed to connect to local Tailscale service'],
      [() => mac.installTailscale(false), 'there is no `tailscale` command on PATH'],
    ]
    for (const [make, why] of states) {
      make()
      const { code, out, err } = await mac.run('off')
      expect([why, code]).toEqual([why, 1])
      expect(out).toContain('is off and stays off after a restart')
      expect(out).not.toContain('closed too')
      expect(err).toContain('NOT DONE')
      expect(err).toContain(why)
      expect(err).toContain(`still goes to\n127.0.0.1:${mac.port}`)
      expect(err).toContain(`GIAO_BAN_LABEL=${LABEL} GIAO_BAN_PORT=${mac.port} ${mac.script} off`)
      expect([mac.board(), mac.launchd().disabled[LABEL], mac.plistHosts()]).toEqual([null, true, NAMES])
      expect(mac.tailscale().serve).toEqual(entry(mac.port))
    }

    mac.installTailscale(true)
    mac.setTailscale({ mode: 'ok' })
    expect(await mac.ok('off')).toContain('Its address in your tailnet is closed too')
    expect(mac.tailscale().serve).toEqual({})
  })

  it('remove: the rest is removed, the script says what is left and fails; phone-off finishes the job', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.setTailscale({ mode: 'down' })
    const { code, out, err } = await mac.run('remove')
    expect(code).toBe(1)
    expect(out).toContain('The Giao ban board is removed')
    expect(out).not.toContain('closed too')
    expect(err).toContain('NOT DONE')
    expect(err).toContain(`${mac.script} phone-off`)
    expect([mac.plist(), mac.board()]).toEqual([null, null])
    expect(mac.tailscale().serve).toEqual(entry(mac.port))

    mac.setTailscale({ mode: 'ok' })
    expect(await mac.ok('phone-off')).toContain('The phone is off')
    expect(mac.tailscale().serve).toEqual({})
  })

  it('phone-off: the board forgets the names at once, and the script fails; phone-off again finishes the job', async ({ mac }) => {
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.setTailscale({ mode: 'down' })
    const { code, out, err } = await mac.run('phone-off')
    expect(code).toBe(1)
    expect(out).not.toContain('The phone is off')
    expect(err).toContain('NOT DONE')
    expect(err).toContain(`${mac.script} phone-off`)
    // Whoever still comes in through the entry gets no data from the board.
    expect([mac.plistHosts(), mac.board()!.hosts]).toEqual([null, null])

    mac.setTailscale({ mode: 'ok' })
    await mac.ok('phone-off')
    expect(mac.tailscale().serve).toEqual({})
  })
})

describe('a Tailscale that does not answer in time', () => {
  it('a question of Tailscale is never answered: phone-on stops, shows what Tailscale said, and opens nothing', async ({ mac }) => {
    mac.waitOneSecond()
    await mac.ok('install')
    mac.setTailscale({ mode: 'asks' })
    const { code, out, err } = await mac.run('phone-on')
    expect(code).toBe(1)
    expect(out).not.toContain(`http://${SHORT}/`)
    expect(err).toContain('The phone is NOT on')
    expect(err).toContain('    Serve is not enabled on your tailnet.')
    expect(err).toContain('https://example.com/made-up/enable-serve')
    expect(err).toContain('opened no link')
    expect(mac.tailscale().serve).toEqual({})
    // The command that waited for an answer is gone.
    expect(mac.hung().pids).toHaveLength(1)
    await expect.poll(() => mac.hung().alive, { timeout: 3000 }).toEqual([])
    // phone-off puts everything back as it was.
    mac.setTailscale({ mode: 'ok' })
    await mac.ok('phone-off')
    expect([mac.plistHosts(), mac.board()!.hosts]).toEqual([null, null])
  })

  it('off: a Tailscale that never answers is stopped, with what it started, and the script says what is left', async ({ mac }) => {
    mac.waitOneSecond()
    await mac.ok('install')
    await mac.ok('phone-on')
    mac.setTailscale({ mode: 'hang' })
    const { code, err } = await mac.run('off')
    expect(code).toBe(1)
    expect(err).toContain('NOT DONE')
    expect(err).toContain('Tailscale does not answer.')
    expect(mac.board()).toBeNull()
    expect(mac.hung().pids).toHaveLength(1)
    await expect.poll(() => mac.hung().alive, { timeout: 3000 }).toEqual([])
  })
})
