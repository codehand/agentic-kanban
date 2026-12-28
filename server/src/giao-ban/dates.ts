/**
 * dates.ts — the dates people write into the title or the note of an item:
 * '9:00–10:00 sáng thứ Ba 29/12', '02/01/2027 lúc 10:00', '3/1'.
 *
 * A date is a day and a month, with or without a year of four digits. Without
 * a year it is the nearest one ahead, today included; when that is more than
 * MAX_AHEAD_DAYS away, the day meant is over ('đã gửi 20/12' at the end of
 * December) and it is no date. An hour goes with the date it stands beside,
 * and with that one only.
 *
 * What only looks like a date is left out as far as it can be told: a piece
 * of a path, a version, an address or a longer number; a count ('1/2 trang',
 * 'bước 1/2'); '24/7', unless a word for a day or an hour stands before it.
 * It cannot be told: a count without such a word ('đã sửa 3/5').
 *
 * Everything is in the time zone of this machine.
 */

export interface Moment {
  /** ms since the epoch; for a day without an hour its beginning, 0:00. */
  at: number
  hasHour: boolean
}

/** Of a text only this much is looked at. The patterns below look a few characters far, so a text is read once. */
const MAX_LOOK = 4000

/** A day without a year is at most this many days ahead. */
const MAX_AHEAD_DAYS = 200

/** What a word is made of. Everything is compared in small letters, in Unicode NFC. */
const W = '\\p{L}\\p{N}\\p{M}'
const PART = `(sáng|trưa|chiều|tối(?!\\s?(?:đa|thiểu)))(?![${W}])`

const DAY = new RegExp(
  `(?<![${W}_/\\\\=@#$]|[\\p{L}_]-|\\d[.,:])(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}))?(?![${W}_/\\\\=%]|[-.]\\p{L}|[.,:]\\d)`,
  'gu',
)
/** '9:00', '9h30', '9h'; a range ('9:00–10:00') is its beginning. */
const HOUR = new RegExp(
  `(?<![${W}_/\\\\]|\\d[.,:–—-])(\\d{1,2})(?::(\\d{2})|h(\\d{2})?)(?![${W}:])(?:\\s{0,2}${PART})?` +
    `(?:\\s{0,2}[–—-]\\s{0,2}\\d{1,2}(?::\\d{2}|h(?:\\d{2})?)(?![${W}:])(?:\\s{0,2}${PART})?)?`,
  'gu',
)
const DUE = new RegExp(`(?<![${W}])(?:hạn|trước|xong)(?![${W}])`, 'gu')

const WEEKDAY = `(?<![${W}])(?:thứ\\s?(?:[2-7]|hai|ba|tư|năm|sáu|bảy)|chủ nhật|cn|t[2-7])(?![${W}])`
const WEEKDAYS = new RegExp(WEEKDAY, 'gu')
const WEEKDAYS_COMMA = new RegExp(`${WEEKDAY},?`, 'gu')

/** Right before a date: it surely is one. */
const SURELY = new RegExp(`(?:(?<![${W}])ngày|${WEEKDAY},?)\\s{0,2}\\(?$`, 'u')
/** Right before '24/7': that is the 24th of July. */
const IN_JULY = new RegExp(`(?:(?<![${W}])(?:hạn|trước|xong|đến|tới|${PART})|\\d(?::\\d\\d|h(?:\\d\\d)?))\\s{0,2}$`, 'u')
/** Right before or after two numbers: they count something, or are an address or a version. */
const COUNT_BEFORE = new RegExp(
  `(?<![${W}])(?:trang|phần|bước|bài|mục|chương|câu|vòng|lượt|số|ngõ|ngách|hẻm|phòng|căn|tỷ lệ|tỉ lệ|phiên bản|version)\\s{0,2}$`,
  'u',
)
const COUNT_AFTER = new RegExp(
  `^\\s{0,2}(?:trang|phần|bước|bài|mục|việc|câu|dòng|chương|file|tệp|lần|lượt|vòng|giờ|tiếng|ngày|tuần|tháng|đường|phố|phường)(?![${W}])`,
  'u',
)

