import { useState } from 'react'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'
import { QrCode } from '@/components/qr-code'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { monthsLeftLabel, resellerCsv, nextRemindLabel, remindErrorKey, resellerStateLabelKey, type PortalReseller, type PortalResellerLink } from '@/lib/referrals'

const BADGE: Record<string, string> = {
  late: 'modern-badge-error',
  ok: 'modern-badge-success',
  ended: 'modern-badge',
  none: 'modern-badge',
}

/** O resultado de tocar em "Lembrar cliente": enviado, ou o código da recusa. */
export type RemindOutcome = { ok: true } | { ok: false; code?: string; nextRemindAt?: string | null }

/** "Minha revenda": o que a revenda vê dos clientes ligados a ela — só nome, situação do pagamento e prazo. */
export function ResellerPortalTab({ data, onRemind, className = '' }: {
  data: PortalReseller
  /** Pede ao servidor o lembrete do vínculo; sem isto o botão não existe. */
  onRemind?: (linkId: number) => Promise<RemindOutcome>
  className?: string
}) {
  const { t, formatDate, intlLocale } = useTranslation()
  const brl = (reais: number) => reais.toLocaleString(intlLocale, { style: 'currency', currency: 'BRL' })
  const fromCents = (cents: number) => brl((Number.isFinite(cents) ? cents : 0) / 100)
  const { summary, links } = data
  const toast = useToast()
  const [busyId, setBusyId] = useState<number | null>(null)
  const [printing, setPrinting] = useState(false)
  const [notes, setNotes] = useState<Record<number, { ok: boolean; text: string }>>({})

  const remind = async (link: PortalResellerLink) => {
    if (!onRemind || busyId !== null) return
    setBusyId(link.id)
    setNotes((current) => { const next = { ...current }; delete next[link.id]; return next })
    try {
      const outcome = await onRemind(link.id)
      const text = outcome.ok
        ? t('portal.reseller.reminderSent')
        : t(remindErrorKey(outcome.code), { days: nextRemindLabel(outcome.nextRemindAt)?.vars.days ?? 7 })
      setNotes((current) => ({ ...current, [link.id]: { ok: outcome.ok, text } }))
    } catch {
      setNotes((current) => ({ ...current, [link.id]: { ok: false, text: t(remindErrorKey(null)) } }))
    } finally {
      setBusyId(null)
    }
  }

  const badgeText = (link: PortalResellerLink) =>
    link.state === 'late' && link.daysLate
      ? t('portal.reseller.state.lateDays', { days: link.daysLate })
      : t(resellerStateLabelKey(link.state))

  const subLine = (link: PortalResellerLink) => {
    const parts: string[] = []
    const hasAmount = link.openAmount !== null && Number.isFinite(link.openAmount)
    if (link.state === 'late') {
      if (hasAmount) parts.push(t('portal.reseller.invoice', { amount: brl(link.openAmount as number) }))
      if (link.dueDate) parts.push(t('portal.reseller.wasDue', { date: formatDate(link.dueDate) }))
    } else if (link.state === 'ok' && link.dueDate) {
      if (hasAmount) parts.push(t('portal.reseller.nextInvoice', { amount: brl(link.openAmount as number) }))
      parts.push(t('portal.reseller.dueOn', { date: formatDate(link.dueDate) }))
    }
    if (link.monthsLeft !== null && link.monthsLeft !== undefined && (link.state !== 'ended' || link.monthsLeft <= 0)) {
      const key = monthsLeftLabel(link.monthsLeft)
      parts.push(t(key, { count: link.monthsLeft }))
    }
    return parts.join(' · ')
  }

  const kindLabel = (kind: string) => t(`portal.reseller.kind.${kind}` as TranslationKey)
  const statusLabel = (status: string) => t(`portal.reseller.status.${status}` as TranslationKey)
  const statement = data.statement ?? []

  const copyLink = async () => {
    if (!data.link) return
    try {
      await navigator.clipboard.writeText(data.link)
      toast.success(t('portal.reseller.link.copied'))
    } catch {
      toast.error(t('portal.billing.copyFailed'))
    }
  }

  const shareLink = async () => {
    if (!data.link) return
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: t('portal.myReferral.shareTitle'), text: t('portal.reseller.link.shareText'), url: data.link })
        return
      } catch (error) {
        if ((error as { name?: string })?.name === 'AbortError') return
      }
    }
    await copyLink()
  }

  const printReport = () => {
    // O portal abre no tema escuro do aparelho: o texto claro sumia no papel
    // branco (PDF em branco). Imprime no tema claro e devolve o escuro depois.
    const root = document.documentElement
    const wasDark = root.classList.contains('dark')
    root.classList.remove('dark')
    setPrinting(true)
    // Espera o atributo chegar ao DOM antes de abrir o diálogo de impressão.
    window.setTimeout(() => {
      const done = () => {
        setPrinting(false)
        if (wasDark) root.classList.add('dark')
        window.removeEventListener('afterprint', done)
      }
      window.addEventListener('afterprint', done)
      window.print()
    }, 50)
  }

  const downloadCsv = () => {
    const csv = resellerCsv(data, {
      state: (state) => t(resellerStateLabelKey(state)),
      kind: kindLabel,
      status: statusLabel,
      header: [t('portal.reseller.col.client'), t('portal.reseller.col.kind'), t('portal.reseller.col.status'), t('portal.reseller.col.amount'), t('portal.reseller.col.date')],
    }, (iso) => formatDate(iso))
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'relatorio-revenda.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const tiles: Array<{ label: string; value: string; alert?: boolean }> = [
    { label: t('portal.reseller.tile.links'), value: String(summary.linkCount) },
    { label: t('portal.reseller.tile.late'), value: String(summary.lateCount), alert: summary.lateCount > 0 },
    { label: t('portal.reseller.tile.due'), value: fromCents(summary.dueCents) },
    { label: t('portal.reseller.tile.paid'), value: fromCents(summary.paidCents) },
  ]

  return (
    <section className={`modern-card mt-5 p-4 sm:p-6 ${className}`} aria-labelledby="portal-reseller-title" data-testid="reseller-report" data-printing={printing ? 'true' : undefined}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="portal-reseller-title" className="text-lg font-bold">{t('portal.reseller.title')}</h2>
          {data.name && <p className="text-sm text-muted-foreground">{t('portal.reseller.hello', { name: data.name })}</p>}
          {data.rates && (
            <p className="text-xs text-muted-foreground">
              {t('portal.reseller.rates', {
                bonus: fromCents(data.rates.bonusCents),
                percent: String(data.rates.commissionBp / 100).replace('.', ','),
                months: data.rates.windowMonths,
              })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <button type="button" className="modern-button-secondary text-xs" onClick={printReport}>
            <Icon name="invoice" size={15} /> {t('portal.reseller.report.print')}
          </button>
          <button type="button" className="modern-button-secondary text-xs" onClick={downloadCsv}>
            {t('portal.reseller.report.csv')}
          </button>
        </div>
      </div>
      <p className="hidden text-xs text-muted-foreground print:block">{t('portal.reseller.report.generated', { date: formatDate(new Date().toISOString()) })}</p>
      {data.link && (
        <div className="mt-4 rounded-xl border border-border bg-muted/30 p-3 print:hidden" data-testid="reseller-link">
          <p className="text-sm font-semibold">{t('portal.reseller.link.title')}</p>
          <p className="text-xs text-muted-foreground">{t('portal.reseller.link.hint')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <QrCode value={data.link} size={96} ariaLabel={t('portal.reseller.link.qr')} />
            <div className="min-w-0 flex-1">
              <p className="break-all text-sm">{data.link}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="modern-button text-xs" onClick={() => void shareLink()}>{t('portal.reseller.link.share')}</button>
                <button type="button" className="modern-button-secondary text-xs" onClick={() => void copyLink()}>{t('portal.reseller.link.copy')}</button>
              </div>
            </div>
          </div>
        </div>
      )}
      <dl className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-xl border border-border bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">{tile.label}</dt>
            <dd className={`mt-1 text-lg font-bold ${tile.alert ? 'text-destructive' : ''}`}>{tile.value}</dd>
          </div>
        ))}
      </dl>
      {links.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">{t('portal.reseller.empty')}</p>
      ) : (
        <ul className="mt-4 divide-y divide-border rounded-xl border border-border">
          {links.map((link, index) => {
            const sub = subLine(link)
            const waiting = link.state === 'late' ? nextRemindLabel(link.nextRemindAt) : null
            const note = notes[link.id]
            const busy = busyId === link.id
            return (
              <li key={`${link.id ?? link.displayName}-${index}`} className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{link.displayName}</p>
                  {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
                  {waiting && <p className="text-xs text-muted-foreground">{t(waiting.key, waiting.vars)}</p>}
                  <p role="status" aria-live="polite" className={`text-xs ${note?.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>{note?.text ?? ''}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                  {onRemind && link.state === 'late' && link.canRemind && (
                    <button type="button" className="modern-button-secondary text-xs" disabled={busyId !== null} aria-busy={busy} onClick={() => void remind(link)}>
                      {busy && <span className="mr-1 inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />}
                      {busy ? t('portal.reseller.reminding') : t('portal.reseller.remind')}
                    </button>
                  )}
                  <span className={BADGE[link.state] ?? 'modern-badge'}>{badgeText(link)}</span>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <h3 className="mt-6 text-sm font-bold">{t('portal.reseller.statement.title')}</h3>
      {statement.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('portal.reseller.statement.empty')}</p>
      ) : (
        <div className="mt-2 overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="p-2">{t('portal.reseller.col.date')}</th>
                <th className="p-2">{t('portal.reseller.col.client')}</th>
                <th className="p-2">{t('portal.reseller.col.kind')}</th>
                <th className="p-2">{t('portal.reseller.col.status')}</th>
                <th className="p-2 text-right">{t('portal.reseller.col.amount')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {statement.map((entry) => (
                <tr key={entry.id}>
                  <td className="p-2 whitespace-nowrap">{formatDate(entry.createdAt)}</td>
                  <td className="p-2">{entry.client}</td>
                  <td className="p-2">{kindLabel(entry.kind)}</td>
                  <td className="p-2">{statusLabel(entry.status)}</td>
                  <td className={`p-2 text-right whitespace-nowrap ${entry.amountCents < 0 ? 'text-destructive' : ''}`}>{fromCents(entry.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-4 text-xs text-muted-foreground">{t('portal.reseller.privacy')}</p>
    </section>
  )
}
