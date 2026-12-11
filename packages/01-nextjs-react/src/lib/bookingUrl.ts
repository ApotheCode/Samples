// @provenance new

/** The only host the scheduling embed is allowed to load. */
export const BOOKING_HOST = 'calendly.com'

export type BookingUrlResult =
  | { ok: true; url: string }
  | { ok: false; reason: 'missing' | 'malformed' | 'not-https' | 'wrong-host' | 'no-path' | 'credentials' }

/**
 * Validate a configured booking-page URL before it is handed to the embed.
 *
 * Accepted: an absolute https URL whose host is exactly calendly.com (no
 * subdomain) and which names a page (path other than "/"). A non-default
 * port is rejected, and so is a non-empty username or password. Anything
 * else is rejected with a reason, and the caller decides what to render
 * instead. There is no fallback URL.
 *
 * Checks run on the WHATWG-parsed URL, not on the raw string. The parser
 * drops the default port (":443", ":0443" or an empty ":") and empty
 * userinfo ("@" or ":@"), so input with those forms is accepted. The
 * returned `url` is the normalised href, which never carries a port or
 * credentials.
 */
export function validateBookingUrl(raw: string | undefined | null): BookingUrlResult {
  const value = raw?.trim() ?? ''
  if (value === '') return { ok: false, reason: 'missing' }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  if (parsed.protocol !== 'https:') return { ok: false, reason: 'not-https' }
  if (parsed.hostname !== BOOKING_HOST || parsed.port !== '') {
    return { ok: false, reason: 'wrong-host' }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'credentials' }
  }
  if (parsed.pathname === '/') {
    return { ok: false, reason: 'no-path' }
  }

  return { ok: true, url: parsed.href }
}
