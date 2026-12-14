// @provenance new

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('next/script', () => ({ default: () => null }))

import BookPage from '@/app/book/page'
import ThankYouPage, { metadata as thankYouMetadata } from '@/app/thank-you/page'

// vitest.config.ts sets unstubEnvs, so stubbed variables reset after each test.
describe('/book page', () => {
  it('renders a configuration notice and no embed when the URL is unset', () => {
    vi.stubEnv('NEXT_PUBLIC_CALENDLY_URL', '')
    render(<BookPage />)
    expect(screen.getByRole('note').textContent).toContain('not configured')
    expect(screen.getByRole('note').textContent).toContain('missing')
    expect(screen.queryByRole('region', { name: 'Booking widget' })).toBeNull()
  })

  it('renders a notice for a URL on another host', () => {
    vi.stubEnv('NEXT_PUBLIC_CALENDLY_URL', 'https://example.com/booking')
    render(<BookPage />)
    expect(screen.getByRole('note').textContent).toContain('wrong-host')
    expect(screen.queryByRole('region', { name: 'Booking widget' })).toBeNull()
  })

  it('renders the embed for a valid URL', () => {
    vi.stubEnv('NEXT_PUBLIC_CALENDLY_URL', 'https://calendly.com/example-account/intro')
    render(<BookPage />)
    expect(screen.getByRole('region', { name: 'Booking widget' })).toBeTruthy()
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('/thank-you page (async Server Component)', () => {
  // The page renders personal details taken from its own query string, so it
  // asks the browser not to send its URL as the Referer of later requests.
  it('sets a no-referrer policy in its metadata', () => {
    expect(thankYouMetadata.referrer).toBe('no-referrer')
  })

  it('renders a generic confirmation without parameters', async () => {
    render(await ThankYouPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Booking confirmed.')
    expect(screen.queryByText('Booking summary')).toBeNull()
  })

  it('renders sanitised details from the query string', async () => {
    render(
      await ThankYouPage({
        searchParams: Promise.resolve({
          invitee_full_name: '  Alex Example ',
          invitee_email: 'alex@example.com',
          event_type_name: 'Intro Call',
          event_start_time: '2030-01-15T10:00:00Z',
          location: ['a', 'b'],
        }),
      })
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Thanks, Alex.')
    expect(screen.getByText('Booking summary')).toBeTruthy()
    expect(screen.getByText('Intro Call')).toBeTruthy()
    expect(screen.getByText(/January 15, 2030 at 10:00\sAM UTC/u)).toBeTruthy()
    expect(screen.queryByText('Location')).toBeNull()
  })
})
