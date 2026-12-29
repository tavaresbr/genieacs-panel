'use client'

import type { ReactNode } from 'react'
import type {
  ChurnReport, DunningReport, ForecastReport, LinkGapKind, LinkGapsReport, ModelsReport, OfflineReport, OutagesReport, ReceiptsReport, ServiceSatisfactionReport, SwapsReport
} from '@/lib/api'
import { Link } from 'react-router'
import { useTranslation } from '@/contexts/language-context'
import { modelDevicesPath } from '@/lib/device-filters'
import { formatCents } from '@/lib/reports'
import { BarList, ColumnChart } from '@/components/reports/report-shell'
import { fillDays } from '@/components/reports/series'
import { TableReport, type ParamSelect } from '@/components/reports/table-report'

/** Variação de um número contra `previous` (só existe com a comparação ligada). */
const dl = (cur: number, prev: number | undefined, prevText: string, lowerIsBetter?: boolean) =>
  (prev === undefined ? undefined : { cur, prev, prevText, lowerIsBetter })

const dash = (v: string) => v || '—'

/** `AAAA-MM-DD` como `DD/MM/AAAA`, sem passar por Date: o fuso não pode mover o dia. */
const plainDay = (v: string) => v.split('-').reverse().join('/')

/** Lista de barras para os blocos de motivos, pontos mais frequentes, formas de pagamento e notas. */
function TopList({ title, items }: { title: string; items: { name: string; count: number; text?: string }[] }): ReactNode {
  return <BarList title={title} items={items.map((i) => ({ name: i.name, value: i.count, text: i.text }))} />
}

export function OfflineReportView() {
  const { t, intlLocale, formatDateTime } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const days: ParamSelect = {
    name: 'days', label: t('reports.offline.threshold', { count: 7 }), def: '7',
    options: [1, 3, 7, 15, 30, 90].map((n) => ({ value: String(n), label: t('reports.offline.threshold', { count: n }) }))
  }
  return (
    <TableReport<OfflineReport, OfflineReport['rows'][number]>
      slug="offline" title={t('reports.item.offline')} description={t('reports.item.offlineDesc')} selects={[days]}
      tiles={(d) => [
        { label: t('reports.tile.total'), value: num(d.summary.total) },
        { label: t('reports.tile.neverSeen'), value: num(d.summary.neverSeen) },
        { label: t('reports.tile.over30'), value: num(d.summary.over30) }
      ]}
      columns={[
        { label: 'reports.col.serial', render: (r) => r.serial },
        { label: 'reports.col.model', render: (r) => dash(r.model) },
        { label: 'reports.col.pppoe', render: (r) => dash(r.pppoe) },
        { label: 'reports.col.lastContact', render: (r) => (r.lastInform ? formatDateTime(r.lastInform) : t('reports.offline.neverSeen')) },
        { label: 'reports.col.daysOffline', className: 'tabular-nums font-semibold', render: (r) => (r.daysOffline === null ? '—' : num(r.daysOffline)) }
      ]}
    />
  )
}

export function ModelsReportView() {
  const { t, intlLocale } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  return (
    <TableReport<ModelsReport, ModelsReport['rows'][number]>
      slug="models" title={t('reports.item.models')} description={t('reports.models.hint')}
      tiles={(d) => [
        { label: t('reports.tile.total'), value: num(d.summary.total) },
        { label: t('reports.tile.models'), value: num(d.summary.models) },
        { label: t('reports.tile.divergent'), value: num(d.summary.divergent) }
      ]}
      columns={[
        { label: 'reports.col.manufacturer', render: (r) => dash(r.manufacturer) },
        { label: 'reports.col.model', render: (r) => r.model },
        {
          label: 'reports.col.firmware',
          render: (r) => (
            <Link to={modelDevicesPath(r)} title={t('reports.models.viewDevices')} className="font-medium text-primary underline-offset-2 hover:underline">{r.firmware}</Link>
          )
        },
        {
          label: 'reports.col.count',
          className: 'tabular-nums',
          render: (r) => (
            <Link to={modelDevicesPath(r)} title={t('reports.models.viewDevices')} className="font-medium text-primary underline-offset-2 hover:underline">{num(r.count)}</Link>
          )
        },
        {
          label: 'reports.col.status',
          render: (r) => (r.dominant ? t('reports.models.dominant') : <span className="font-semibold text-[hsl(var(--status-danger))]">{t('reports.models.divergent')}</span>)
        }
      ]}
    />
  )
}

