# Threat model of the Task Hub

This page is about the Task Hub: the server with the SQLite database, the MCP
endpoint, the JSON API, the web pages and the role tokens. It describes the code
in `server/src/`. Where the design documents say something else, the code counts.

It is written for one setup: **one operator, on a private network**.

## 1. What is protected

| What | Why it matters |
| --- | --- |
| Role tokens | A token is the only proof of who is asking. |
| Task states | A state says which checks a piece of work has passed. |
| No self-certification | The role that writes the code does not test it, judge it or approve it. |
| Evidence | The exit codes that the self-check step decides on. |
| Audit history | Who moved which task, and when. |
| Share links | They let somebody without a token read one task. |

## 2. Who is trusted with what

| Who | Can | Is trusted to |
| --- | --- | --- |
| Operator | Runs the process and owns the machine and the database file. | Everything. Keeps the machine safe. Gives each agent its own token and no other. |
| `human` token | Creates projects and tasks, approves, rejects, resets, removes, shares, comments, mints and revokes tokens. | Everything. An unscoped one can do everything, including mint a token of any role. |
| `implementer` token | Claims a task, starts and finishes the work, sets the git reference, updates task attributes, adds narrative comments. | Report the commits honestly. The server runs no git. |
| `self-check` token | Runs `task.selfcheck`, adds narrative comments. | Little: the server decides from the stored exit codes. |
| `runner` token | Submits evidence. Moves no task. | Run the checks and report the real results. |
| `judge` token | Adds the verdict and passes or rejects at the judge step. | Review the work honestly. |
| `pr-bot` token | Moves `JUDGE_PASSED` to `READY_TO_REVIEW`, updates task attributes. | Record the right pull request link. |
| Share link holder | Reads one task. No token. | Nothing. |
| Somebody on the same network | Can reach the port. | Nothing. Has no token. |
| Text written by an AI agent | Titles, specs, comments, logs, links. | Nothing. It is data. |

Every role can read projects, tasks and the list of tokens (role, label, project
and times, never the secret). A token scoped to one project sees only its own
project in all of these, and cannot create projects or mint or revoke tokens,
whatever its role.

The permissions are one table in `auth/authorize.ts` (`PERMISSIONS`). The moves
between states are one table in `domain/statemachine.ts` (`ALLOWED`):

```
TODO -> IN_PROGRESS -> IMPLEMENTED -> SELF_CHECK_PASSED -> JUDGE_PASSED -> DONE
   implementer   implementer      self-check            judge           human
```

A failed or rejected task goes back to `IN_PROGRESS`. The pr-bot step between
`JUDGE_PASSED` and `DONE` is optional.

## 3. Entry points and boundaries

| Entry point | Who reaches it | Boundary crossed |
| --- | --- | --- |
| `/mcp` (POST, GET, DELETE) | Agents | Network to database. Bearer token on every request. A session belongs to the token that opened it. |
| `/api/*` | Web pages, scripts | Network to database. Bearer token on every request. |
| `GET /api/stream` | Web pages | Database changes to the network. Bearer token. Filtered by project scope. |
| `GET /api/share/<token>` | Anybody with the link | Network to one task, read only. No bearer token. |
| `/healthz`, pages and scripts in `design-system/` | Anybody who reaches the port | No task data is in these files. |
| Web pages in the browser | The signed-in person | Stored text becomes a page. A script there could use the stored token. |
| Agents reading tasks | AI agents | Stored text becomes input to an agent. |

The process speaks plain HTTP and listens on all addresses of its host
(`startServer` in `http/server.ts`).

## 4. Threats

Test names in *italics* are in
[`server/test/attacks.test.ts`](../server/test/attacks.test.ts). They go through
the HTTP or MCP door of a running server, and `pnpm test` runs them.

### 4.1 A role approves or judges its own work

**How it would go.** An implementer calls approve, moves the task to `DONE`,
writes its own verdict, or submits its own evidence.

**What stops it.**
- Approve, reject, reset and remove in the JSON API ask for the `human` role
  (`handleApprove` and its neighbours in `api/routes.ts`).
- MCP tools check the role's permission (`assertAuthorized` in
  `mcp/tools/write.ts`). The gate then checks the role against the move
  (`propose` in `domain/gate.ts`).
- A verdict comment needs the `comment.verdict` permission
  (`auth/comment-action.ts`). The judge step counts only comments of the kind
  `verdict` (`guardVerdict` in `domain/guards.ts`).
- Only `runner` submits evidence (`evidence.submit` and `submit` in
  `domain/evidence.ts`).

**Tests.** *no agent role can approve, reject, reset, remove or share over the
JSON API*; *no agent role can move a task to DONE over MCP*; *the implementer
cannot give the verdict on the work or pass the judge step*; *a verdict written
into a narrative comment does not count*; *only the runner role can submit
evidence*.

