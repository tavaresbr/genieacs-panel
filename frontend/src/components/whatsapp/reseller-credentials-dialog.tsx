import { useEffect, useState } from 'react'
import { useTranslation } from '@/contexts/language-context'
import { useToast } from '@/components/ui/toast'
import type { WhatsAppResellerLogin } from '@/lib/api'

/** CPF 000.000.000-00 ou CNPJ 00.000.000/0000-00; outro tamanho fica como veio. */
export function formatDocument(digits: string) {
  const d = digits.replace(/\D/g, '')
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5')
  return digits
}

/**
 * O acesso da revenda ao portal, mostrado UMA vez: o servidor guarda só o hash
 * da senha, então fechar esta janela sem anotar obriga a gerar outra.
 */
export function ResellerCredentialsDialog({ name, login, onClose }: {
  name: string
  login: WhatsAppResellerLogin
  onClose: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText([login.portalUrl, formatDocument(login.document), login.password].filter(Boolean).join('\n'))
      setCopied(true)
    } catch {
      toast.error(t('portal.billing.copyFailed'))
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reseller-credentials-title">
      <div className="modal-panel modern-card w-full max-w-md space-y-3 p-5 sm:p-6" data-testid="reseller-credentials">
        <h2 id="reseller-credentials-title" className="section-heading">
          {t('whatsapp.reseller.credentialsTitle', { name })}
        </h2>
        <p className="section-description">{t('whatsapp.reseller.credentialsHint')}</p>
        <dl className="space-y-2 rounded-md border border-border bg-muted/40 p-3">
          <div>
            <dt className="field-label">{t('whatsapp.reseller.credentialsPortal')}</dt>
            <dd className="break-all text-sm" data-testid="reseller-credentials-portal">
              {login.portalUrl ?? t('whatsapp.reseller.credentialsNoPortal')}
            </dd>
          </div>
          <div>
            <dt className="field-label">{t('whatsapp.reseller.credentialsUser')}</dt>
            <dd className="font-mono text-base" data-testid="reseller-credentials-user">{formatDocument(login.document)}</dd>
          </div>
          <div>
            <dt className="field-label">{t('whatsapp.reseller.credentialsPassword')}</dt>
            <dd className="font-mono text-base tracking-wider" data-testid="reseller-credentials-password">{login.password}</dd>
          </div>
        </dl>
        <div className="flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={() => void copy()}>
            {copied ? t('whatsapp.reseller.credentialsCopied') : t('whatsapp.reseller.credentialsCopy')}
          </button>
          <button type="button" className="modern-button" autoFocus onClick={onClose}>{t('whatsapp.reseller.credentialsClose')}</button>
        </div>
      </div>
    </div>
  )
}
