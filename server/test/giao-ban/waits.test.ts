/**
 * waits.test.ts — what a waiting item waits for: which schedules are a date
 * and which only watch, the two groups, the next date out of wake-ups and
 * note, the due date, and the order. Made-up items; the clock is given.
 */
import { describe, it, expect } from 'vitest'
import type { ItemWake } from '../../src/giao-ban/source.js'
import { inWaitingOrder, onlyWatches, waitOf } from '../../src/giao-ban/waits.js'

const at = (year: number, month: number, day: number, hour = 0, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime()
/** Monday 28 December 2026, 10:00. */
const NOW = at(2026, 12, 28, 10)
const TOMORROW = at(2026, 12, 29, 7, 15)

const wake = (ref: string, over: Partial<ItemWake> = {}): ItemWake => ({ ref, at: TOMORROW, onEvent: false, ...over })
const waits = (
  over: { status?: string; title?: string; note?: string | null; wakes?: ItemWake[] },
  watching: Record<string, boolean> | null = {},
) =>
  waitOf(
    over.status ?? 'waiting',
    { title: over.title ?? 'Một việc', note: over.note ?? null, wakes: over.wakes ?? [] },
    watching && new Map(Object.entries(watching)),
    NOW,
  )

describe('a schedule', () => {
  const watches = (rrule: string | null, once = false) => onlyWatches({ id: 'a', rrule, once })

  it('is a date when it runs once a day or less often', () => {
    for (const rule of [
      '0 8 * * 1', '0 17 3,10,17 1 *', '0 8 * * *', '30 9 1 * *', '0 8 * JAN-MAR MON-FRI', '0 */24 * * *', '5 8 */2 * *', ' 0  8 * * 1 ',
      'FREQ=WEEKLY;BYDAY=MO,TU;BYHOUR=8;BYMINUTE=0', 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', 'FREQ=DAILY', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=8',
      'freq=yearly', 'FREQ=DAILY;INTERVAL=3;BYHOUR=9', 'FREQ=HOURLY;INTERVAL=24', 'FREQ=HOURLY;COUNT=1', 'FREQ=DAILY;UNTIL=20270101T000000Z',
    ]) {
      expect([rule, watches(rule)]).toEqual([rule, false])
    }
  })

  it('only watches when it runs more often', () => {
    for (const rule of [
      '*/10 * * * *', '15,45 * * * *', '0 8,20 * * *', '0 * * * *', '* 8 * * *', '0 8-10 * * *', '0 */12 * * *', '0,30 8 * * 1',
      'FREQ=HOURLY', 'FREQ=HOURLY;INTERVAL=6', 'FREQ=MINUTELY;INTERVAL=10', 'FREQ=SECONDLY', 'FREQ=DAILY;BYHOUR=9,15', 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0,30',
      'FREQ=WEEKLY;BYDAY=MO;BYHOUR=8,16',
    ]) {
      expect([rule, watches(rule)]).toEqual([rule, true])
    }
  })

  it('only watches when it cannot be understood', () => {
    for (const rule of [
      null, '', 'mỗi sáng', '@daily', '0 8 * *', '0 8 * * * *', '60 8 * * *', '0 24 * * *', '0 8 * * FOO', '0 8 32 * *', '0 8 0 * *', '0 10-8 * * *', '0/0 8 * * *',
      'FREQ=', 'FREQ=NOWAND', 'FREQ=DAILY;FREQ=HOURLY', 'FREQ=DAILY;BYHOUR=x', 'FREQ=DAILY;INTERVAL=0', 'FREQ=DAILY;BYSOMETHING=1', 'BYHOUR=9;FREQ=DAILY;;',
      `0 8 ${'1,'.repeat(400)}1 * *`,
    ]) {
      expect([rule, watches(rule)]).toEqual([rule, true])
    }
    expect(watches(null, true)).toBe(false) // one that runs once needs no rule
  })
})

describe('the two groups', () => {
  it('a wake-up on a date waits for a day; one that only watches, or an event, for somebody', () => {
    const next = { at: TOMORROW, hasHour: true }
    expect(waits({ wakes: [wake('a')] }, { a: false })).toEqual({ waitsFor: 'day', next, due: null })
    expect(waits({ wakes: [wake('a')] }, { a: true })).toEqual({ waitsFor: 'somebody', next: null, due: null })
    expect(waits({ wakes: [wake('a', { onEvent: true })] }, { a: false })).toEqual({ waitsFor: 'somebody', next, due: null })
    // Beside a date, what watches still decides the group; the date stays the next one.
    expect(waits({ wakes: [wake('a'), wake('b')] }, { a: true, b: false })).toEqual({ waitsFor: 'somebody', next, due: null })
    expect(waits({ note: 'Đợi khách, 3/1', wakes: [wake('a')] }, { a: true })).toMatchObject({ waitsFor: 'somebody', next: { at: at(2027, 1, 3) } })
  })

  it('without a date ahead it waits for somebody, and a date in the note alone is one', () => {
    expect(waits({})).toEqual({ waitsFor: 'somebody', next: null, due: null })
    expect(waits({ wakes: [wake('a', { at: NOW })] }, { a: false })).toMatchObject({ waitsFor: 'somebody', next: null }) // it has run
    expect(waits({ wakes: [wake('a', { at: null })] }, { a: false })).toMatchObject({ waitsFor: 'somebody', next: null })
    expect(waits({ note: 'Đợi 3/1' })).toMatchObject({ waitsFor: 'day', next: { at: at(2027, 1, 3), hasHour: false } })
    expect(waits({ note: 'Đợi 28/12' })).toMatchObject({ waitsFor: 'somebody', next: null })
    expect(waits({ title: 'Việc của 3/1' })).toMatchObject({ waitsFor: 'somebody', next: null }) // the title has no next date
  })

  it('never read, or not in what was read: a wake-up counts as a date unless an event starts it', () => {
    for (const watching of [null, { other: true }]) {
      expect(waits({ wakes: [wake('a')] }, watching)).toMatchObject({ waitsFor: 'day', next: { at: TOMORROW } })
      expect(waits({ wakes: [wake('a', { onEvent: true })] }, watching)).toMatchObject({ waitsFor: 'somebody', next: null })
    }
  })

  it('only a waiting item has a group; one that needs the owner has a next date too', () => {
    const over = { note: 'Đợi 9:00 ngày 3/1, hạn 5/1', wakes: [] }
    const next = { at: at(2027, 1, 3, 9), hasHour: true }
    const due = { at: at(2027, 1, 5), hasHour: false }
    expect(waits({ ...over, status: 'waiting' })).toEqual({ waitsFor: 'day', next, due })
    expect(waits({ ...over, status: 'needs_you' })).toEqual({ waitsFor: null, next, due })
    expect(waits({ ...over, status: 'planned' })).toEqual({ waitsFor: null, next: null, due })
    expect(waits({ ...over, status: 'in_progress' })).toEqual({ waitsFor: null, next: null, due })
    expect(waits({ ...over, status: 'done' })).toEqual({ waitsFor: null, next: null, due: null })
  })
})

describe('the next date', () => {
  it('is the earliest moment of the wake-ups and of the dates with an hour in the note', () => {
    const next = (note: string | null, ...times: number[]) => waits({ note, wakes: times.map((time, n) => wake(`a${n}`, { at: time })) }, null).next
    expect(next('9:00 ngày 30/12', TOMORROW, at(2027, 1, 5, 8))).toEqual({ at: TOMORROW, hasHour: true })
    expect(next('6:00 ngày 29/12', TOMORROW)).toEqual({ at: at(2026, 12, 29, 6), hasHour: true })
    // A day without an hour only when there is no moment at all, also when it is nearer.
    expect(next('Đợi 29/12', at(2027, 1, 5, 8))).toEqual({ at: at(2027, 1, 5, 8), hasHour: true })
    expect(next('Đợi 29/12', NOW - 1)).toEqual({ at: at(2026, 12, 29), hasHour: false })
  })

  it('the due date comes from the title as well as from the note', () => {
    expect(waits({ title: 'Báo cáo, hạn 4/1', note: 'gửi trước 6/1' }).due).toEqual({ at: at(2027, 1, 4), hasHour: false })
  })
})

it('the order: the nearer next date first, those without one last, then the newest change first', () => {
  const made = (id: string, next: number | null, changed: number) => ({ id, next: next === null ? null : { at: next, hasHour: true }, at: changed })
  const items = [made('none old', null, 1), made('late', 30, 9), made('none new', null, 5), made('near old', 20, 2), made('near new', 20, 3)]
  const order = ['near new', 'near old', 'late', 'none new', 'none old']
  expect([...items].sort(inWaitingOrder).map((one) => one.id)).toEqual(order)
  expect([...items].reverse().sort(inWaitingOrder).map((one) => one.id)).toEqual(order)
})