export function SwapsReportView() {
  const { t, intlLocale, formatDateTime } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const days: ParamSelect = {
    name: 'days', label: t('reports.period.days', { count: 90 }), def: '90',
    options: [30, 90, 180, 365].map((n) => ({ value: String(n), label: t('reports.period.days', { count: n }) }))
  }
  return (
    <TableReport<SwapsReport, SwapsReport['rows'][number]>
      slug="swaps" title={t('reports.item.swaps')} description={t('reports.item.swapsDesc')} selects={[days]}
      tiles={(d) => [
        { label: t('reports.tile.total'), value: num(d.summary.total) },
        { label: t('reports.tile.flapping'), value: num(d.summary.flapping) },
        { label: t('reports.tile.openSwaps'), value: num(d.summary.open) }
      ]}
      columns={[
        { label: 'reports.col.when', className: 'whitespace-nowrap', render: (r) => (r.occurredAt ? formatDateTime(r.occurredAt) : '—') },
        { label: 'reports.col.customerId', render: (r) => dash(r.customerId) },
        { label: 'reports.col.pppoe', render: (r) => dash(r.pppoe) },
        { label: 'reports.col.previous', render: (r) => r.previousDeviceId },
        { label: 'reports.col.new', render: (r) => r.deviceId },
        { label: 'reports.col.flapping', render: (r) => (r.flapping ? `${t('reports.yes')} (${r.repeatCount}×)` : t('reports.no')) }
      ]}
    />
  )
}

export function NoDeviceReportView() {
  const { t, intlLocale } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const kind: ParamSelect = {
    name: 'kind', label: t('reports.gaps.kind'), def: '',
    options: [
      { value: '', label: t('reports.all') },
      { value: 'noDevice', label: t('reports.gaps.noDevice') },
      { value: 'inactiveWithDevice', label: t('reports.gaps.inactive') }
    ]
  }
  const kindLabel = (k: LinkGapKind) => (k === 'noDevice' ? t('reports.gaps.noDevice') : t('reports.gaps.inactive'))
  return (
    <TableReport<LinkGapsReport, LinkGapsReport['rows'][number]>
      slug="no-device" title={t('reports.item.noDevice')} description={t('reports.item.noDeviceDesc')} selects={[kind]}
      tiles={(d) => [
        { label: t('reports.gaps.noDevice'), value: num(d.summary.noDevice) },
        { label: t('reports.gaps.inactive'), value: num(d.summary.inactiveWithDevice) }
      ]}
      columns={[
        { label: 'reports.col.case', render: (r) => kindLabel(r.kind) },
        { label: 'reports.col.contract', render: (r) => r.contract },
        { label: 'reports.col.customer', render: (r) => dash(r.name) },
        { label: 'reports.col.status', render: (r) => dash(r.status) },
        { label: 'reports.col.plan', render: (r) => dash(r.plan) },
        { label: 'reports.col.device', render: (r) => dash(r.deviceId) }
      ]}
    />
  )
}

export function ChurnReportView() {
  const { t, intlLocale } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const months: ParamSelect = {
    name: 'months', label: t('reports.period.months', { count: 12 }), def: '12',
    options: [3, 6, 12, 24, 36].map((n) => ({ value: String(n), label: t('reports.period.months', { count: n }) }))
  }
  return (
    <TableReport<ChurnReport, ChurnReport['rows'][number]>
      slug="churn" title={t('reports.item.churn')} description={t('reports.item.churnDesc')} selects={[months]} compare
      tiles={(d) => [
        { label: t('reports.tile.added'), value: num(d.summary.added), delta: dl(d.summary.added, d.previous?.added, num(d.previous?.added ?? 0)) },
        { label: t('reports.tile.cancelled'), value: num(d.summary.cancelled), delta: dl(d.summary.cancelled, d.previous?.cancelled, num(d.previous?.cancelled ?? 0), true) },
        { label: t('reports.tile.net'), value: num(d.summary.net), delta: dl(d.summary.net, d.previous?.net, num(d.previous?.net ?? 0)) }
      ]}
      extra={(d) => (
        <>
          {d.previous && (
            <p className="modern-card p-4 text-sm text-muted-foreground">{t('reports.churn.partialMonth')}</p>
          )}
          {d.summary.unreadable > 0 && (
            <p className="modern-card p-4 text-sm text-muted-foreground">{t('reports.churn.unreadable', { count: num(d.summary.unreadable) })}</p>
          )}
          <ColumnChart
            title={t('reports.chart.churn')}
            series={[{ name: t('reports.tile.added'), className: 'bg-[hsl(var(--status-success))]' }, { name: t('reports.tile.cancelled'), className: 'bg-[hsl(var(--status-danger))]' }]}
            points={d.rows.map((r) => ({ label: r.month, values: [r.added, r.cancelled], text: `+${num(r.added)} / −${num(r.cancelled)}` }))}
          />
          <TopList title={t('reports.churn.byReason')} items={d.summary.byReason.map((r) => ({ name: r.reason, count: r.count }))} />
        </>
      )}
      columns={[
        { label: 'reports.col.month', className: 'tabular-nums', render: (r) => r.month },
        { label: 'reports.col.added', className: 'tabular-nums', render: (r) => num(r.added) },
        { label: 'reports.col.cancelled', className: 'tabular-nums', render: (r) => num(r.cancelled) },
        { label: 'reports.col.net', className: 'tabular-nums font-semibold', render: (r) => num(r.net) }
      ]}
    />
  )
}

