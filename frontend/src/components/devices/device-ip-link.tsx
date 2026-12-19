import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import { deviceAccessUrl } from '@/lib/device-access'

/**
 * IP do equipamento com link para o painel dele (IP:8080), em nova aba.
 * Sem IPv4 válido mostra só o "—"/"N/D" em texto, sem link.
 */
export function DeviceIpLink({ ip }: { ip: string | null | undefined }) {
  const { t } = useTranslation()
  const url = deviceAccessUrl(ip)
  if (!url || !ip) return <span className="text-muted-foreground">{t('common.na')}</span>
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-primary hover:underline"
      title={t('devices.ip.openTitle', { ip: ip.trim() })}
      onClick={(event) => event.stopPropagation()}
    >
      {ip.trim()}
      <Icon name="external" size={12} />
    </a>
  )
}
