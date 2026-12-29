'use client'

import { Link } from 'react-router'
import { Icon } from '@/components/ui/icon'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'
import type { ReceivableList } from '@/lib/api'
import { displayDateTime } from '@/lib/date-format'
import { freshnessNotice } from '@/lib/finance-form'

/** De quando são as mensalidades do Asaas na lista, e o que pode estar faltando nela. */
export function AsaasFreshness({ asaas, refreshing, onRefresh }: {
  asaas: ReceivableList['asaas']
  refreshing: boolean
  onRefresh: () => void
}) {
  const { t } = useTranslation()
  const { can } = useAuth()
  const notice = freshnessNotice(asaas)
  // O link só para quem abre a aba do Asaas; aos outros fica o texto.
  const settings = can('settings.read') && can('asaas.config') && (
    <Link to="/settings?tab=asaas" className="font-semibold text-primary hover:underline">
      {t('finance.asaas.settings')}
    </Link>
  )

  if (notice === 'not_configured') {
    return (
      <p className="modern-card flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
        <Icon name="info" size={17} className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 basis-60">{t('finance.asaas.notConfigured')}</span>
        {settings}
      </p>
    )
  }

  const read = asaas.lastReadAt ? displayDateTime(asaas.lastReadAt) : null

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <p>{read ? t('finance.asaas.readAt', { date: read }) : t('finance.asaas.neverRead')}</p>
        {asaas.canRefresh && (
          <button type="button" className="modern-button-secondary" disabled={refreshing} onClick={onRefresh}>
            <Icon name="refresh" size={16} /> {t('finance.asaas.refresh')}
          </button>
        )}
      </div>
      {notice === 'webhook_off' && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-[hsl(var(--status-warning))]/40 bg-[hsl(var(--status-warning))]/10 px-3 py-2 text-sm">
          <Icon name="warning" size={17} className="shrink-0 text-[hsl(var(--status-warning))]" />
          <span className="min-w-0 flex-1 basis-60">{t('finance.asaas.webhookOff')}</span>
          {settings}
        </p>
      )}
    </div>
  )
}
