// @provenance sanitised-adaptation
// @origin company-website
// @changes M-01-13, M-01-14

import type { Metadata } from 'next'
import { Container } from '@/components/ui/Container'
import { CalendlyInlineEmbed } from '@/components/ui/CalendlyInlineEmbed'
import { DEMO_SITE } from '@/content/demo'
import { validateBookingUrl } from '@/lib/bookingUrl'

export const metadata: Metadata = {
  title: 'Book a Call',
  description: 'Scheduling widget integration demo.',
  robots: { index: false, follow: false },
}

export default function BookPage() {
  // NEXT_PUBLIC_* values are inlined at build time. There is deliberately no
  // fallback URL: without a valid configured value the page explains how to
  // configure one instead of loading a third-party widget.
  const booking = validateBookingUrl(process.env.NEXT_PUBLIC_CALENDLY_URL)

  return (
    <div className="pt-24 pb-16 bg-white dark:bg-zinc-950 min-h-screen">
      <Container>
        {/* Page header */}
        <div className="max-w-2xl mb-10">
          <p className="text-xs font-semibold uppercase tracking-widest text-teal-600 dark:text-teal-400 mb-4">
            {DEMO_SITE.name}
          </p>
          <h1 className="font-display text-3xl font-semibold text-slate-900 dark:text-zinc-100 mb-3">
            Book a call
          </h1>
          <p className="text-base text-slate-600 dark:text-zinc-400 leading-relaxed">
            Select a time below. After a booking, the page counts down and then opens the
            confirmation page.
          </p>
        </div>

        {booking.ok ? (
          <CalendlyInlineEmbed url={booking.url} height={900} />
        ) : (
          <div
            role="note"
            className="p-5 border border-slate-200 dark:border-zinc-800 rounded-lg text-sm text-slate-600 dark:text-zinc-400 leading-relaxed"
          >
            <p className="font-medium text-slate-800 dark:text-zinc-200 mb-2">
              The booking widget is not configured.
            </p>
            <p>
              Set <code>NEXT_PUBLIC_CALENDLY_URL</code> to an{' '}
              <code>https://calendly.com/…</code> event URL (see <code>.env.example</code>) and
              rebuild. Reason: <code>{booking.reason}</code>.
            </p>
          </div>
        )}
      </Container>
    </div>
  )
}
