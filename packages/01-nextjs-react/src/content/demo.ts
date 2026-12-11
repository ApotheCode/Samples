// @provenance new

/**
 * Synthetic configuration for the demo application. It replaces the source
 * project's content module, so no production names, URLs or identifiers are
 * carried into this package.
 */

export interface NavItem {
  label: string
  href: string
}

export const DEMO_SITE = {
  name: 'Demo App',
  description:
    'A small Next.js App Router demo: theming, accessible navigation and a third-party scheduling widget integration.',
} as const

export const NAV_ITEMS: ReadonlyArray<NavItem> = [
  { label: 'Overview', href: '/#overview' },
  { label: 'Features', href: '/#features' },
  { label: 'Confirmation page', href: '/thank-you' },
]

export const CTA = {
  label: 'Book a call',
  href: '/book',
} as const
