import { useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import { installHint } from '@/lib/portal-receipt'
import { promptInstall, usePwa } from '@/lib/pwa'

const DISMISSED_KEY = 'portal.installDismissed'

/** "Instalar como app": o botão do navegador, ou a dica manual no iPhone. Some depois de instalado ou dispensado. */
export function PortalInstallCard({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  const pwa = usePwa()
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISSED_KEY) === '1' } catch { return false }
  })
  const hint = installHint(pwa, navigator.userAgent)
  if (dismissed || hint === 'none') return null

  const dismiss = () => {
    try { localStorage.setItem(DISMISSED_KEY, '1') } catch { /* sem armazenamento */ }
    setDismissed(true)
  }

  return (
    <section className={`modern-card mb-4 flex flex-wrap items-center justify-between gap-3 p-4 ${className}`} data-testid="portal-install">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-semibold"><Icon name="phone" size={16} /> {t('portal.install.title')}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t(hint === 'ios' ? 'portal.install.iosHint' : 'portal.install.hint')}</p>
      </div>
      <div className="flex gap-2">
        {hint === 'button' && (
          <button type="button" className="modern-button" onClick={() => void promptInstall()}>{t('portal.install.button')}</button>
        )}
        <button type="button" className="modern-button-secondary" onClick={dismiss}>{t('portal.install.dismiss')}</button>
      </div>
    </section>
  )
}
