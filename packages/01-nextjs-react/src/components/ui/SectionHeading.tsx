// @provenance extracted-verbatim
// @origin company-website

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface SectionHeadingProps {
  id?: string
  label?: string
  title: string
  description?: string | ReactNode
  align?: 'left' | 'center'
  className?: string
}

export function SectionHeading({
  id,
  label,
  title,
  description,
  align = 'left',
  className,
}: SectionHeadingProps) {
  return (
    <div className={cn(align === 'center' ? 'text-center' : '', className)}>
      {label && (
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-600 dark:text-teal-400 mb-3">
          {label}
        </p>
      )}
      <h2 id={id} className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 dark:text-zinc-100 tracking-tight leading-snug">
        {title}
      </h2>
      {description && (
        <p className="mt-4 text-slate-600 dark:text-zinc-400 leading-relaxed max-w-2xl">
          {description}
        </p>
      )}
    </div>
  )
}
