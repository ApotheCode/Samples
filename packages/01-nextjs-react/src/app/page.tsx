// @provenance new

import { Container } from '@/components/ui/Container'
import { SectionHeading } from '@/components/ui/SectionHeading'
import { Button } from '@/components/ui/Button'

const FEATURES: ReadonlyArray<{ title: string; body: string }> = [
  {
    title: 'Theme switching without a flash',
    body: 'next-themes sets the colour-scheme class before first paint. The toggle renders a same-size placeholder until it has mounted, so server and client markup match.',
  },
  {
    title: 'Navigation that knows where the page is',
    body: 'The fixed header reads the scroll position as an external store, so a page restored part-way down shows the opaque header from mount (right after hydration on a server-rendered page) without waiting for a scroll event.',
  },
  {
    title: 'Third-party widget integration',
    body: 'The booking page loads a scheduling widget, accepts postMessage events only from its exact origin, validates their shape, and navigates once after a countdown.',
  },
  {
    title: 'Untrusted query parameters',
    body: 'The confirmation page is an async Server Component that trims, length-caps and shape-checks optional query parameters before rendering them.',
  },
]

const SAMPLE_CONFIRMATION =
  '/thank-you?invitee_full_name=Alex%20Example&invitee_email=alex%40example.com&event_type_name=Intro%20Call&event_start_time=2030-01-15T10%3A00%3A00Z&location=Video%20call'

export default function HomePage() {
  return (
    <div className="pt-24 pb-20 bg-white dark:bg-zinc-950 min-h-screen">
      <Container>
        <section aria-labelledby="overview" className="max-w-2xl mb-16">
          <SectionHeading
            id="overview"
            label="Demo"
            title="Next.js App Router demo"
            description="A small, self-contained application that exercises theming, accessible navigation, a third-party scheduling widget and server-side handling of query parameters. All content is synthetic."
          />
          <div className="mt-8 flex flex-wrap gap-3">
            <Button href="/book">Open the booking page</Button>
            <Button href={SAMPLE_CONFIRMATION} variant="ghost">
              View a sample confirmation
            </Button>
          </div>
        </section>

        <section aria-labelledby="features">
          <SectionHeading id="features" label="What it shows" title="Features" />
          <ul className="mt-8 grid gap-6 sm:grid-cols-2">
            {FEATURES.map((feature) => (
              <li
                key={feature.title}
                className="p-5 border border-slate-200 dark:border-zinc-800 rounded-lg"
              >
                <h3 className="font-display font-semibold text-slate-900 dark:text-zinc-100 mb-2">
                  {feature.title}
                </h3>
                <p className="text-sm text-slate-600 dark:text-zinc-400 leading-relaxed">
                  {feature.body}
                </p>
              </li>
            ))}
          </ul>
        </section>
      </Container>
    </div>
  )
}
