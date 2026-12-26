/**
 * launchagent.test.ts — scripts/giao-ban/launchagent.sh, run for real with
 * bash, on a made-up Mac (made-up-mac.ts).
 *
 * What is held:
 *  - `phone-on` writes the two names of the Mac into the LaunchAgent, points
 *    port 80 of serve at the board and prints the address; `phone-off` undoes both;
 *  - `install` for a new version keeps the phone as it was, also on a new port;
 *  - `off` and `remove` take the serve entry away, and `install` after `off`
 *    brings the phone back;
 *  - only the board's own entry is ever written or taken away: with port 80
 *    used for something else the script stops and leaves it as it is;
 *  - without Tailscale, or while it does not run, the board installs and runs
 *    as usual; when the entry cannot be taken away the script says so, names
 *    the command that finishes the job, and fails;
 *  - a question of Tailscale is never answered: the script stops and shows it.
 *
 * The tests run one after the other, and each walks through several commands
 * on one made-up Mac: every run of the script starts a handful of processes,
 * and tests elsewhere that time a process must not be slowed down by them.
 * The tests of a renamed Mac are in launchagent-rename.test.ts: two files,
 * which vitest runs side by side like any two test files.
 */
import { describe, expect, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { LABEL, SHORT, FULL, NAMES, entry, freePort, alive, it, serveOn, serveOff, type Mac, type ServeConfig } from './made-up-mac.js'

vi.setConfig({ testTimeout: 90_000 })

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
    for (const command of ['install', 'phone-on', 'phone-off', 'off', 'remove']) expect(out).toContain(`launchagent.sh ${command}`)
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
