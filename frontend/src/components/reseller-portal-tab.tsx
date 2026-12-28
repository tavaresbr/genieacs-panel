import { useMemo, useState } from 'react'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'
import { QrCode } from '@/components/qr-code'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { registerClientLink } from '@/lib/referral-attachments'
import { EMPTY_RESELLER_FILTERS, filterResellerReport, hasResellerFilters, type ResellerFilters, monthsLeftLabel, resellerCsv, nextRemindLabel, remindErrorKey, resellerStateLabelKey, type PortalReseller, type PortalResellerLink } from '@/lib/referrals'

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
  const [filters, setFilters] = useState<ResellerFilters>(EMPTY_RESELLER_FILTERS)
  const view = useMemo(() => filterResellerReport(data, filters), [data, filters])
  const { summary, links } = view
  const filtered = hasResellerFilters(filters)
  const setFilter = <K extends keyof ResellerFilters>(key: K, value: ResellerFilters[K]) => setFilters((current) => ({ ...current, [key]: value }))
  const toast = useToast()
  const [busyId, setBusyId] = useState<number | null>(null)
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
  const statement = view.statement ?? []

  const registerHref = registerClientLink(data.link)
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
    // branco. Imprime no tema claro e devolve o escuro depois.
    const source = document.querySelector('[data-testid="reseller-report"]')
    if (!source || document.getElementById('print-root')) return
    // Imprime uma cópia solta no <body>: dentro do diálogo do administrador
    // (fixo e rolável) o conteúdo saía recortado e as folhas ficavam em branco.
    const root = document.documentElement
    const wasDark = root.classList.contains('dark')
    const copy = document.createElement('div')
    copy.id = 'print-root'
    copy.appendChild(source.cloneNode(true))
    root.classList.remove('dark')
    document.body.appendChild(copy)
    document.body.classList.add('printing-report')
    const done = () => {
      window.removeEventListener('afterprint', done)
      document.body.classList.remove('printing-report')
      copy.remove()
      if (wasDark) root.classList.add('dark')
    }
    window.addEventListener('afterprint', done)
    window.setTimeout(() => {
      try {
        window.print()
      } finally {
        // Alguns navegadores de celular não avisam o fim da impressão: não deixa a página escondida.
        window.setTimeout(() => { if (document.getElementById('print-root')) done() }, 60000)
      }
    }, 50)
  }

  const filterText = [
    filters.period !== 'all' ? t(`portal.reseller.filter.period.${filters.period}` as TranslationKey) : '',
    filters.kind !== 'all' ? kindLabel(filters.kind) : '',
    filters.entryStatus !== 'all' ? statusLabel(filters.entryStatus) : '',
    filters.clientState !== 'all' ? t(resellerStateLabelKey(filters.clientState)) : '',
    filters.query.trim(),
  ].filter(Boolean).join(' · ')
  const downloadCsv = () => {
    const csv = resellerCsv(view, {
      state: (state) => t(resellerStateLabelKey(state)),
      kind: kindLabel,
      status: statusLabel,
      clientHeader: [t('portal.reseller.col.client'), t('portal.reseller.col.clientState'), t('portal.reseller.col.due'), t('portal.reseller.col.daysLate')],
      header: [t('portal.reseller.col.client'), t('portal.reseller.col.kind'), t('portal.reseller.col.status'), t('portal.reseller.col.amount'), t('portal.reseller.col.date')],
      report: {
        title: t('portal.reseller.report.title'),
        generated: t('portal.reseller.report.generated', { date: formatDate(new Date().toISOString()) }),
        filter: filtered ? t('portal.reseller.filter.active', { text: filterText }) : '',
        tiles: [t('portal.reseller.tile.links'), t('portal.reseller.tile.late'), t('portal.reseller.tile.due'), t('portal.reseller.tile.paid')],
        noEntries: t('portal.reseller.report.noEntries'),
      },
    }, (iso) => formatDate(iso))
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'relatorio-revenda.csv'
    document.body.appendChild(a)
    a.click()
    a.remove()
    // Soltar o endereço na mesma hora pode cancelar o download em alguns navegadores.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const presets: Array<{ key: string; label: string; patch: Partial<ResellerFilters>; active: boolean }> = [
    { key: 'all', label: t('portal.reseller.filter.preset.all'), patch: {}, active: !filtered },
    { key: 'toReceive', label: t('portal.reseller.filter.preset.toReceive'), patch: { entryStatus: 'accrued' }, active: filters.entryStatus === 'accrued' },
    { key: 'received', label: t('portal.reseller.filter.preset.received'), patch: { entryStatus: 'paid' }, active: filters.entryStatus === 'paid' },
    { key: 'late', label: t('portal.reseller.filter.preset.late'), patch: { clientState: 'late' }, active: filters.clientState === 'late' },
  ]
  const selectClass = 'modern-input h-9 py-1 text-xs'

  const tiles: Array<{ label: string; value: string; alert?: boolean }> = [
    { label: t('portal.reseller.tile.links'), value: String(summary.linkCount) },
    { label: t('portal.reseller.tile.late'), value: String(summary.lateCount), alert: summary.lateCount > 0 },
    { label: t('portal.reseller.tile.due'), value: fromCents(summary.dueCents) },
    { label: t('portal.reseller.tile.paid'), value: fromCents(summary.paidCents) },
  ]

  return (
    <section className={`modern-card mt-5 p-4 sm:p-6 ${className}`} aria-labelledby="portal-reseller-title" data-testid="reseller-report">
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
      <div className="mt-4 rounded-xl border border-border bg-muted/30 p-3 print:hidden" data-testid="reseller-filters">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{t('portal.reseller.filter.title')}</span>
          {presets.map((preset) => (
            <button
              key={preset.key}
              type="button"
              aria-pressed={preset.active}
              className={preset.active ? 'modern-button text-xs' : 'modern-button-secondary text-xs'}
              onClick={() => setFilters({ ...EMPTY_RESELLER_FILTERS, ...preset.patch })}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
          <label className="text-xs text-muted-foreground">{t('portal.reseller.filter.period')}
            <select className={selectClass} value={filters.period} onChange={(e) => setFilter('period', e.target.value as ResellerFilters['period'])}>
              {(['all', 'thisMonth', 'lastMonth', 'last3', 'thisYear', 'custom'] as const).map((period) => (
                <option key={period} value={period}>{t(`portal.reseller.filter.period.${period}` as TranslationKey)}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">{t('portal.reseller.filter.kind')}
            <select className={selectClass} value={filters.kind} onChange={(e) => setFilter('kind', e.target.value as ResellerFilters['kind'])}>
              <option value="all">{t('portal.reseller.filter.kind.all')}</option>
              {(['bonus', 'commission', 'clawback'] as const).map((kind) => <option key={kind} value={kind}>{kindLabel(kind)}</option>)}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">{t('portal.reseller.filter.entryStatus')}
            <select className={selectClass} value={filters.entryStatus} onChange={(e) => setFilter('entryStatus', e.target.value as ResellerFilters['entryStatus'])}>
              <option value="all">{t('portal.reseller.filter.entryStatus.all')}</option>
              {(['accrued', 'held', 'paid', 'reversed'] as const).map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">{t('portal.reseller.filter.clientState')}
            <select className={selectClass} value={filters.clientState} onChange={(e) => setFilter('clientState', e.target.value as ResellerFilters['clientState'])}>
              <option value="all">{t('portal.reseller.filter.clientState.all')}</option>
              {(['late', 'ok', 'ended', 'none'] as const).map((state) => <option key={state} value={state}>{t(resellerStateLabelKey(state))}</option>)}
            </select>
          </label>
        </div>
        {filters.period === 'custom' && (
          <div className="mt-2 grid grid-cols-2 gap-2 lg:w-1/2">
            <label className="text-xs text-muted-foreground">{t('portal.reseller.filter.from')}
              <input type="date" className={selectClass} value={filters.from} onChange={(e) => setFilter('from', e.target.value)} />
            </label>
            <label className="text-xs text-muted-foreground">{t('portal.reseller.filter.to')}
              <input type="date" className={selectClass} value={filters.to} onChange={(e) => setFilter('to', e.target.value)} />
            </label>
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-xs text-muted-foreground">{t('portal.reseller.filter.search')}
            <input type="search" className={selectClass} value={filters.query} onChange={(e) => setFilter('query', e.target.value)} />
          </label>
          {filtered && (
            <button type="button" className="modern-button-secondary text-xs" onClick={() => setFilters(EMPTY_RESELLER_FILTERS)}>{t('portal.reseller.filter.clear')}</button>
          )}
        </div>
      </div>
      {filtered && <p className="mt-2 hidden text-xs text-muted-foreground print:block">{t('portal.reseller.filter.active', { text: filterText })}</p>}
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
              {registerHref && (
                <div className="mt-3">
                  <a className="modern-button text-xs" href={registerHref} target="_blank" rel="noopener" data-testid="reseller-register-client">
                    {t('portal.reseller.link.register')}
                  </a>
                  <p className="mt-1 text-xs text-muted-foreground">{t('portal.reseller.link.registerHint')}</p>
                </div>
              )}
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
      {(data.pending?.length ?? 0) > 0 && (
        <div className="mt-4 rounded-xl border border-border p-3" data-testid="reseller-pending">
          <h3 className="text-sm font-semibold">{t('portal.reseller.pending.title', { count: data.summary.pendingCount ?? data.pending?.length ?? 0 })}</h3>
          <p className="text-xs text-muted-foreground">{t('portal.reseller.pending.hint')}</p>
          <ul className="mt-2 divide-y divide-border">
            {data.pending?.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span>
                  <span className="font-medium">{item.name}</span>
                  <span className="ms-2 text-xs text-muted-foreground">{formatDate(item.createdAt)}</span>
                </span>
                <span className="modern-badge">{t(item.status === 'contacted' ? 'portal.reseller.pending.contacted' : 'portal.reseller.pending.new')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {links.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">{filtered ? t('portal.reseller.filter.noResults') : t('portal.reseller.empty')}</p>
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
        <p className="mt-2 text-sm text-muted-foreground">{filtered ? t('portal.reseller.filter.noResults') : t('portal.reseller.statement.empty')}</p>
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