export function OutagesReportView() {
  const { t, intlLocale, formatDateTime } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const days: ParamSelect = {
    name: 'days', label: t('reports.period.days', { count: 30 }), def: '30',
    options: [7, 30, 90, 180, 365].map((n) => ({ value: String(n), label: t('reports.period.days', { count: n }) }))
  }
  return (
    <TableReport<OutagesReport, OutagesReport['rows'][number]>
      slug="outages" title={t('reports.item.outages')} description={t('reports.item.outagesDesc')} selects={[days]} compare
      tiles={(d) => [
        { label: t('reports.tile.outages'), value: num(d.summary.total), delta: dl(d.summary.total, d.previous?.total, num(d.previous?.total ?? 0), true) },
        { label: t('reports.tile.outagesOpen'), value: num(d.summary.open) },
        { label: t('reports.tile.avgMinutes'), value: t('reports.tile.minutes', { count: num(d.summary.avgMinutes) }), delta: dl(d.summary.avgMinutes, d.previous?.avgMinutes, t('reports.tile.minutes', { count: num(d.previous?.avgMinutes ?? 0) }), true) },
        { label: t('reports.tile.affected'), value: num(d.summary.devices), delta: dl(d.summary.devices, d.previous?.devices, num(d.previous?.devices ?? 0), true) }
      ]}
      extra={(d) => (
        <>
          <ColumnChart
            title={t('reports.chart.outages')}
            series={[{ name: t('reports.tile.outages'), className: 'bg-[hsl(var(--status-danger))]' }]}
            points={d.summary.daily.map((x) => ({ label: plainDay(x.date), values: [x.count], text: num(x.count) }))}
          />
          <TopList title={t('reports.outages.byNode')} items={d.summary.byNode.map((n) => ({ name: n.node, count: n.count }))} />
        </>
      )}
      columns={[
        { label: 'reports.col.start', className: 'whitespace-nowrap', render: (r) => formatDateTime(r.startedAt) },
        { label: 'reports.col.end', className: 'whitespace-nowrap', render: (r) => (r.resolvedAt ? formatDateTime(r.resolvedAt) : '—') },
        { label: 'reports.col.node', render: (r) => r.node },
        { label: 'reports.col.status', render: (r) => (r.open ? t('reports.outages.inProgress') : t('reports.outages.resolved')) },
        { label: 'reports.col.minutes', className: 'tabular-nums', render: (r) => (r.minutes === null ? '—' : num(r.minutes)) },
        { label: 'reports.col.affected', className: 'tabular-nums', render: (r) => num(r.devices) }
      ]}
    />
  )
}

