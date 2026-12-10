import { FormEvent, useEffect, useState } from 'react'
import { BrandMark } from '@/components/brand-mark'
import { Icon } from '@/components/ui/icon'
import { LanguageSwitcher } from '@/components/language-switcher'
import { useTranslation } from '@/contexts/language-context'
import { getActiveLocale } from '@/lib/i18n'

/**
 * A página que o link de indicação abre: um amigo de um cliente deixa nome e
 * WhatsApp, e o provedor entra em contato. Sem sessão; o token da URL é o que
 * liga o cadastro ao cliente que indicou.
 */

type Info = {
  provider: string | null
  referrerFirstName: string | null
  general?: boolean
  signup?: { plans: { id: string; name: string }[]; dueDays: { id: string; label: string }[] }
}
type Reply<T> = { success: boolean; message?: string; data?: T }

async function request<T>(path: string, init?: RequestInit): Promise<Reply<T>> {
  const response = await fetch(`/api/customer/referral${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      'Accept-Language': getActiveLocale()
    }
  })
  const contentType = response.headers.get('content-type') || ''
  const result = contentType.includes('application/json') ? await response.json() : { success: false }
  return response.ok ? result : { ...result, success: false }
}

export default function ReferralPage() {
  const { t } = useTranslation()
  const token = new URLSearchParams(window.location.search).get('t') ?? ''

  const general = !token
  const [info, setInfo] = useState<Info | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'invalid'>('loading')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [neighborhood, setNeighborhood] = useState('')
  // O formulário geral (sem token): quem indica não é cliente e deixa os próprios dados.
  const [referrerName, setReferrerName] = useState('')
  const [referrerPhone, setReferrerPhone] = useState('')
  // O cadastro completo (opcional): quem preenche tudo entra na fila de conferência.
  const [document, setDocument] = useState('')
  const [zip, setZip] = useState('')
  const [street, setStreet] = useState('')
  const [number, setNumber] = useState('')
  const [city, setCity] = useState('')
  const [stateUf, setStateUf] = useState('')
  const [planId, setPlanId] = useState('')
  const [dueDayId, setDueDayId] = useState('')
  const [consent, setConsent] = useState(false)
  const [marketing, setMarketing] = useState(false)
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    void (async () => {
      const res = await request<Info>(`?t=${encodeURIComponent(token)}`)
      if (!alive) return
      if (res.success && res.data) {
        setInfo(res.data)
        setState('ready')
      } else {
        setState('invalid')
      }
    })()
    return () => { alive = false }
  }, [token])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSending(true)
    setError('')
    try {
      const base = general ? { name, phone, neighborhood, referrerName, referrerPhone } : { t: token, name, phone, neighborhood }
      const full = document.trim()
        ? { document, zip, street, number, city, state: stateUf, planId, dueDayId, consent, marketingConsent: marketing }
        : {}
      const res = await request('', { method: 'POST', body: JSON.stringify({ ...base, ...full }) })
      if (res.success) setDone(true)
      else setError(res.message || t('portal.referral.sendFailed'))
    } finally {
      setSending(false)
    }
  }

  const provider = info?.provider ?? null

  return (
    <main className="min-h-screen bg-background px-4 py-8 sm:flex sm:items-center sm:justify-center">
      <div className="mx-auto w-full max-w-md">
        <header className="mb-8 flex items-center gap-3">
          <BrandMark className="h-12 w-12 shrink-0" title={provider ?? 'TR69 Controle'} />
          <div className="min-w-0">
            <p className="text-lg font-bold">{provider ?? 'TR69 Controle'}</p>
          </div>
          <LanguageSwitcher collapseOnMobile className="ms-auto shrink-0" />
        </header>

        <section className="modern-card p-5 sm:p-7">
          {state === 'loading' && (
            <p className="text-sm text-muted-foreground" aria-live="polite">{t('common.loading')}</p>
          )}

          {state === 'invalid' && (
            <>
              <h1 className="text-2xl font-bold">{t('portal.referral.invalidTitle')}</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">{t('portal.referral.invalidBody')}</p>
            </>
          )}

          {state === 'ready' && done && (
            <>
              <h1 className="text-2xl font-bold">{t('portal.referral.doneTitle')}</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">{t('portal.referral.doneBody')}</p>
            </>
          )}

          {state === 'ready' && !done && (
            <>
              <p className="page-kicker">{t('portal.referral.kicker')}</p>
              <h1 className="text-2xl font-bold">
                {info?.referrerFirstName
                  ? t('portal.referral.titleNamed', { nome: info.referrerFirstName })
                  : t('portal.referral.title')}
              </h1>
              <p className="mb-6 mt-2 text-sm leading-6 text-muted-foreground">
                {provider
                  ? t('portal.referral.subtitle', { provedor: provider })
                  : t('portal.referral.subtitleNoProvider')}
              </p>
              <form className="space-y-4" onSubmit={submit}>
                {general && (
                  <>
                    <p className="text-sm font-semibold">{t('portal.referral.generalYou')}</p>
                    <div>
                      <label className="field-label" htmlFor="referral-referrer-name">{t('portal.referral.generalYourName')}</label>
                      <input
                        id="referral-referrer-name"
                        className="modern-input"
                        value={referrerName}
                        maxLength={120}
                        autoComplete="name"
                        onChange={(event) => setReferrerName(event.target.value)}
                        required
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="referral-referrer-phone">{t('portal.referral.generalYourPhone')}</label>
                      <input
                        id="referral-referrer-phone"
                        className="modern-input"
                        type="tel"
                        inputMode="tel"
                        value={referrerPhone}
                        maxLength={20}
                        autoComplete="tel"
                        placeholder="(93) 99999-9999"
                        onChange={(event) => setReferrerPhone(event.target.value)}
                        required
                      />
                    </div>
                    <p className="pt-2 text-sm font-semibold">{t('portal.referral.generalFriend')}</p>
                  </>
                )}
                <div>
                  <label className="field-label" htmlFor="referral-name">{t('portal.referral.name')}</label>
                  <input
                    id="referral-name"
                    className="modern-input"
                    value={name}
                    maxLength={120}
                    autoComplete="name"
                    onChange={(event) => setName(event.target.value)}
                    required
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="referral-phone">{t('portal.referral.phone')}</label>
                  <input
                    id="referral-phone"
                    className="modern-input"
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    maxLength={20}
                    autoComplete="tel"
                    placeholder="(93) 99999-9999"
                    onChange={(event) => setPhone(event.target.value)}
                    required
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="referral-neighborhood">{t('portal.referral.neighborhood')}</label>
                  <input
                    id="referral-neighborhood"
                    className="modern-input"
                    value={neighborhood}
                    maxLength={120}
                    onChange={(event) => setNeighborhood(event.target.value)}
                  />
                </div>
                <fieldset className="space-y-4 border-t pt-4">
                  <legend className="text-sm font-semibold">{t('portal.referral.signupTitle')}</legend>
                  <p className="text-xs leading-5 text-muted-foreground">{t('portal.referral.signupHint')}</p>
                  <div>
                    <label className="field-label" htmlFor="referral-document">{t('portal.referral.document')}</label>
                    <input id="referral-document" className="modern-input" inputMode="numeric" value={document} maxLength={18} onChange={(event) => setDocument(event.target.value)} />
                  </div>
                  {document.trim() && (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="field-label" htmlFor="referral-zip">{t('portal.referral.zip')}</label>
                          <input id="referral-zip" className="modern-input" inputMode="numeric" value={zip} maxLength={9} autoComplete="postal-code" onChange={(event) => setZip(event.target.value)} required />
                        </div>
                        <div>
                          <label className="field-label" htmlFor="referral-number">{t('portal.referral.number')}</label>
                          <input id="referral-number" className="modern-input" value={number} maxLength={20} onChange={(event) => setNumber(event.target.value)} />
                        </div>
                      </div>
                      <div>
                        <label className="field-label" htmlFor="referral-street">{t('portal.referral.street')}</label>
                        <input id="referral-street" className="modern-input" value={street} maxLength={160} autoComplete="street-address" onChange={(event) => setStreet(event.target.value)} required />
                      </div>
                      <div className="grid grid-cols-3 gap-3">
                        <div className="col-span-2">
                          <label className="field-label" htmlFor="referral-city">{t('portal.referral.city')}</label>
                          <input id="referral-city" className="modern-input" value={city} maxLength={120} onChange={(event) => setCity(event.target.value)} required />
                        </div>
                        <div>
                          <label className="field-label" htmlFor="referral-state">{t('portal.referral.state')}</label>
                          <input id="referral-state" className="modern-input" value={stateUf} maxLength={2} onChange={(event) => setStateUf(event.target.value.toUpperCase())} required />
                        </div>
                      </div>
                      {(info?.signup?.plans.length ?? 0) > 0 && (
                        <div>
                          <label className="field-label" htmlFor="referral-plan">{t('portal.referral.plan')}</label>
                          <select id="referral-plan" className="modern-input" value={planId} onChange={(event) => setPlanId(event.target.value)} required>
                            <option value="" />
                            {info?.signup?.plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                          </select>
                        </div>
                      )}
                      {(info?.signup?.dueDays.length ?? 0) > 0 && (
                        <div>
                          <label className="field-label" htmlFor="referral-due">{t('portal.referral.dueDay')}</label>
                          <select id="referral-due" className="modern-input" value={dueDayId} onChange={(event) => setDueDayId(event.target.value)} required>
                            <option value="" />
                            {info?.signup?.dueDays.map((day) => <option key={day.id} value={day.id}>{day.label}</option>)}
                          </select>
                        </div>
                      )}
                      <label className="flex items-start gap-2 text-xs leading-5">
                        <input type="checkbox" className="mt-0.5" checked={consent} onChange={(event) => setConsent(event.target.checked)} required />
                        <span>{t('portal.referral.consentSignup')}</span>
                      </label>
                      <label className="flex items-start gap-2 text-xs leading-5">
                        <input type="checkbox" className="mt-0.5" checked={marketing} onChange={(event) => setMarketing(event.target.checked)} />
                        <span>{t('portal.referral.consentMarketing')}</span>
                      </label>
                    </>
                  )}
                </fieldset>
                {error && (
                  <div className="rounded-md border border-destructive/35 bg-destructive/10 p-3 text-sm text-foreground" role="alert">
                    {error}
                  </div>
                )}
                <button className="modern-button w-full" type="submit" disabled={sending}>
                  {sending ? <Icon name="refresh" size={17} className="animate-spin" /> : <Icon name="check" size={17} />}
                  {sending ? t('portal.referral.sending') : t('portal.referral.submit')}
                </button>
                <p className="text-xs leading-5 text-muted-foreground">{t('portal.referral.consent')}</p>
              </form>
            </>
          )}
        </section>
      </div>
    </main>
  )
}
