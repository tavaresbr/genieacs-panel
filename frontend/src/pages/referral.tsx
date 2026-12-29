import { FormEvent, useEffect, useRef, useState } from 'react'
import { BrandMark } from '@/components/brand-mark'
import { ReferralAttachmentField } from '@/components/referral-attachment-field'
import { Icon } from '@/components/ui/icon'
import { LanguageSwitcher } from '@/components/language-switcher'
import { useTranslation } from '@/contexts/language-context'
import { getActiveLocale } from '@/lib/i18n'
import {
  ATTACHMENT_KINDS,
  EMPTY_ATTACHMENT_SLOTS,
  attachmentIds,
  cepDigits,
  maskCep,
  missingAttachment,
  submitAttachmentErrorKey,
  type AttachmentKind,
  type AttachmentSlots,
  type CepAddress,
  type UploadedAttachment,
} from '@/lib/referral-attachments'
import {
  findOfferCity,
  formatBRL,
  planSubmitErrorKey,
  type OfferCity,
  type OfferPlan,
} from '@/lib/referral-plan-catalog'

/**
 * A página que o link de indicação abre: um amigo de um cliente deixa nome e
 * WhatsApp, e o provedor entra em contato. Sem sessão; o token da URL é o que
 * liga o cadastro ao cliente que indicou.
 */

