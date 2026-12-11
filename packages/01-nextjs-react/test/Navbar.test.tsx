// @provenance new

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Navbar, SCROLL_THRESHOLD } from '@/components/layout/Navbar'
import { NAV_ITEMS, CTA } from '@/content/demo'

function setScrollY(value: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value })
}

function header(): HTMLElement {
  return screen.getByRole('banner')
}

const SCROLLED_CLASS = 'backdrop-blur-sm'

describe('Navbar', () => {
  afterEach(() => {
    setScrollY(0)
  })

  it('renders transparent at the top of the page', () => {
    setScrollY(0)
    render(<Navbar />)
    expect(header().className).toContain('bg-transparent')
    expect(header().className).not.toContain(SCROLLED_CLASS)
  })

  // Regression (P01-D02): the source initialised `scrolled` to false and only
  // updated it on a later scroll event, so a page that was already scrolled
  // when the component mounted kept a transparent header.
  it('reads the current scroll position on mount', () => {
    setScrollY(SCROLL_THRESHOLD + 280)
    render(<Navbar />)
    expect(header().className).toContain(SCROLLED_CLASS)
    expect(header().className).not.toContain('bg-transparent')
  })

  it('updates on scroll events in both directions', () => {
    setScrollY(0)
    render(<Navbar />)
    act(() => {
      setScrollY(SCROLL_THRESHOLD + 1)
      window.dispatchEvent(new Event('scroll'))
    })
    expect(header().className).toContain(SCROLLED_CLASS)
    act(() => {
      setScrollY(SCROLL_THRESHOLD)
      window.dispatchEvent(new Event('scroll'))
    })
    expect(header().className).toContain('bg-transparent')
  })

  it('links the wordmark to an existing route', () => {
    render(<Navbar />)
    const home = screen.getByRole('link', { name: /return to homepage/i })
    expect(home.getAttribute('href')).toBe('/')
  })

  it('opens and closes the mobile menu with correct ARIA state', () => {
    render(<Navbar />)
    const toggle = screen.getByRole('button', { name: 'Open menu' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe('mobile-menu')
    expect(document.getElementById('mobile-menu')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.getAttribute('aria-label')).toBe('Close menu')
    const menu = document.getElementById('mobile-menu')
    expect(menu).not.toBeNull()
    const links = within(menu as HTMLElement).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      ...NAV_ITEMS.map((item) => item.href),
      CTA.href,
    ])

    // Following a menu link closes the menu.
    const first = links[0]
    if (!first) throw new Error('expected at least one menu link')
    fireEvent.click(first)
    expect(document.getElementById('mobile-menu')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it('removes the same scroll listener it added on unmount', () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const { unmount } = render(<Navbar />)
    const added = add.mock.calls.filter(([type]) => type === 'scroll').map(([, fn]) => fn)
    expect(added.length).toBeGreaterThan(0)
    unmount()
    const removed = remove.mock.calls.filter(([type]) => type === 'scroll').map(([, fn]) => fn)
    for (const fn of added) expect(removed).toContain(fn)
  })
})
