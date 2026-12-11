// @provenance sanitised-adaptation
// @origin company-website
// @changes M-01-04, M-01-05, M-01-06, M-01-23

'use client'

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { NAV_ITEMS, DEMO_SITE, CTA } from '@/content/demo'
import { ThemeToggle } from './ThemeToggle'

/** Scroll offset (px) after which the header switches to its opaque style. */
export const SCROLL_THRESHOLD = 20

function subscribeToScroll(onChange: () => void): () => void {
  window.addEventListener('scroll', onChange, { passive: true })
  return () => window.removeEventListener('scroll', onChange)
}

function getScrolledSnapshot(): boolean {
  return window.scrollY > SCROLL_THRESHOLD
}

function getServerScrolledSnapshot(): boolean {
  return false
}

export function Navbar() {
  // The scroll position is external state. useSyncExternalStore reads it on
  // mount (and right after hydration), so a page that is already scrolled when
  // the client takes over renders the opaque header without waiting for the
  // next scroll event. The server snapshot is always "not scrolled".
  const scrolled = useSyncExternalStore(
    subscribeToScroll,
    getScrolledSnapshot,
    getServerScrolledSnapshot
  )
  const [menuOpen, setMenuOpen] = useState(false)

  const closeMenu = () => setMenuOpen(false)

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-[10000] transition-all duration-200 ${
        scrolled
          ? 'bg-white/95 dark:bg-zinc-950/95 backdrop-blur-sm border-b border-slate-200 dark:border-zinc-800'
          : 'bg-transparent'
      }`}
    >
      <nav className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8" aria-label="Main navigation">
        <div className="flex items-center justify-between h-16">
          {/* Wordmark */}
          <Link
            href="/"
            className="flex items-center gap-2.5 group"
            aria-label={`${DEMO_SITE.name} — return to homepage`}
          >
            <span className="font-display text-[17px] font-semibold tracking-tight text-slate-900 dark:text-zinc-100">
              {DEMO_SITE.name}
            </span>
          </Link>

          {/* Desktop nav */}
          <div className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="px-3 py-1.5 text-sm text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded transition-colors font-medium"
              >
                {item.label}
              </Link>
            ))}
          </div>

          {/* Desktop actions */}
          <div className="hidden md:flex items-center gap-2">
            <ThemeToggle />
            <Link
              href={CTA.href}
              className="px-4 py-2 text-sm font-medium text-white bg-teal-600 hover:bg-teal-700 dark:bg-teal-600 dark:hover:bg-teal-500 rounded transition-colors"
            >
              {CTA.label}
            </Link>
          </div>

          {/* Mobile controls */}
          <div className="flex md:hidden items-center gap-2">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => setMenuOpen(!menuOpen)}
              aria-expanded={menuOpen}
              aria-controls="mobile-menu"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              className="w-8 h-8 flex flex-col items-center justify-center gap-1.5 text-slate-600 dark:text-zinc-400"
            >
              <span
                className={`block w-5 h-0.5 bg-current transition-transform origin-center ${menuOpen ? 'translate-y-2 rotate-45' : ''}`}
              />
              <span
                className={`block w-5 h-0.5 bg-current transition-opacity ${menuOpen ? 'opacity-0' : ''}`}
              />
              <span
                className={`block w-5 h-0.5 bg-current transition-transform origin-center ${menuOpen ? '-translate-y-2 -rotate-45' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Mobile menu */}
        {menuOpen && (
          <div
            id="mobile-menu"
            className="md:hidden border-t border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 pb-4"
          >
            <div className="flex flex-col gap-1 pt-3">
              {NAV_ITEMS.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={closeMenu}
                  className="px-4 py-2.5 text-sm text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded transition-colors font-medium"
                >
                  {item.label}
                </Link>
              ))}
              <div className="px-4 pt-3">
                <Link
                  href={CTA.href}
                  onClick={closeMenu}
                  className="block w-full text-center px-4 py-2.5 text-sm font-medium text-white bg-teal-600 hover:bg-teal-700 rounded transition-colors"
                >
                  {CTA.label}
                </Link>
              </div>
            </div>
          </div>
        )}
      </nav>
    </header>
  )
}
