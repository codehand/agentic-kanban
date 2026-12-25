/**
 * stream.ts — SSE (Server-Sent Events) endpoint at /api/stream.
 *
 * Pushes task events to connected clients. The event bus is a simple
 * in-process EventEmitter. The route requires a bearer token (the router
 * authenticates before calling handleSseStream), so clients read the stream
 * with fetch() + an Authorization header rather than EventSource.
 *
 * Event types:
 *   event: created    — a new task was inserted
 *     data: {"task_id":"...","project_id":"...","key":"...","title":"...","at":"..."}
 *   event: transition — a task changed state
 *     data: {"task_id":"...","key":"...","from_state":"...","to_state":"...","actor_role":"...","at":"..."}
 *   event: removed    — a task was deleted
 *     data: {"task_id":"...","project":"...","key":"...","at":"..."}
 *
 * Also emits heartbeat pings to keep the connection alive.
 */
import { IncomingMessage, ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'

export interface TransitionEvent {
  task_id: string
  project: string
  key: string
  from_state: string
  to_state: string
  actor_role: string
  at: string
}

export interface RemovedEvent {
  task_id: string
  project: string
  key: string
  at: string
}

export interface CreatedEvent {
  task_id: string
  project_id: string
  project: string
  key: string
  title: string
  at: string
}

/**
 * Singleton event bus for SSE broadcasts. Exported so routes.ts and the MCP
 * write path can emit events after state changes. Tests can subscribe to
 * 'created' and 'transition' to verify emissions.
 */
export const sseBus = new EventEmitter()
sseBus.setMaxListeners(100)

/** Heartbeat period: keeps proxies from timing out an idle stream. */
export const HEARTBEAT_MS = 30_000

/**
 * How long an ended stream may take to flush before its connection is closed
 * (a client that is not reading may never take the end).
 */
export const END_GRACE_MS = 5_000

/**
 * Currently connected SSE clients. `scope` is the connection's project scope:
 *   null  — unscoped token, receives every event.
 *   slug  — connection authenticated with a project-scoped token (TASK-042);
 *           it only receives events whose `project` matches that slug.
 * `tokenId` is the token that opened the connection, so its streams can be
 * ended when the token is revoked. `heartbeat` is the client's keep-alive
 * timer; it lives and dies with the entry (see dropClient).
 */
interface StreamClient {
  scope: string | null
  tokenId: string | null
  heartbeat: ReturnType<typeof setInterval>
}
const clients = new Map<ServerResponse, StreamClient>()

/**
 * Forget a client: stop its heartbeat and take it out of the registry. Every
 * way a client leaves the registry goes through here, so the heartbeat and the
 * broadcasts stop together.
 */
function dropClient(res: ServerResponse): void {
  const client = clients.get(res)
  if (!client) return
  clearInterval(client.heartbeat)
  clients.delete(res)
}

/**
 * Drop a client and end its response. If the end has not been flushed within
 * END_GRACE_MS, the connection is closed.
 */
function endClient(res: ServerResponse): void {
  dropClient(res)
  try {
    res.end()
  } catch {
    // socket may already be gone — ignore
  }
  setTimeout(() => {
    if (!res.writableFinished) res.destroy()
  }, END_GRACE_MS).unref()
}

/**
 * Shared broadcast: write one SSE frame (`event: <name>` + JSON data) to every
 * connected client whose scope admits the event, dropping clients whose socket
 * write throws, then emit the same payload on sseBus so test listeners (and
 * any in-process subscribers) can observe it.
 */
function broadcast(name: 'created' | 'transition' | 'removed', evt: CreatedEvent | TransitionEvent | RemovedEvent): void {
  const data = `event: ${name}\ndata: ${JSON.stringify(evt)}\n\n`
  for (const [res, { scope }] of clients) {
    // Project-scoped connections never see out-of-scope events (TASK-042).
    if (scope !== null && evt.project !== scope) continue
    try {
      res.write(data)
    } catch {
      dropClient(res)
    }
  }
  sseBus.emit(name, evt)
}

/** Broadcast a created-task event to all connected SSE clients. */
export function broadcastCreated(evt: CreatedEvent): void {
  broadcast('created', evt)
}

/** Broadcast a transition event to all connected SSE clients. */
export function broadcastTransition(evt: TransitionEvent): void {
  broadcast('transition', evt)
}

/**
 * Broadcast a removed-task event to all connected SSE clients so live UIs
 * drop the card without a reload.
 */
export function broadcastRemoved(project: string, task_id: string, key: string): void {
  const evt: RemovedEvent = { task_id, project, key, at: new Date().toISOString() }
  broadcast('removed', evt)
}

/**
 * Handle GET /api/stream — upgrade the response to SSE.
 * Sets headers, sends initial comment, registers client, sends heartbeats.
 *
 * @param scopeProject  Project slug the connection is scoped to (token's
 *                      project_scope resolved by the router), or null for an
 *                      unscoped token that sees all events.
 * @param tokenId       Id of the token that authenticated the connection.
 */
export function handleSseStream(
  _req: IncomingMessage,
  res: ServerResponse,
  scopeProject: string | null = null,
  tokenId: string | null = null,
): void {
  // Same-origin only: no Access-Control-Allow-Origin header is sent.
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  })
  // Initial connection message
  res.write('event: connected\ndata: {}\n\n')

  // Heartbeat every 30s to prevent proxy timeouts
  const heartbeat = setInterval(() => {
    try {
      res.write(':heartbeat\n\n')
    } catch {
      dropClient(res)
    }
  }, HEARTBEAT_MS)
  clients.set(res, { scope: scopeProject, tokenId, heartbeat })

  // The client is dropped when its response fails or its connection closes.
  res.on('error', () => dropClient(res))
  _req.on('close', () => dropClient(res))
}

/** Get the current number of connected SSE clients. */
export function getClientCount(): number {
  return clients.size
}

/** Forget all clients and stop their heartbeats (for testing). */
export function _clearClients(): void {
  for (const res of [...clients.keys()]) dropClient(res)
}

/**
 * End every stream opened by the given token. Called when a token is revoked,
 * so a revoked credential stops receiving events on connections it opened
 * while it was still valid.
 */
export function closeClientsForToken(tokenId: string): void {
  for (const [res, client] of [...clients]) {
    if (client.tokenId === tokenId) endClient(res)
  }
}

/**
 * Gracefully end every connected SSE response and drop it from the registry.
 * Used by the shutdown path so long-lived event streams release their sockets,
 * letting the HTTP server's close() callback fire.
 */
export function closeAllClients(): void {
  for (const res of [...clients.keys()]) endClient(res)
}
