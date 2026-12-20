'use client'

import { useEffect, useMemo, useState } from 'react'
import type { CustomerBaseReport } from '@/lib/api'
import { useTranslation } from '@/contexts/language-context'
import { contactsByCityPath } from '@/lib/contacts-city'
import { BarList, EmptyRows, ReportShell, Tile } from '@/components/reports/report-shell'
import { useReport, useReportExport } from '@/components/reports/use-report'

/** Quantas linhas a tabela desenha; a planilha leva todas. */
const VISIBLE_ROWS = 200

export function CustomersReportView() {
  const { t, intlLocale } = useTranslation()
  const [status, setStatus] = useState('')
  const [city, setCity] = useState('')
  const [plan, setPlan] = useState('')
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
  const [cities, setCities] = useState<string[]>([])
  const [plans, setPlans] = useState<string[]>([])
  useEffect(() => {
    if (!data) return
    if (!status) setStatuses(Object.keys(data.summary.byStatus))
    if (!city) setCities(data.summary.byCity.map((c) => c.city).filter((c) => c !== '—').sort((a, b) => a.localeCompare(b)))
    if (!plan) setPlans(data.summary.byPlan.map((p) => p.plan).filter((p) => p !== '—').sort((a, b) => a.localeCompare(b)))
  }, [data, status, city, plan])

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
          <select className="modern-input sm:w-48" value={city} onChange={(e) => setCity(e.target.value)} aria-label={t('reports.col.city')}>
            <option value="">{t('reports.customers.allCities')}</option>
            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select className="modern-input sm:w-48" value={plan} onChange={(e) => setPlan(e.target.value)} aria-label={t('reports.col.plan')}>
            <option value="">{t('reports.customers.allPlans')}</option>
            {plans.map((p) => <option key={p} value={p}>{p}</option>)}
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
          <BarList title={t('reports.customers.byPlan')} items={data.summary.byPlan.slice(0, 10).map((p) => ({ name: p.plan, value: p.count, text: num(p.count) }))} />
          <BarList title={t('reports.customers.byCity')} items={data.summary.byCity.slice(0, 10).map((c) => ({ name: c.city, value: c.count, text: num(c.count), ...(c.city && c.city !== '—' ? { to: contactsByCityPath(c.city), toLabel: t('reports.customers.viewContacts', { city: c.city }) } : {}) }))} />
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
