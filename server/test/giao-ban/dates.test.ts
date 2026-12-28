/**
 * dates.test.ts — the dates that stand in a note or a title: the next one, and
 * the due date. Every text here is made up. All times are of this machine's
 * own clock, and `now` is given.
 */
import { describe, it, expect } from 'vitest'
import { dueDate, nextInNote } from '../../src/giao-ban/dates.js'

/** Monday 28 December 2026, 10:00. */
const NOW = at(2026, 12, 28, 10)

function at(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime()
}
const hour = (...when: Parameters<typeof at>) => ({ at: at(...when), hasHour: true })
const day = (year: number, month: number, date: number) => ({ at: at(year, month, date), hasHour: false })

function check(read: (text: string, now: number) => unknown, cases: [string, unknown][], now = NOW): void {
  for (const [text, expected] of cases) expect([text, read(text, now)]).toEqual([text, expected])
}

describe('the next date of a note', () => {
  it('reads the forms that are in use', () => {
    check(nextInNote, [
      ['Họp 9:00–10:00 sáng thứ Ba 29/12', hour(2026, 12, 29, 9)],
      ['Nhắc lại 9:00 ngày 18/1/2027', hour(2027, 1, 18, 9)],
      ['Gọi lại 02/01/2027 lúc 10:00', hour(2027, 1, 2, 10)],
      ['Xem 30/12 sau 07:15', hour(2026, 12, 30, 7, 15)],
      ['8:30 sáng 29/12', hour(2026, 12, 29, 8, 30)],
      ['Đợi tới 3/1', day(2027, 1, 3)],
      ['9h30 ngày 3/1', hour(2027, 1, 3, 9, 30)],
      ['9h sáng 3/1', hour(2027, 1, 3, 9)],
      ['3/1, 9:00', hour(2027, 1, 3, 9)],
      ['9:00 thứ 3, 29/12', hour(2026, 12, 29, 9)],
      ['9:00-10:00 (29/12)', hour(2026, 12, 29, 9)],
      ['Đợi 3/1.', day(2027, 1, 3)],
      ['Không có ngày nào', null],
      ['', null],
    ])
  })

  it('chiều and tối add 12 to an hour below 12, and to no other', () => {
    check(nextInNote, [
      ['3:00 chiều 29/12', hour(2026, 12, 29, 15)],
      ['8h30 tối thứ Ba 29/12', hour(2026, 12, 29, 20, 30)],
      ['1:00–3:00 chiều 29/12', hour(2026, 12, 29, 13)],
      ['9:00 sáng–1:00 chiều 29/12', hour(2026, 12, 29, 9)],
      ['29/12 lúc 3:00 chiều', hour(2026, 12, 29, 15)],
      ['chiều 29/12 lúc 3:00', hour(2026, 12, 29, 15)],
      ['chiều 3:00 ngày 29/12', hour(2026, 12, 29, 15)],
      ['3:00 thứ Ba chiều 29/12', hour(2026, 12, 29, 15)],
      ['12:15 chiều 29/12', hour(2026, 12, 29, 12, 15)],
      ['15:00 chiều 29/12', hour(2026, 12, 29, 15)],
      ['3:00 CHIỀU 29/12', hour(2026, 12, 29, 15)],
      ['8:00 tối đa 29/12', hour(2026, 12, 29, 8)],
    ])
  })

  it('takes the earliest moment ahead; a day without an hour only when there is none with one', () => {
    check(nextInNote, [
      ['10:00 ngày 5/1, 9:00 ngày 30/12, 8:00 ngày 2/1', hour(2026, 12, 30, 9)],
      ['29/12 9:00 30/12 10:00', hour(2026, 12, 29, 9)],
      ['Gửi 29/12, 10:00 ngày 30/12 thì họp', hour(2026, 12, 30, 10)],
      ['Gửi 29/12; họp 9:00 ngày 5/1', hour(2027, 1, 5, 9)],
      ['Sau 5/1 hoặc 3/1', day(2027, 1, 3)],
      ['9:00 ngày 27/12/2026, sau đó 3/1', day(2027, 1, 3)],
    ])
    // An hour belongs to one day only.
    expect(nextInNote('30/12 lúc 9:00 29/12', NOW)).toEqual(hour(2026, 12, 30, 9))
  })

  it('today counts with an hour that is still ahead, and without one not at all', () => {
    check(nextInNote, [
      ['15:00 ngày 28/12', hour(2026, 12, 28, 15)],
      ['10:01 ngày 28/12', hour(2026, 12, 28, 10, 1)],
      ['10:00 ngày 28/12', null], // now
      ['9:00 ngày 28/12', null], // today is the nearest 28/12: not the one in a year
      ['28/12', null],
      ['28/12 hoặc 30/12', day(2026, 12, 30)],
      ['9:00 ngày 28/12 hoặc 30/12', day(2026, 12, 30)],
    ])
  })

  it('without a year it is over when the next one is more than 200 days ahead', () => {
    check(nextInNote, [
      ['Đã gửi 20/12', null],
      ['27/12', null],
      ['9:00 ngày 27/12', null],
      ['3/1', day(2027, 1, 3)],
      ['16/7', day(2027, 7, 16)], // 200 days
      ['9:00 ngày 16/7', hour(2027, 7, 16, 9)],
      ['17/7', null], // 201
      ['9:00 ngày 17/7', null],
      ['Đã gửi 20/12, đợi tới 3/1', day(2027, 1, 3)],
      // With a year it is what it says.
      ['17/7/2027', day(2027, 7, 17)],
      ['9:00 ngày 20/12/2027', hour(2027, 12, 20, 9)],
      ['20/12/2026', null],
    ])
    check((text, now) => dueDate([text], now), [
      ['Đã xong 20/12', null],
      ['hạn 16/7', day(2027, 7, 16)],
      ['hạn 17/7', null],
      ['hạn 17/7/2027', day(2027, 7, 17)],
    ])
    // Counted in days, whatever the hour is.
    check(nextInNote, [['16/7', day(2027, 7, 16)], ['17/7', null]], at(2026, 12, 28, 23, 59))
    // In the same year.
    check(nextInNote, [['20/7', day(2027, 7, 20)], ['21/7', null], ['31/12', null]], at(2027, 1, 1, 8))
  })

  it('without a year the nearest one ahead, across the end of the year; a day that is in no calendar is none', () => {
    check(nextInNote, [
      ['31/12', day(2026, 12, 31)],
      ['1/1', day(2027, 1, 1)],
      ['29/2', null], // the next one is in 2028
      ['27/12/2026', null],
      ['9:00 ngày 27/12/2026', null],
      ['29/2/2027', null],
      ['29/2/2028', day(2028, 2, 29)],
      ['31/4', null],
      ['30/2', null],
      ['0/1', null],
      ['1/0', null],
      ['32/1', null],
      ['3/13', null],
    ])
    check(nextInNote, [['29/2', day(2028, 2, 29)]], at(2027, 12, 28))
    check(nextInNote, [['0:00 ngày 1/1', hour(2027, 1, 1)], ['1/1', day(2027, 1, 1)], ['31/12', null]], at(2026, 12, 31, 23, 59))
    check(nextInNote, [['0:00 ngày 1/1', null], ['1/1', null], ['2/1', day(2027, 1, 2)]], at(2027, 1, 1))
  })

  it('an hour that is none leaves the day', () => {
    check(nextInNote, [
      ['25:00 ngày 3/1', day(2027, 1, 3)],
      ['9:75 ngày 3/1', day(2027, 1, 3)],
      ['24:00 ngày 3/1', day(2027, 1, 3)],
      ['19:00:15 ngày 3/1', day(2027, 1, 3)],
      ['Họp 9:00. Gửi 3/1', day(2027, 1, 3)],
    ])
  })

  it('leaves alone what only looks like a date', () => {
    const none = [
      'Trực 24/7', 'Chạy 24/7.', 'Còn 1/2 trang', 'xong 3/5 việc', 'bước 1/2', 'đi 1/2 ngày', 'v1/2', 'phiên bản 3/1', 'bản 1.3/1', '3/1.2',
      'docs/3/1', '/3/1', '3/1/anh', '3/1/', '3/1.md', 'anh-3/1', '3/1-nhap', '10.0.0.0/8', '10.0.3.1/12', 'https://vi-du.vn/3/1', 'https://vi-du.vn/?d=3/1',
      '1234/5', '5/1234', '113/1', '3/112', '1,3/4', '1.3/4', '3/1%', '18/1/20271', '18/1/27', 'số 3/1', 'ngõ 3/1', '3/1 đường Hoa Sen', '3/1x',
    ]
    check(nextInNote, none.map((text) => [text, null]))
    // …and what is one all the same.
    check(nextInNote, [
      ['24/7/2027', day(2027, 7, 24)],
      ['ngày 1/2 trang mới lên', day(2027, 2, 1)],
      ['3/1–5/1', day(2027, 1, 3)],
      ['"3/1"', day(2027, 1, 3)],
    ])
    const june = at(2027, 6, 1)
    check(nextInNote, [['Trực 24/7', null], ['ngày 24/7', day(2027, 7, 24)], ['9:00 sáng 24/7', hour(2027, 7, 24, 9)]], june)
    expect(dueDate(['hạn 24/7'], june)).toEqual(day(2027, 7, 24))
  })

  it('reads a note that comes in NFD like one in NFC', () => {
    expect(nextInNote('3:00 chiều thứ Bảy ngày 2/1'.normalize('NFD'), NOW)).toEqual(hour(2027, 1, 2, 15))
    expect(dueDate(['Hạn nộp 3/1'.normalize('NFD')], NOW)).toEqual(day(2027, 1, 3))
  })

  it('looks at the beginning of a long note only, never at half a date, and is done at once', () => {
    expect(nextInNote(`${'a '.repeat(1000)}3/1`, NOW)).toEqual(day(2027, 1, 3))
    expect(nextInNote(`${'a '.repeat(3000)}3/1`, NOW)).toBeNull()
    for (const [letters, last] of [[' ', 4000], ['ế '.normalize('NFD'), 1000]] as const) {
      const found = Array.from({ length: 16 }, (_, n) => nextInNote(`${letters.repeat(last - 15 + n)}18/1/2028`, NOW))
      expect(found.filter((one) => one !== null && one.at !== at(2028, 1, 18))).toEqual([])
      expect([found[0], found[15]]).toEqual([day(2028, 1, 18), null])
    }
    const start = performance.now()
    for (const piece of ['9', '9/', '9:00 ', '9:00–', '3/1 ', '3/1/', ' ', 'hạn ', 'thứ ', 'trước 9:00 3/1 ', 'chiều ', '9h', ', ', '\u0301', '24/7 ']) {
      nextInNote(piece.repeat(200_000), NOW)
      dueDate([piece.repeat(200_000)], NOW)
    }
    expect(performance.now() - start).toBeLessThan(4000)
  })
})

