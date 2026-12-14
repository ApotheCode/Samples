// @provenance sanitised-adaptation
// @origin company-website
// @changes M-01-07, M-01-08, M-01-09, M-01-10, M-01-11, M-01-12, M-01-29

'use client'

/**
 * CalendlyInlineEmbed
 *
 * Embeds a Calendly event type inline using Calendly's public widget API.
 *
 * When the widget posts a calendly.event_scheduled message:
 *   - a compact banner appears above the still-mounted embed, so the widget's
 *     own confirmation screen stays visible during the delay
 *   - a 10-second countdown then navigates to `redirectTo`
 *   - "View confirmation" navigates to `redirectTo` immediately
 *   - "Return to homepage" cancels the countdown and navigates to `homeHref`
 *
 * Calendly's postMessage payload only carries API URIs, not booking details:
 *   {
 *     event: 'calendly.event_scheduled',
 *     payload: {
 *       event: { uri: 'https://api.calendly.com/scheduled_events/UUID' },
 *       invitee: { uri: 'https://api.calendly.com/scheduled_events/UUID/invitees/UUID' }
 *     }
 *   }
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Script from 'next/script'
import { Button } from '@/components/ui/Button'
import { validateBookingUrl } from '@/lib/bookingUrl'

const REDIRECT_SECONDS = 10

/** Messages are accepted only from this exact origin. */
export const CALENDLY_ORIGIN = 'https://calendly.com'

// Minimal type declaration for the Calendly global
declare global {
  interface Window {
    Calendly?: {
      initInlineWidget: (options: {
        url: string
        parentElement: HTMLElement | null
        prefill?: Record<string, unknown>
        utm?: Record<string, string>
      }) => void
    }
  }
}

export interface CalendlyScheduledEvent {
  event: 'calendly.event_scheduled'
  payload?: Record<string, unknown>
}

/**
 * Narrow an untrusted postMessage payload to a scheduled-event message.
 * The payload must be a non-array object whose `event` field is exactly
 * 'calendly.event_scheduled'; `payload`, when present, must also be an object.
 */
export function isCalendlyScheduledEvent(data: unknown): data is CalendlyScheduledEvent {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false
  const record = data as Record<string, unknown>
  if (record.event !== 'calendly.event_scheduled') return false
  const payload = record.payload
  return (
    payload === undefined ||
    (typeof payload === 'object' && payload !== null && !Array.isArray(payload))
  )
}

interface CalendlyInlineEmbedProps {
  /**
   * Full Calendly event URL. The component re-checks it with
   * validateBookingUrl and does not initialise the widget if it is rejected.
   */
  url: string
  /** Fixed height of the embed container in px. Defaults to 900. */
  height?: number
  /** Route to navigate to after a booking. Defaults to '/thank-you'. */
  redirectTo?: string
  /** Route for the "Return to homepage" action. Defaults to '/'. */
  homeHref?: string
}

export function CalendlyInlineEmbed({
  url,
  height = 900,
  redirectTo = '/thank-you',
  homeHref = '/',
}: CalendlyInlineEmbedProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const router = useRouter()
  const initialized = useRef(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Set once any navigation has been issued, so no later effect run or click
  // can issue a second one.
  const navigatedRef = useRef(false)

  const [booked, setBooked] = useState(false)
  const [countdown, setCountdown] = useState(REDIRECT_SECONDS)

  // ── Redirect helpers ────────────────────────────────────────────────────────

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const navigateOnce = useCallback(
    (href: string) => {
      cancelTimer()
      if (navigatedRef.current) return
      navigatedRef.current = true
      router.push(href)
    },
    [cancelTimer, router]
  )

  const goConfirmation = useCallback(() => navigateOnce(redirectTo), [navigateOnce, redirectTo])
  const goHome = useCallback(() => navigateOnce(homeHref), [navigateOnce, homeHref])

  // ── Countdown: the interval only decrements (pure updater) ─────────────────

  useEffect(() => {
    if (!booked) return

    timerRef.current = setInterval(() => {
      setCountdown((prev) => Math.max(prev - 1, 0))
    }, 1000)

    return cancelTimer
  }, [booked, cancelTimer])

  // ── Navigation happens in an effect once the countdown reaches zero ────────

  useEffect(() => {
    if (booked && countdown === 0) navigateOnce(redirectTo)
  }, [booked, countdown, navigateOnce, redirectTo])

  // ── Calendly widget init & postMessage listener ────────────────────────────

  // The widget script, not this component, creates the iframe from `url`. The
  // URL is therefore checked here as well as by the caller: anything other than
  // an https://calendly.com/<path> URL (see validateBookingUrl) leaves the
  // region empty and the widget uninitialised. The normalised URL is passed on.
  const initWidget = useCallback(() => {
    if (initialized.current || !containerRef.current || !window.Calendly) return
    const checked = validateBookingUrl(url)
    if (!checked.ok) return
    initialized.current = true
    window.Calendly.initInlineWidget({
      url: checked.url,
      parentElement: containerRef.current,
    })
  }, [url])

  // Covers the case where the widget script was already loaded (for example
  // after client-side navigation), when next/script does not call onLoad again.
  useEffect(() => {
    initWidget()
  }, [initWidget])

  useEffect(() => {
    function handleMessage(e: MessageEvent) {
      if (e.origin !== CALENDLY_ORIGIN) return
      if (isCalendlyScheduledEvent(e.data)) {
        setBooked(true)
      }
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [])

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <>
      <Script
        src="https://assets.calendly.com/assets/external/widget.js"
        strategy="lazyOnload"
        onLoad={initWidget}
      />

      {/* Post-booking banner — shown above the embed, does not replace it */}
      {booked && (
        <div
          className="mb-6 p-5 bg-slate-50 dark:bg-zinc-900 border border-teal-600/30 dark:border-teal-400/20 rounded-lg"
          role="status"
          aria-live="polite"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-teal-600 dark:text-teal-400 mb-1">
                Confirmed
              </p>
              <p className="text-sm font-medium text-slate-900 dark:text-zinc-100">
                Booking confirmed
              </p>
              <p className="text-xs text-slate-400 dark:text-zinc-600 mt-0.5">
                Redirecting to confirmation in {countdown} second{countdown !== 1 ? 's' : ''}…
              </p>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              <Button
                href={redirectTo}
                variant="primary"
                size="sm"
                onClick={(e) => { e.preventDefault(); goConfirmation() }}
              >
                View confirmation
              </Button>
              <Button
                href={homeHref}
                variant="ghost"
                size="sm"
                onClick={(e) => { e.preventDefault(); goHome() }}
              >
                Return to homepage
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Calendly embed — always mounted so Calendly's confirmation screen stays visible */}
      <div
        ref={containerRef}
        style={{ height: `${height}px` }}
        className="w-full"
        aria-label="Booking widget"
        role="region"
      />
    </>
  )
}
