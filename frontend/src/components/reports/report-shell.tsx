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

export type BarItem = { name: string; value: number; text?: string; to?: string; toLabel?: string }

/** Barras horizontais em CSS puro: o nome, o número (ou `text`) e uma barra proporcional ao maior. */
export function BarList({ title, items }: { title: string; items: BarItem[] }) {
  if (items.length === 0) return null
  const max = Math.max(1, ...items.map((i) => i.value))
  return (
    <div className="modern-card p-5">
      <h3 className="section-heading">{title}</h3>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2">
        {items.map((i) => (
          <li key={i.name}>
            <div className="flex justify-between gap-3 text-sm">
              {i.to ? (
                <Link to={i.to} title={i.toLabel} aria-label={i.toLabel} className="wrap-anywhere text-primary hover:underline">{i.name}</Link>
              ) : (
                <span className="wrap-anywhere">{i.name}</span>
              )}
              <span className="tabular-nums">{i.text ?? i.value}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-[hsl(var(--surface-subtle))]" aria-hidden="true">
              <div className="h-2 rounded-full bg-[hsl(var(--primary))]" style={{ width: `${(i.value / max) * 100}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

export type ColumnPoint = { label: string; values: number[]; text: string }
export type ColumnSeries = { name: string; className: string }

/**
 * Colunas verticais em CSS puro, uma por ponto (dia ou mês), com uma ou duas
 * séries lado a lado. `text` é o que o ponto diz ao passar o mouse e ao leitor
 * de tela; os rótulos do eixo aparecem só nas pontas, para não amontoar.
 */
export function ColumnChart({ title, points, series }: { title: string; points: ColumnPoint[]; series: ColumnSeries[] }) {
  if (points.length === 0) return null
  const max = Math.max(1, ...points.flatMap((p) => p.values))
  return (
    <div className="modern-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="section-heading">{title}</h3>
        {series.length > 1 && (
          <ul className="flex gap-3 text-xs text-muted-foreground">
            {series.map((s) => (
              <li key={s.name} className="flex items-center gap-1.5">
                <span className={`inline-block size-2.5 rounded-sm ${s.className}`} aria-hidden="true" />
                {s.name}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-4 flex h-40 items-end gap-px" role="img" aria-label={title}>
        {points.map((p) => (
          <div key={p.label} className="flex h-full min-w-0 flex-1 items-end justify-center gap-px" title={`${p.label}: ${p.text}`}>
            {p.values.map((v, i) => (
              <div
                key={series[i]?.name ?? i}
                className={`min-h-px w-full max-w-4 rounded-t-sm ${series[i]?.className ?? 'bg-primary'}`}
                style={{ height: `${(v / max) * 100}%`, opacity: v === 0 ? 0.25 : 1 }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs tabular-nums text-muted-foreground" aria-hidden="true">
        <span>{points[0].label}</span>
        <span>{points[points.length - 1].label}</span>
      </div>
    </div>
  )
}
