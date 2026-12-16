'use client'

import { useEffect, useMemo, useState } from 'react'
import type { CustomerBaseReport } from '@/lib/api'
import { useTranslation } from '@/contexts/language-context'
import { EmptyRows, ReportShell, Tile } from '@/components/reports/report-shell'
import { useReport, useReportExport } from '@/components/reports/use-report'

/** Quantas linhas a tabela desenha; a planilha leva todas. */
const VISIBLE_ROWS = 200

export function CustomersReportView() {
  const { t, intlLocale } = useTranslation()
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300)
    return () => clearTimeout(id)
  }, [search])
  const params = useMemo(() => ({ status: status || undefined, q: q || undefined }), [status, q])
  const { data, error, loading } = useReport<CustomerBaseReport>('customers', params)
  const exporter = useReportExport('customers', params)
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  // As situações vêm da própria resposta sem filtro de situação; guardá-las evita o seletor encolher ao filtrar.
  const [statuses, setStatuses] = useState<string[]>([])
  useEffect(() => {
    if (data && !status) setStatuses(Object.keys(data.summary.byStatus))
  }, [data, status])

  return (
    <ReportShell
      title={t('reports.item.customers')} description={t('reports.item.customersDesc')}
      onExport={() => void exporter.run()} exporting={exporter.exporting} exportError={exporter.error}
      loading={loading && !data} error={error}
      filters={(
        <>
          <select className="modern-input sm:w-56" value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t('reports.customers.status')}>
            <option value="">{t('reports.all')}</option>
            {statuses.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <input className="modern-input sm:w-72" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('reports.search')} aria-label={t('reports.search')} />
        </>
      )}
    >
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <Tile label={t('reports.tile.total')} value={num(data.summary.total)} />
            {Object.entries(data.summary.byStatus).slice(0, 3).map(([name, count]) => (
              <Tile key={name} label={name} value={num(count)} />
            ))}
          </div>
          {data.summary.byPlan.length > 0 && (
            <div className="modern-card p-5">
              <h3 className="section-heading">{t('reports.customers.byPlan')}</h3>
              <ul className="mt-3 grid gap-1 text-sm sm:grid-cols-2">
                {data.summary.byPlan.slice(0, 10).map((p) => (
                  <li key={p.plan} className="flex justify-between gap-3"><span className="wrap-anywhere">{p.plan}</span><span className="tabular-nums">{num(p.count)}</span></li>
                ))}
              </ul>
            </div>
          )}
          {data.rows.length === 0 ? <EmptyRows /> : (
            <div className="modern-card overflow-x-auto p-4 sm:p-5">
              <table className="w-full min-w-176 text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pe-3 font-medium">{t('reports.col.contract')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.customer')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.status')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.plan')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.city')}</th>
                    <th className="py-2 font-medium">{t('reports.col.login')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, VISIBLE_ROWS).map((r, i) => (
                    <tr key={`${r.contract}-${i}`} className="border-t border-border">
                      <td className="py-2 pe-3">{r.contract || '—'}</td>
                      <td className="py-2 pe-3 wrap-anywhere">{r.name}</td>
                      <td className="py-2 pe-3">{r.status}</td>
                      <td className="py-2 pe-3">{r.plan}</td>
                      <td className="py-2 pe-3">{r.city}</td>
                      <td className="py-2 wrap-anywhere text-muted-foreground">{r.login}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.rows.length > VISIBLE_ROWS && (
                <p className="mt-3 text-xs text-muted-foreground">{num(VISIBLE_ROWS)} / {num(data.rows.length)} — CSV</p>
              )}
            </div>
          )}
        </>
      )}
    </ReportShell>
  )
}