### 4.2 A role skips a state or goes around the gate

**How it would go.** A move from `TODO` straight to `DONE`. A self-check result
set by hand. An edit of the state or of the spec instead of a move.

**What stops it.**
- The gate refuses a move that is not in `ALLOWED` (`propose`).
- `task.transition` does not make the self-check move. Only `task.selfcheck`
  does, and it reads the exit codes (`selfcheck` in `domain/evidence.ts`). It
  fails the task when the build, test or acceptance exit code is not 0. When
  `config.yml` requires lint or coverage, it also fails on a lint result that is
  not 0 or coverage below the threshold, or when either is missing.
- `IMPLEMENTED` needs a git reference whose head differs from its base, unless a
  human allowed no code change (`guardImplemented`).
- `head_sha` changes only in `IN_PROGRESS`, by the holder of the lease
  (`gitref.set`).
- After rework, only evidence and verdicts of the new round count
  (`lastImplementedAt`).
- A task update changes only its listed attributes. State, title, spec and
  assignee are not among them (`updateTaskAttributes`).
- Only `human` removes an entry from `depends_on`. While a dependency is not
  `DONE`, claim, every forward move, self-check and approve are refused
  (`unmetDependencies`).

**Tests.** *the holder of a lease cannot jump to a later state*; *a task update
changes neither the state nor what the work is judged against*. Also
`server/test/workflow-guards.test.ts` and
`server/test/selfcheck-required.test.ts`.

### 4.3 A missing or revoked token

**How it would go.** A request without a token. A token that was revoked while a
session, a stream or a half-sent request was still open.

**What stops it.**
- Every route under `/api` except the share link, and `/mcp`, answer 401 without
  a valid token (`mountApiRoutes`, `mountMcpRoute`).
- Every request looks the token up again among the tokens that are not revoked
  (`resolveBearer`). It does so again after a body has arrived.
- Revoking ends the token's open `/api/stream` connections
  (`closeClientsForToken`).
- A revoked admin token is not created again at start (`bootstrapAdminToken`).
  The last active unscoped `human` token cannot be revoked.
- Token secrets are stored as salted SHA-256. A minted secret is 32 random bytes
  and is shown once (`auth/mint.ts`). The operator chooses `ADMIN_TOKEN` and has
  to make it long and random.

**Tests.** *no route that reads or writes tasks and tokens answers without a
token*; *an MCP session opened before its token was revoked changes nothing
afterwards*. Also `server/test/token-revoke.test.ts`,
`server/test/stream-auth.test.ts`, `server/test/mcp-session.test.ts`,
`server/src/api/project-scope.test.ts` and
`server/test/workflow-guards.test.ts`.

### 4.4 A token of one project goes beyond it

**How it would go.** A token of one project reaches another project or mints a
wider token.

**What stops it.**
- Reading or changing the tasks of a project checks the project against the
  token's scope (`resolveProjectInScope` in `auth/scope.ts`).
- Creating a project and minting or revoking a token need an unscoped token
  (`assertUnscoped`).
- Lists of projects, tasks and tokens are filtered to the token's project.
- `/api/stream` sends a scoped token only the events of its project.

**Tests.** `server/src/api/project-scope.test.ts`. Minting, revoking and the
token list are in `server/test/token-revoke.test.ts`.

### 4.5 A share link is used for more than reading its task

**How it would go.** The holder writes through the link, uses it as a bearer
token, or reads another task with it.

**What stops it.**
- The link route answers only `GET`, and returns the one task that the link was
  made for (`handleGetShare`). Other methods fall under the bearer check.
- A link token is not in the token table, so it is not a bearer token.
- Only `human` makes a link. The server keeps only its hash. A link can carry an
  expiry from 5 minutes to 24 hours, or none. Unknown, expired and removed-task
  links get the same 404.
- The link token is masked in the log of a failed request (`loggablePath`).

The holder reads everything that the task page shows: spec, comments, git
references, latest evidence and history, with the ids (not the secrets) of the
tokens that acted.

**Tests.** *shows its one task and gives no way to act*. Also
`server/test/task-share.test.ts`.

### 4.6 Hostile text reaches the web pages

**How it would go.** A title, comment, spec, log or link holds markup or a script
address. The page runs it with the reader's token.

**What stops it.**
- Pages escape stored values (`esc` in `design-system/drawer-sections.js`, and
  the same in the other pages).
- Markdown is escaped first and links keep only web or relative addresses
  (`design-system/md.js`).
- `link_document` and `pr_url` are refused unless they are `http` or `https`
  (`isHttpUrl`). `mr_url` is stored as sent; the task pages make a link of it
  only when it is `http` or `https` (`safeHttpHref`).
- The API answers JSON. Every response says `nosniff` and may not be framed
  (`guardRequests`).

