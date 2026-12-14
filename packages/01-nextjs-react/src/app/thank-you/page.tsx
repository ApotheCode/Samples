// @provenance sanitised-adaptation
// @origin company-website
// @changes M-01-15, M-01-16, M-01-30

import type { Metadata } from 'next'
import { Container } from '@/components/ui/Container'
import { Button } from '@/components/ui/Button'
import { DEMO_SITE } from '@/content/demo'
import { firstName, readBookingDetails, type SearchParams } from '@/lib/bookingDetails'

// Privacy: this page reads the invitee's name and email address, the event
// type, the start time and the location from the query string, and renders
// them. A URL carrying them is kept in browser history and in the access logs
// of every server, proxy or CDN that handles the request, and is visible to any
// script on the page. This code never puts them into a URL itself; they appear
// only when a scheduling service's redirect appends them. The meta referrer
// below applies only to requests started after the browser parses it, and
// Next.js renders it after the stylesheet and script tags in <head>, so it does
// not cover those first asset requests. src/proxy.ts therefore also sends a
// Referrer-Policy: no-referrer response header for this route, which covers the
// whole document; the meta is a fallback where that header is not served.
// Neither does anything about the other channels.
export const metadata: Metadata = {
  title: 'Booking Confirmed',
  description: 'Confirmation page for the scheduling demo.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

interface DetailRowProps {
  label: string
  value: string
}

function DetailRow({ label, value }: DetailRowProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:gap-4">
      <dt className="text-xs font-semibold uppercase tracking-widest text-slate-400 dark:text-zinc-600 sm:w-36 shrink-0 pt-0.5">
        {label}
      </dt>
      <dd className="text-sm text-slate-700 dark:text-zinc-300 mt-0.5 sm:mt-0">
        {value}
      </dd>
    </div>
  )
}

interface ThankYouPageProps {
  searchParams: Promise<SearchParams>
}

export default async function ThankYouPage({ searchParams }: ThankYouPageProps) {
  const params = await searchParams
  const { name, email, eventType, startTimeFormatted, location, hasDetails } =
    readBookingDetails(params)

  return (
    <div className="pt-24 pb-20 bg-white dark:bg-zinc-950 min-h-screen">
      <Container>
        <div className="max-w-2xl">

          {/* Eyebrow */}
          <p className="text-xs font-semibold uppercase tracking-widest text-teal-600 dark:text-teal-400 mb-4">
            {DEMO_SITE.name}
          </p>

          {/* Heading */}
          <h1 className="font-display text-3xl font-semibold text-slate-900 dark:text-zinc-100 mb-3">
            {name ? `Thanks, ${firstName(name)}.` : 'Booking confirmed.'}
          </h1>

          {/* Sub-heading */}
          <p className="text-base text-slate-600 dark:text-zinc-400 mb-10 leading-relaxed">
            Your booking has been confirmed. A calendar invitation and confirmation email
            have been sent to{' '}
            {email ? (
              <span className="font-medium text-slate-800 dark:text-zinc-200">{email}</span>
            ) : (
              'your email address'
            )}
            .
          </p>

          {/* Details card */}
          {hasDetails && (
            <div className="mb-10 p-6 bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg">
              <p className="text-xs font-semibold uppercase tracking-widest text-slate-400 dark:text-zinc-600 mb-5">
                Booking summary
              </p>
              <dl className="space-y-4">
                {eventType && <DetailRow label="Event" value={eventType} />}
                {name && <DetailRow label="Name" value={name} />}
                {email && <DetailRow label="Email" value={email} />}
                {startTimeFormatted && <DetailRow label="Date & time" value={startTimeFormatted} />}
                {location && <DetailRow label="Location" value={location} />}
              </dl>
            </div>
          )}

          {/* Rescheduling note */}
          <div className="mb-10 p-5 border border-slate-200 dark:border-zinc-800 rounded-lg">
            <p className="text-sm text-slate-600 dark:text-zinc-400 leading-relaxed">
              <span className="font-medium text-slate-800 dark:text-zinc-200">
                Need to reschedule or cancel?
              </span>{' '}
              Use the links in your confirmation email.
            </p>
          </div>

          {/* Back to site */}
          <Button href="/" variant="primary">
            Back to home
          </Button>

        </div>
      </Container>
    </div>
  )
}
