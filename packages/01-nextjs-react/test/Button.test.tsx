// @provenance new

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Button, isExternal, mergeRel } from '@/components/ui/Button'

function relTokens(el: HTMLElement): string[] {
  return (el.getAttribute('rel') ?? '').split(/\s+/).filter(Boolean).sort()
}

describe('Button', () => {
  it('opens external links in a new tab with noopener noreferrer', () => {
    render(<Button href="https://example.com/docs">Docs</Button>)
    const link = screen.getByRole('link', { name: 'Docs' })
    expect(link.getAttribute('href')).toBe('https://example.com/docs')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(relTokens(link)).toEqual(['noopener', 'noreferrer'])
  })

  it('leaves internal links without target or rel', () => {
    render(<Button href="/book">Book</Button>)
    const link = screen.getByRole('link', { name: 'Book' })
    expect(link.hasAttribute('target')).toBe(false)
    expect(link.hasAttribute('rel')).toBe(false)
  })

  // Regression (P01-D03): the source spread {...props} after the computed
  // target/rel, so a caller-supplied rel replaced noopener noreferrer.
  it('keeps noopener noreferrer when the caller supplies rel on an external link', () => {
    render(
      <Button href="https://example.com/" rel="nofollow">
        Example
      </Button>
    )
    const link = screen.getByRole('link', { name: 'Example' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(relTokens(link)).toEqual(['nofollow', 'noopener', 'noreferrer'])
  })

  it('adds noopener noreferrer when the caller sets target=_blank on an internal link', () => {
    render(
      <Button href="/thank-you" target="_blank">
        Confirmation
      </Button>
    )
    const link = screen.getByRole('link', { name: 'Confirmation' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(relTokens(link)).toEqual(['noopener', 'noreferrer'])
  })

  it('treats the _blank keyword case-insensitively when merging rel', () => {
    render(
      <Button href="/x" target="_BLANK" rel="nofollow">
        Upper case
      </Button>
    )
    const link = screen.getByRole('link', { name: 'Upper case' })
    expect(link.getAttribute('target')).toBe('_BLANK')
    expect(relTokens(link)).toEqual(['nofollow', 'noopener', 'noreferrer'])
  })

  it('respects an explicit non-blank target on an external link', () => {
    render(
      <Button href="https://example.org/" target="_self">
        Same tab
      </Button>
    )
    const link = screen.getByRole('link', { name: 'Same tab' })
    expect(link.getAttribute('target')).toBe('_self')
    expect(link.hasAttribute('rel')).toBe(false)
  })

  it('passes other anchor attributes and merges className', () => {
    render(
      <Button href="/x" className="extra" aria-describedby="hint" data-testid="btn">
        X
      </Button>
    )
    const link = screen.getByTestId('btn')
    expect(link.getAttribute('aria-describedby')).toBe('hint')
    expect(link.className).toContain('extra')
    expect(link.className).toContain('inline-flex')
  })
})

describe('isExternal', () => {
  it.each([
    ['https://example.com', true],
    ['http://example.com', true],
    ['//example.com/path', true],
    ['/relative', false],
    ['#anchor', false],
    ['mailto:someone@example.com', false],
  ])('%s -> %s', (href, expected) => {
    expect(isExternal(href)).toBe(expected)
  })
})

describe('mergeRel', () => {
  it('deduplicates case-insensitively and preserves caller tokens', () => {
    expect(mergeRel('NoOpener external')).toBe('NoOpener external noreferrer')
    expect(mergeRel(undefined)).toBe('noopener noreferrer')
    expect(mergeRel('  ')).toBe('noopener noreferrer')
  })
})