/** Between an hour and the date after it ('9:00 sáng thứ Ba 29/12'), without the day of the week. */
const HOUR_THEN_DAY = /^[^.,;\n\d]{0,20}$/u
/** Between a date and the hour after it ('30/12 sau 07:15'). */
const DAY_THEN_HOUR = /^[\s,(–—-]{1,3}(?:(?:lúc|sau|trước|từ|vào|khoảng|sáng|trưa|chiều|tối)\s{1,2}){0,2}$/u
const PART_BEFORE = new RegExp(`(?<![${W}])${PART}\\s{1,2}(?:lúc\\s{1,2})?$`, 'u')
const PART_BETWEEN = new RegExp(`(?<![${W}])${PART}`, 'u')

/** Between a word for a due date and the date at most this many words, besides the hour and the day of the week. */
const DUE_WORDS = 3
const DUE_REACH = 60

interface Hour {
  start: number
  end: number
  hour: number
  minute: number
  part: string | undefined
}

/** The part of a text that is looked at, as it is compared. It ends between two words, never inside a date. */
function looked(text: string): string {
  const all = text.slice(0, MAX_LOOK).normalize('NFC').toLowerCase()
  return text.length <= MAX_LOOK ? all : all.slice(0, Math.max(0, all.search(/\s\S*$/u)))
}

/** The beginning of the day a date names; null when there is no such day, or it is over. */
function dayAhead(day: number, month: number, year: number | null, now: number): Date | null {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const last = new Date(today)
  last.setDate(last.getDate() + MAX_AHEAD_DAYS)
  for (const y of year === null ? [today.getFullYear(), today.getFullYear() + 1] : [year]) {
    const date = new Date(y, month - 1, day)
    if (date.getMonth() !== month - 1 || date.getDate() !== day || date < today) continue
    return year === null && date > last ? null : date
  }
  return null
}

/** Every date of a text that is not over, and whether it stands right after a word for a due date. */
function datesIn(text: string, now: number): (Moment & { due: boolean })[] {
  const said = looked(text)
  const days = [...said.matchAll(DAY)].flatMap((match) => {
    const start = match.index
    const end = start + match[0].length
    const [day, month] = [Number(match[1]), Number(match[2])]
    const before = said.slice(Math.max(0, start - 20), start)
    if (match[3] === undefined && !SURELY.test(before)) {
      if (COUNT_BEFORE.test(before) || COUNT_AFTER.test(said.slice(end, end + 12))) return []
      if (day === 24 && month === 7 && !IN_JULY.test(before)) return []
    }
    return [{ start, end, day, month, year: match[3] === undefined ? null : Number(match[3]) }]
  })
  const hours = [...said.matchAll(HOUR)].flatMap((match): Hour[] => {
    const [hour, minute] = [Number(match[1]), Number(match[2] ?? match[3] ?? 0)]
    if (hour > 23 || minute > 59) return []
    return [{ start: match.index, end: match.index + match[0].length, hour, minute, part: match[4] ?? match[5] }]
  })
  const dueWords = [...said.matchAll(DUE)].map((match) => match.index + match[0].length)

  const hourThenDay = (hour: Hour, dayStart: number): boolean =>
    dayStart - hour.end <= 40 && HOUR_THEN_DAY.test(said.slice(hour.end, dayStart).replace(WEEKDAYS_COMMA, ' '))

  const out: (Moment & { due: boolean })[] = []
  let nextHour = 0 // the first hour that stands after the day at hand
  let nextDue = 0
  let taken = -1 // the last hour that went with a day
  days.forEach((date, index) => {
    while (nextHour < hours.length && hours[nextHour]!.start < date.start) nextHour++
    while (nextDue < dueWords.length && dueWords[nextDue]! <= date.start) nextDue++

    // The hour before it, else the one after it. An hour after a comma or a dash may be the next date's.
    let mine: Hour | null = null
    const [before, after] = [hours[nextHour - 1], hours[nextHour]]
    if (before && nextHour - 1 > taken && hourThenDay(before, date.start)) {
      mine = before
      taken = nextHour - 1
    } else if (after && after.start - date.end <= 20) {
      const between = said.slice(date.end, after.start)
      const following = days[index + 1]
      const ofNext = /[,–—-]/u.test(between) && following !== undefined && hourThenDay(after, following.start)
      if (DAY_THEN_HOUR.test(between) && !ofNext) {
        mine = after
        taken = nextHour
      }
    }

    const day = dayAhead(date.day, date.month, date.year, now)
    if (day === null) return
    const hasHour = mine !== null
    if (mine) {
      const first = Math.min(mine.start, date.start)
      const part =
        mine.part ??
        PART_BETWEEN.exec(mine === before ? said.slice(mine.end, date.start) : said.slice(date.end, mine.start))?.[1] ??
        PART_BEFORE.exec(said.slice(Math.max(0, first - 14), first))?.[1]
      day.setHours(mine.hour < 12 && (part === 'chiều' || part === 'tối') ? mine.hour + 12 : mine.hour, mine.minute)
      if (day.getTime() <= now) return
    }

    const word = dueWords[nextDue - 1]
    let due = false
    if (word !== undefined && date.start - word <= DUE_REACH) {
      const between =
        mine === before && before && before.start >= word
          ? `${said.slice(word, before.start)} ${said.slice(before.end, date.start)}`
          : said.slice(word, date.start)
      const words = between.replace(WEEKDAYS, ' ')
      due = !/[.,;\n]/u.test(between) && !/\d/u.test(words) && (words.match(/[\p{L}\p{M}]+/gu) ?? []).length <= DUE_WORDS
    }
    out.push({ at: day.getTime(), hasHour, due })
  })
  return out
}

/** The earlier of two; a null is none. */
export function earlier(a: Moment | null, b: Moment | null): Moment | null {
  return a === null || (b !== null && b.at < a.at) ? b : a
}

function earliest(moments: Moment[]): Moment | null {
  const first = moments.reduce<Moment | null>((found, one) => earlier(found, one), null)
  return first && { at: first.at, hasHour: first.hasHour }
}

/**
 * The next date of a note: the earliest moment with an hour that is still
 * ahead; when there is none, the earliest day after today.
 */
export function nextInNote(note: string, now: number): Moment | null {
  const dates = datesIn(note, now)
  return earliest(dates.filter((date) => date.hasHour)) ?? earliest(dates.filter((date) => date.at > now))
}

/** The earliest due date of some texts that is still ahead. Today without an hour is. */
export function dueDate(texts: (string | null)[], now: number): Moment | null {
  return earliest(texts.flatMap((text) => (text === null ? [] : datesIn(text, now).filter((date) => date.due))))
}
