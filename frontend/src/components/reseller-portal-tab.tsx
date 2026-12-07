import { useTranslation } from '@/contexts/language-context'
import { monthsLeftLabel, resellerStateLabelKey, type PortalReseller, type PortalResellerLink } from '@/lib/referrals'

const BADGE: Record<string, string> = {
  late: 'modern-badge-error',
  ok: 'modern-badge-success',
  ended: 'modern-badge',
  none: 'modern-badge',
}

/** "Minha revenda": o que a revenda vê dos clientes ligados a ela — só nome, situação do pagamento e prazo. */
export function ResellerPortalTab({ data, className = '' }: { data: PortalReseller; className?: string }) {
  const { t, formatDate, intlLocale } = useTranslation()
  const brl = (reais: number) => reais.toLocaleString(intlLocale, { style: 'currency', currency: 'BRL' })
  const fromCents = (cents: number) => brl((Number.isFinite(cents) ? cents : 0) / 100)
  const { summary, links } = data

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

  const tiles: Array<{ label: string; value: string; alert?: boolean }> = [
    { label: t('portal.reseller.tile.links'), value: String(summary.linkCount) },
    { label: t('portal.reseller.tile.late'), value: String(summary.lateCount), alert: summary.lateCount > 0 },
    { label: t('portal.reseller.tile.due'), value: fromCents(summary.dueCents) },
    { label: t('portal.reseller.tile.paid'), value: fromCents(summary.paidCents) },
  ]

  return (
    <section className={`modern-card mt-5 p-4 sm:p-6 ${className}`} aria-labelledby="portal-reseller-title">
      <h2 id="portal-reseller-title" className="text-lg font-bold">{t('portal.reseller.title')}</h2>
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
            return (
              <li key={`${link.displayName}-${index}`} className="flex flex-col gap-1 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{link.displayName}</p>
                  {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
                </div>
                <span className={`${BADGE[link.state] ?? 'modern-badge'} self-start sm:self-auto`}>{badgeText(link)}</span>
              </li>
            )
          })}
        </ul>
      )}
      <p className="mt-4 text-xs text-muted-foreground">{t('portal.reseller.privacy')}</p>
    </section>
  )
}
