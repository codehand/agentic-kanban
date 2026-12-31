/**
 * mcp/tools/write.ts — State-mutating tools.
 *
 * Every write tool:
 *   1. Validates input (zod schemas on registerTool).
 *   2. Authorizes the caller's role (auth/authorize.ts).
 *   3. Delegates to the gate (P3), evidence (P4), or repository (P1) — never
 *      mutates state directly.
 *   4. Thrown errors are caught by the MCP SDK and surfaced as `isError: true`
 *      tool results — handlers just throw.
 */

import { z } from 'zod'
import { randomBytes } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { assertAuthorized, type Role, type Action } from '../../auth/authorize.js'
import { commentAction } from '../../auth/comment-action.js'
import { propose, type TransitionRepository } from '../../domain/gate.js'
import { submit as submitEvidence, selfcheck as runSelfcheck } from '../../domain/evidence.js'
import { validateAndChecksumManifest } from '../../domain/checksum.js'
import {
  insertTask,
  getTaskByKey,
  updateTaskAttributes,
  isRemovedTaskKey,
} from '../../db/repositories/task.js'
import { setDependencies } from '../../db/repositories/dependency.js'
import { validateDependsOn, unmetDependencies, formatUnmet, dropsDependency } from '../../domain/dependencies.js'
import { createLeaseRepository } from '../../db/repositories/lease.js'
import { claim as domainClaim, heartbeat as domainHeartbeat, release as domainRelease, checkLease } from '../../domain/lease.js'
import { insertComment, type CommentKind, type Verdict } from '../../db/repositories/comment.js'
import {
  insertGitRef,
  getGitRefByTaskAndRepo,
  updateGitRef,
  listGitRefsByTask,
} from '../../db/repositories/gitref.js'
import { insertTransition, lastImplementedAt } from '../../db/repositories/transition.js'
import { resolveProjectInScope } from '../../auth/scope.js'
import { listCommentsByTask } from '../../db/repositories/comment.js'
import { getCurrentEvidenceByTask } from '../../db/repositories/evidence.js'
import { broadcastCreated, broadcastTransition } from '../../api/stream.js'
import type { McpContext } from '../context.js'
import type { TaskState } from '../../domain/statemachine.js'
import type { Db } from '../../db/connection.js'
import { loadConfig } from '../../config/index.js'
import {
  prioritySchema,
  complexitySchema,
  estimateHoursSchema,
  tagsSchema,
  linkDocumentSchema,
  prUrlSchema,
} from '../../validation/task-attributes.js'

const config = loadConfig()
const LEASE_TTL_SECONDS = config.leaseTtlSeconds

/**
 * Set a task's state directly in the DB.
 * Task-015 closed the public `updateTaskState` export so that state writes
 * only flow through the gate. The TransitionRepository (which the gate
 * itself calls) still needs a persistence primitive — this is it. It MUST
 * only be invoked from code paths that have already been authorized by the
 * gate (i.e. from makeTransitionRepo / selfcheck-after-gate-approval).
 */
function setTaskStateInDb(db: Db, id: string, state: string): void {
  db.prepare(
    `UPDATE task SET state = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?`,
  ).run(state, id)
}

/**
 * Shared scope chokepoint (TASK-042): every write tool resolves its project
 * through here, so a project-scoped token gets a clean ScopeError (→ isError
 * tool result, never a crash) for anything but its own project.
 */
function resolveProject(ctx: McpContext, ref: string) {
  const proj = resolveProjectInScope(ctx.db, ctx.auth, ref)
  if (!proj) throw new Error(`Project not found: ${ref}`)
  return proj
}

function resolveTask(ctx: McpContext, projectRef: string, key: string) {
  const proj = resolveProject(ctx, projectRef)
  const task = getTaskByKey(ctx.db, proj.id, key)
  if (!task) throw new Error(`Task not found: ${key} in project ${projectRef}`)
  return { proj, task }
}

