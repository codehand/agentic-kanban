#!/usr/bin/env node
/**
 * fake-launchctl.mjs — a made-up `launchctl` command for the tests of
 * scripts/giao-ban/launchagent.sh. It keeps what launchd would keep in a
 * `launchd.json` next to itself, and it really starts the program of a plist
 * that is loaded, with the environment the plist gives and nothing of the
 * caller's, as launchd does:
 *
 *   print <domain>/<label>         exit 0 when the label is loaded, 113 when not
 *   bootstrap <domain> <plist>     start the program of the plist; refused (5) for a disabled label.
 *                                  Unlike the real command it returns only once the program
 *                                  listens on its GIAO_BAN_PORT (or after two seconds), so that
 *                                  the script's own wait for the board is short in every test
 *   bootout <domain>/<label>       stop it
 *   enable | disable <domain>/<label>
 *   print-disabled <domain>        the labels that were ever enabled or disabled
 *
 * launchd.json: { "loaded": { "<label>": { "pid", "plist" } }, "disabled": { "<label>": true | false } }
 */
import { existsSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = join(dirname(fileURLToPath(import.meta.url)), 'launchd.json')
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { loaded: {}, disabled: {} }
const save = () => writeFileSync(file, JSON.stringify(state))
const fail = (text, code) => process.stderr.write(text + '\n', () => process.exit(code))

const [command, target, plistPath] = process.argv.slice(2)
const label = target?.split('/')[2]

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const text = (xml) => xml.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const stringAfter = (plist, key) => {
  const found = new RegExp(`<key>${key}</key><string>(.*?)</string>`).exec(plist)
  return found ? text(found[1]) : undefined
}

if (command === 'print') {
  if (state.loaded[label]) process.stdout.write(`${target} = {\n\tstate = running\n}\n`)
  else fail(`Bad request.\nCould not find service "${label}" in domain for user gui`, 113)
} else if (command === 'print-disabled') {
  const lines = Object.entries(state.disabled).map(([name, off]) => `\t"${name}" => ${off ? 'disabled' : 'enabled'}`)
  process.stdout.write(`disabled services = {\n${lines.join('\n')}\n}\n`)
} else if (command === 'enable' || command === 'disable') {
  state.disabled[label] = command === 'disable'
  save()
} else if (command === 'bootstrap') {
  const plist = readFileSync(plistPath, 'utf8')
  const name = stringAfter(plist, 'Label')
  if (state.disabled[name]) fail('Bootstrap failed: 5: Input/output error', 5)
  else if (state.loaded[name]) fail('Bootstrap failed: 37: Operation already in progress', 37)
  else {
    const program = [.../<key>ProgramArguments<\/key>\s*<array>(.*?)<\/array>/s.exec(plist)[1].matchAll(/<string>(.*?)<\/string>/g)]
    const variables = /<key>EnvironmentVariables<\/key>\s*<dict>(.*?)<\/dict>/s.exec(plist)[1]
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME }
    for (const [, key, value] of variables.matchAll(/<key>(.*?)<\/key><string>(.*?)<\/string>/g)) env[key] = text(value)
    const log = openSync(stringAfter(plist, 'StandardOutPath'), 'a')
    const child = spawn(text(program[0][1]), program.slice(1).map((arg) => text(arg[1])), {
      cwd: stringAfter(plist, 'WorkingDirectory'),
      env,
      detached: true,
      stdio: ['ignore', log, log],
    })
    child.unref()
    state.loaded[name] = { pid: child.pid, plist: plistPath }
    save()
    const until = Date.now() + 2000
    const knock = () => {
      const socket = connect({ host: '127.0.0.1', port: Number(env.GIAO_BAN_PORT) })
      socket.on('connect', () => socket.destroy())
      socket.on('error', () => (Date.now() < until ? setTimeout(knock, 10) : undefined))
    }
    knock()
  }
} else if (command === 'bootout') {
  const job = state.loaded[label]
  if (!job) fail('Boot-out failed: 3: No such process', 3)
  else {
    if (alive(job.pid)) process.kill(job.pid, 'SIGTERM')
    delete state.loaded[label]
    const gone = setInterval(() => {
      if (alive(job.pid)) return
      clearInterval(gone)
      save()
    }, 20)
  }
} else {
  fail(`fake launchctl: not a command the script may run: ${process.argv.slice(2).join(' ')}`, 2)
}
