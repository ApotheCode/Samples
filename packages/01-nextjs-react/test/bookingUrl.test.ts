// @provenance new

import { describe, expect, it } from 'vitest'
import { validateBookingUrl } from '@/lib/bookingUrl'

describe('validateBookingUrl', () => {
  it('accepts an https calendly.com event URL and returns it normalised', () => {
    expect(validateBookingUrl('https://calendly.com/example-account/30min')).toEqual({
      ok: true,
      url: 'https://calendly.com/example-account/30min',
    })
    expect(validateBookingUrl('  https://CALENDLY.com/example/intro?month=2030-01  ')).toEqual({
      ok: true,
      url: 'https://calendly.com/example/intro?month=2030-01',
    })
  })

  it.each([
    [undefined, 'missing'],
    [null, 'missing'],
    ['', 'missing'],
    ['   ', 'missing'],
    ['calendly.com/example/intro', 'malformed'],
    ['not a url', 'malformed'],
    ['http://calendly.com/example/intro', 'not-https'],
    ['javascript:alert(1)', 'not-https'],
    ['https://example.com/example/intro', 'wrong-host'],
    ['https://calendly.com.example.org/intro', 'wrong-host'],
    ['https://evil.calendly.com/intro', 'wrong-host'],
    ['https://calendly.com:8443/example/intro', 'wrong-host'],
    ['https://calendly.com', 'no-path'],
    ['https://calendly.com/', 'no-path'],
  ] as const)('rejects %j as %s', (input, reason) => {
    expect(validateBookingUrl(input)).toEqual({ ok: false, reason })
  })

  // Pins existing behaviour: the parser normalises these forms away, and the
  // returned URL never carries a port or credentials.
  it.each([
    'https://calendly.com:443/example/intro',
    'https://calendly.com:0443/example/intro',
    'https://calendly.com:/example/intro',
    'https://CALENDLY.COM:443/example/intro',
    'https://@calendly.com/example/intro',
    'https://:@calendly.com/example/intro',
  ])('accepts %j and returns it without a port or userinfo', (input) => {
    const result = validateBookingUrl(input)
    expect(result).toEqual({ ok: true, url: 'https://calendly.com/example/intro' })
    if (!result.ok) return
    const returned = new URL(result.url)
    expect(returned.port).toBe('')
    expect(returned.username).toBe('')
    expect(returned.password).toBe('')
    expect(result.url).not.toContain('@')
    expect(result.url).not.toMatch(/calendly\.com:/)
  })

  it('rejects a URL with embedded credentials', () => {
    // Built at run time so the source text holds no literal credentialed URL.
    const withCreds = new URL('https://calendly.com/example/intro')
    withCreds.username = 'user'
    withCreds.password = 'pass'
    expect(validateBookingUrl(withCreds.href)).toEqual({ ok: false, reason: 'credentials' })

    const userOnly = new URL('https://calendly.com/example/intro')
    userOnly.username = 'user'
    expect(validateBookingUrl(userOnly.href)).toEqual({ ok: false, reason: 'credentials' })
  })
})
