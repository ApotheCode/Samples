// @provenance new

import { describe, expect, it } from 'vitest'
import { config, proxy } from '@/proxy'

describe('proxy', () => {
  it('sends a no-referrer policy header', () => {
    const response = proxy()
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  })

  it('passes the request on to the page', () => {
    const response = proxy()
    expect(response.headers.get('x-middleware-next')).toBe('1')
  })

  it('runs only for the confirmation page', () => {
    expect(config.matcher).toBe('/thank-you')
  })
})