export function DunningReportView() {
  const { t, intlLocale } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const days: ParamSelect = {
    name: 'days', label: t('reports.period.days', { count: 90 }), def: '90',
    options: [30, 90, 180, 365].map((n) => ({ value: String(n), label: t('reports.period.days', { count: n }) }))
  }
  return (
    <TableReport<DunningReport, DunningReport['rows'][number]>
      slug="dunning" title={t('reports.item.dunning')} description={t('reports.dunning.hint')} selects={[days]} compare
      tiles={(d) => [
        { label: t('reports.tile.sent'), value: num(d.summary.sent), delta: dl(d.summary.sent, d.previous?.sent, num(d.previous?.sent ?? 0)) },
        { label: t('reports.tile.paidAfter'), value: num(d.summary.paid), delta: dl(d.summary.paid, d.previous?.paid, num(d.previous?.paid ?? 0)) },
        { label: t('reports.tile.rate'), value: `${num(d.summary.ratePct)}%`, delta: dl(d.summary.ratePct, d.previous?.ratePct, `${num(d.previous?.ratePct ?? 0)}%`) },
        { label: t('reports.col.skipped'), value: num(d.summary.skipped) }
      ]}
      columns={[
        { label: 'reports.col.step', render: (r) => (r.kind === 'thanks' ? t('reports.dunning.thanks') : r.step) },
        { label: 'reports.col.sent', className: 'tabular-nums', render: (r) => num(r.sent) },
        { label: 'reports.col.paidAfter', className: 'tabular-nums', render: (r) => (r.kind === 'thanks' ? '—' : num(r.paid)) },
        { label: 'reports.col.rate', className: 'tabular-nums font-semibold', render: (r) => (r.ratePct === null ? '—' : `${num(r.ratePct)}%`) },
        { label: 'reports.col.skipped', className: 'tabular-nums', render: (r) => num(r.skipped) }
      ]}
      extra={(d) => (d.summary.paidCents > 0
        ? <p className="modern-card p-4 text-sm text-muted-foreground">{t('reports.tile.paidAfter')}: {formatCents(d.summary.paidCents)}</p>
        : null)}
    />
  )
}

export function SatisfactionReportView() {
  const { t, intlLocale } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const days: ParamSelect = {
    name: 'days', label: t('reports.period.days', { count: 90 }), def: '90',
    options: [30, 90, 180, 365].map((n) => ({ value: String(n), label: t('reports.period.days', { count: n }) }))
  }
  return (
    <TableReport<ServiceSatisfactionReport, ServiceSatisfactionReport['rows'][number]>
      slug="satisfaction" title={t('reports.item.satisfaction')} description={t('reports.item.satisfactionDesc')} selects={[days]} compare
      tiles={(d) => [
        { label: t('reports.tile.asked'), value: num(d.summary.asked) },
        { label: t('reports.tile.answered'), value: num(d.summary.answered), delta: dl(d.summary.answered, d.previous?.answered, num(d.previous?.answered ?? 0)) },
        { label: t('reports.tile.responseRate'), value: `${num(d.summary.responsePct)}%` },
        { label: t('reports.tile.avgScore'), value: num(d.summary.avg), delta: dl(d.summary.avg, d.previous?.avg, num(d.previous?.avg ?? 0)) }
      ]}
      extra={(d) => <TopList title={t('reports.satisfaction.distribution')} items={d.summary.distribution.map((x) => ({ name: '★'.repeat(x.score), count: x.count }))} />}
      columns={[
        { label: 'reports.col.agent', render: (r) => dash(r.agent) },
        { label: 'reports.col.answers', className: 'tabular-nums', render: (r) => num(r.answered) },
        { label: 'reports.col.avgScore', className: 'tabular-nums font-semibold', render: (r) => num(r.avg) },
        { label: 'reports.col.comments', className: 'tabular-nums', render: (r) => num(r.comments) }
      ]}
    />
  )
}

