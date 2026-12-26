#!/usr/bin/env node
/**
 * fake-tailscale.mjs — a made-up `tailscale` command for the tests of
 * scripts/giao-ban/launchagent.sh.
 *
 * A test copies this file into a temp directory next to a `tailscale.json`
 * that says how Tailscale is; the test can rewrite that file between two runs
 * of the script. Every call is appended to `tailscale-calls.jsonl`.
 *
 * It knows the four commands the script may run, and prints what the real
 * command (1.106) printed for them when it was tried on a Mac:
 *
 *   status --json
 *   serve status --json
 *   serve --bg --http=<port> http://127.0.0.1:<port>
 *   serve --http=<port> --set-path=/ off
 *
 * Anything else — `funnel`, `serve reset`, an `off` without `--set-path` —
 * is refused with exit code 2, and stays in the list of calls for the test to
 * find.
 *
 * As the real command (ipn/serve.go and cmd/tailscale/cli/serve_v2.go of
 * 1.106.6), it writes and takes away under the name the machine has now, and
 * leaves an entry under another name where it is: a test renames the machine
 * by giving `self` another value, and the serve config stays as it was. With
 * the last handler of the present name the port goes too (its TCP entry),
 * whatever other names still have on it.
 *
 * tailscale.json:
 *   {
 *     "mode": "ok"         Tailscale runs and is connected
 *           | "stopped"    it runs, and is switched off (`tailscale down`)
 *           | "down"       it does not run: every command fails
 *           | "hang"       no command ever answers
 *           | "asks",      switching serve on asks to enable a feature in the account, and waits
 *     "self": "may-ban.example.ts.net.",   the name of this machine, as `status` gives it
 *     "serve": { ... }                      the serve config, as `serve status --json` gives it
 *   }
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const file = join(dir, 'tailscale.json')
const state = JSON.parse(readFileSync(file, 'utf8'))
const args = process.argv.slice(2)

appendFileSync(join(dir, 'tailscale-calls.jsonl'), JSON.stringify(args) + '\n')

const say = (text, code = 0) => process.stdout.write(text, () => process.exit(code))
const fail = (text, code = 1) => process.stderr.write(text, () => process.exit(code))

/** Never answer; the pid is written down so that a test can see that the command was stopped. */
function hang() {
  appendFileSync(join(dir, 'hang.pids'), `${process.pid}\n`)
  setInterval(() => {}, 1000)
}

const fqdn = state.self.replace(/\.$/, '')
const command = args.join(' ')
const on = /^serve --bg --http=(\d+) (http:\/\/127\.0\.0\.1:\d+)$/.exec(command)
const off = /^serve --http=(\d+) --set-path=\/ off$/.exec(command)

if (!on && !off && command !== 'status --json' && command !== 'serve status --json') {
  fail(`fake tailscale: not a command the script may run: ${command}\n`, 2)
} else if (state.mode === 'hang') {
  hang()
} else if (state.mode === 'down') {
  fail('failed to connect to local Tailscale service; is Tailscale running?\n')
} else if (command === 'status --json') {
  const status = {
    BackendState: state.mode === 'stopped' ? 'Stopped' : 'Running',
    Self: { HostName: 'Máy Bàn', DNSName: state.self },
    MagicDNSSuffix: fqdn.slice(fqdn.indexOf('.') + 1),
    CurrentTailnet: { MagicDNSSuffix: fqdn.slice(fqdn.indexOf('.') + 1), MagicDNSEnabled: true },
    Peer: {},
  }
  say(JSON.stringify(status, null, 2) + '\n')
} else if (command === 'serve status --json') {
  say(JSON.stringify(state.serve, null, 2) + '\n')
} else if (on) {
  const [, port, target] = on
  if (state.mode === 'asks') {
    process.stderr.write(
      'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://example.com/made-up/enable-serve\n\n',
    )
    hang()
  } else if (state.serve.TCP?.[port] && !state.serve.TCP[port].HTTP) {
    fail('error: cannot serve web; already serving TCP\n\n')
  } else {
    // As the real command: the / of that port now goes to the target, whatever it went to before.
    const serve = state.serve
    serve.TCP = { ...serve.TCP, [port]: { HTTP: true } }
    serve.Web ??= {}
    serve.Web[`${fqdn}:${port}`] ??= { Handlers: {} }
    serve.Web[`${fqdn}:${port}`].Handlers['/'] = { Proxy: target }
    writeFileSync(file, JSON.stringify(state))
    say(
      `Available within your tailnet:\n\nhttp://${fqdn}${port === '80' ? '' : `:${port}`}/\n|-- proxy ${target}\n\n` +
        `Serve started and running in the background.\nTo disable the proxy, run: tailscale serve --http=${port} off\n`,
    )
  }
} else {
  const [, port] = off
  const web = state.serve.Web?.[`${fqdn}:${port}`]
  if (!web?.Handlers?.['/']) {
    fail('error: failed to remove web serve: handler does not exist\n\n')
  } else {
    delete web.Handlers['/']
    if (Object.keys(web.Handlers).length === 0) {
      delete state.serve.Web[`${fqdn}:${port}`]
      delete state.serve.TCP?.[port]
      if (Object.keys(state.serve.Web).length === 0) delete state.serve.Web
      if (Object.keys(state.serve.TCP ?? {}).length === 0) delete state.serve.TCP
    }
    writeFileSync(file, JSON.stringify(state))
    say('')
  }
}
