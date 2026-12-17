'use client'

import { useEffect, useMemo, useState } from 'react'
import type { DelinquencyRange, DelinquencyReport } from '@/lib/api'
import { formatCents } from '@/lib/reports'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'
import { EmptyRows, ReportShell, Tile } from '@/components/reports/report-shell'
import { useReport, useReportExport } from '@/components/reports/use-report'

const RANGES: DelinquencyRange[] = ['1-7', '8-30', '31-60', '60+']
const VISIBLE_ROWS = 200

export function DelinquencyReportView() {
  const { t, intlLocale } = useTranslation()
  const [range, setRange] = useState('')
  const [city, setCity] = useState('')
  const [plan, setPlan] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300)
    return () => clearTimeout(id)
  }, [search])
  const params = useMemo(() => ({ range: range || undefined, city: city || undefined, plan: plan || undefined, q: q || undefined }), [range, city, plan, q])
  const { data, error, loading } = useReport<DelinquencyReport>('delinquency', params)
  const exporter = useReportExport('delinquency', params)
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  // Cidades e planos vêm da resposta inteira (antes dos filtros): guardá-los evita o seletor esvaziar enquanto carrega.
  const [cities, setCities] = useState<string[]>([])
  const [plans, setPlans] = useState<string[]>([])
  useEffect(() => {
    if (!data) return
    setCities(data.summary.cities)
    setPlans(data.summary.plans)
  }, [data])
  const maxRange = data ? Math.max(1, ...RANGES.map((r) => data.summary.byRange[r].count)) : 1

  return (
    <ReportShell
      title={t('reports.item.delinquency')} description={t('reports.item.delinquencyDesc')}
      onExport={() => void exporter.run()} exporting={exporter.exporting} exportError={exporter.error}
      loading={loading && !data} error={error}
      filters={(
        <>
          <select className="modern-input sm:w-56" value={range} onChange={(e) => setRange(e.target.value)} aria-label={t('reports.delinq.byRange')}>
            <option value="">{t('reports.all')}</option>
            {RANGES.map((r) => <option key={r} value={r}>{t(`reports.delinq.range.${r}` as TranslationKey)}</option>)}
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
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            <Tile label={t('reports.tile.open')} value={formatCents(data.summary.openCents)} hint={t('reports.delinq.sourceAsaas')} />
            <Tile label={t('reports.tile.customers')} value={num(data.summary.customers)} />
            <Tile label={t('reports.tile.avgLate')} value={t('reports.tile.days', { count: data.summary.avgDaysLate })} />
          </div>
          {data.sources.sgp && (
            <p className="modern-card p-4 text-sm text-muted-foreground" data-testid="delinquency-coverage">
              {t('reports.delinq.coverage', { checked: num(data.coverage.checked), contracts: num(data.coverage.contracts) })}
            </p>
          )}
          {!data.sources.asaas && !data.sources.sgp && <p className="text-sm text-muted-foreground">{t('reports.delinq.noSources')}</p>}
          <div className="modern-card p-5">
            <h3 className="section-heading">{t('reports.delinq.byRange')}</h3>
            <ul className="mt-3 grid gap-3">
              {RANGES.map((r) => (
                <li key={r}>
                  <div className="flex justify-between text-sm">
                    <span>{t(`reports.delinq.range.${r}` as TranslationKey)}</span>
                    <span className="tabular-nums">{num(data.summary.byRange[r].count)} · {formatCents(data.summary.byRange[r].cents)}</span>
                  </div>
                  <div className="mt-1 h-2 rounded-full bg-[hsl(var(--surface-subtle))]" aria-hidden="true">
                    <div className="h-2 rounded-full bg-[hsl(var(--primary))]" style={{ width: `${(data.summary.byRange[r].count / maxRange) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
          {data.rows.length === 0 ? <EmptyRows /> : (
            <div className="modern-card overflow-x-auto p-4 sm:p-5">
              <table className="w-full min-w-176 text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pe-3 font-medium">{t('reports.col.customer')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.source')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.city')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.plan')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.contract')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.dueDate')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.daysLate')}</th>
                    <th className="py-2 text-right font-medium">{t('reports.col.amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.slice(0, VISIBLE_ROWS).map((r, i) => (
                    <tr key={`${r.source}-${r.contract}-${r.dueDate}-${i}`} className="border-t border-border">
                      <td className="py-2 pe-3 wrap-anywhere">{r.name || '—'}</td>
                      <td className="py-2 pe-3">{r.source === 'asaas' ? t('reports.delinq.sourceAsaas') : t('reports.delinq.sourceSgp')}</td>
                      <td className="py-2 pe-3">{r.city || '—'}</td>
                      <td className="py-2 pe-3">{r.plan || '—'}</td>
                      <td className="py-2 pe-3">{r.contract || '—'}</td>
                      <td className="py-2 pe-3 tabular-nums">{r.dueDate}</td>
                      <td className="py-2 pe-3 tabular-nums font-semibold text-[hsl(var(--status-danger))]">{r.daysLate}</td>
                      <td className="py-2 text-right tabular-nums">{formatCents(r.cents)}</td>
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
