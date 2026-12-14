// @provenance new

import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ── Mocks ────────────────────────────────────────────────────────────────────
// next/navigation: a single stable router whose push is a spy.
// next/script: never loads anything; it records the onLoad callback so a test
// can simulate the widget script finishing.

const push = vi.fn<(href: string) => void>()
const router = { push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }

vi.mock('next/navigation', () => ({
  useRouter: () => router,
}))

const scriptOnLoad: { current: (() => void) | undefined } = { current: undefined }

vi.mock('next/script', () => ({
  default: (props: { onLoad?: () => void }) => {
    scriptOnLoad.current = props.onLoad
    return null
  },
}))

import {
  CALENDLY_ORIGIN,
  CalendlyInlineEmbed,
  isCalendlyScheduledEvent,
} from '@/components/ui/CalendlyInlineEmbed'

const EVENT_URL = 'https://calendly.com/example-account/intro'
const SCHEDULED = {
  event: 'calendly.event_scheduled',
  payload: {
    event: { uri: 'https://api.calendly.com/scheduled_events/EXAMPLE' },
    invitee: { uri: 'https://api.calendly.com/scheduled_events/EXAMPLE/invitees/EXAMPLE' },
  },
}

function post(data: unknown, origin: string = CALENDLY_ORIGIN) {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin }))
  })
}

