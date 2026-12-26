import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * Start a test server on a free port of 127.0.0.1 and return its base URL.
 *
 * The host is named on purpose, and the URL uses the same one. A listener
 * that names no host binds to every address, and macOS can give it a port
 * that another program already holds on 127.0.0.1. Requests to
 * 127.0.0.1:<port> then reach that program instead of the test's server.
 */
export async function listenLocal(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
