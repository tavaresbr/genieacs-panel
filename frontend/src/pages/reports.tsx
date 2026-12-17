'use client'

import type { ReactNode } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { groupReports, reportBySlug, reportDescriptionKey, reportLabelKey, type ReportEntry } from '@/lib/reports'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'
import { CustomersReportView } from '@/components/reports/customers-report'
import { DelinquencyReportView } from '@/components/reports/delinquency-report'
import { SchedulePanel } from '@/components/reports/schedule-panel'
import { WeakSignalReportView } from '@/components/reports/weak-signal-report'
import {
  ChurnReportView, DunningReportView, ForecastReportView, ModelsReportView, NoDeviceReportView, OfflineReportView, OutagesReportView, ReceiptsReportView, SatisfactionReportView, SwapsReportView
} from '@/components/reports/stage-two-reports'

/** O que abre em `/reports/<slug>`. */
const VIEWS: Record<string, () => ReactNode> = {
  customers: CustomersReportView,
  delinquency: DelinquencyReportView,
  'weak-signal': WeakSignalReportView,
  offline: OfflineReportView,
  models: ModelsReportView,
  swaps: SwapsReportView,
  'no-device': NoDeviceReportView,
  churn: ChurnReportView,
  outages: OutagesReportView,
  dunning: DunningReportView,
  satisfaction: SatisfactionReportView,
  receipts: ReceiptsReportView,
  forecast: ForecastReportView
}

function ReportCard({ report }: { report: ReportEntry }) {
  const { t } = useTranslation()
  const to = report.href ?? (report.slug ? `/reports/${report.slug}` : null)
  const body = (
    <>
      <span className="flex items-start justify-between gap-2">
        <b className="font-semibold">{t(reportLabelKey(report.id))}</b>
        {!report.available && <span className="shrink-0 rounded-md bg-[hsl(var(--surface-subtle))] px-1.5 py-0.5 text-[0.65rem] text-muted-foreground">{t('reports.soon')}</span>}
      </span>
      <span className="mt-1 block text-sm text-muted-foreground">{t(reportDescriptionKey(report.id))}</span>
    </>
  )
  if (!report.available || !to) {
    return <div className="modern-card p-4 opacity-70" data-testid={`report-${report.id}`} aria-disabled="true">{body}</div>
  }
  return <Link to={to} className="modern-card block p-4 transition-colors hover:border-primary" data-testid={`report-${report.id}`}>{body}</Link>
}

/** `/reports`: o catálogo. `/reports/:id`: o relatório. */
export default function ReportsPage() {
  const { t } = useTranslation()
  const { id } = useParams()

  if (id) {
    const report = reportBySlug(id)
    if (!report) return <Navigate to="/reports" replace />
    const View = report.slug ? VIEWS[report.slug] : undefined
    return View ? <View /> : <Navigate to="/reports" replace />
  }

  return (
    <div className="page-shell">
      <div className="page-frame">
        <header className="page-header">
          <div>
            <h1 className="page-title">{t('reports.title')}</h1>
            <p className="page-description">{t('reports.subtitle')}</p>
          </div>
        </header>
        <div className="grid gap-8">
          {groupReports().map(({ group, items }) => (
            <section key={group}>
              <h2 className="metric-label mb-3">{t(`reports.group.${group}` as TranslationKey)}</h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {items.map((report) => <ReportCard key={report.id} report={report} />)}
              </div>
            </section>
          ))}
        </div>
        <SchedulePanel />
      </div>
    </div>
  )
}
