/**
 * stream.test.ts — tests for SSE event emissions (TASK-017, TASK-025).
 *
 * Verifies:
 *   - broadcastCreated emits 'created' on sseBus and writes to SSE clients.
 *   - broadcastTransition emits 'transition' on sseBus and writes to SSE clients.
 *   - broadcastRemoved emits 'removed' on sseBus and writes 'event: removed' frames.
 *   - All events carry the expected payload shape (including `key` on transitions).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import {
  sseBus,
  broadcastCreated,
  broadcastTransition,
  broadcastRemoved,
  handleSseStream,
  getClientCount,
  _clearClients,
  closeClientsForToken,
  closeAllClients,
  HEARTBEAT_MS,
  END_GRACE_MS,
  MAX_UNSENT_BYTES,
  type CreatedEvent,
  type TransitionEvent,
  type RemovedEvent,
} from './stream.js'

function makeFakeRes(): { res: ServerResponse; writes: () => string[] } {
  const written: string[] = []
  const res = {
    writeHead: vi.fn(),
    write: vi.fn((chunk: string) => {
      written.push(chunk)
      return true
    }),
    on: vi.fn(),
    addListener: vi.fn(),
  } as unknown as ServerResponse
  return { res, writes: () => written }
}

function makeFakeReq(): IncomingMessage {
  return { on: vi.fn() } as unknown as IncomingMessage
}

beforeEach(() => {
  _clearClients()
  sseBus.removeAllListeners()
})

describe('broadcastCreated', () => {
  it('emits "created" on sseBus with the event payload', () => {
    const listener = vi.fn()
    sseBus.on('created', listener)
    const evt: CreatedEvent = {
      task_id: 'task_t1',
      project_id: 'proj_p1',
      project: 'test-project',
      key: 'T-1',
      title: 'New Task',
      at: '2026-06-10T00:00:00Z',
    }
    broadcastCreated(evt)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(evt)
  })

  it('writes SSE "event: created" frame to connected clients', () => {
    const { res, writes } = makeFakeRes()
    // Register client via handleSseStream
    handleSseStream(makeFakeReq(), res)

    broadcastCreated({
      task_id: 'task_x',
      project_id: 'proj_x',
      project: 'test-project',
      key: 'X-1',
      title: 'Hello',
      at: '2026-06-10T00:00:00Z',
    })

    // First write is the initial 'connected' event; second is our 'created'.
    const createdFrame = writes().find((w) => w.startsWith('event: created'))
    expect(createdFrame).toBeDefined()
    expect(createdFrame).toContain('"task_id":"task_x"')
    expect(createdFrame).toContain('"key":"X-1"')
  })

  it('includes project slug in SSE frame for UI project-scoping (AC11)', () => {
    const { res, writes } = makeFakeRes()
    handleSseStream(makeFakeReq(), res)

    broadcastCreated({
      task_id: 'task_z',
      project_id: 'proj_z',
      project: 'opf-hub',
      key: 'Z-1',
      title: 'Scoped',
      at: '2026-06-10T00:00:00Z',
    })

    const createdFrame = writes().find((w) => w.startsWith('event: created'))
    expect(createdFrame).toContain('"project":"opf-hub"')
  })
})

describe('broadcastTransition', () => {
  it('emits "transition" on sseBus with the event payload', () => {
    const listener = vi.fn()
    sseBus.on('transition', listener)
    const evt: TransitionEvent = {
      task_id: 'task_t2',
      project: 'test-project',
      key: 'T-2',
      from_state: 'TODO',
      to_state: 'IN_PROGRESS',
      actor_role: 'implementer',
      at: '2026-06-10T00:00:00Z',
    }
    broadcastTransition(evt)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(evt)
  })

  it('writes SSE "event: transition" frame to connected clients', () => {
    const { res, writes } = makeFakeRes()
    handleSseStream(makeFakeReq(), res)

    broadcastTransition({
      task_id: 'task_y',
      project: 'test-project',
      key: 'Y-1',
      from_state: 'TODO',
      to_state: 'DONE',
      actor_role: 'human',
      at: '2026-06-10T00:00:00Z',
    })

    const transitionFrame = writes().find((w) => w.startsWith('event: transition'))
    expect(transitionFrame).toBeDefined()
    expect(transitionFrame).toContain('"task_id":"task_y"')
    expect(transitionFrame).toContain('"to_state":"DONE"')
  })

  it('includes the task key in the transition payload (TASK-025 AC5)', () => {
    const listener = vi.fn()
    sseBus.on('transition', listener)
    const { res, writes } = makeFakeRes()
    handleSseStream(makeFakeReq(), res)

    broadcastTransition({
      task_id: 'task_BE-002_abc',
      project: 'test-project',
      key: 'BE-002',
      from_state: 'TODO',
      to_state: 'IN_PROGRESS',
      actor_role: 'implementer',
      at: '2026-06-10T00:00:00Z',
    })

    const transitionFrame = writes().find((w) => w.startsWith('event: transition'))
    expect(transitionFrame).toContain('"key":"BE-002"')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0]![0]).toMatchObject({ key: 'BE-002' })
  })

  it('includes project slug in transition SSE frame for UI project-scoping (AC11)', () => {
    const { res, writes } = makeFakeRes()
    handleSseStream(makeFakeReq(), res)

    broadcastTransition({
      task_id: 'task_w',
      project: 'other-proj',
      key: 'W-1',
      from_state: 'TODO',
      to_state: 'IN_PROGRESS',
      actor_role: 'implementer',
      at: '2026-06-10T00:00:00Z',
    })

    const transitionFrame = writes().find((w) => w.startsWith('event: transition'))
    expect(transitionFrame).toContain('"project":"other-proj"')
  })
})

describe('broadcastRemoved', () => {
  it('emits "removed" on sseBus with task_id, project, key and timestamp', () => {
    const listener = vi.fn()
    sseBus.on('removed', listener)

    broadcastRemoved('test-project', 'task_r1', 'R-1')

    expect(listener).toHaveBeenCalledTimes(1)
    const evt = listener.mock.calls[0]![0] as RemovedEvent
    expect(evt.task_id).toBe('task_r1')
    expect(evt.project).toBe('test-project')
    expect(evt.key).toBe('R-1')
    expect(typeof evt.at).toBe('string')
    expect(new Date(evt.at).toString()).not.toBe('Invalid Date')
  })

  it('writes SSE "event: removed" frame with the full payload to connected clients', () => {
    const { res, writes } = makeFakeRes()
    handleSseStream(makeFakeReq(), res)

    broadcastRemoved('opf-hub', 'task_r2', 'R-2')

    const removedFrame = writes().find((w) => w.startsWith('event: removed'))
    expect(removedFrame).toBeDefined()
    expect(removedFrame).toContain('"task_id":"task_r2"')
    expect(removedFrame).toContain('"project":"opf-hub"')
    expect(removedFrame).toContain('"key":"R-2"')
    // SSE frame must be terminated by a blank line
    expect(removedFrame!.endsWith('\n\n')).toBe(true)
  })
})

describe('shared broadcast helper (TASK-026)', () => {
  it('drops clients whose write throws and keeps serving healthy clients', () => {
    const good = makeFakeRes()
    handleSseStream(makeFakeReq(), good.res)

    // Bad client: accepts the initial 'connected' write, then throws.
    let badWrites = 0
    const badRes = {
      writeHead: vi.fn(),
      write: vi.fn(() => {
        badWrites++
        if (badWrites > 1) throw new Error('broken pipe')
        return true
      }),
      on: vi.fn(),
      addListener: vi.fn(),
    } as unknown as ServerResponse
    handleSseStream(makeFakeReq(), badRes)
    expect(getClientCount()).toBe(2)

    broadcastTransition({
      task_id: 'task_b',
      project: 'test-project',
      key: 'B-1',
      from_state: 'TODO',
      to_state: 'IN_PROGRESS',
      actor_role: 'implementer',
      at: '2026-06-10T00:00:00Z',
    })

    // Broken client pruned; healthy client received the frame.
    expect(getClientCount()).toBe(1)
    const frame = good.writes().find((w) => w.startsWith('event: transition'))
    expect(frame).toBeDefined()
    expect(frame).toContain('"key":"B-1"')
  })
})

describe('stream client lifecycle', () => {
  type FakeStreamRes = ServerResponse & { write: Mock; end: Mock; destroy: Mock }

  /** A response double with real EventEmitter semantics. */
  function makeStreamRes(writableFinished = false): FakeStreamRes {
    return Object.assign(new EventEmitter(), {
      writeHead: vi.fn(),
      write: vi.fn(() => true),
      end: vi.fn(),
      destroy: vi.fn(),
      writableFinished,
    }) as unknown as FakeStreamRes
  }

  const TRANSITION: TransitionEvent = {
    task_id: 'task_l',
    project: 'test-project',
    key: 'L-1',
    from_state: 'TODO',
    to_state: 'IN_PROGRESS',
    actor_role: 'implementer',
    at: '2026-06-10T00:00:00Z',
  }

  /** Writes made to `res` while `ms` of (fake) time passes. */
  function writesDuring(res: FakeStreamRes, ms: number): number {
    const before = res.write.mock.calls.length
    vi.advanceTimersByTime(ms)
    return res.write.mock.calls.length - before
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    _clearClients()
    vi.useRealTimers()
  })

  it('a connected client gets a heartbeat every period', () => {
    const res = makeStreamRes()
    handleSseStream(makeFakeReq(), res)
    expect(writesDuring(res, HEARTBEAT_MS * 3)).toBe(3)
  })

  it("an 'error' on a stream response is handled: the client is dropped and its heartbeat stops", () => {
    const res = makeStreamRes()
    handleSseStream(makeFakeReq(), res)
    expect(getClientCount()).toBe(1)

    expect(() => res.emit('error', new Error('stream failed'))).not.toThrow()

    expect(getClientCount()).toBe(0)
    expect(writesDuring(res, HEARTBEAT_MS * 3)).toBe(0)
  })

  it('closeClientsForToken stops the heartbeat and ends the stream, for that token only', () => {
    const revoked = makeStreamRes()
    const other = makeStreamRes()
    handleSseStream(makeFakeReq(), revoked, null, 'tk_revoked')
    handleSseStream(makeFakeReq(), other, null, 'tk_other')

    closeClientsForToken('tk_revoked')

    expect(revoked.end).toHaveBeenCalledTimes(1)
    expect(other.end).not.toHaveBeenCalled()
    expect(getClientCount()).toBe(1)
    expect(writesDuring(revoked, HEARTBEAT_MS * 3)).toBe(0)
    expect(writesDuring(other, HEARTBEAT_MS * 3)).toBe(3)

    broadcastTransition(TRANSITION)
    expect(revoked.write.mock.calls.some((c) => String(c[0]).startsWith('event: transition'))).toBe(false)
    expect(other.write.mock.calls.some((c) => String(c[0]).startsWith('event: transition'))).toBe(true)
  })

  it('closeAllClients (shutdown) stops every heartbeat and ends every stream', () => {
    const a = makeStreamRes()
    const b = makeStreamRes()
    handleSseStream(makeFakeReq(), a, null, 'tk_a')
    handleSseStream(makeFakeReq(), b, 'some-project', 'tk_b')

    closeAllClients()

    expect(a.end).toHaveBeenCalledTimes(1)
    expect(b.end).toHaveBeenCalledTimes(1)
    expect(getClientCount()).toBe(0)
    expect(writesDuring(a, HEARTBEAT_MS * 3)).toBe(0)
    expect(writesDuring(b, HEARTBEAT_MS * 3)).toBe(0)
  })

  it('an ended stream that cannot be flushed is closed after the grace period; a flushed one is left alone', () => {
    const stalled = makeStreamRes(false)
    const flushed = makeStreamRes(true)
    handleSseStream(makeFakeReq(), stalled, null, 'tk_x')
    handleSseStream(makeFakeReq(), flushed, null, 'tk_x')

    closeClientsForToken('tk_x')
    vi.advanceTimersByTime(END_GRACE_MS - 1)
    expect(stalled.destroy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(stalled.destroy).toHaveBeenCalledTimes(1)
    expect(flushed.destroy).not.toHaveBeenCalled()
  })

  it('a client whose write fails during a broadcast is dropped and its heartbeat stops', () => {
    const res = makeStreamRes()
    handleSseStream(makeFakeReq(), res)
    res.write.mockImplementation(() => {
      throw new Error('broken pipe')
    })

    broadcastTransition(TRANSITION)

    expect(getClientCount()).toBe(0)
    expect(writesDuring(res, HEARTBEAT_MS * 3)).toBe(0)
  })

  it('a client whose connection closes has its heartbeat stopped', () => {
    const req = new EventEmitter() as unknown as IncomingMessage
    const res = makeStreamRes()
    handleSseStream(req, res)

    req.emit('close')

    expect(getClientCount()).toBe(0)
    expect(writesDuring(res, HEARTBEAT_MS * 3)).toBe(0)
  })

  it('_clearClients (test helper) stops heartbeats too', () => {
    const res = makeStreamRes()
    handleSseStream(makeFakeReq(), res)

    _clearClients()

    expect(getClientCount()).toBe(0)
    expect(writesDuring(res, HEARTBEAT_MS * 3)).toBe(0)
  })
})

