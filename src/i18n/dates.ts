import { addDays, dateInSofia, parseMoment } from '../../shared/dates'
import { m } from '#/paraglide/messages.js'

const DAY = new Intl.DateTimeFormat('bg-BG', {
  weekday: 'long',
  day: 'numeric',
  month: 'numeric',
  timeZone: 'UTC',
})

// A date in another year than today's needs its year: 7 Nov 2025 and 7 Nov 2026
// would otherwise read alike, yet one is a Friday and the other a Saturday.
const DAY_AND_YEAR = new Intl.DateTimeFormat('bg-BG', {
  weekday: 'long',
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

/**
 * Today, tomorrow or yesterday by name, otherwise the weekday and date, with
 * the year when it isn't this year.
 */
export function formatDay(date: string, today: string) {
  if (date === today) return m.day_today()
  if (date === addDays(today, 1)) return m.day_tomorrow()
  if (date === addDays(today, -1)) return m.day_yesterday()
  // Noon UTC, formatted in UTC: the same calendar day in any device time zone.
  const noon = new Date(`${date}T12:00:00Z`)
  return (date.slice(0, 4) === today.slice(0, 4) ? DAY : DAY_AND_YEAR).format(
    noon,
  )
}

const SHORT_WEEKDAY = new Intl.DateTimeFormat('bg-BG', {
  weekday: 'short',
  timeZone: 'UTC',
})

/**
 * A day for a narrow cell: today, tomorrow or yesterday by name, otherwise the
 * short weekday and date (Fri, 16.10), or the plain date with its year when
 * it isn't this year (12.10.2025), so it never needs a second line.
 */
export function formatDayShort(date: string, today: string) {
  if (date === today) return m.day_today()
  if (date === addDays(today, 1)) return m.day_tomorrow()
  if (date === addDays(today, -1)) return m.day_yesterday()
  const [year, month, day] = date.split('-').map(Number)
  if (String(year) !== today.slice(0, 4)) return `${day}.${month}.${year}`
  const weekday = SHORT_WEEKDAY.format(new Date(`${date}T12:00:00Z`))
  return `${weekday}, ${day}.${month}`
}

const TIME = new Intl.DateTimeFormat('bg-BG', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Europe/Sofia',
})

/** `short` is for a narrow table cell: the short day form, never a long date. */
export function formatMoment(
  ms: number,
  allDay: boolean,
  today: string,
  short = false,
) {
  const date = dateInSofia(ms)
  const day = short ? formatDayShort(date, today) : formatDay(date, today)
  return allDay ? day : `${day}, ${TIME.format(ms)}`
}

/**
 * When a visit is, in a list of `day`'s visits: the day is known, so its time
 * stands alone. One that started another day says which, so 14:00 yesterday
 * never reads as 14:00 today.
 */
export function formatVisitTime(
  visit: { start: number; allDay: boolean },
  day: string,
  today: string,
  short = false,
) {
  if (dateInSofia(visit.start) !== day)
    return formatMoment(visit.start, visit.allDay, today, short)
  return visit.allDay ? m.all_day() : TIME.format(visit.start)
}

// A date months away needs its year, so it can't be read as this year's.
const LONG_DAY = new Intl.DateTimeFormat('bg-BG', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/** The whole date with its year: for dates a few months or more ahead. */
export function formatLongDay(date: string) {
  return LONG_DAY.format(new Date(`${date}T12:00:00Z`))
}

const DAY_OF_MONTH = new Intl.DateTimeFormat('bg-BG', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
})
const WEEKDAY = new Intl.DateTimeFormat('bg-BG', {
  weekday: 'long',
  timeZone: 'UTC',
})

/**
 * A day as a value of its own, like a form's default: today, tomorrow or
 * yesterday by name, otherwise the weekday, always followed by the date
 * ("Today, 10 October"), with the year when it isn't this year's.
 */
export function formatDayWithDate(date: string, today: string) {
  const noon = new Date(`${date}T12:00:00Z`)
  const named =
    date === today
      ? m.day_today()
      : date === addDays(today, 1)
        ? m.day_tomorrow()
        : date === addDays(today, -1)
          ? m.day_yesterday()
          : WEEKDAY.format(noon)
  const day = named.charAt(0).toLocaleUpperCase('bg-BG') + named.slice(1)
  return m.day_with_date({
    day,
    date:
      date.slice(0, 4) === today.slice(0, 4)
        ? DAY_OF_MONTH.format(noon)
        : formatLongDay(date),
  })
}

export function formatTime(time: { hour: number; minute: number }) {
  return `${time.hour}:${String(time.minute).padStart(2, '0')}`
}

/**
 * A date, or date and time, that the activity log stored as text ("2026-10-08
 * 14:00"), shown like the rest of the app. Text that isn't one is left as is.
 */
export function formatActivityMoment(value: string, today: string) {
  const moment = parseMoment(value)
  if (!moment) return value
  const day = formatDay(moment.date, today)
  return moment.time ? `${day}, ${formatTime(moment.time)}` : day
}
