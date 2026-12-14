// @provenance new

import { NextResponse } from 'next/server'

// The /thank-you query string can carry the invitee's name and email address.
// The page also sets <meta name="referrer" content="no-referrer">, but Next.js
// renders that tag after the stylesheet and script tags in <head>, and a meta
// referrer applies only to requests started after the browser parses it. This
// response header applies to the whole document from the start, so the first
// CSS and JS requests do not carry the page URL in their Referer header either.
export const REFERRER_POLICY = 'no-referrer'

export function proxy() {
  const response = NextResponse.next()
  response.headers.set('Referrer-Policy', REFERRER_POLICY)
  return response
}

export const config = {
  matcher: '/thank-you',
}
