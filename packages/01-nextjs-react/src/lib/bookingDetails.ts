// @provenance sanitised-adaptation
// @origin company-website
// @changes M-01-16, M-01-17, M-01-18, M-01-25, M-01-28

/**
 * Pure helpers for the confirmation page: read the optional booking-detail
 * query parameters a scheduling service can append to its redirect, and
 * format the start time for display.
 */

/** The raw shape of App Router searchParams once awaited. */
export type SearchParams = Record<string, string | string[] | undefined>

/**
 * Query parameter names (passed when the scheduling service is configured to
 * forward event details to its redirect page):
 *
 *   invitee_full_name   — full name of the person who booked
 *   invitee_email       — email address of the invitee
 *   event_type_name     — name of the event type (e.g. "Intro Call")
 *   event_start_time    — ISO 8601 start time, e.g. "2030-01-15T10:00:00Z"
 *   location            — meeting method / location string
 *
 * If the parameter names change, update this map only.
 */
export const PARAM_KEYS = {
  name: 'invitee_full_name',
  email: 'invitee_email',
  eventType: 'event_type_name',
  startTime: 'event_start_time',
  location: 'location',
} as const

/** Values longer than this are treated as absent rather than displayed. */
export const MAX_PARAM_LENGTH = 200

/**
 * Neutral display defaults. Together with ISO_WITH_OFFSET below, the fixed
 * display zone makes the output independent of the host's time zone.
 */
export const DEFAULT_LOCALE = 'en-US'
export const DEFAULT_TIME_ZONE = 'UTC'

// Deliberately simple shape check (one "@", no whitespace, a dot in the
// domain). It filters obvious junk; it is not an RFC 5322 validator.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Return a trimmed, non-empty, length-capped string value for `key`, or null.
 * Arrays (repeated keys), missing keys, blank and over-long values all yield null.
 */
export function readParam(params: SearchParams, key: string): string | null {
  const val = params[key]
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  if (trimmed === '' || trimmed.length > MAX_PARAM_LENGTH) return null
  return trimmed
}

/** Like readParam, but also requires a plausible email shape. */
export function readEmailParam(params: SearchParams, key: string): string | null {
  const val = readParam(params, key)
  return val !== null && EMAIL_SHAPE.test(val) ? val : null
}

// ISO 8601 date-time with an explicit "Z" or ±hh:mm offset, e.g.
// "2030-01-15T10:00:00Z" or "2030-01-15T10:00:00.000+02:00". Strings without
// an offset (or non-ISO strings) would be read by the Date parser in the host's
// local zone, or accepted leniently (e.g. "12"), so they are rejected.
const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/

/**
 * True when the date and time fields name a real calendar instant. The Date
 * parser rolls some impossible values over (2030-02-30 becomes 2 March, and
 * T24:00 becomes the next day), so the fields are checked directly: month
 * 1-12, day within that month (leap years included), hour 0-23, minute and
 * second 0-59. Values the parser rejects outright (for example an offset of
 * +24:00) are caught by the invalid-date check in formatDateTime.
 */
function isRealCalendarTime(raw: string): boolean {
  const n = (from: number, to: number) => Number(raw.slice(from, to))
  const [year, month, day, hour, minute] = [n(0, 4), n(5, 7), n(8, 10), n(11, 13), n(14, 16)]
  const second = raw[16] === ':' ? n(17, 19) : 0
  // setUTCFullYear, unlike Date.UTC, does not map years 0-99 to 1900-1999.
  const lastDay = new Date(0)
  lastDay.setUTCFullYear(year, month, 0)
  const daysInMonth = lastDay.getUTCDate()
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth &&
    hour <= 23 && minute <= 59 && second <= 59
  )
}

export interface FormatOptions {
  locale?: string
  timeZone?: string
}

/**
 * Format an ISO 8601 timestamp that carries an explicit offset ("Z" or
 * ±hh:mm) for display. Returns null when the input is missing, has no offset,
 * is not in that ISO shape, names an invalid date, or the locale/time zone is
 * rejected by Intl.
 */
export function formatDateTime(raw: string | null, options: FormatOptions = {}): string | null {
  if (!raw || !ISO_WITH_OFFSET.test(raw) || !isRealCalendarTime(raw)) return null
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return null
  try {
    return new Intl.DateTimeFormat(options.locale ?? DEFAULT_LOCALE, {
      timeZone: options.timeZone ?? DEFAULT_TIME_ZONE,
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(date)
  } catch {
    return null
  }
}

/** First whitespace-separated word of a name, for a friendly greeting. */
export function firstName(name: string): string {
  return name.split(/\s+/)[0] ?? name
}

export interface BookingDetails {
  name: string | null
  email: string | null
  eventType: string | null
  startTimeFormatted: string | null
  location: string | null
  hasDetails: boolean
}

/** Read and normalise every supported booking-detail parameter. */
export function readBookingDetails(params: SearchParams, options: FormatOptions = {}): BookingDetails {
  const name = readParam(params, PARAM_KEYS.name)
  const email = readEmailParam(params, PARAM_KEYS.email)
  const eventType = readParam(params, PARAM_KEYS.eventType)
  const startTimeFormatted = formatDateTime(readParam(params, PARAM_KEYS.startTime), options)
  const location = readParam(params, PARAM_KEYS.location)

  return {
    name,
    email,
    eventType,
    startTimeFormatted,
    location,
    hasDetails: Boolean(name || email || eventType || startTimeFormatted || location),
  }
}
