'use client'

import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { publicAPI } from '@/lib/api'
import { Icon } from '@/components/ui/icon'
import { BrandMark } from '@/components/brand-mark'
import { LanguageSwitcher } from '@/components/language-switcher'
import { useTranslation } from '@/contexts/language-context'
import { providerCodeFromInput, recalledProviderCode, rememberProviderCode } from '@/lib/reseller-entry'

/**
 * A entrada única da revenda (`/revenda` no endereço da plataforma).
 *
 * O portal mora no endereço de cada provedor, e o sistema descobre o provedor
 * pelo endereço — então quem chega aqui só diz o código, e o servidor devolve o
 * endereço do portal. O login (CPF/CNPJ e senha) continua lá dentro, no
 * provedor: esta tela não pede nem vê credencial nenhuma.
 *
 * Todo "não" do servidor é o mesmo 404, e a tela diz o mesmo para todos: não
 * existe, está suspenso e é inválido não se distinguem de fora.
 */
export default function ResellerEntry() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const [code, setCode] = useState(() => providerCodeFromInput(params.get('p') ?? '') || recalledProviderCode())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    const slug = providerCodeFromInput(code)
    if (!slug) return setError(t('resellerEntry.notFound'))
    setBusy(true)
    try {
      const res = await publicAPI.portalAddress(slug)
      if (res.success && res.data?.url) {
        rememberProviderCode(slug)
        window.location.assign(res.data.url)
        return
      }
      setError(t('resellerEntry.notFound'))
    } catch {
      setError(t('resellerEntry.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen items-start justify-center bg-background px-4 pb-10 pt-16 sm:px-8 lg:items-center lg:py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <BrandMark className="size-10 shrink-0" />
            <div className="text-[0.65rem] font-bold uppercase tracking-[0.13em] text-muted-foreground">
              {t('app.genieacsOperations')}
            </div>
          </div>
          <LanguageSwitcher collapseOnMobile className="ml-auto shrink-0" />
        </div>

        <div className="auth-panel">
          <p className="page-kicker">{t('resellerEntry.kicker')}</p>
          <h1 className="text-2xl font-bold text-foreground">{t('resellerEntry.title')}</h1>
          <p className="mt-2 mb-7 text-sm leading-6 text-muted-foreground">{t('resellerEntry.subtitle')}</p>

          <form className="space-y-5" onSubmit={submit} noValidate>
            {error && (
              <div className="alert-error flex gap-2.5" role="alert">
                <Icon name="warning" size={19} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            <div>
              <label htmlFor="reseller-entry-code" className="field-label">{t('resellerEntry.code')}</label>
              <input
                id="reseller-entry-code" className="modern-input" required autoFocus
                autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url"
                placeholder={t('resellerEntry.codePlaceholder')}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <button type="submit" disabled={busy} className="modern-button w-full">
              {busy ? t('resellerEntry.going') : t('resellerEntry.go')}
            </button>
          </form>
        </div>

        <p className="mt-5 text-center text-xs leading-5 text-muted-foreground">
          <Link to="/" className="inline-flex min-h-10 items-center underline lg:min-h-0">{t('resellerEntry.back')}</Link>
        </p>
      </div>
    </main>
  )
}
