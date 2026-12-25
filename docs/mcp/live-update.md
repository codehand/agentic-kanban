# Live Update Architecture — SSE from MCP write path

TASK-017 closes the gap where tasks created or transitioned via the MCP
tool path did not propagate to the live UI. The UI already subscribed to
`/api/stream` (SSE) and listened for `transition` events, but the MCP
write path (`server/src/mcp/tools/write.ts`) mutated the DB directly
without emitting anything.

## Event bus (single source)

All SSE emissions flow through one module:

```
server/src/api/stream.ts
├── sseBus               — EventEmitter singleton (test-friendly)
├── broadcastCreated()   — emit "event: created"   + sseBus.emit('created', ...)
└── broadcastTransition()— emit "event: transition" + sseBus.emit('transition', ...)
```

Both the HTTP route layer (`server/src/api/routes.ts`) and the MCP write
layer (`server/src/mcp/tools/write.ts`) import from `stream.ts`. There
is no other place that writes SSE frames, so a given DB change produces
exactly one event — no double-emit is possible for the same mutation.

## Event types

| Event       | Trigger                                  | Payload fields                                        |
|-------------|------------------------------------------|-------------------------------------------------------|
| `created`   | `POST /api/tasks` or MCP `task.create`   | `task_id`, `project_id`, `key`, `title`, `at`         |
| `transition`| approve / reset / MCP `task.transition` / MCP `task.approve` / MCP `task.selfcheck` | `task_id`, `from_state`, `to_state`, `actor_role`, `at` |

## Authentication

`GET /api/stream` requires a valid bearer token, like every other `/api`
route: no token or an invalid/revoked one gets `401` and no stream. A
project-scoped token only receives events of its own project. Revoking a
token ends the streams it has open. The response carries no
`Access-Control-Allow-Origin` header (same-origin only).

Browsers' `EventSource` cannot send request headers. Putting the long-lived
token in the URL instead would leak it into server/proxy logs, browser
history and `Referer` headers, so clients read the stream with `fetch()` and
an `Authorization: Bearer <token>` header and parse the SSE frames
themselves (see `connectSSE()` in `design-system/api.js`, or
`scripts/test-mcp-live.mjs` for a Node client).

## UI handling (`design-system/api.js` + `index.html`)

1. `api.js` reads `/api/stream` with `fetch()` + the bearer header and
   dispatches `CustomEvent('kanban:created', ...)`,
   `CustomEvent('kanban:transition', ...)` and `CustomEvent('kanban:removed', ...)`.
2. `index.html` listens for the custom events and:
   - calls `loadBoard()` (soft-refetch — no `location.reload()`)
   - calls `showToast(type, msg)` to display a transient notification
3. Reconnect: when the stream drops or the server is unreachable, `api.js`
   reconnects after 3 s (or the delay the server sends in a `retry:` field);
   the heartbeat dot fades while disconnected. A `401` is not retried — the
   next API call clears the token and redirects to sign-in.
4. Events sent while a client was disconnected are not replayed. When the
   stream comes back, `api.js` dispatches `CustomEvent('kanban:reconnected')`
   and the board and the "Awaiting You" badge reload their data.

## Slow clients

The server keeps at most about 1 MB of unsent data queued for one stream
client (`MAX_UNSENT_BYTES` in `server/src/api/stream.ts`). The check runs
before every write to a stream, heartbeats included. Events are a few hundred
bytes each, and the count only starts once the connection's own buffers are
full, so a client that is reading — even slowly — stays far below the limit. A
client past it is disconnected (logged at `warn` with its token id); it
reconnects and reloads as described above instead of being sent the backlog.

## Flow — MCP task.create

```
MCP client → task.create tool → write.ts
                                ├── insertTask(db, ...)
                                └── broadcastCreated({...})
                                        ├── writes SSE frame to all clients
                                        └── sseBus.emit('created', {...})
                                                └── UI: kanban:created → loadBoard() + showToast
```

## Flow — MCP task.transition

```
MCP client → task.transition tool → write.ts
                                    ├── propose(...) (gate)
                                    └── broadcastTransition({...})
                                            ├── writes SSE frame to all clients
                                            └── sseBus.emit('transition', {...})
                                                    └── UI: kanban:transition → loadBoard() + showToast
```

## Testing

- Unit: `server/src/api/stream.test.ts` — asserts `sseBus` emits both
  event types and SSE clients receive the correct frames.
- E2E (Playwright): `tests/ui/live-update.spec.ts` — creates a task via
  the API and asserts the new card appears in the TODO column and a
  toast is shown.
- Live script: `scripts/test-mcp-live.mjs` — opens SSE and creates a
  task via HTTP, asserts `created` frame received.
