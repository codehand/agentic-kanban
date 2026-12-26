/**
 * made-up-runs.ts — what a made-up other machine answers about the runs of a
 * made-up tool, in the shape of the contract (README, "The runs of a tool on
 * another machine").
 *
 * All invented: a tool called 'lò rèn' on a machine called 'Máy xưởng'.
 */

/** The id of made-up run `n`, and of made-up task `n`: whole UUIDs. */
export const runId = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`
export const taskId = (n: number) => `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`

/** The address a made-up run can be looked at, on its own machine. */
export const runUrl = (n: number) => `http://localhost:1234/executions/${runId(n)}`

/** A link of an item in Orca that names made-up task `n`, as the bots attach them. */
export const taskLink = (n: number) => `http://localhost:1234/tasks/${taskId(n)}`

export type Row = Record<string, unknown>

/**
 * The builders of made-up answers for a made-up day that starts at `day` (ms).
 * Times are given in minutes after that start.
 */
export function madeUpRuns(day: number) {
  const ms = (minute: number) => day + minute * 60_000
  /** As the contract writes a time: UTC, with its 'Z'. */
  const at = (minute: number) => new Date(ms(minute)).toISOString().replace('.000Z', 'Z')

  /** A round in a run's log: it ended at `minute`, with 3 of 3 criteria and what a reviewer raised. */
  const round = (n: number, minute: number, over: Row = {}): Row => ({
    at: at(minute), kind: 'round', round: n, stopped: 'review', criteria: { pass: 3, total: 3 }, findings: 2, next: 'code', ...over,
  })

  /**
   * Made-up run `n` of task `n`: done and merged, two rounds, 18 minutes from
   * minute 40 to minute 58. `over` replaces fields.
   */
  const run = (n: number, over: Row = {}): Row => ({
    id: runId(n),
    task: taskId(n),
    project: 'demo',
    title: 'Today the demo prints the total twice',
    state: 'done',
    merge: 'merged',
    step: null,
    round: 2,
    startedAt: at(40),
    finishedAt: at(58),
    mergedAt: at(59),
    costUsd: 1.25,
    criteria: { pass: 3, total: 3 },
    reason: null,
    url: runUrl(n),
    log: [
      { at: at(59), kind: 'merged' },
      { at: at(58), kind: 'approved', by: 'ana' },
      round(2, 55, { stopped: null, findings: 0, next: 'approval' }),
      round(1, 47),
      { at: at(40), kind: 'started' },
    ],
    ...over,
  })

  /** A run that is at work: in its first round, at the step `step`, started at `minute`. */
  const running = (n: number, step: string, minute: number, over: Row = {}): Row =>
    run(n, {
      state: 'running',
      merge: null,
      step,
      round: 1,
      startedAt: at(minute),
      finishedAt: null,
      mergedAt: null,
      costUsd: 0.03,
      criteria: null,
      log: [{ at: at(minute), kind: 'started' }],
      ...over,
    })

  /** A run that waits for its turn. */
  const queued = (n: number, over: Row = {}): Row =>
    run(n, { state: 'queued', merge: null, step: null, round: 0, startedAt: null, finishedAt: null, mergedAt: null, costUsd: null, criteria: null, log: [], ...over })

  /** An answer of the other machine: read at minute 60, newest run first. */
  const answer = (runs: Row[], over: Row = {}): Row => ({ version: 1, name: 'lò rèn', where: 'Máy xưởng', readAt: at(60), problem: null, runs, ...over })

  return { ms, at, round, run, running, queued, answer }
}

/** For the tests of the server: a made-up day that starts at 02:00 UTC. */
export const DAY = Date.UTC(2026, 0, 2, 2, 0, 0)
export const { ms, at, round, run, running, queued, answer } = madeUpRuns(DAY)
