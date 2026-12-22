import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import type { PortalOutage } from '@/lib/portal-tickets'

/**
 * O aviso de falha da aba Início: com queda ativa na região do assinante, a
 * área, o início e a previsão; sem queda, "tudo certo" e o atalho para abrir
 * chamado. `outage` nulo (a consulta falhou) não mostra nada: o aviso é um
 * extra, nunca um erro na cara do assinante.
 */
export function PortalOutageCard({ outage, ontStatus, canOpenTicket, onOpenTicket, onRefresh, refreshing = false, className = '' }: {
  outage: PortalOutage | null
  ontStatus: 'online' | 'offline'
  canOpenTicket: boolean
  onOpenTicket: () => void
  onRefresh: () => void
  refreshing?: boolean
  className?: string
}) {
  const { t, formatDateTime } = useTranslation()
  if (!outage) return null
  const incident = outage.active ? outage.incident : null

  const connection = (
    <div className="mt-3 rounded-md border border-border p-3" data-testid="portal-outage-connection">
      <p className="field-label">{t('portal.outage.connection')}</p>
      <div className="mt-1 flex items-center justify-between gap-3">
        <span className="font-semibold">{t('portal.outage.ont')}</span>
        <span className={`inline-flex items-center gap-2 text-sm font-semibold ${ontStatus === 'online' ? 'text-[hsl(var(--status-success))]' : 'text-[hsl(var(--status-warning))]'}`}>
          <span className="h-2.5 w-2.5 rounded-full bg-current" aria-hidden="true" />
          {t(ontStatus === 'online' ? 'portal.metric.statusOnline' : 'portal.outage.noSignal')}
        </span>
      </div>
      {incident && ontStatus !== 'online' && <p className="mt-2 text-sm text-muted-foreground">{t('portal.outage.noReboot')}</p>}
    </div>
  )

  return (
    <section className={`mb-5 ${className}`} aria-label={t('portal.outage.aria')} data-testid="portal-outage">
      {incident ? (
        <>
          <div className="rounded-md border border-[hsl(var(--status-warning))]/40 bg-[hsl(var(--status-warning))]/10 p-4 text-sm" role="status">
            <p className="flex items-center gap-2 font-semibold">
              <Icon name="warning" size={16} className="shrink-0" />
              {t('portal.outage.title')}
            </p>
            <p className="mt-1 wrap-anywhere">{t('portal.outage.text', { area: incident.area, since: formatDateTime(incident.startedAt) })}</p>
            {incident.eta && <p className="mt-1 font-semibold wrap-anywhere">{t('portal.outage.eta', { eta: incident.eta })}</p>}
          </div>
          {connection}
          <button type="button" className="modern-button-secondary mt-3 w-full" disabled={refreshing} onClick={onRefresh}>
            <Icon name="refresh" size={16} className={refreshing ? 'animate-spin' : ''} />
            {t('portal.outage.refresh')}
          </button>
        </>
      ) : (
        <>
          <div className="rounded-md border border-[hsl(var(--status-success))]/40 bg-[hsl(var(--status-success))]/10 p-4 text-sm" role="status">
            <p className="flex items-center gap-2 font-semibold">
              <Icon name="check" size={16} className="shrink-0" />
              {t('portal.outage.allGood')}
            </p>
            <p className="mt-1">{t('portal.outage.allGoodText')}</p>
          </div>
          {connection}
          {canOpenTicket && (
            <button type="button" className="modern-button mt-3 w-full" onClick={onOpenTicket}>
              {t('portal.outage.openTicket')}
            </button>
          )}
        </>
      )}
    </section>
  )
}
