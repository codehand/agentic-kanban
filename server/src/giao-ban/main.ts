/**
 * main.ts — entry point of the Giao ban board: a page that shows the work items
 * of every Orca bot, on this Mac only. It changes nothing in Orca; what
 * it writes for its reader is which reports they have seen (seen.ts) and what
 * they have answered (answers.ts).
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
 *   GIAO_BAN_RUNS_URL     the address at which another machine gives the numbers
 *                         of the runs of a tool (default: none, and then no such
 *                         request is ever made); see runs-source.ts
 *   GIAO_BAN_PROJECTS_FILE  the file with the table of projects, an absolute
 *                         path (default: none, and then a repository is a
 *                         project of its own); see projects.ts
 *
 * Run:  node dist/giao-ban/main.js     (from the repository root, after pnpm build)
 */
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { logger } from '../logger.js'
import { answersFileOf, createAnswers } from './answers.js'
import { createBoard } from './board.js'
import { createDetail } from './detail.js'
import { attachmentsOf, createFiles } from './files.js'
import { parseExtraHosts, startBoardServer } from './http.js'
import type { FileProblem } from './kept-file.js'
import { createOrcaSource } from './orca-source.js'
import { createProjects } from './projects.js'
import { createRuns, keepFileOf, keptFrom } from './runs.js'
import { parseRunsUrl, readRuns } from './runs-source.js'
import { createSeen, seenFileOf } from './seen.js'

const port = Number(process.env.GIAO_BAN_PORT ?? 4780)

const source = createOrcaSource({ bin: process.env.GIAO_BAN_ORCA_BIN })
// Which project a card belongs to. Of a table that cannot be used only what is
// wrong with the file is logged: never its path, and never what stands in it.
const projects = createProjects({
  source,
  file: process.env.GIAO_BAN_PROJECTS_FILE || undefined,
  onChange: (reason) => {
    if (reason === null) logger.info({ what: 'table of projects' }, 'read again')
    else logger.warn({ what: 'table of projects', reason }, 'not read; the board keeps the last table')
  },
})
// Which reports the owner has seen, and what they have answered. Only the kind of a problem is logged, never a card.
const kept = (what: string, file: string) => ({
  file,
  onChange: (problem: FileProblem | null) => {
    if (problem === null) logger.info({ what }, 'usable again')
    else logger.warn({ what, problem }, 'the file cannot be used; nothing is saved until it can')
  },
})
const seen = createSeen(kept('seen reports', seenFileOf(homedir(), port)))
const answers = createAnswers(kept('answers', answersFileOf(homedir(), port)))
const board = createBoard({
  source,
  seen,
  answers,
  projects,
  automations: source,
  onChange: (what, error) => {
    if (error === null) logger.info({ what }, 'read again')
    else {
      const reason = error instanceof Error ? error.message : String(error)
      logger.warn({ what, reason }, 'not read; the board keeps the last data')
    }
  },
})

try {
  const extraHosts = parseExtraHosts(process.env.GIAO_BAN_EXTRA_HOSTS)

  // The numbers of the runs on another machine, when an address is set. The
  // address is in no log: only that a read failed, and how.
  const runsUrl = parseRunsUrl(process.env.GIAO_BAN_RUNS_URL)
  const runs = runsUrl
    ? createRuns({
        read: () => readRuns(runsUrl),
        keep: { file: keepFileOf(homedir(), port), from: keptFrom(runsUrl) },
        onChange: (reason) => {
          if (reason === null) logger.info({ what: 'numbers of runs' }, 'read again')
          else logger.warn({ what: 'numbers of runs', reason }, 'not read; the cards keep the last numbers')
        },
      })
    : undefined

  // What is inside an item is read only while a page asks for it. Of a failed
  // read only its kind is logged: never what Orca said, an item or a worker.
  const detail = createDetail({
    board,
    source,
    runs,
    files: createFiles(attachmentsOf(homedir())),
    onChange: (what, failure) => {
      if (failure === null) logger.info({ what }, 'read again')
      else logger.warn({ what, ...failure }, 'not read; the detail keeps the last data')
    },
  })
  const server = await startBoardServer({
    port,
    webDir: resolve(process.cwd(), 'giao-ban'),
    snapshot: board.snapshot,
    detail,
    seen: { cards: board.seenCards, mark: board.mark },
    answers: { given: board.givenAnswers, answer: board.answer },
    extraHosts,
  })
  const also = extraHosts.length > 0 ? { extraHosts } : {}
  logger.info({ url: `http://127.0.0.1:${port}`, ...also }, 'Giao ban board up')
  board.start()
  runs?.start()

  const shutdown = () => {
    board.stop()
    runs?.stop()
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
