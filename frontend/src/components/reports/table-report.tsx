'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'
import { EmptyRows, ReportShell, Tile } from '@/components/reports/report-shell'
import { formatDelta, type Delta } from '@/components/reports/delta'
import { useReport, useReportExport } from '@/components/reports/use-report'

/** Quantas linhas a tabela desenha; a planilha leva todas. */
const VISIBLE_ROWS = 200

export type TableColumn<R> = { label: TranslationKey; render: (row: R) => ReactNode; className?: string }
export type ReportTile = { label: string; value: string; delta?: Delta }
export type ParamSelect = { name: string; label: string; options: { value: string; label: string }[]; def: string }

/**
 * Um relatório em tabela: seletores de parâmetro, cartões de resumo, um bloco
 * extra opcional e as linhas. Os seis da etapa 2 só diferem nisso.
 */
export function TableReport<D extends { rows: R[] }, R>({
  slug, title, description, selects = [], tiles, columns, extra, compare = false
}: {
  slug: string
  title: string
  description: string
  selects?: ParamSelect[]
  tiles: (data: D) => ReportTile[]
  columns: TableColumn<R>[]
  extra?: (data: D) => ReactNode
  /** Oferece a caixa "comparar com o período anterior" (o backend devolve `previous`). */
  compare?: boolean
}) {
  const { t } = useTranslation()
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(selects.map((s) => [s.name, s.def])))
  const [comparing, setComparing] = useState(false)
  const params = useMemo(() => (compare && comparing ? { ...values, compare: '1' } : values), [values, compare, comparing])
  const { data, error, loading } = useReport<D>(slug, params)
  const exporter = useReportExport(slug, params)

  const deltaLabels = { vs: t('reports.compare.vs'), same: t('reports.compare.same'), fresh: t('reports.compare.new') }
  const previous = compare && comparing && !!(data as { previous?: unknown } | null)?.previous

  return (
    <ReportShell
      title={title} description={description}
      onExport={() => void exporter.run()} exporting={exporter.exporting} exportError={exporter.error}
      loading={loading && !data} error={error}
      filters={selects.map((s) => (
        <select
          key={s.name} className="modern-input sm:w-60" value={values[s.name]} aria-label={s.label}
          onChange={(e) => setValues((v) => ({ ...v, [s.name]: e.target.value }))}
        >
          {s.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )).concat(compare ? [(
        <label key="compare" className="flex items-center gap-2 text-sm text-foreground">
          <input type="checkbox" checked={comparing} onChange={(e) => setComparing(e.target.checked)} />
          {t('reports.compare.label')}
        </label>
      )] : [])}
    >
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            {tiles(data).map((tile) => (
              <Tile
                key={tile.label} label={tile.label} value={tile.value}
                hint={previous && tile.delta ? formatDelta(tile.delta, deltaLabels) : undefined}
              />
            ))}
          </div>
          {extra?.(data)}
          {data.rows.length === 0 ? <EmptyRows /> : (
            <div className="modern-card overflow-x-auto p-4 sm:p-5">
              <table className="w-full min-w-176 text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                    {columns.map((c) => <th key={c.label} className="py-2 pe-3 font-medium">{t(c.label)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, VISIBLE_ROWS).map((row, i) => (
                    <tr key={i} className="border-t border-border">
                      {columns.map((c) => <td key={c.label} className={`py-2 pe-3 ${c.className ?? 'wrap-anywhere'}`}>{c.render(row)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.rows.length > VISIBLE_ROWS && (
                <p className="mt-3 text-xs text-muted-foreground">{VISIBLE_ROWS} / {data.rows.length} — CSV</p>
              )}
            </div>
          )}
        </>
      )}
    </ReportShell>
  )
}
