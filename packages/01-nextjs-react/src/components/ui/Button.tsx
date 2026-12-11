// @provenance sanitised-adaptation
// @origin company-website
// @changes M-01-02, M-01-03

import type { ReactNode, AnchorHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

type ButtonVariant = 'primary' | 'secondary' | 'ghost'
type ButtonSize = 'sm' | 'md' | 'lg'

interface ButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  children: ReactNode
  href: string
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-teal-600 text-white hover:bg-teal-700 dark:bg-teal-600 dark:hover:bg-teal-500 border border-transparent',
  secondary:
    'bg-transparent text-teal-600 dark:text-teal-400 border border-teal-600 dark:border-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950',
  ghost:
    'bg-transparent text-slate-700 dark:text-zinc-300 border border-slate-300 dark:border-zinc-700 hover:bg-slate-100 dark:hover:bg-slate-800',
}

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'px-3.5 py-1.5 text-sm',
  md: 'px-5 py-2.5 text-sm',
  lg: 'px-6 py-3 text-base',
}

/** Tokens that must be present whenever a link opens a new browsing context. */
const SAFE_REL_TOKENS = ['noopener', 'noreferrer'] as const

export function isExternal(href: string): boolean {
  return href.startsWith('http://') || href.startsWith('https://') || href.startsWith('//')
}

/**
 * Merge caller-supplied rel tokens with the safety tokens, keeping the caller's
 * tokens (e.g. "nofollow") and dropping duplicates.
 */
export function mergeRel(rel: string | undefined): string {
  const tokens = (rel ?? '').split(/\s+/).filter(Boolean)
  for (const token of SAFE_REL_TOKENS) {
    if (!tokens.some((t) => t.toLowerCase() === token)) tokens.push(token)
  }
  return tokens.join(' ')
}

export function Button({
  variant = 'primary',
  size = 'md',
  href,
  children,
  className,
  target,
  rel,
  ...props
}: ButtonProps) {
  // External links open in a new tab unless the caller chose another target.
  // Any link that ends up with target="_blank" (matched ASCII
  // case-insensitively, as HTML does) always carries noopener/noreferrer,
  // whatever rel the caller passed.
  const effectiveTarget = target ?? (isExternal(href) ? '_blank' : undefined)
  const effectiveRel = effectiveTarget?.toLowerCase() === '_blank' ? mergeRel(rel) : rel
  return (
    <a
      {...props}
      href={href}
      target={effectiveTarget}
      rel={effectiveRel}
      className={cn(
        'inline-flex items-center justify-center font-medium rounded transition-colors',
        variantClasses[variant],
        sizeClasses[size],
        className
      )}
    >
      {children}
    </a>
  )
}