/** Build a TransitionRepository backed by the real DB. */
function makeTransitionRepo(ctx: McpContext): TransitionRepository {
  return {
    append(record) {
      insertTransition(ctx.db, {
        id: `tr_${randomBytes(8).toString('hex')}`,
        task_id: record.task_id,
        from_state: record.from_state,
        to_state: record.to_state,
        actor_role: record.actor_role,
        actor_token_id: record.actor_token_id,
        note: record.note,
        evidence_id: record.evidence_id,
      })
    },
    setTaskState(task_id, state) {
      setTaskStateInDb(ctx.db, task_id, state)
    },
  }
}

export function registerWriteTools(mcp: McpServer, ctx: McpContext): void {
  // ---------- task.create ----------
  mcp.registerTool('task.create', {
    description: 'Create a new task in a project.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
      title: z.string().min(1),
      body_md: z.string().optional().default(''),
      repos: z.array(z.string()).optional().default([]),
      allow_no_code_change: z.boolean().optional().default(false),
      priority: prioritySchema.optional(),
      complexity: complexitySchema.optional(),
      estimate_hours: estimateHoursSchema.optional(),
      tags: tagsSchema.optional().default([]),
      link_document: linkDocumentSchema.optional(),
      depends_on: z.array(z.string()).optional().default([]),
    },
  }, async ({ project, key, title, body_md, allow_no_code_change, priority, complexity, estimate_hours, tags, link_document, depends_on }) => {
    assertAuthorized(ctx.auth.role as Role, 'task.create')
    const proj = resolveProject(ctx, project)
    const existing = getTaskByKey(ctx.db, proj.id, key)
    if (existing) throw new Error(`Task ${key} already exists in project ${project}`)
    // A removed task keeps its key: keys are never reused.
    if (isRemovedTaskKey(ctx.db, proj.id, key)) {
      throw new Error(`Task key ${key} was used by a removed task in project ${project} and cannot be reused`)
    }
    const id = `task_${key}_${Date.now().toString(36)}`
    const task = insertTask(ctx.db, {
      id,
      project_id: proj.id,
      key,
      title,
      body_md,
      state: 'TODO',
      allow_no_code_change,
      priority: priority ?? null,
      complexity: complexity ?? null,
      estimate_hours: estimate_hours ?? null,
      tags,
      link_document: link_document ?? null,
    })
    if (depends_on.length > 0) {
      try {
        const depIds = validateDependsOn(ctx.db, proj.id, key, depends_on, task.id)
        setDependencies(ctx.db, task.id, depIds)
      } catch (err) {
        // Roll back the just-created task so a rejected depends_on leaves no orphan.
        ctx.db.prepare(`DELETE FROM task WHERE id = ?`).run(task.id)
        throw err
      }
    }
    // Broadcast SSE 'created' event so live UI picks up the new task.
    broadcastCreated({
      task_id: task.id,
      project_id: proj.id,
      project: proj.slug,
      key: task.key,
      title: task.title,
      at: task.created_at,
    })
    return { content: [{ type: 'text', text: JSON.stringify(task, null, 2) }] }
  })

  // ---------- task.update ----------
  mcp.registerTool('task.update', {
    description: 'Update task attributes (priority, complexity, estimate_hours, tags, link_document). Does not change state.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
      priority: prioritySchema.optional(),
      complexity: complexitySchema.optional(),
      estimate_hours: estimateHoursSchema.optional(),
      tags: tagsSchema.optional(),
      link_document: linkDocumentSchema.optional(),
      pr_url: prUrlSchema.optional(),
      depends_on: z.array(z.string()).optional(),
    },
  }, async ({ project, key, priority, complexity, estimate_hours, tags, link_document, pr_url, depends_on }) => {
    assertAuthorized(ctx.auth.role as Role, 'task.update')
    const { proj, task } = resolveTask(ctx, project, key)
    const patch: Record<string, unknown> = {}
    if (priority !== undefined) patch.priority = priority
    if (complexity !== undefined) patch.complexity = complexity
    if (estimate_hours !== undefined) patch.estimate_hours = estimate_hours
    if (tags !== undefined) patch.tags = tags
    if (link_document !== undefined) patch.link_document = link_document
    if (pr_url !== undefined) patch.pr_url = pr_url
    if (depends_on !== undefined) {
      const depIds = validateDependsOn(ctx.db, proj.id, task.key, depends_on, task.id)
      if (ctx.auth.role !== 'human' && dropsDependency(ctx.db, task.id, depIds)) {
        throw new Error('Only the human role can remove entries from depends_on')
      }
      setDependencies(ctx.db, task.id, depIds)
    }
    const updated = updateTaskAttributes(ctx.db, task.id, patch)
    return { content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }] }
  })

  // ---------- task.claim ----------
  mcp.registerTool('task.claim', {
    description: 'Claim a task: set the caller as assignee with a lease. Fails if already leased.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
    },
  }, async ({ project, key }) => {
    assertAuthorized(ctx.auth.role as Role, 'task.claim')
    const { task } = resolveTask(ctx, project, key)
    // Dependency gate: a task with unmet dependencies cannot be claimed.
    const unmet = unmetDependencies(ctx.db, task.id)
    if (unmet.length > 0) {
      throw new Error(`Task ${task.key} is blocked by unmet dependencies: ${formatUnmet(unmet)}`)
    }
    const leaseRepo = createLeaseRepository(ctx.db)
    const result = domainClaim(task.id, ctx.auth.token_id, leaseRepo, { ttlSeconds: LEASE_TTL_SECONDS })
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { content: [{ type: 'text', text: JSON.stringify(result.task, null, 2) }] }
  })

  // ---------- task.heartbeat ----------
  mcp.registerTool('task.heartbeat', {
    description: 'Renew the lease on a claimed task. Requires caller holds the lease.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
    },
  }, async ({ project, key }) => {
    assertAuthorized(ctx.auth.role as Role, 'task.claim')
    const { task } = resolveTask(ctx, project, key)
    const leaseRepo = createLeaseRepository(ctx.db)
    const result = domainHeartbeat(task.id, ctx.auth.token_id, leaseRepo, { ttlSeconds: LEASE_TTL_SECONDS })
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { content: [{ type: 'text', text: JSON.stringify(result.task, null, 2) }] }
  })

  // ---------- task.release ----------
  mcp.registerTool('task.release', {
    description: 'Release a claimed task early.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
    },
  }, async ({ project, key }) => {
    assertAuthorized(ctx.auth.role as Role, 'task.claim')
    const { task } = resolveTask(ctx, project, key)
    const leaseRepo = createLeaseRepository(ctx.db)
    const result = domainRelease(task.id, ctx.auth.token_id, leaseRepo)
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { content: [{ type: 'text', text: JSON.stringify(result.task, null, 2) }] }
  })

  // ---------- task.transition ----------
  mcp.registerTool('task.transition', {
    description: 'Propose a state transition. Validates role + state + guards via the gate (P3).',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      note: z.string().optional(),
    },
  }, async ({ project, key, from, to, note }) => {
    const { proj, task } = resolveTask(ctx, project, key)
    const currentState = task.state as TaskState
    if (currentState !== from) {
      throw new Error(
        `State mismatch: task is '${currentState}', proposal declares from='${from}'`,
      )
    }
    const action = transitionAction(from, to)
    assertAuthorized(ctx.auth.role as Role, action)
    // Only task.selfcheck reads the exit codes, so only it may decide this step.
    if (action === 'task.transition.self_check') {
      throw new Error('Use task.selfcheck for SELF_CHECK_PASSED and SELF_CHECK_FAILED')
    }

    // Dependency gate: every FORWARD transition is blocked while a dependency
    // is not DONE. Rework edges (FAILED/REJECTED -> IN_PROGRESS) are NOT
    // re-checked — the deps were satisfied when the task entered the pipeline.
    if (!isReworkEdge(from, to)) {
      const unmet = unmetDependencies(ctx.db, task.id)
      if (unmet.length > 0) {
        throw new Error(`Task ${task.key} is blocked by unmet dependencies: ${formatUnmet(unmet)}`)
      }
    }

    const gitrefs = listGitRefsByTask(ctx.db, task.id).map((r) => ({
      repo: r.repo,
      base_sha: r.base_sha,
      head_sha: r.head_sha,
    }))
    // A verdict or evidence from before the latest IMPLEMENTED belongs to older work.
    const since = lastImplementedAt(ctx.db, task.id)
    const comments = listCommentsByTask(ctx.db, task.id)
      .filter((c) => c.created_at >= since)
      .map((c) => ({ kind: c.kind, verdict: c.verdict }))
    const evidenceRow = getCurrentEvidenceByTask(ctx.db, task.id)
    const evidence = evidenceRow
      ? {
          manifest_json: evidenceRow.manifest_json,
          checksum: evidenceRow.manifest_checksum,
        }
      : null

    const repo = makeTransitionRepo(ctx)
    // Wire the lease repository so the gate's lease guard actually fires
    // for non-human/non-gate transitions (AC5). Without this, the guard is
    // skipped because `input.leaseRepo` would be undefined.
    const leaseRepo = createLeaseRepository(ctx.db)
    const result = propose(
      {
        task_id: task.id,
        current_state: currentState,
        from: from as TaskState,
        to: to as TaskState,
        actor_role: ctx.auth.role as Role,
        actor_token_id: ctx.auth.token_id,
        note,
        gitrefs,
        allow_no_code_change: task.allow_no_code_change === 1,
        comments,
        evidence,
        computeChecksum: (data: string) => validateAndChecksumManifest(data),
        leaseRepo,
      },
      repo,
    )
    if (!result.ok) throw new Error(result.error ?? 'Gate rejected transition')
    // Broadcast SSE 'transition' event so live UI updates.
    broadcastTransition({
      task_id: task.id,
      project: proj.slug,
      key: task.key,
      from_state: from,
      to_state: to,
      actor_role: ctx.auth.role as string,
      at: result.transition!.at,
    })
    return { content: [{ type: 'text', text: JSON.stringify(result.transition, null, 2) }] }
  })

  // ---------- gitref.set ----------
  mcp.registerTool('gitref.set', {
    description: 'Create or update a git reference for a task.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
      repo: z.string().min(1),
      branch: z.string().min(1),
      base_sha: z.string().min(1),
      head_sha: z.string().min(1),
      mr_url: z.string().optional(),
      mr_state: z.string().optional(),
    },
  }, async ({ project, key, repo, branch, base_sha, head_sha, mr_url, mr_state }) => {
    assertAuthorized(ctx.auth.role as Role, 'gitref.set')
    const { task } = resolveTask(ctx, project, key)
    const existing = getGitRefByTaskAndRepo(ctx.db, task.id, repo)
    // A new ref or a new head_sha changes what gets judged. mr_url and mr_state do not.
    if (existing?.head_sha !== head_sha) {
      const lease = checkLease(task.id, ctx.auth.token_id, createLeaseRepository(ctx.db))
      if (task.state !== 'IN_PROGRESS' || !lease.hasLease) {
        throw new Error('head_sha can only be set while the task is IN_PROGRESS, by the lease holder')
      }
    }
    if (existing) {
      const updated = updateGitRef(ctx.db, existing.id, {
        head_sha,
        mr_url,
        mr_state,
      })
      return { content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }] }
    }
    const ref = insertGitRef(ctx.db, {
      id: `ref_${randomBytes(8).toString('hex')}`,
      task_id: task.id,
      repo,
      branch,
      base_sha,
      head_sha,
      mr_url,
      mr_state,
    })
    return { content: [{ type: 'text', text: JSON.stringify(ref, null, 2) }] }
  })

  // ---------- comment.add ----------
  mcp.registerTool('comment.add', {
    description: 'Add a comment to a task. kind = narrative | verdict | review | note.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
      kind: z.enum(['narrative', 'verdict', 'review', 'note']),
      body_md: z.string().optional().default(''),
      verdict: z.enum(['PASS', 'REJECT']).optional(),
    },
  }, async ({ project, key, kind, body_md, verdict }) => {
    const action = commentAction(kind)
    assertAuthorized(ctx.auth.role as Role, action)
    const { task } = resolveTask(ctx, project, key)
    const comment = insertComment(ctx.db, {
      id: `cmt_${randomBytes(8).toString('hex')}`,
      task_id: task.id,
      author_role: ctx.auth.role,
      author_token_id: ctx.auth.token_id,
      kind: kind as CommentKind,
      verdict: verdict as Verdict | undefined,
      body_md,
    })
    return { content: [{ type: 'text', text: JSON.stringify(comment, null, 2) }] }
  })

  // ---------- evidence.submit ----------
  mcp.registerTool('evidence.submit', {
    description: 'Submit immutable build/test/ac evidence. Runner-only.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
      build_exit: z.number().int(),
      test_exit: z.number().int(),
      ac_exit: z.number().int(),
      lint_exit: z.number().int().optional(),
      coverage_pct: z.number().optional(),
      manifest_json: z.string().min(1),
      logs_json: z.string().optional().default('{}'),
    },
  }, async (args) => {
    // Role check: assertAuthorized first gives a clear Forbidden message for
    // non-runner callers. The domain submit() also enforces runner-only as a
    // second layer of defense.
    assertAuthorized(ctx.auth.role as Role, 'evidence.submit')
    const { task } = resolveTask(ctx, args.project, args.key)
    const evidence = submitEvidence(ctx.db, task.id, ctx.auth.token_id, ctx.auth.role, {
      build_exit: args.build_exit,
      test_exit: args.test_exit,
      ac_exit: args.ac_exit,
      lint_exit: args.lint_exit,
      coverage_pct: args.coverage_pct,
      manifest_json: args.manifest_json,
      logs_json: args.logs_json,
    })
    return { content: [{ type: 'text', text: JSON.stringify(evidence, null, 2) }] }
  })

  // ---------- task.selfcheck ----------
  mcp.registerTool('task.selfcheck', {
    description: 'Trigger self-check: re-verify latest evidence and propose SELF_CHECK_* transition.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
    },
  }, async ({ project, key }) => {
    assertAuthorized(ctx.auth.role as Role, 'task.transition.self_check')
    const { proj, task } = resolveTask(ctx, project, key)
    // Dependency gate, as in task.transition: checked before scoring.
    const unmet = unmetDependencies(ctx.db, task.id)
    if (unmet.length > 0) {
      throw new Error(`Task ${task.key} is blocked by unmet dependencies: ${formatUnmet(unmet)}`)
    }
    const taskRepo = {
      getCurrentState: (_id: string): TaskState => task.state as TaskState,
      setCurrentState: (id: string, state: TaskState) => {
        setTaskStateInDb(ctx.db, id, state)
      },
    }
    // Wrap the transition repo so we can broadcast the transition that
    // selfcheck performs internally (avoids double-emit: propose() only
    // appends once via this repo).
    const baseTransitionRepo = makeTransitionRepo(ctx)
    const transitionRepo: TransitionRepository = {
      append(record) {
        baseTransitionRepo.append(record)
        broadcastTransition({
          task_id: record.task_id,
          project: proj.slug,
          key: task.key,
          from_state: record.from_state,
          to_state: record.to_state,
          actor_role: record.actor_role,
          at: new Date().toISOString(),
        })
      },
      setTaskState(task_id, state) {
        baseTransitionRepo.setTaskState(task_id, state)
      },
    }
    const result = await runSelfcheck(
      ctx.db,
      task.id,
      ctx.auth.token_id,
      ctx.auth.role,
      {
        lint_required: config.checks.lint.mode === 'required',
        coverage_required:
          config.checks.coverage.mode === 'required' ? config.checks.coverage.threshold : null,
      },
      taskRepo,
      transitionRepo,
    )
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
  })

  // ---------- task.approve ----------
  mcp.registerTool('task.approve', {
    description: 'Approve a JUDGE_PASSED or READY_TO_REVIEW task → DONE. Human-only.',
    inputSchema: {
      project: z.string().min(1),
      key: z.string().min(1),
    },
  }, async ({ project, key }) => {
    assertAuthorized(ctx.auth.role as Role, 'task.transition.approve')
    const { proj, task } = resolveTask(ctx, project, key)
    // Dependency gate: cannot approve while any dependency is not DONE.
    const unmetApprove = unmetDependencies(ctx.db, task.id)
    if (unmetApprove.length > 0) {
      throw new Error(`Task ${task.key} is blocked by unmet dependencies: ${formatUnmet(unmetApprove)}`)
    }
    // Approve covers both the direct judge-pass path and the optional pr-bot
    // path (TASK-051): a task is approvable from JUDGE_PASSED or READY_TO_REVIEW.
    // `from` must match the task's actual state so the ALLOWED-table lookup picks
    // the right edge (JUDGE_PASSED→DONE or READY_TO_REVIEW→DONE).
    if (task.state !== 'JUDGE_PASSED' && task.state !== 'READY_TO_REVIEW') {
      throw new Error(`Task is in state '${task.state}', expected 'JUDGE_PASSED' or 'READY_TO_REVIEW'`)
    }
    const from = task.state as TaskState
    const repo = makeTransitionRepo(ctx)
    const result = propose(
      {
        task_id: task.id,
        current_state: from,
        from,
        to: 'DONE',
        actor_role: ctx.auth.role as Role,
        actor_token_id: ctx.auth.token_id,
      },
      repo,
    )
    if (!result.ok) throw new Error(result.error ?? 'Gate rejected approval')
    // Broadcast SSE 'transition' event so live UI updates.
    broadcastTransition({
      task_id: task.id,
      project: proj.slug,
      key: task.key,
      from_state: from,
      to_state: 'DONE',
      actor_role: ctx.auth.role as string,
      at: result.transition!.at,
    })
    return { content: [{ type: 'text', text: JSON.stringify(result.transition, null, 2) }] }
  })
}