type Info = {
  provider: string | null
  referrerFirstName: string | null
  general?: boolean
  signup?: {
    plans: { id: string; name: string }[]
    dueDays: { id: string; label: string }[]
    /** Planos por cidade; com cidades aqui, `plans` vem vazio e o formulário mostra só estes. */
    catalog?: { cities: OfferCity[] }
  }
}
type Reply<T> = { success: boolean; message?: string; code?: string; data?: T }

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
  // `cadastro=1` (o botão "Cadastrar cliente" da revenda): o cadastro completo, tudo obrigatório.
  const cadastro = new URLSearchParams(window.location.search).get('cadastro') === '1'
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
  // O indicado já estava na lista: o servidor respondeu que NÃO guardou o cadastro e os anexos.
  const [notStored, setNotStored] = useState(false)
  const [error, setError] = useState('')
  const [attachments, setAttachments] = useState<AttachmentSlots>(EMPTY_ATTACHMENT_SLOTS)
  const [uploading, setUploading] = useState<Record<AttachmentKind, boolean>>({ doc_front: false, doc_back: false, address_proof: false })
  // A cidade só é dada como fora do catálogo (e anunciada) depois do blur ou quando veio do CEP.
  const [cityConfirmed, setCityConfirmed] = useState(false)
  const [zipStatus, setZipStatus] = useState<'idle' | 'loading' | 'notfound'>('idle')
  // Campos que a pessoa mexeu à mão: o CEP não os sobrescreve.
  const touched = useRef(new Set<string>())
  const zipRun = useRef(0)
  const lastZip = useRef('')
  const numberRef = useRef<HTMLInputElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  // Trava contra o envio duplo (Enter duplo): o estado só muda no próximo render.
  const sendingRef = useRef(false)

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

  const fullMode = cadastro || document.trim() !== ''
  const anyUploading = ATTACHMENT_KINDS.some((kind) => uploading[kind])
  const attachmentsMissing = missingAttachment(attachments) !== null
  // Catálogo por cidade configurado: o plano vem dos cartões da cidade digitada (ou do CEP).
  const catalogCities = info?.signup?.catalog?.cities ?? []
  const hasCatalog = catalogCities.length > 0
  const offerCity = hasCatalog ? findOfferCity(catalogCities, city) : null
  const cityFilled = city.trim() !== ''
  const cityNotServed = hasCatalog && cityFilled && !offerCity
  // Trocar a cidade descarta o plano que a nova não oferece.
  const chosenPlan: OfferPlan | null = offerCity?.plans.find((plan) => plan.id === planId) ?? null
  const effectivePlanId = hasCatalog ? chosenPlan?.id ?? '' : planId
  const catalogReady = !hasCatalog || chosenPlan !== null
  const planHelp = fullMode && Boolean(offerCity) && !chosenPlan
  const canSubmit = !sending && !anyUploading && (!fullMode || (!attachmentsMissing && consent && catalogReady))
  const locale = getActiveLocale()

  const setAttachment = (kind: AttachmentKind, value: UploadedAttachment | null) => {
    setError('')
    setAttachments((current) => ({ ...current, [kind]: value }))
  }
  const setBusy = (kind: AttachmentKind, busy: boolean) =>
    setUploading((current) => ({ ...current, [kind]: busy }))
  const edit = (field: string, set: (value: string) => void) => (value: string) => {
    touched.current.add(field)
    set(value)
  }

  const changeZip = (value: string) => {
    const masked = maskCep(value)
    setZip(masked)
    const digits = cepDigits(masked)
    if (digits.length < 8) {
      zipRun.current += 1
      lastZip.current = ''
      setZipStatus('idle')
      return
    }
    if (digits === lastZip.current) return
    lastZip.current = digits
    const ticket = ++zipRun.current
    setZipStatus('loading')
    void (async () => {
      const res = await request<CepAddress>(`/cep/${digits}`)
      if (ticket !== zipRun.current) return
      if (res.success && res.data) {
        const address = res.data
        const fill = (field: string, set: (updater: (current: string) => string) => void, found: string) =>
          set((current) => (touched.current.has(field) && current.trim() ? current : found || current))
        fill('street', setStreet, address.addressLine)
        fill('neighborhood', setNeighborhood, address.district)
        fill('city', setCity, address.city)
        if (address.city) setCityConfirmed(true)
        fill('state', setStateUf, String(address.state ?? '').toUpperCase().slice(0, 2))
        setZipStatus('idle')
        // Não rouba o foco de quem já foi para outro campo.
        const active = window.document.activeElement
        if (!active || active === window.document.body || active.id === 'referral-zip') numberRef.current?.focus()
      } else {
        setZipStatus('notfound')
      }
    })()
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!canSubmit || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setError('')
    try {
      const base = general ? { name, phone, neighborhood, referrerName, referrerPhone } : { t: token, name, phone, neighborhood }
      const ids = attachmentIds(attachments)
      const full = fullMode
        ? { document, zip, street, number, city, state: stateUf, planId: effectivePlanId, dueDayId, consent, marketingConsent: marketing, attachments: ids }
        : {}
      const res = await request<{ stored?: boolean }>('', { method: 'POST', body: JSON.stringify({ ...base, ...full, ...(cadastro ? { cadastro: true } : {}) }) })
      if (res.success) {
        setNotStored(res.data?.stored === false)
        setDone(true)
        return
      }
      const planKey = planSubmitErrorKey(res.code)
      if (planKey) {
        setError(t(planKey))
        window.setTimeout(() => errorRef.current?.focus(), 0)
        return
      }
      const attachmentKey = submitAttachmentErrorKey(res.code)
      if (attachmentKey) {
        if (res.code === 'invalid_attachment') setAttachments(EMPTY_ATTACHMENT_SLOTS)
        setError(t(attachmentKey))
        window.setTimeout(() => window.document.getElementById(`referral-attachment-${ATTACHMENT_KINDS[0]}`)?.focus(), 0)
        return
      }
      setError(res.message || t('portal.referral.sendFailed'))
      window.setTimeout(() => errorRef.current?.focus(), 0)
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const provider = info?.provider ?? null

  const neighborhoodField = (
    <div>
      <label className="field-label" htmlFor="referral-neighborhood">{fullMode ? t('portal.referral.district') : t('portal.referral.neighborhood')}</label>
      <input
        id="referral-neighborhood"
        className="modern-input"
        value={neighborhood}
        maxLength={120}
        onChange={(event) => edit('neighborhood', setNeighborhood)(event.target.value)}
        required={fullMode}
      />
    </div>
  )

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
              <h1 className="text-2xl font-bold">{notStored ? t('portal.referral.notStoredTitle') : t('portal.referral.doneTitle')}</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground" role={notStored ? 'alert' : undefined}>
                {notStored ? t('portal.referral.notStoredBody') : t('portal.referral.doneBody')}
              </p>
            </>
          )}

          {state === 'ready' && !done && (
            <>
              <p className="page-kicker">{t('portal.referral.kicker')}</p>
              <h1 className="text-2xl font-bold">
                {cadastro
                  ? t('portal.referral.cadastroTitle')
                  : info?.referrerFirstName
                    ? t('portal.referral.titleNamed', { nome: info.referrerFirstName })
                    : t('portal.referral.title')}
              </h1>
              <p className="mb-6 mt-2 text-sm leading-6 text-muted-foreground">
                {cadastro
                  ? t('portal.referral.cadastroSubtitle')
                  : provider
                    ? t('portal.referral.subtitle', { provedor: provider })
                    : t('portal.referral.subtitleNoProvider')}
              </p>
              <form className="space-y-4" onSubmit={submit} onChange={() => error && setError('')}>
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
                {!fullMode && neighborhoodField}
                <fieldset className="space-y-4 border-t pt-4">
                  <legend className="text-sm font-semibold">{cadastro ? t('portal.referral.cadastroLegend') : t('portal.referral.signupTitle')}</legend>
                  {!cadastro && <p className="text-xs leading-5 text-muted-foreground">{t('portal.referral.signupHint')}</p>}
                  <div>
                    <label className="field-label" htmlFor="referral-document">{t('portal.referral.document')}</label>
                    <input id="referral-document" className="modern-input" inputMode="numeric" value={document} maxLength={18} onChange={(event) => setDocument(event.target.value)} required={cadastro} />
                  </div>
                  {fullMode && (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="field-label" htmlFor="referral-zip">{t('portal.referral.zip')}</label>
                          <input
                            id="referral-zip"
                            className="modern-input"
                            inputMode="numeric"
                            value={zip}
                            maxLength={9}
                            placeholder="00000-000"
                            autoComplete="postal-code"
                            aria-describedby="referral-zip-status"
                            onChange={(event) => changeZip(event.target.value)}
                            required
                          />
                        </div>
                        <div>
                          <label className="field-label" htmlFor="referral-number">{t('portal.referral.number')}</label>
                          <input ref={numberRef} id="referral-number" className="modern-input" value={number} maxLength={20} onChange={(event) => setNumber(event.target.value)} required={cadastro} />
                        </div>
                      </div>
                      <p id="referral-zip-status" className="-mt-2 min-h-4 text-xs text-muted-foreground" role="status">
                        {zipStatus === 'loading' && t('portal.referral.zipLooking')}
                        {zipStatus === 'notfound' && t('portal.referral.zipNotFound')}
                      </p>
                      <div>
                        <label className="field-label" htmlFor="referral-street">{t('portal.referral.street')}</label>
                        <input id="referral-street" className="modern-input" value={street} maxLength={160} autoComplete="street-address" onChange={(event) => edit('street', setStreet)(event.target.value)} required />
                      </div>
                      {neighborhoodField}
                      <div className="grid grid-cols-3 gap-3">
                        <div className="col-span-2">
                          <label className="field-label" htmlFor="referral-city">{t('portal.referral.city')}</label>
                          <input id="referral-city" className="modern-input" value={city} maxLength={120} onChange={(event) => { setCityConfirmed(false); edit('city', setCity)(event.target.value) }} onBlur={() => setCityConfirmed(true)} required />
                        </div>
                        <div>
                          <label className="field-label" htmlFor="referral-state">{t('portal.referral.state')}</label>
                          <input id="referral-state" className="modern-input" value={stateUf} maxLength={2} onChange={(event) => edit('state', setStateUf)(event.target.value.toUpperCase())} required />
                        </div>
                      </div>
                      {hasCatalog && (
                        <fieldset className="space-y-3" aria-describedby={!cityFilled || (cityNotServed && cityConfirmed) ? 'referral-plan-hint' : undefined}>
                          <legend className="field-label" id="referral-plan-legend">{t('portal.referral.plan')}</legend>
                          {!cityFilled && <p id="referral-plan-hint" className="text-xs leading-5 text-muted-foreground">{t('portal.referral.planNeedCity')}</p>}
                          {cityNotServed && cityConfirmed && (
                            <div id="referral-plan-hint" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="alert">
                              {t('portal.referral.cityNotServed')}
                            </div>
                          )}
                          {offerCity && (
                            <div role="radiogroup" aria-labelledby="referral-plan-legend" className="space-y-2">
                              {offerCity.plans.map((plan, planIndex) => {
                                const checked = plan.id === chosenPlan?.id
                                return (
                                  <label
                                    key={plan.id}
                                    className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm focus-within:ring-2 focus-within:ring-primary ${checked ? 'border-primary bg-primary/10' : 'hover:bg-muted'}`}
                                  >
                                    <input
                                      type="radio"
                                      name="referral-plan"
                                      className="mt-1"
                                      value={plan.id}
                                      checked={checked}
                                      required
                                      aria-describedby={plan.description ? `referral-plan-desc-${planIndex}` : undefined}
                                      onChange={() => setPlanId(plan.id)}
                                    />
                                    <span className="min-w-0 flex-1">
                                      <span className="flex flex-wrap items-center gap-2">
                                        <span className="font-semibold">{plan.label}</span>
                                        {plan.featured && <span className="modern-badge-success">{t('portal.referral.planFeatured')}</span>}
                                      </span>
                                      {plan.description && (
                                        <span id={`referral-plan-desc-${planIndex}`} className="mt-0.5 block text-xs leading-5 text-muted-foreground">{plan.description}</span>
                                      )}
                                      <span className="mt-1 flex flex-wrap items-baseline gap-2">
                                        {plan.discountCents > 0 && (
                                          <s className="text-xs text-muted-foreground">
                                            <span className="sr-only">{t('portal.referral.planNormal')} </span>
                                            {formatBRL(plan.priceCents, locale)}
                                          </s>
                                        )}
                                        <span className="font-bold">{formatBRL(plan.finalCents, locale)}</span>
                                        <span className="text-xs text-muted-foreground">{t('portal.referral.perMonth')}</span>
                                      </span>
                                    </span>
                                  </label>
                                )
                              })}
                            </div>
                          )}
                          {chosenPlan && (
                            <div className="rounded-md border border-primary/40 bg-primary/5 p-3 text-sm" role="status" aria-live="polite">
                              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('portal.referral.planChosen')}</p>
                              <p className="mt-1 font-semibold">{chosenPlan.label}</p>
                              <p className="text-lg font-bold">
                                {formatBRL(chosenPlan.finalCents, locale)} <span className="text-xs font-normal text-muted-foreground">{t('portal.referral.perMonth')}</span>
                              </p>
                              {chosenPlan.discountCents > 0 && (
                                <p className="text-xs leading-5 text-muted-foreground">
                                  {t('portal.referral.planChosenDiscount', { normal: formatBRL(chosenPlan.priceCents, locale), discount: formatBRL(chosenPlan.discountCents, locale) })}
                                </p>
                              )}
                              {chosenPlan.description && <p className="mt-1 text-xs leading-5 text-muted-foreground">{chosenPlan.description}</p>}
                            </div>
                          )}
                        </fieldset>
                      )}
                      {!hasCatalog && (info?.signup?.plans.length ?? 0) > 0 && (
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
                      <div className="space-y-3 border-t pt-4">
                        <p className="text-sm font-semibold">{t('portal.referral.attach.title')}</p>
                        {ATTACHMENT_KINDS.map((kind) => (
                          <ReferralAttachmentField
                            key={kind}
                            kind={kind}
                            token={token}
                            value={attachments[kind]}
                            onChange={(value) => setAttachment(kind, value)}
                            onBusyChange={(busy) => setBusy(kind, busy)}
                          />
                        ))}
                        <p className="text-xs leading-5 text-muted-foreground">{t('portal.referral.attach.lgpd')}</p>
                        {attachmentsMissing && !anyUploading && (
                          <p className="text-xs leading-5 text-muted-foreground">{t('portal.referral.attach.missing')}</p>
                        )}
                      </div>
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
                  <div ref={errorRef} tabIndex={-1} className="rounded-md border border-destructive/35 bg-destructive/10 p-3 text-sm text-foreground" role="alert">
                    {error}
                  </div>
                )}
                <button className="modern-button w-full" type="submit" disabled={!canSubmit} aria-describedby={[planHelp ? 'referral-submit-plan-help' : '', fullMode && !consent && !attachmentsMissing ? 'referral-submit-help' : ''].filter(Boolean).join(' ') || undefined}>
                  {sending ? <Icon name="refresh" size={17} className="animate-spin" /> : <Icon name="check" size={17} />}
                  {sending ? t('portal.referral.sending') : cadastro ? t('portal.referral.cadastroSubmit') : t('portal.referral.submit')}
                </button>
                {planHelp && (
                  <p id="referral-submit-plan-help" className="text-xs leading-5 text-muted-foreground">{t('portal.referral.planPickHelp')}</p>
                )}
                {fullMode && !consent && !attachmentsMissing && (
                  <p id="referral-submit-help" className="text-xs leading-5 text-muted-foreground">{t('portal.referral.consentHelp')}</p>
                )}
                <p className="text-xs leading-5 text-muted-foreground">{t('portal.referral.consent')}</p>
              </form>
            </>
          )}
        </section>
      </div>
    </main>
  )
}
