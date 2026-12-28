/**
 * fake-board.cjs — a stand-in for the built board (dist/giao-ban/main.js) in
 * the tests of scripts/giao-ban/launchagent.sh.
 *
 * It answers /healthz on 127.0.0.1:GIAO_BAN_PORT, as the board does, and
 * writes into `started.json` (in its working directory) how it was started,
 * so that a test can see what the LaunchAgent gave it.
 */
const { createServer } = require('node:http')
const { writeFileSync } = require('node:fs')

const port = Number(process.env.GIAO_BAN_PORT)
createServer((req, res) => {
  res.writeHead(req.url === '/healthz' ? 200 : 404, { 'Content-Type': 'application/json' })
  res.end('{"status":"ok"}')
}).listen(port, '127.0.0.1', () => {
  const started = {
    pid: process.pid,
    port,
    hosts: process.env.GIAO_BAN_EXTRA_HOSTS ?? null,
    orcaBin: process.env.GIAO_BAN_ORCA_BIN ?? null,
    runsUrl: process.env.GIAO_BAN_RUNS_URL ?? null,
    projectsFile: process.env.GIAO_BAN_PROJECTS_FILE ?? null,
    cwd: process.cwd(),
    script: process.argv[1],
  }
  writeFileSync('started.json', JSON.stringify(started))
})
process.on('SIGTERM', () => process.exit(0))