/** Rework edges loop a failed/rejected task back to IN_PROGRESS — not forward. */
function isReworkEdge(from: string, to: string): boolean {
  return (
    (from === 'SELF_CHECK_FAILED' && to === 'IN_PROGRESS') ||
    (from === 'JUDGE_REJECTED' && to === 'IN_PROGRESS')
  )
}

/** Map a from→to transition to the Action required by auth/authorize. */
function transitionAction(from: string, to: string): Action {
  if (from === 'TODO' && to === 'IN_PROGRESS') return 'task.transition.todo_to_in_progress'
  if (from === 'IN_PROGRESS' && to === 'IMPLEMENTED') return 'task.transition.in_progress_to_implemented'
  if (from === 'IMPLEMENTED' && (to === 'SELF_CHECK_PASSED' || to === 'SELF_CHECK_FAILED')) {
    return 'task.transition.self_check'
  }
  if (
    from === 'SELF_CHECK_PASSED' && (to === 'JUDGE_PASSED' || to === 'JUDGE_REJECTED')
  ) {
    return 'task.transition.judge'
  }
  if (
    (from === 'SELF_CHECK_FAILED' && to === 'IN_PROGRESS') ||
    (from === 'JUDGE_REJECTED' && to === 'IN_PROGRESS')
  ) {
    return 'task.transition.rework'
  }
  if (from === 'JUDGE_PASSED' && to === 'DONE') return 'task.transition.approve'
  if (from === 'JUDGE_PASSED' && to === 'READY_TO_REVIEW') return 'task.transition.ready_to_review'
  // Fallback — gate will reject if truly invalid.
  return 'task.transition.rework'
}
