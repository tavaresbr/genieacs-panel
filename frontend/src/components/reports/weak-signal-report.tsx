'use client'

import { useMemo, useState } from 'react'
import type { WeakSignalReport } from '@/lib/api'
import { useTranslation } from '@/contexts/language-context'
import { EmptyRows, ReportShell, Tile } from '@/components/reports/report-shell'
import { useReport, useReportExport } from '@/components/reports/use-report'

export function WeakSignalReportView() {
  const { t, intlLocale, formatDateTime } = useTranslation()
  const [poor, setPoor] = useState(false)
  const params = useMemo(() => ({ bucket: poor ? 'poor' : undefined }), [poor])
  const { data, error, loading } = useReport<WeakSignalReport>('weak-signal', params)
  const exporter = useReportExport('weak-signal', params)
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)

  return (
    <ReportShell
      title={t('reports.item.weakSignal')} description={t('reports.weak.hint')}
      onExport={() => void exporter.run()} exporting={exporter.exporting} exportError={exporter.error}
      loading={loading} error={error}
      filters={(
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={poor} onChange={(e) => setPoor(e.target.checked)} />
          {t('reports.weak.includePoor')}
        </label>
      )}
    >
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
            <Tile label={t('reports.tile.total')} value={num(data.summary.total)} />
            <Tile label={t('reports.tile.danger')} value={num(data.summary.danger)} />
            <Tile label={t('reports.tile.poor')} value={num(data.summary.poor)} />
          </div>
          {data.rows.length === 0 ? <EmptyRows /> : (
            <div className="modern-card overflow-x-auto p-4 sm:p-5">
              <table className="w-full min-w-160 text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pe-3 font-medium">{t('reports.col.serial')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.model')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.pppoe')}</th>
                    <th className="py-2 pe-3 font-medium">{t('reports.col.rx')}</th>
                    <th className="py-2 font-medium">{t('reports.col.lastContact')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.serial + r.pppoe} className="border-t border-border">
                      <td className="py-2 pe-3 wrap-anywhere">{r.serial}</td>
                      <td className="py-2 pe-3">{r.model}</td>
                      <td className="py-2 pe-3 wrap-anywhere">{r.pppoe || '—'}</td>
                      <td className="py-2 pe-3 tabular-nums font-semibold text-[hsl(var(--status-danger))]">{r.rxPower.toLocaleString(intlLocale)}</td>
                      <td className="py-2 text-muted-foreground">{r.lastInform ? formatDateTime(r.lastInform) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </ReportShell>
  )
}
