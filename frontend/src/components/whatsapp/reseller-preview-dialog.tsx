import { useEffect, useState } from 'react'
import { whatsappAPI } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import type { PortalReseller } from '@/lib/referrals'
import { ResellerPortalTab } from '@/components/reseller-portal-tab'

/**
 * O painel da revenda como ela o vê no portal, só leitura: nada daqui envia
 * mensagem nem altera dados e nenhuma sessão de revenda é emitida. Usado em
 * Indicações › Revendas e na ficha do contato.
 */
export function ResellerPreviewDialog({ reseller, onClose }: {
  reseller: { id: number; name?: string | null; contract: string }
  onClose: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [panel, setPanel] = useState<PortalReseller | null>(null)

  useEffect(() => {
    let alive = true
    const fail = (message?: string) => {
      if (!alive) return
      toast.error(message || t('whatsapp.reseller.preview.loadFailed'))
      onClose()
    }
    void whatsappAPI.resellerPortalPreview(reseller.id).then((res) => {
      if (!alive) return
      const data = res.data?.panel
      if (!res.success || !data || !data.isReseller) {
        fail(res.message)
        return
      }
      setPanel(data)
    }).catch(() => fail())
    return () => { alive = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- abre uma vez por revenda
  }, [reseller.id])

  if (!panel) {
    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-busy="true" data-testid="reseller-preview-loading">
        <div className="modal-panel text-sm text-muted-foreground">{t('whatsapp.reseller.preview.button')}…</div>
      </div>
    )
  }
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="reseller-preview">
      <div className="modal-panel max-h-[90vh] w-full max-w-4xl overflow-y-auto">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-400 bg-amber-100 px-3 py-2 text-sm text-amber-900">
          <span>{t('whatsapp.reseller.preview.banner', { name: reseller.name ?? reseller.contract })}</span>
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('whatsapp.reseller.preview.back')}</button>
        </div>
        <ResellerPortalTab data={panel} />
      </div>
    </div>
  )
}
