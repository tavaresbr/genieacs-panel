'use client'

import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useTranslation } from '@/contexts/language-context'
import { Icon } from '@/components/ui/icon'

export function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="modern-card min-w-0 p-4 sm:p-5">
      <p className="metric-label">{label}</p>
      <p className="metric-value mt-3 wrap-break-word text-xl text-foreground sm:text-3xl">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** A moldura de um relatório: título, filtros, botão de planilha e o estado de carga. */
export function ReportShell({
  title, description, filters, onExport, exporting, exportError, loading, error, children
}: {
  title: string
  description: string
  filters?: ReactNode
  onExport: () => void
  exporting: boolean
  exportError?: string
  loading: boolean
  error: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="page-shell">
      <div className="page-frame">
        <Link to="/reports" className="mb-2 inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <Icon name="back" size={16} /> {t('reports.back')}
        </Link>
        <header className="page-header">
          <div>
            <h1 className="page-title">{title}</h1>
            <p className="page-description">{description}</p>
          </div>
          <button type="button" className="modern-button-secondary shrink-0" disabled={exporting || loading} onClick={onExport} data-testid="report-export">
            {t('reports.exportCsv')}
          </button>
        </header>
        {filters && <div className="mb-4 flex flex-wrap items-center gap-3">{filters}</div>}
        {exportError && <p className="mb-3 text-sm text-destructive">{exportError}</p>}
        {error ? <p className="text-sm text-destructive">{error}</p>
          : loading ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
            : <div className="grid gap-5">{children}</div>}
      </div>
    </div>
  )
}

export function EmptyRows() {
  const { t } = useTranslation()
  return <p className="modern-card p-5 text-sm text-muted-foreground">{t('reports.empty')}</p>
}