describe('stream client unsent-data limit', () => {
  type FakeStreamRes = ServerResponse & { write: Mock; destroy: Mock; writableLength: number }

  /** A response double whose amount of unsent data the test controls. */
  function makeStreamRes(unsent = 0): FakeStreamRes {
    return Object.assign(new EventEmitter(), {
      writeHead: vi.fn(),
      write: vi.fn(() => true),
      end: vi.fn(),
      destroy: vi.fn(),
      writableFinished: false,
      writableLength: unsent,
    }) as unknown as FakeStreamRes
  }

  const EVENT: TransitionEvent = {
    task_id: 'task_u',
    project: 'test-project',
    key: 'U-1',
    from_state: 'TODO',
    to_state: 'IN_PROGRESS',
    actor_role: 'implementer',
    at: '2026-06-10T00:00:00Z',
  }

  const frames = (res: FakeStreamRes, prefix: string): number =>
    res.write.mock.calls.filter((c) => String(c[0]).startsWith(prefix)).length

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    _clearClients()
    vi.useRealTimers()
  })

  it('a client at the limit is still written to', () => {
    const res = makeStreamRes()
    handleSseStream(makeFakeReq(), res)
    res.writableLength = MAX_UNSENT_BYTES

    broadcastTransition(EVENT)
    vi.advanceTimersByTime(HEARTBEAT_MS)

    expect(frames(res, 'event: transition')).toBe(1)
    expect(frames(res, ':heartbeat')).toBe(1)
    expect(res.destroy).not.toHaveBeenCalled()
    expect(getClientCount()).toBe(1)
  })

  it('a client past the limit is disconnected on the next event instead of being queued for further', () => {
    const behind = makeStreamRes()
    const healthy = makeStreamRes()
    handleSseStream(makeFakeReq(), behind)
    handleSseStream(makeFakeReq(), healthy)
    behind.writableLength = MAX_UNSENT_BYTES + 1

    broadcastTransition(EVENT)

    expect(frames(behind, 'event: transition')).toBe(0)
    expect(behind.destroy).toHaveBeenCalledTimes(1)
    expect(frames(healthy, 'event: transition')).toBe(1)
    expect(healthy.destroy).not.toHaveBeenCalled()
    expect(getClientCount()).toBe(1)

    // Its heartbeat stopped with it; the healthy client's keeps going.
    vi.advanceTimersByTime(HEARTBEAT_MS * 2)
    expect(frames(behind, ':heartbeat')).toBe(0)
    expect(frames(healthy, ':heartbeat')).toBe(2)
  })

  it('a client past the limit is disconnected at the next heartbeat when no event comes', () => {
    const res = makeStreamRes()
    handleSseStream(makeFakeReq(), res)
    res.writableLength = MAX_UNSENT_BYTES + 1

    vi.advanceTimersByTime(HEARTBEAT_MS)

    expect(frames(res, ':heartbeat')).toBe(0)
    expect(res.destroy).toHaveBeenCalledTimes(1)
    expect(getClientCount()).toBe(0)
  })

  it('a client that catches up before the next write stays connected', () => {
    const res = makeStreamRes()
    handleSseStream(makeFakeReq(), res)
    res.writableLength = MAX_UNSENT_BYTES * 3 // a large event still on its way out
    res.writableLength = 0 // …and sent before anything else is written

    broadcastTransition(EVENT)

    expect(frames(res, 'event: transition')).toBe(1)
    expect(res.destroy).not.toHaveBeenCalled()
    expect(getClientCount()).toBe(1)
  })
})
