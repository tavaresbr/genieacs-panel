'use client'

import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'

/** "Mostrando 1–25 de 37" e os botões de página. */
export function FinancePagination({ page, pageSize, total, loading, onPage }: {
  page: number
  pageSize: number
  total: number
  loading: boolean
  onPage: (page: number) => void
}) {
  const { t } = useTranslation()
  if (total === 0) return null
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  return (
    <nav className="flex flex-wrap items-center justify-between gap-3" aria-label={t('finance.pagination.aria')}>
      <p className="text-sm text-muted-foreground">
        {t('finance.pagination.range', { from: (page - 1) * pageSize + 1, to: Math.min(page * pageSize, total), total })}
      </p>
      {totalPages > 1 && (
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-start">
          <button type="button" className="modern-button-secondary px-3 sm:px-4" disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>
            <Icon name="chevron-left" size={17} /> {t('finance.pagination.previous')}
          </button>
          <span className="px-1 text-center text-sm text-muted-foreground">{t('finance.pagination.pageOf', { page, totalPages })}</span>
          <button type="button" className="modern-button-secondary px-3 sm:px-4" disabled={loading || page >= totalPages} onClick={() => onPage(page + 1)}>
            {t('finance.pagination.next')} <Icon name="chevron-right" size={17} />
          </button>
        </div>
      )}
    </nav>
  )
}
