'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { whatsappAPI } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useTranslation } from '@/contexts/language-context'
import { useAuth } from '@/contexts/auth-context'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { getActiveLocale } from '@/lib/i18n'
import {
  MAX_CITIES,
  MAX_CITY_NAME,
  MAX_DESCRIPTION,
  MAX_LABEL,
  MAX_PLANS_PER_CITY,
  catalogSaveErrorKey,
  cityNameError,
  copyCityPlans,
  draftHasErrors,
  draftSignature,
  draftToPayload,
  firstInvalidCity,
  finalCents,
  formatBRL,
  parseReaisToCents,
  planErrors,
  setFeatured,
  toDraft,
  type DraftCity,
  type DraftPlan,
} from '@/lib/referral-plan-catalog'

/**
 * "Planos por cidade" (Indicações › Configurações): quais planos do SGP aparecem
 * no formulário de cadastro do cliente em cada cidade, com nome amigável,
 * descrição, valor e desconto. O desconto é do provedor (vale para todas as
 * revendas). Um único PUT salva tudo.
 */
export function PlanCatalogSettings() {
  const { t } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const canManage = can('campaigns.manage')

  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [sgpPlans, setSgpPlans] = useState<{ id: string; name: string }[]>([])
  const [draft, setDraft] = useState<DraftCity[]>([])
  const [savedSignature, setSavedSignature] = useState('[]')
  const [selected, setSelected] = useState(0)
  const [saving, setSaving] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const [serverError, setServerError] = useState('')
  const [adding, setAdding] = useState(false)
  const [newCity, setNewCity] = useState('')
  const [newCityError, setNewCityError] = useState('')
  const [copyOpen, setCopyOpen] = useState(false)
  const [copyTarget, setCopyTarget] = useState('')

  const rootRef = useRef<HTMLDivElement>(null)
  // `t` e `toast` mudam de identidade (idioma): lidos por ref para trocar de idioma não recarregar e perder edições.
  const latest = useRef({ t, toast })
  useEffect(() => { latest.current = { t, toast } }, [t, toast])

  const load = useCallback(async () => {
    const { t, toast } = latest.current
    setLoading(true)
    setLoadFailed(false)
    try {
      const res = await whatsappAPI.referralPlanCatalog()
      if (res.success && res.data) {
        const next = toDraft(res.data.cities)
        setDraft(next)
        setSavedSignature(draftSignature(next))
        setSgpPlans(res.data.sgpPlans)
        setSelected(0)
      } else {
        setLoadFailed(true)
        toast.error(res.message || whatsappErrorMessage(t, res.code))
      }
    } catch {
      setLoadFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const dirty = draftSignature(draft) !== savedSignature

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  const city: DraftCity | undefined = draft[selected]
  const readOnly = !canManage

  const rows = useMemo(() => {
    if (!city) return []
    const known = new Set(sgpPlans.map((plan) => plan.id))
    const fromSgp = sgpPlans.map((plan) => ({ id: plan.id, name: plan.name, stale: false }))
    // Plano salvo que o SGP não lista mais: continua visível para poder ser tirado.
    const stale = city.plans.filter((plan) => !known.has(plan.planId)).map((plan) => ({ id: plan.planId, name: plan.planId, stale: true }))
    return [...fromSgp, ...stale]
  }, [city, sgpPlans])

  const updateCity = (index: number, update: (current: DraftCity) => DraftCity) =>
    setDraft((current) => current.map((item, i) => (i === index ? update(item) : item)))

  const updatePlan = (planId: string, patch: Partial<DraftPlan>) =>
    updateCity(selected, (current) => ({ ...current, plans: current.plans.map((plan) => (plan.planId === planId ? { ...plan, ...patch } : plan)) }))

  const togglePlan = (planId: string, name: string, on: boolean) =>
    updateCity(selected, (current) => {
      if (!on) return { ...current, plans: current.plans.filter((plan) => plan.planId !== planId) }
      if (current.plans.length >= MAX_PLANS_PER_CITY || current.plans.some((plan) => plan.planId === planId)) return current
      return { ...current, plans: [...current.plans, { planId, label: name, description: '', price: '', discount: '0,00', featured: false }] }
    })

  const addCity = () => {
    const name = newCity.trim().replace(/\s+/g, ' ')
    const next = [...draft, { name, plans: [] }]
    const problem = draft.length >= MAX_CITIES ? 'whatsapp.planCatalog.err.cityLimit' : cityNameError(next, next.length - 1)
    if (problem) {
      setNewCityError(t(problem))
      return
    }
    setDraft(next)
    setSelected(next.length - 1)
    setNewCity('')
    setNewCityError('')
    setAdding(false)
  }

  const removeCity = async () => {
    if (!city) return
    if (!(await confirmDialog(t('whatsapp.planCatalog.removeConfirm', { city: city.name }), { danger: true }))) return
    setDraft((current) => current.filter((_, i) => i !== selected))
    setSelected((current) => Math.max(0, current - 1))
    setCopyOpen(false)
  }

  const copyPlans = async () => {
    const target = Number(copyTarget)
    const destination = draft[target]
    if (!city || !destination || target === selected) return
    if (destination.plans.length > 0 && !(await confirmDialog(t('whatsapp.planCatalog.copyConfirm', { from: city.name, to: destination.name })))) return
    setDraft((current) => copyCityPlans(current, selected, target))
    setCopyOpen(false)
    setCopyTarget('')
    toast.success(t('whatsapp.planCatalog.copied', { to: destination.name }))
  }

  const save = async () => {
    setServerError('')
    const payload = draftToPayload(draft)
    if (!payload) {
      setShowErrors(true)
      const bad = firstInvalidCity(draft)
      if (bad >= 0) setSelected(bad)
      window.setTimeout(() => rootRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0)
      return
    }
    setShowErrors(false)
    setSaving(true)
    try {
      const res = await whatsappAPI.saveReferralPlanCatalog(payload.cities)
      if (!res.success || !res.data) {
        const key = catalogSaveErrorKey(res.code)
        setServerError(key ? t(key) : res.message || whatsappErrorMessage(t, res.code))
        return
      }
      const next = toDraft(res.data.cities)
      setDraft(next)
      setSavedSignature(draftSignature(next))
      if (res.data.sgpPlans) setSgpPlans(res.data.sgpPlans)
      setSelected((current) => Math.min(current, Math.max(0, next.length - 1)))
      toast.success(res.message || t('whatsapp.planCatalog.saved'))
      if ((res.data.dropped ?? 0) > 0) toast.warning(t('whatsapp.planCatalog.dropped', { n: res.data.dropped ?? 0 }))
    } finally {
      setSaving(false)
    }
  }

  const locale = getActiveLocale()
  const countLabel = (count: number) =>
    count === 0 ? t('whatsapp.planCatalog.none') : count === 1 ? t('whatsapp.planCatalog.countOne') : t('whatsapp.planCatalog.countMany', { n: count })
  const otherCities = draft.map((item, index) => ({ item, index })).filter(({ index }) => index !== selected)

  return (
    <div ref={rootRef} className="modern-card space-y-4 p-4 sm:p-5" data-testid="wa-plan-catalog">
      <header>
        <h3 className="text-sm font-semibold">{t('whatsapp.planCatalog.title')}</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('whatsapp.planCatalog.hint')}</p>
      </header>

      {loading && <p className="text-sm text-muted-foreground" aria-live="polite">{t('common.loading')}</p>}
      {!loading && loadFailed && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-sm text-destructive">{t('whatsapp.planCatalog.loadFailed')}</p>
          <button type="button" className="modern-button-secondary" onClick={() => void load()}>{t('common.retry')}</button>
        </div>
      )}

      {!loading && !loadFailed && (
        <>
          {readOnly && <p className="text-xs text-muted-foreground">{t('whatsapp.planCatalog.readOnly')}</p>}
          {draft.length === 0 && <p className="text-xs text-muted-foreground">{t('whatsapp.planCatalog.empty')}</p>}

          <div className="grid gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
            <div className="space-y-2">
              <h4 className="field-label" id="plan-catalog-cities-title">{t('whatsapp.planCatalog.cities')}</h4>
              <ul className="space-y-1" aria-labelledby="plan-catalog-cities-title">
                {draft.map((item, index) => (
                  <li key={index}>
                    <button
                      type="button"
                      className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-start text-sm ${index === selected ? 'border-primary bg-primary/10 font-semibold' : 'hover:bg-muted'}`}
                      aria-pressed={index === selected}
                      onClick={() => { setSelected(index); setCopyOpen(false) }}
                    >
                      <span className="min-w-0 truncate">{item.name || '—'}</span>
                      <span className={item.plans.length === 0 ? 'modern-badge-warning shrink-0' : 'modern-badge shrink-0'}>{countLabel(item.plans.length)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {canManage && !adding && (
                <button type="button" className="modern-button-secondary w-full" disabled={draft.length >= MAX_CITIES} onClick={() => setAdding(true)}>
                  + {t('whatsapp.planCatalog.addCity')}
                </button>
              )}
              {canManage && adding && (
                <form
                  className="space-y-2"
                  onSubmit={(event) => { event.preventDefault(); addCity() }}
                >
                  <label className="field-label" htmlFor="plan-catalog-new-city">{t('whatsapp.planCatalog.cityName')}</label>
                  <input
                    id="plan-catalog-new-city"
                    className="modern-input w-full"
                    value={newCity}
                    maxLength={MAX_CITY_NAME}
                    autoFocus
                    aria-invalid={newCityError ? true : undefined}
                    aria-describedby={newCityError ? 'plan-catalog-new-city-error' : undefined}
                    onChange={(event) => { setNewCity(event.target.value); setNewCityError('') }}
                  />
                  {newCityError && <p id="plan-catalog-new-city-error" className="text-xs text-destructive" role="alert">{newCityError}</p>}
                  <div className="flex gap-2">
                    <button type="submit" className="modern-button">{t('whatsapp.planCatalog.addCityConfirm')}</button>
                    <button type="button" className="modern-button-secondary" onClick={() => { setAdding(false); setNewCity(''); setNewCityError('') }}>{t('common.cancel')}</button>
                  </div>
                </form>
              )}
            </div>

            <div className="min-w-0 space-y-3">
              {!city && draft.length > 0 && <p className="text-sm text-muted-foreground">{t('whatsapp.planCatalog.selectCity')}</p>}
              {city && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold">{city.name} <span className="font-normal text-muted-foreground">· {countLabel(city.plans.length)}</span></h4>
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        {otherCities.length > 0 && (
                          <button type="button" className="modern-button-secondary" aria-expanded={copyOpen} onClick={() => setCopyOpen((open) => !open)}>
                            {t('whatsapp.planCatalog.copy')}
                          </button>
                        )}
                        <button type="button" className="modern-button-secondary" onClick={() => void removeCity()}>{t('whatsapp.planCatalog.removeCity')}</button>
                      </div>
                    )}
                  </div>

                  {canManage && copyOpen && (
                    <div className="flex flex-wrap items-end gap-2 rounded-md border p-3">
                      <div>
                        <label className="field-label" htmlFor="plan-catalog-copy-target">{t('whatsapp.planCatalog.copyTarget')}</label>
                        <select id="plan-catalog-copy-target" className="modern-input" value={copyTarget} onChange={(event) => setCopyTarget(event.target.value)}>
                          <option value="" />
                          {otherCities.map(({ item, index }) => <option key={index} value={String(index)}>{item.name}</option>)}
                        </select>
                      </div>
                      <button type="button" className="modern-button" disabled={copyTarget === ''} onClick={() => void copyPlans()}>{t('whatsapp.planCatalog.copyDo')}</button>
                    </div>
                  )}

                  {sgpPlans.length === 0 && <p className="text-xs text-muted-foreground">{t('whatsapp.planCatalog.sgpEmpty')}</p>}

                  {rows.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[56rem] text-sm">
                        <caption className="sr-only">{t('whatsapp.planCatalog.tableCaption', { city: city.name })}</caption>
                        <thead>
                          <tr className="text-start text-xs text-muted-foreground">
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colUse')}</th>
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colPlan')}</th>
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colLabel')}</th>
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colDescription')}</th>
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colPrice')}</th>
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colDiscount')}</th>
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colFinal')}</th>
                            <th scope="col" className="px-2 py-1 text-start">{t('whatsapp.planCatalog.colFeatured')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row, rowIndex) => {
                            const plan = city.plans.find((item) => item.planId === row.id)
                            const errors = plan && showErrors ? planErrors(plan) : {}
                            const price = plan ? parseReaisToCents(plan.price) : null
                            const discount = plan ? (plan.discount.trim() === '' ? 0 : parseReaisToCents(plan.discount)) : null
                            const fieldId = (field: string) => `plan-catalog-${selected}-${rowIndex}-${field}`
                            const describe = (field: 'label' | 'price' | 'discount') => (errors[field] ? `${fieldId(field)}-error` : undefined)
                            return (
                              <tr key={row.id} className="border-t align-top">
                                <td className="px-2 py-2">
                                  <input
                                    id={fieldId('use')}
                                    type="checkbox"
                                    checked={Boolean(plan)}
                                    disabled={readOnly || (!plan && city.plans.length >= MAX_PLANS_PER_CITY)}
                                    aria-label={t('whatsapp.planCatalog.useAria', { plan: row.name })}
                                    onChange={(event) => togglePlan(row.id, row.name, event.target.checked)}
                                  />
                                </td>
                                <td className="px-2 py-2">
                                  <span className="font-medium">{row.name}</span>
                                  {row.stale && <span className="ms-1 text-xs text-muted-foreground">({t('whatsapp.planCatalog.stale')})</span>}
                                </td>
                                {plan ? (
                                  <>
                                    <td className="px-2 py-2">
                                      <input
                                        id={fieldId('label')}
                                        className="modern-input w-full min-w-40"
                                        value={plan.label}
                                        maxLength={MAX_LABEL}
                                        disabled={readOnly}
                                        aria-label={`${t('whatsapp.planCatalog.colLabel')} — ${row.name}`}
                                        aria-invalid={errors.label ? true : undefined}
                                        aria-describedby={describe('label')}
                                        onChange={(event) => updatePlan(row.id, { label: event.target.value })}
                                      />
                                      {errors.label && <p id={`${fieldId('label')}-error`} className="mt-1 text-xs text-destructive" role="alert">{t(errors.label)}</p>}
                                    </td>
                                    <td className="px-2 py-2">
                                      <input
                                        id={fieldId('description')}
                                        className="modern-input w-full min-w-48"
                                        value={plan.description}
                                        maxLength={MAX_DESCRIPTION}
                                        disabled={readOnly}
                                        aria-label={`${t('whatsapp.planCatalog.colDescription')} — ${row.name}`}
                                        onChange={(event) => updatePlan(row.id, { description: event.target.value })}
                                      />
                                    </td>
                                    <td className="px-2 py-2">
                                      <input
                                        id={fieldId('price')}
                                        className="modern-input w-24"
                                        inputMode="decimal"
                                        value={plan.price}
                                        placeholder="99,90"
                                        disabled={readOnly}
                                        aria-label={`${t('whatsapp.planCatalog.colPrice')} — ${row.name}`}
                                        aria-invalid={errors.price ? true : undefined}
                                        aria-describedby={describe('price')}
                                        onChange={(event) => updatePlan(row.id, { price: event.target.value })}
                                      />
                                      {errors.price && <p id={`${fieldId('price')}-error`} className="mt-1 text-xs text-destructive" role="alert">{t(errors.price)}</p>}
                                    </td>
                                    <td className="px-2 py-2">
                                      <input
                                        id={fieldId('discount')}
                                        className="modern-input w-24"
                                        inputMode="decimal"
                                        value={plan.discount}
                                        placeholder="0,00"
                                        disabled={readOnly}
                                        aria-label={`${t('whatsapp.planCatalog.colDiscount')} — ${row.name}`}
                                        aria-invalid={errors.discount ? true : undefined}
                                        aria-describedby={describe('discount')}
                                        onChange={(event) => updatePlan(row.id, { discount: event.target.value })}
                                      />
                                      {errors.discount && <p id={`${fieldId('discount')}-error`} className="mt-1 max-w-40 text-xs text-destructive" role="alert">{t(errors.discount)}</p>}
                                    </td>
                                    <td className="whitespace-nowrap px-2 py-2 font-semibold">
                                      {price !== null && discount !== null && discount <= price ? formatBRL(finalCents(price, discount), locale) : '—'}
                                    </td>
                                    <td className="px-2 py-2">
                                      <input
                                        id={fieldId('featured')}
                                        type="checkbox"
                                        checked={plan.featured}
                                        disabled={readOnly}
                                        aria-label={`${t('whatsapp.planCatalog.colFeatured')} — ${row.name}`}
                                        onChange={(event) => updateCity(selected, (current) => setFeatured(current, row.id, event.target.checked))}
                                      />
                                    </td>
                                  </>
                                ) : (
                                  <td colSpan={6} className="px-2 py-2 text-xs text-muted-foreground">{t('whatsapp.planCatalog.notOffered')}</td>
                                )}
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {showErrors && draftHasErrors(draft) && (
            <p className="text-sm text-destructive" role="alert">{t('whatsapp.planCatalog.fixErrors')}</p>
          )}
          {serverError && <p className="text-sm text-destructive" role="alert">{serverError}</p>}

          {canManage && (
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="modern-button" disabled={saving || !dirty} onClick={() => void save()}>
                {saving ? t('whatsapp.planCatalog.saving') : t('whatsapp.planCatalog.save')}
              </button>
              {dirty && <span className="text-xs font-medium text-amber-600" role="status">{t('whatsapp.planCatalog.dirty')}</span>}
            </div>
          )}
        </>
      )}
    </div>
  )
}