describe('the due date', () => {
  const due = (text: string, now: number) => dueDate([text], now)

  it('is the date right after hạn, trước or xong', () => {
    check(due, [
      ['Nộp báo cáo, hạn 3/1', day(2027, 1, 3)],
      ['Hạn: 3/1', day(2027, 1, 3)],
      ['HẠN NỘP là ngày 18/1/2027', day(2027, 1, 18)],
      ['Gửi trước ngày 30/12', day(2026, 12, 30)],
      ['Làm xong thứ Ba 29/12', day(2026, 12, 29)],
      ['xong trước thứ 3 29/12', day(2026, 12, 29)],
      ['trước 17:00 ngày 30/12', hour(2026, 12, 30, 17)],
      ['hạn 30/12 lúc 5:00 chiều', hour(2026, 12, 30, 17)],
    ])
  })

  it('is no other date', () => {
    check(due, [
      ['Họp 3/1', null],
      ['3/1 là hạn', null],
      ['Đã xong. 3/1 họp', null],
      ['xong, 3/1 họp', null],
      ['xong; 3/1 họp', null],
      ['xong bản nháp gửi khách xem lại 3/1', null],
      ['hạn 2 tuần 3/1', null],
      ['trướcc 3/1', null],
      ['hạnh 3/1', null],
      ['thạn 3/1', null],
      ['truoc 3/1', null],
      ['xong 3/5 việc', null],
      ['30/12 trước 7:15', null],
    ])
  })

  it('of several the earliest still ahead, from the title or the note; today is still ahead', () => {
    expect(dueDate(['Báo cáo hạn 5/1', 'trước 3/1, hạn 27/12/2026'], NOW)).toEqual(day(2027, 1, 3))
    expect(dueDate(['Báo cáo hạn 2/1', 'trước 3/1'], NOW)).toEqual(day(2027, 1, 2))
    expect(dueDate(['Báo cáo hạn 28/12', 'trước 3/1'], NOW)).toEqual(day(2026, 12, 28))
    expect(dueDate(['Báo cáo', null], NOW)).toBeNull()
    expect(dueDate(['trước 9:00 ngày 28/12'], NOW)).toBeNull()
    expect(dueDate(['trước 11:00 ngày 28/12'], NOW)).toEqual(hour(2026, 12, 28, 11))
    // The end of the title and the start of the note are not one text.
    expect(dueDate(['Báo cáo trước', '3/1 họp'], NOW)).toBeNull()
  })
})
