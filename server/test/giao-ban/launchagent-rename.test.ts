/**
 * launchagent-rename.test.ts — scripts/giao-ban/launchagent.sh, run for real
 * with bash, on a made-up Mac (made-up-mac.ts) that is renamed in its tailnet.
 *
 * What is held:
 *  - an entry of `tailscale serve` counts as the board's own, and as working,
 *    only under the name the Mac has now, and only while the port is open;
 *  - `install` and `phone-on` after a rename add the entry for the new name
 *    and print the new address;
 *  - `phone-off`, `off` and `remove` close the port, also when only an entry
 *    under the old name is there, and say what Tailscale keeps;
 *  - something else on the port, under any name, is never touched: switching
 *    on stops, switching off says what is left and fails.
 *
 * In a file of its own, beside launchagent.test.ts, so that vitest runs the
 * two side by side. Within the file the tests run one after the other.
 */
import { describe, expect, vi } from 'vitest'
import { LABEL, SHORT, FULL, entry, to, serve, freePort, it, serveOn, serveOff, type ServeConfig } from './made-up-mac.js'

vi.setConfig({ testTimeout: 90_000 })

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
})
