// @provenance extracted-verbatim
// @origin company-website

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface ContainerProps {
  children: ReactNode
  className?: string
  as?: 'div' | 'section' | 'article' | 'main'
}

export function Container({ children, className, as: Tag = 'div' }: ContainerProps) {
  return (
    <Tag className={cn('max-w-6xl mx-auto px-4 sm:px-6 lg:px-8', className)}>
      {children}
    </Tag>
  )
}
