'use client'

import { useTranslation } from '@/contexts/language-context'
import { statusBadge, type FinanceKind, type FinanceStatus } from '@/lib/finance'

/** A etiqueta colorida da situação de uma conta. */
export function FinanceStatusBadge({ status, kind }: { status: FinanceStatus; kind: FinanceKind }) {
  const { t } = useTranslation()
  const badge = statusBadge(status, kind)
  return (
    <span className={`${badge.className} whitespace-nowrap`}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {t(badge.labelKey)}
    </span>
  )
}
