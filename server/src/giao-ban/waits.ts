/**
 * waits.ts — what a waiting item waits for: somebody, or a day to come; its
 * next date, and its due date.
 *
 * An automation that is on wakes the item's bot. One that runs once, or once
 * a day or less often, wakes it on a date. One that runs more often only
 * looks whether something has happened, as does one that an event starts:
 * such an item waits for somebody.
 */
import { dueDate, earlier, nextInNote, type Moment } from './dates.js'
import type { SourceAutomation, SourceItem } from './source.js'

export type WaitsFor = 'somebody' | 'day'

const DAY_S = 24 * 60 * 60

/** The five fields of a cron line: their first and last number, and the names that may stand for numbers. */
const CRON: { from: number; to: number; names?: string[] }[] = [
  { from: 0, to: 59 },
  { from: 0, to: 23 },
  { from: 1, to: 31 },
  { from: 1, to: 12, names: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] },
  { from: 0, to: 7, names: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] },
]

/** How many numbers a field of a cron line stands for; null when it cannot be understood. */
function cronCount(field: string, { from, to, names = [] }: (typeof CRON)[number]): number | null {
  const found = new Set<number>()
  const number = (text: string): number => (names.includes(text) ? names.indexOf(text) + from : Number(text))
  for (const part of field.split(',')) {
    const match = /^(?:\*|(\d{1,2}|[A-Z]{3})(?:-(\d{1,2}|[A-Z]{3}))?)(?:\/(\d{1,3}))?$/.exec(part)
    if (!match) return null
    const step = match[3] === undefined ? 1 : Number(match[3])
    const first = match[1] === undefined ? from : number(match[1])
    // '5/10' is every tenth from 5 on.
    const last = match[2] !== undefined ? number(match[2]) : match[1] === undefined || match[3] !== undefined ? to : first
    if (!(step > 0 && first >= from && last <= to && first <= last)) return null
    for (let n = first; n <= last; n += step) found.add(n)
  }
  return found.size
}

function cronAtMostDaily(line: string): boolean {
  const fields = line.split(/\s+/)
  if (fields.length !== CRON.length) return false
  const counts = fields.map((field, n) => cronCount(field, CRON[n]!))
  return counts.every((count) => count !== null) && counts[0] === 1 && counts[1] === 1
}

const FREQ_S: Record<string, number> = {
  SECONDLY: 1, MINUTELY: 60, HOURLY: 3600, DAILY: DAY_S, WEEKLY: 7 * DAY_S, MONTHLY: 28 * DAY_S, YEARLY: 365 * DAY_S,
}
/** Parts of an RRULE that name hours, minutes or seconds of a day: each more of them is a run more. */
const TIMES = ['BYHOUR', 'BYMINUTE', 'BYSECOND']
/** Parts that choose days, or say when it all ends: with them it runs on a day once or not at all. */
const DAYS = ['BYDAY', 'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYMONTH', 'BYSETPOS', 'WKST', 'UNTIL', 'COUNT']

function rruleAtMostDaily(rule: string): boolean {
  const parts = new Map<string, string>()
  for (const part of rule.replace(/^RRULE:/, '').replace(/;$/, '').split(';')) {
    const [name, value, more] = part.split('=')
    if (!name || !value || more !== undefined || parts.has(name)) return false
    parts.set(name, value)
  }
  const freq = FREQ_S[parts.get('FREQ') ?? '']
  const interval = parts.get('INTERVAL') ?? '1'
  if (freq === undefined || !/^[1-9]\d{0,5}$/.test(interval)) return false
  if (![...parts.keys()].every((name) => name === 'FREQ' || name === 'INTERVAL' || TIMES.includes(name) || DAYS.includes(name))) return false
  if (parts.get('COUNT') === '1') return true
  return (
    freq * Number(interval) >= DAY_S &&
    TIMES.every((name) => !parts.has(name) || (/^\d{1,2}(,\d{1,2})*$/.test(parts.get(name)!) && new Set(parts.get(name)!.split(',').map(Number)).size === 1))
  )
}

/** True for an automation that runs more often than once a day, and for one whose schedule cannot be understood. */
export function onlyWatches(automation: SourceAutomation): boolean {
  if (automation.once) return false
  const rule = (automation.rrule ?? '').trim().toUpperCase()
  return !(rule.length <= 500 && (rule.includes('FREQ=') ? rruleAtMostDaily(rule) : cronAtMostDaily(rule)))
}

/**
 * What the board says of an item's waiting. `watching` tells of the
 * automations of its machine whether each only watches; null when they were
 * never read. One that is not in it (made since the last read) counts as one
 * that was not read: a date, unless an event starts it.
 */
export function waitOf(
  status: string,
  item: Pick<SourceItem, 'title' | 'note' | 'wakes'>,
  watching: Map<string, boolean> | null,
  now: number,
): { waitsFor: WaitsFor | null; next: Moment | null; due: Moment | null } {
  const due = status === 'done' ? null : dueDate([item.title, item.note], now)
  if (status !== 'waiting' && status !== 'needs_you') return { waitsFor: null, next: null, due }

  let next = item.note === null ? null : nextInNote(item.note, now)
  let forSomebody = false
  for (const wake of item.wakes) {
    const watches = watching?.get(wake.ref) ?? wake.onEvent
    if (watches || wake.onEvent) forSomebody = true
    if (watches || wake.at === null || wake.at <= now) continue
    // A moment with an hour goes before every day without one.
    next = earlier(next?.hasHour ? next : null, { at: wake.at, hasHour: true })
  }
  return { waitsFor: status !== 'waiting' ? null : forSomebody || next === null ? 'somebody' : 'day', next, due }
}

/** The nearest next date first, those without one last; then the newest change first, as everywhere on the board. */
export function inWaitingOrder(a: { next: Moment | null; at: number }, b: { next: Moment | null; at: number }): number {
  const [first, second] = [a.next?.at ?? Infinity, b.next?.at ?? Infinity]
  return first === second ? b.at - a.at : first - second
}