**Tests.** *a merge request address that is not http(s) is shown as text, not as
a link*; *hostile text is handed out unchanged as data that a browser will not
run*. Also `server/test/page-values.test.ts`, `tests/md-render.test.ts`,
`server/src/api/task-attributes.test.ts` and
`server/test/ready-to-review.test.ts`.

### 4.7 Hostile text reaches another agent

**How it would go.** A spec or comment tells the reading agent to approve, to
pass or to mint a token.

**What stops it.** The server does not read or filter the meaning of text. It
hands it out as data. What limits the harm is the role of the reading agent: the
checks of 4.1 to 4.4 apply to it as to anybody. An agent can still do, badly or
wrongly, everything its own role allows. A judge that follows such text can pass
bad work. A human still approves.

This rests on each agent holding only the token of its own role.

**Test.** *an agent that does what a text tells it still gets no more than its
role*.

### 4.8 Values in a query reach SQL

**How it would go.** A project, state or key in a URL or tool call holds SQL.

**What stops it.** Values are bound as parameters (`db/repositories/`). Where a
statement is put together, only fixed column names are put in.

**Test.** *SQL in query values and in texts stays text*.

### 4.9 Oversized or malformed requests

**What stops it.**
- A body over 5 MiB gets 413, on the JSON API and `/mcp` (`readLimitedBody`).
- A JSON API body that is JSON but not an object gets 400. So does a verdict
  other than `PASS` or `REJECT`.
- A URL that cannot be decoded gets 400. A failure inside a handler ends that
  request with 500 (`guardRequests`).

**Tests.** `server/test/request-input.test.ts` and
`server/test/request-guard.test.ts`.

### 4.10 Two claims at once

**How it would go.** Two agents claim the same task and both work on it.

**What stops it.** A claim is one conditional `UPDATE`
(`createLeaseRepository` in `db/repositories/lease.ts`). The implementer's moves
need the lease (`propose`).

**Tests.** *of two claims at once one wins, and the other agent cannot move the
task*. Also `server/test/lease.test.ts`.

### 4.11 The history is changed

**How it would go.** Somebody hides what happened to a task.

**What stops it.** The database refuses to change or delete rows of `transition`
and `evidence` (triggers in `db/migrations/0001_init.sql`). The server takes the
actor of a move and the author of a comment from the token, not from the request.
Removing a task hides it and keeps its history (`removeTask`). The history
records state changes. None of this holds against somebody who can write to the
database file.

**Tests.** *actor and author are taken from the token, not from the request*.
Also `server/test/db/data-layer.test.ts` and `server/test/task-remove.test.ts`.

## 5. Accepted limits

Each one rests on a trust named here.

| Limit | Rests on |
| --- | --- |
| Evidence does not record which commit it was measured on. A late submission measured on older work counts for the current round. | The server trusts the runner. |
| The judge step does not read the exit codes again. | The server trusts the runner role for evidence sent after self-check. |
| After the judge step, the implementer can still change `mr_url` and `pr_url`. | Whoever approves merges by `head_sha`, not by the link. |
| In the JSON API, a body that is broken or cut-off JSON is treated as no body. | A token holder sends what it means to send. |
| The size limit is per request. There is no limit on how many requests a holder of a valid token sends. | Only trusted parties hold tokens. |
| Times are compared to the second when deciding what belongs to the current round. | Rounds of work are more than a second apart. |
| Every page loads a script from `cdn.tailwindcss.com` without an integrity check, and the server sends no `Content-Security-Policy`. | That site is trusted. |
| One share link cannot be cancelled alone. Without an expiry it lives until the task is removed. | Whoever shares picks a short expiry. |
| A build, test or acceptance step that was not run can look like one that passed: the server needs a number, and the bundled script sends 0 when there is nothing to run. The manifest keeps `na`; it is read through `evidence.get` or the API, the web pages do not show it. | The server trusts the runner, and whoever approves reads the manifest. |

The checksum of an evidence manifest is computed by the server when the evidence
arrives. It shows that the stored manifest did not change. It does not show what
the runner did.

## 6. Out of scope

- **More than one operator, or an open network.** The setup is a single operator
  on a private network.
- **TLS.** The process has none. Whoever can watch the traffic can read tokens
  and share links. Use a private network or put TLS in front.
- **The unscoped human token.** Whoever holds it can do everything. It can mint
  a token of any role.
- **The owner of the machine.** There is no protection against somebody who
  controls the host, the process or the database file.

## 7. The Giao ban board

The stand-up board (`server/src/giao-ban/`, page in `giao-ban/`) is a separate
process, not part of the Task Hub. It listens on `127.0.0.1`. It is read only,
except for its two buttons: marking a report as seen and answering a question.
See the [README](../README.md#giao-ban-board-macos). Its tests are in
`server/test/giao-ban/`.
