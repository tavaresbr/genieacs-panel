'use client'

import { useCallback, useEffect, useState } from 'react'
import { reportsAPI, type ReportFrequency, type ReportSchedulesPayload } from '@/lib/api'
import { REPORTS, reportLabelKey } from '@/lib/reports'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'

const AGENDAVEIS = REPORTS.filter((r) => r.available && r.slug)

/** "Enviar por e-mail": os relatórios agendados do provedor, com o formulário para criar mais. */
export function SchedulePanel() {
  const { t, intlLocale } = useTranslation()
  const [data, setData] = useState<ReportSchedulesPayload | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState(AGENDAVEIS[0]?.slug ?? '')
  const [frequency, setFrequency] = useState<ReportFrequency>('weekly')
  const [recipient, setRecipient] = useState('')

  const load = useCallback(async () => {
    const res = await reportsAPI.schedules()
    if (res.success && res.data) setData(res.data)
    else setError(res.message || t('reports.schedule.failed'))
  }, [t])
  useEffect(() => { void load() }, [load])

  const run = async (action: () => Promise<{ success: boolean; message?: string }>, ok?: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await action()
      if (!res.success) setError(res.message || t('reports.schedule.failed'))
      else if (ok) setNotice(ok)
      await load()
    } finally {
      setBusy(false)
    }
  }

  const labelOf = (slug: string) => {
    const entry = REPORTS.find((r) => r.slug === slug)
    return entry ? t(reportLabelKey(entry.id)) : slug
  }
  const target = recipient || data?.recipients[0]?.email || ''

  return (
    <section className="modern-card mt-8 p-5" data-testid="report-schedules">
      <h2 className="section-heading">{t('reports.schedule.title')}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t('reports.schedule.intro')}</p>
      {data && !data.mailConfigured && <p className="mt-3 text-sm text-amber-600" role="status">{t('reports.schedule.mailOff')}</p>}
      {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
      {notice && <p className="mt-3 text-sm text-muted-foreground" role="status">{notice}</p>}

      {data && data.recipients.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">{t('reports.schedule.noRecipients')} {t('reports.schedule.verifyHint')}</p>
      ) : (
        <form
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void run(() => reportsAPI.createSchedule({ report, frequency, recipient: target }))
          }}
        >
          <label className="grid gap-1 text-sm">
            {t('reports.schedule.report')}
            <select className="modern-input sm:w-56" value={report} onChange={(e) => setReport(e.target.value)}>
              {AGENDAVEIS.map((r) => <option key={r.id} value={r.slug}>{t(reportLabelKey(r.id))}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            {t('reports.schedule.frequency')}
            <select className="modern-input sm:w-48" value={frequency} onChange={(e) => setFrequency(e.target.value as ReportFrequency)}>
              <option value="weekly">{t('reports.schedule.weekly')}</option>
              <option value="monthly">{t('reports.schedule.monthly')}</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            {t('reports.schedule.recipient')}
            <select className="modern-input sm:w-64" value={target} onChange={(e) => setRecipient(e.target.value)}>
              {(data?.recipients ?? []).map((p) => <option key={p.email} value={p.email}>{p.email}</option>)}
            </select>
          </label>
          <button type="submit" className="modern-button" disabled={busy || !target}>{t('reports.schedule.add')}</button>
        </form>
      )}

      {data && (data.schedules.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">{t('reports.schedule.empty')}</p>
      ) : (
        <ul className="mt-4 grid gap-2">
          {data.schedules.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm" data-testid={`schedule-${s.id}`}>
              <span className="min-w-0">
                <b className="font-semibold">{labelOf(s.report)}</b>
                <span className="block text-muted-foreground">
                  {t(`reports.schedule.${s.frequency}` as TranslationKey)} · {s.recipient}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {s.lastSentAt ? t('reports.schedule.lastSent', { date: new Date(s.lastSentAt).toLocaleDateString(intlLocale) }) : t('reports.schedule.never')}
                  {s.lastStatus ? ` · ${t(`reports.schedule.status.${s.lastStatus}` as TranslationKey)}` : ''}
                </span>
                {!s.enabled && s.lastStatus && ['recipient_gone', 'unverified', 'too_large'].includes(s.lastStatus) && (
                  <span className="block text-xs text-amber-600" role="status" data-testid={`schedule-reason-${s.id}`}>
                    {t('reports.schedule.disabledAuto')}
                  </span>
                )}
              </span>
              <span className="flex flex-wrap gap-2">
                <button type="button" className="modern-button-secondary" disabled={busy} aria-pressed={s.enabled}
                  onClick={() => void run(() => reportsAPI.updateSchedule(s.id, !s.enabled))}>
                  {s.enabled ? t('reports.schedule.on') : t('reports.schedule.off')}
                </button>
                <button type="button" className="modern-button-secondary" disabled={busy || !data.mailConfigured}
                  onClick={() => void run(() => reportsAPI.sendSchedule(s.id), t('reports.schedule.sentNow'))}>
                  {t('reports.schedule.sendNow')}
                </button>
                <button type="button" className="modern-button-secondary" disabled={busy}
                  onClick={() => void run(() => reportsAPI.deleteSchedule(s.id))}>
                  {t('reports.schedule.remove')}
                </button>
              </span>
            </li>
          ))}
        </ul>
      ))}
    </section>
  )
}
