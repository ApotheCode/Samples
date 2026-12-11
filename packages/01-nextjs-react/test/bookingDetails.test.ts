// @provenance new

import { describe, expect, it } from 'vitest'
import {
  MAX_PARAM_LENGTH,
  PARAM_KEYS,
  firstName,
  formatDateTime,
  readBookingDetails,
  readEmailParam,
  readParam,
} from '@/lib/bookingDetails'

describe('readParam', () => {
  it('returns trimmed non-empty strings', () => {
    expect(readParam({ a: '  hello  ' }, 'a')).toBe('hello')
  })

  it('returns null for missing, blank, array and over-long values', () => {
    expect(readParam({}, 'a')).toBeNull()
    expect(readParam({ a: undefined }, 'a')).toBeNull()
    expect(readParam({ a: '   ' }, 'a')).toBeNull()
    expect(readParam({ a: ['x', 'y'] }, 'a')).toBeNull()
    expect(readParam({ a: 'x'.repeat(MAX_PARAM_LENGTH + 1) }, 'a')).toBeNull()
  })

  it('accepts a value of exactly the maximum length', () => {
    const value = 'x'.repeat(MAX_PARAM_LENGTH)
    expect(readParam({ a: value }, 'a')).toBe(value)
  })
})

describe('readEmailParam', () => {
  it('accepts a plausible address', () => {
    expect(readEmailParam({ e: ' alex@example.com ' }, 'e')).toBe('alex@example.com')
  })

  it.each(['alex', 'alex@', '@example.com', 'alex@example', 'a b@example.com', 'a@b@example.com'])(
    'rejects %j',
    (value) => {
      expect(readEmailParam({ e: value }, 'e')).toBeNull()
    }
  )
})

describe('formatDateTime', () => {
  // Regression test for P01-D04: the Date parser rolls these impossible values
  // over to a different instant, so each one fails without the field check.
  it.each([
    '2030-02-30T10:00Z',
    '2031-02-29T10:00:00Z',
    '2030-04-31T10:00:00+02:00',
    '2030-01-15T24:00Z',
  ])('rejects the impossible calendar time %s instead of rolling it over', (value) => {
    expect(formatDateTime(value)).toBeNull()
  })

  // The Date parser rejects these outright; they must still return null.
  it.each([
    '2030-13-01T10:00Z',
    '2030-00-10T10:00Z',
    '2030-01-00T10:00Z',
    '2030-01-15T10:60Z',
    '2030-01-15T10:00:60Z',
    '2030-01-15T10:00+24:00',
  ])('returns null for the out-of-range value %s', (value) => {
    expect(formatDateTime(value)).toBeNull()
  })

  it('accepts 29 February in a leap year', () => {
    expect(formatDateTime('2032-02-29T10:00Z')).toMatch(/February 29, 2032/u)
  })

  it('applies the Gregorian leap-year rule to years 0000-0099', () => {
    // Date.UTC maps years 0-99 to 1900-1999, and 1900 is not a leap year.
    // Intl renders year 0000 as "1", so only non-null is asserted.
    expect(formatDateTime('0000-02-29T10:00Z')).not.toBeNull()
    expect(formatDateTime('0099-02-29T10:00Z')).toBeNull()
  })

  it('formats an ISO timestamp in UTC with the default en-US locale', () => {
    const out = formatDateTime('2030-01-15T10:00:00Z')
    expect(out).toMatch(/^Tuesday, January 15, 2030 at 10:00\sAM UTC$/u)
  })

  it('converts offsets to the display time zone', () => {
    expect(formatDateTime('2030-01-15T10:00:00+02:00')).toMatch(/8:00\sAM UTC$/u)
  })

  it('honours an explicit time zone and locale', () => {
    const out = formatDateTime('2030-01-15T10:00:00Z', { locale: 'en-US', timeZone: 'America/New_York' })
    expect(out).toMatch(/5:00\sAM EST$/u)
  })

  it('returns null for missing or unparseable input', () => {
    expect(formatDateTime(null)).toBeNull()
    expect(formatDateTime('')).toBeNull()
    expect(formatDateTime('not-a-date')).toBeNull()
  })

  // Without an explicit offset the Date parser reads the value in the host's
  // local zone (or accepts junk such as "12"), so the result would depend on
  // where the server runs. Such input is rejected instead.
  it.each([
    '2030-01-15T10:00:00',
    '2030-01-15',
    '12',
    'January 15, 2030 10:00',
    '2030-01-15 10:00:00Z',
    '2030-13-45T10:00:00Z',
  ])('returns null for %j (no offset, not ISO, or an invalid date)', (value) => {
    expect(formatDateTime(value)).toBeNull()
  })

  it('accepts minutes-only and fractional-second forms with an offset', () => {
    expect(formatDateTime('2030-01-15T10:00Z')).toMatch(/10:00\sAM UTC$/u)
    expect(formatDateTime('2030-01-15T10:00:00.500-05:00')).toMatch(/3:00\sPM UTC$/u)
  })

  it('returns null for an invalid time zone instead of throwing', () => {
    expect(formatDateTime('2030-01-15T10:00:00Z', { timeZone: 'Not/AZone' })).toBeNull()
  })
})

describe('firstName', () => {
  it('returns the first whitespace-separated word', () => {
    expect(firstName('Alex Example')).toBe('Alex')
    expect(firstName('Sam')).toBe('Sam')
    expect(firstName('Jo\tde Example')).toBe('Jo')
  })
})

describe('readBookingDetails', () => {
  it('reads every supported parameter', () => {
    const details = readBookingDetails({
      [PARAM_KEYS.name]: 'Alex Example',
      [PARAM_KEYS.email]: 'alex@example.com',
      [PARAM_KEYS.eventType]: 'Intro Call',
      [PARAM_KEYS.startTime]: '2030-01-15T10:00:00Z',
      [PARAM_KEYS.location]: 'Video call',
    })
    expect(details).toMatchObject({
      name: 'Alex Example',
      email: 'alex@example.com',
      eventType: 'Intro Call',
      location: 'Video call',
      hasDetails: true,
    })
    expect(details.startTimeFormatted).toMatch(/January 15, 2030/)
  })

  it('reports no details when nothing usable is present', () => {
    expect(
      readBookingDetails({
        [PARAM_KEYS.name]: '  ',
        [PARAM_KEYS.email]: 'not-an-email',
        [PARAM_KEYS.startTime]: 'garbage',
        [PARAM_KEYS.location]: ['a', 'b'],
        unrelated: 'value',
      })
    ).toEqual({
      name: null,
      email: null,
      eventType: null,
      startTimeFormatted: null,
      location: null,
      hasDetails: false,
    })
  })
})
