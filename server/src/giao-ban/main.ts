/**
 * main.ts — entry point of the Giao ban board: a read-only page that shows the
 * work items of every Orca bot, on this Mac only.
 *
 * A process of its own, apart from the Task Hub (index.ts): it has no
 * database and loads none of the hub's code, so nothing the board reads can
 * reach the hub's share links or its event stream.
 *
 * Env:
 *   GIAO_BAN_PORT         port on 127.0.0.1 (default 4780)
 *   GIAO_BAN_ORCA_BIN     the orca command (default: the one inside Orca.app)
 *   GIAO_BAN_EXTRA_HOSTS  host names accepted besides 127.0.0.1 and localhost,
 *                         with commas (default: none); see http.ts
 *
 * Run:  node dist/giao-ban/main.js     (from the repository root, after pnpm build)
 */
import { resolve } from 'node:path'
import { logger } from '../logger.js'
import { createBoard } from './board.js'
import { createDetail } from './detail.js'
import { parseExtraHosts, startBoardServer } from './http.js'
import { createOrcaSource } from './orca-source.js'

const port = Number(process.env.GIAO_BAN_PORT ?? 4780)

const source = createOrcaSource({ bin: process.env.GIAO_BAN_ORCA_BIN })
const board = createBoard({
  source,
  onChange: (what, error) => {
    if (error === null) logger.info({ what }, 'read again')
    else {
      const reason = error instanceof Error ? error.message : String(error)
      logger.warn({ what, reason }, 'not read; the board keeps the last data')
    }
  },
})

// What is inside an item is read only while a page asks for it. Of a failed
// read only its kind is logged: never what Orca said, an item or a worker.
const detail = createDetail({
  board,
  source,
  onChange: (what, failure) => {
    if (failure === null) logger.info({ what }, 'read again')
    else logger.warn({ what, ...failure }, 'not read; the detail keeps the last data')
  },
})

try {
  const extraHosts = parseExtraHosts(process.env.GIAO_BAN_EXTRA_HOSTS)
  const server = await startBoardServer({
    port,
    webDir: resolve(process.cwd(), 'giao-ban'),
    snapshot: board.snapshot,
    detail,
    extraHosts,
  })
  const also = extraHosts.length > 0 ? { extraHosts } : {}
  logger.info({ url: `http://127.0.0.1:${port}`, ...also }, 'Giao ban board up')
  board.start()

  const shutdown = () => {
    board.stop()
    source.stop()
    server.closeAllConnections()
    server.close(() => process.exit(0))
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
} catch (err) {
  logger.error({ err }, 'fatal: the Giao ban board could not start')
  process.exit(1)
}