function tick(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

describe('isCalendlyScheduledEvent', () => {
  it('accepts a scheduled event with or without a payload object', () => {
    expect(isCalendlyScheduledEvent(SCHEDULED)).toBe(true)
    expect(isCalendlyScheduledEvent({ event: 'calendly.event_scheduled' })).toBe(true)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['string', 'calendly.event_scheduled'],
    ['number', 42],
    ['array', ['calendly.event_scheduled']],
    ['other event', { event: 'calendly.date_and_time_selected' }],
    ['missing event', { payload: {} }],
    ['non-string event', { event: { name: 'calendly.event_scheduled' } }],
    ['string payload', { event: 'calendly.event_scheduled', payload: 'x' }],
    ['null payload', { event: 'calendly.event_scheduled', payload: null }],
    ['array payload', { event: 'calendly.event_scheduled', payload: [] }],
  ])('rejects %s', (_label, data) => {
    expect(isCalendlyScheduledEvent(data)).toBe(false)
  })
})

describe('CalendlyInlineEmbed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    push.mockClear()
    scriptOnLoad.current = undefined
    delete window.Calendly
  })

  afterEach(() => {
    vi.useRealTimers()
    delete window.Calendly
  })

  it('renders the embed region with the configured height and no banner', () => {
    render(<CalendlyInlineEmbed url={EVENT_URL} height={640} />)
    const region = screen.getByRole('region', { name: 'Booking widget' })
    expect(region.style.height).toBe('640px')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('initialises the widget once, when the script reports it has loaded', () => {
    const initInlineWidget = vi.fn()
    render(<CalendlyInlineEmbed url={EVENT_URL} />)
    expect(scriptOnLoad.current).toBeTypeOf('function')

    window.Calendly = { initInlineWidget }
    act(() => scriptOnLoad.current?.())
    act(() => scriptOnLoad.current?.())

    expect(initInlineWidget).toHaveBeenCalledTimes(1)
    expect(initInlineWidget).toHaveBeenCalledWith({
      url: EVENT_URL,
      parentElement: screen.getByRole('region', { name: 'Booking widget' }),
    })
  })

  it('initialises immediately when the widget global already exists (once, even in StrictMode)', () => {
    const initInlineWidget = vi.fn()
    window.Calendly = { initInlineWidget }
    render(
      <StrictMode>
        <CalendlyInlineEmbed url={EVENT_URL} />
      </StrictMode>
    )
    expect(initInlineWidget).toHaveBeenCalledTimes(1)
  })

  // The widget script builds its iframe from the URL it is given, so the
  // component checks the URL itself instead of relying on every caller.
  // Built at run time so the source text holds no literal credentialed URL.
  const withCreds = new URL(EVENT_URL)
  withCreds.username = 'user'
  withCreds.password = 'pass'
  it.each([
    'https://example.com/booking',
    'https://calendly.com.example.org/intro',
    'https://sub.calendly.com/intro',
    'http://calendly.com/example-account/intro',
    'https://calendly.com:8443/example-account/intro',
    withCreds.href,
    'https://calendly.com/',
    'javascript:alert(1)',
    '//example.com/booking',
    '',
  ])('does not initialise the widget for the URL %j', (badUrl) => {
    const initInlineWidget = vi.fn()
    window.Calendly = { initInlineWidget }
    render(<CalendlyInlineEmbed url={badUrl} />)
    act(() => scriptOnLoad.current?.())
    expect(initInlineWidget).not.toHaveBeenCalled()
  })

  it('passes the normalised URL to the widget', () => {
    const initInlineWidget = vi.fn()
    window.Calendly = { initInlineWidget }
    render(<CalendlyInlineEmbed url="  https://CALENDLY.com:443/example-account/intro  " />)
    expect(initInlineWidget).toHaveBeenCalledTimes(1)
    expect(initInlineWidget).toHaveBeenCalledWith({
      url: EVENT_URL,
      parentElement: screen.getByRole('region', { name: 'Booking widget' }),
    })
  })

  it('ignores scheduled-event messages from any other origin', () => {
    render(<CalendlyInlineEmbed url={EVENT_URL} />)
    post(SCHEDULED, 'https://example.com')
    post(SCHEDULED, 'https://calendly.com.example.org')
    post(SCHEDULED, 'http://calendly.com')
    post(SCHEDULED, 'https://sub.calendly.com')
    expect(screen.queryByRole('status')).toBeNull()
    tick(15_000)
    expect(push).not.toHaveBeenCalled()
  })

  it('ignores malformed payloads from the correct origin', () => {
    render(<CalendlyInlineEmbed url={EVENT_URL} />)
    post(null)
    post('calendly.event_scheduled')
    post({ event: 'calendly.profile_page_viewed' })
    post({ event: 'calendly.event_scheduled', payload: 'not-an-object' })
    expect(screen.queryByRole('status')).toBeNull()
    tick(15_000)
    expect(push).not.toHaveBeenCalled()
  })

  it('shows the booked banner on a valid event and counts down once per second', () => {
    render(<CalendlyInlineEmbed url={EVENT_URL} />)
    post(SCHEDULED)

    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Booking confirmed')
    expect(status.textContent).toContain('in 10 seconds')

    tick(1000)
    expect(status.textContent).toContain('in 9 seconds')
    tick(7000)
    expect(status.textContent).toContain('in 2 seconds')
    tick(1000)
    expect(status.textContent).toContain('in 1 second…')
    expect(push).not.toHaveBeenCalled()

    tick(1000)
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith('/thank-you')
    expect(status.textContent).toContain('in 0 seconds')

    // The interval is cleared: nothing further happens.
    tick(30_000)
    expect(push).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  // Regression (P01-D01): the source called router.push inside the setCountdown
  // updater. StrictMode double-invokes updaters in development, so the final
  // tick navigated twice.
  it('navigates exactly once under StrictMode', () => {
    render(
      <StrictMode>
        <CalendlyInlineEmbed url={EVENT_URL} redirectTo="/done" />
      </StrictMode>
    )
    post(SCHEDULED)
    tick(10_000)
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith('/done')
    tick(30_000)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('"View confirmation" navigates immediately to redirectTo and stops the countdown', () => {
    render(<CalendlyInlineEmbed url={EVENT_URL} redirectTo="/confirmed" />)
    post(SCHEDULED)
    const link = screen.getByRole('link', { name: 'View confirmation' })
    expect(link.getAttribute('href')).toBe('/confirmed')
    fireEvent.click(link)
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith('/confirmed')
    tick(20_000)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('"Return to homepage" cancels the countdown and navigates to homeHref', () => {
    render(<CalendlyInlineEmbed url={EVENT_URL} homeHref="/start" />)
    post(SCHEDULED)
    tick(3000)
    fireEvent.click(screen.getByRole('link', { name: 'Return to homepage' }))
    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith('/start')
    tick(20_000)
    expect(push).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toContain('in 7 seconds')
  })

  it('clears the interval on unmount', () => {
    const { unmount } = render(<CalendlyInlineEmbed url={EVENT_URL} />)
    post(SCHEDULED)
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(push).not.toHaveBeenCalled()
  })
})
