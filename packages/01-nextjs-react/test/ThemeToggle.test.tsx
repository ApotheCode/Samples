// @provenance new

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { hydrateRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider } from '@/components/layout/ThemeProvider'
import { ThemeToggle } from '@/components/layout/ThemeToggle'

function Tree() {
  return (
    <ThemeProvider>
      <ThemeToggle />
    </ThemeProvider>
  )
}

describe('ThemeToggle', () => {
  beforeEach(() => {
    window.localStorage.clear()
    document.documentElement.className = ''
    document.documentElement.removeAttribute('style')
  })

  it('renders only a same-size placeholder on the server (mount guard)', () => {
    const html = renderToString(<ThemeToggle />)
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('w-8 h-8')
    expect(html).not.toContain('<button')
  })

  it('hydrates the placeholder and then swaps in the button after mount', async () => {
    const container = document.createElement('div')
    container.innerHTML = renderToString(<Tree />)
    document.body.appendChild(container)
    expect(container.querySelector('button')).toBeNull()

    // React 19 recovers from a hydration mismatch by re-rendering on the
    // client, so the button would appear either way. Assert that hydration
    // reported no recoverable error and logged no console error.
    const onRecoverableError = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let root: ReturnType<typeof hydrateRoot> | undefined
    try {
      await act(async () => {
        root = hydrateRoot(container, <Tree />, { onRecoverableError })
      })
      expect(container.querySelector('button')).not.toBeNull()
      expect(onRecoverableError).not.toHaveBeenCalled()
      expect(consoleError).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
      act(() => root?.unmount())
      container.remove()
    }
  })

  it('toggles between light and dark and updates its accessible label', async () => {
    render(<Tree />)
    // matchMedia is stubbed to "light" in test/setup.ts, so the system theme resolves to light.
    const switchToDark = await screen.findByRole('button', { name: 'Switch to dark mode' })

    fireEvent.click(switchToDark)
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true))
    const switchToLight = screen.getByRole('button', { name: 'Switch to light mode' })
    expect(window.localStorage.getItem('theme')).toBe('dark')

    fireEvent.click(switchToLight)
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(false))
    expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toBeTruthy()
    expect(window.localStorage.getItem('theme')).toBe('light')
  })
})
