'use client'

import { cn } from '@/lib/utils'
import { useTranslation } from 'react-i18next'

// 96 grid: base corner radius 96/φ³; bubble width 96/φ; prompt height 22.66, > width 14, spacing and stroke 5.35, _ length 22.66.
// Keeps the same geometry as public/icon.svg.
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 96 96"
      className={cn('size-7 shrink-0 rounded-[23.6%] shadow-sm', className)}
    >
      <rect width="96" height="96" rx="22.66" className="fill-primary" />
      <path
        className="fill-primary-foreground"
        d="M36.33 20H59.67A18 18 0 0 1 77.67 38V50A18 18 0 0 1 59.67 68H34L18.33 76V38A18 18 0 0 1 36.33 20Z"
      />
      <path
        d="M29.68 35.34 38.33 44 29.68 52.66"
        fill="none"
        className="stroke-primary"
        strokeWidth="5.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="46.35" y="49.98" width="22.66" height="5.35" rx="2.675" className="fill-primary" />
    </svg>
  )
}

export function Brand({ onClick, label }: { onClick?: () => void; label?: string }) {
  const { t } = useTranslation('home')
  const inner = (
    <>
      <BrandMark />
      <span className="text-sm font-semibold tracking-tight">Remind Me How To Code</span>
    </>
  )
  if (!onClick) return <div className="flex items-center gap-2 max-sm:gap-1.5">{inner}</div>
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 max-sm:gap-1.5 rounded-md px-1 py-0.5 hover:bg-muted"
      aria-label={label ?? t('backHome')}
    >
      {inner}
    </button>
  )
}