export function ReceiptsReportView() {
  const { t, intlLocale } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const days: ParamSelect = {
    name: 'days', label: t('reports.period.days', { count: 30 }), def: '30',
    options: [7, 30, 90, 180, 365].map((n) => ({ value: String(n), label: t('reports.period.days', { count: n }) }))
  }
  return (
    <TableReport<ReceiptsReport, ReceiptsReport['rows'][number]>
      slug="receipts" title={t('reports.item.receipts')} description={t('reports.item.receiptsDesc')} selects={[days]} compare
      tiles={(d) => [
        { label: t('reports.tile.received'), value: formatCents(d.summary.totalCents), delta: dl(d.summary.totalCents, d.previous?.totalCents, formatCents(d.previous?.totalCents ?? 0)) },
        { label: t('reports.tile.payments'), value: num(d.summary.count), delta: dl(d.summary.count, d.previous?.count, num(d.previous?.count ?? 0)) },
        { label: t('reports.tile.ticket'), value: formatCents(d.summary.avgCents), delta: dl(d.summary.avgCents, d.previous?.avgCents, formatCents(d.previous?.avgCents ?? 0)) }
      ]}
      extra={(d) => (
        <>
          {d.summary.truncated && (
            <p role="alert" className="modern-card p-4 text-sm font-semibold text-[hsl(var(--status-danger))]">{t('reports.receipts.truncated')}</p>
          )}
          {d.summary.firstPayment && (
            <p className="modern-card p-4 text-sm text-muted-foreground">{t('reports.receipts.since', { date: plainDay(d.summary.firstPayment) })}</p>
          )}
          {d.summary.sgp.count > 0 && (
            <p className="modern-card p-4 text-sm text-muted-foreground">
              {t('reports.receipts.sgp', { count: num(d.summary.sgp.count), withAmount: num(d.summary.sgp.withAmount), total: formatCents(d.summary.sgp.totalCents) })}
            </p>
          )}
          {(d.summary.sgp.partial || d.previous?.sgp?.partial) && d.summary.sgp.coveredSince && (
            <p role="note" className="modern-card p-4 text-sm text-muted-foreground">{t('reports.receipts.sgpPartial', { date: plainDay(d.summary.sgp.coveredSince) })}</p>
          )}
          <ColumnChart
            title={t('reports.chart.receipts')}
            series={[{ name: t('reports.tile.received'), className: 'bg-[hsl(var(--primary))]' }]}
            points={fillDays(d.summary.period.from, d.summary.period.to, new Map(d.rows.map((r) => [r.date, r.totalCents]))).map((x) => ({ label: plainDay(x.date), values: [x.value], text: formatCents(x.value) }))}
          />
          <TopList title={t('reports.receipts.byType')} items={d.summary.byType.map((x) => ({ name: x.type, count: x.cents, text: formatCents(x.cents) }))} />
        </>
      )}
      columns={[
        { label: 'reports.col.date', className: 'tabular-nums', render: (r) => plainDay(r.date) },
        { label: 'reports.col.payments', className: 'tabular-nums', render: (r) => num(r.count) },
        { label: 'reports.col.total', className: 'tabular-nums font-semibold', render: (r) => formatCents(r.totalCents) },
        { label: 'reports.col.sgpPayments', className: 'tabular-nums', render: (r) => num(r.sgpCount) },
        { label: 'reports.col.sgpTotal', className: 'tabular-nums', render: (r) => (r.sgpTotalCents ? formatCents(r.sgpTotalCents) : '—') }
      ]}
    />
  )
}

export function ForecastReportView() {
  const { t, intlLocale } = useTranslation()
  const num = (n: number) => new Intl.NumberFormat(intlLocale).format(n)
  const label = (m: string) => (m === 'overdue' ? t('reports.forecast.overdue') : m === 'noDate' ? t('reports.forecast.noDate') : m)
  return (
    <TableReport<ForecastReport, ForecastReport['rows'][number]>
      slug="forecast" title={t('reports.item.forecast')} description={t('reports.item.forecastDesc')}
      tiles={(d) => [
        { label: t('reports.tile.openTotal'), value: formatCents(d.summary.totalCents) },
        { label: t('reports.tile.overdue'), value: formatCents(d.summary.overdueCents) },
        { label: t('reports.tile.next30'), value: formatCents(d.summary.next30Cents) },
        { label: t('reports.tile.sgpOpen'), value: num(d.summary.sgp.contracts) }
      ]}
      extra={(d) => (
        <p role="note" className="modern-card p-4 text-sm text-muted-foreground">
          {t('reports.forecast.sgpNote', { overdue: num(d.summary.sgp.overdue), next30: num(d.summary.sgp.next30), checked: num(d.summary.sgp.checked), total: num(d.summary.sgp.totalContracts) })}
        </p>
      )}
      columns={[
        { label: 'reports.col.dueMonth', render: (r) => label(r.month) },
        { label: 'reports.col.charges', className: 'tabular-nums', render: (r) => num(r.count) },
        { label: 'reports.col.total', className: 'tabular-nums font-semibold', render: (r) => formatCents(r.totalCents) },
        { label: 'reports.col.sgpContracts', className: 'tabular-nums', render: (r) => (r.sgpContracts ? num(r.sgpContracts) : '—') }
      ]}
    />
  )
}
