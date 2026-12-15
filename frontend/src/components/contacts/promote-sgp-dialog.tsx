import { useEffect, useMemo, useState } from 'react'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { contactsAPI, type ContactProfile, type PreRegistrationOptions } from '@/lib/api'
import { missingForSgp, suggestLogin, suggestPassword } from '@/lib/pre-registration'

/**
 * "Cadastrar no SGP" for a client typed only in the panel: the SGP gets the
 * client with a contract and this same record takes its id, so the sheet keeps
 * its history. What the sheet still lacks is listed first, with a way to fix it.
 */
export function PromoteSgpDialog({ profile, onClose, onEdit, onDone }: {
  profile: ContactProfile
  onClose: () => void
  /** Opens "Editar cadastro" to fill what is missing. */
  onEdit: () => void
  onDone: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const missing = useMemo(
    () => missingForSgp({ document: profile.fields.document.value, address: profile.fields.address.value }),
    [profile]
  )
  const [options, setOptions] = useState<PreRegistrationOptions | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [form, setForm] = useState({
    planId: '',
    dueDayId: '',
    login: suggestLogin(profile.fields.name.value ?? ''),
    password: suggestPassword(),
    sellerId: '',
    technicianId: ''
  })
  const [loginCheck, setLoginCheck] = useState<{ login: string; taken: boolean; suggestion: string | null } | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  useEffect(() => {
    if (missing.length > 0) { setLoaded(true); return }
    let alive = true
    void contactsAPI.preRegistrationOptions().then((res) => {
      if (!alive) return
      setLoaded(true)
      if (!res.success || !res.data) return
      const data = res.data
      setOptions(data)
      setForm((current) => ({
        ...current,
        planId: data.suggestedPlanId ? String(data.suggestedPlanId) : '',
        dueDayId: data.suggestedDueDayId ? String(data.suggestedDueDayId) : '',
        sellerId: data.defaultSellerId ? String(data.defaultSellerId) : ''
      }))
    })
    return () => { alive = false }
  }, [missing.length])

  const loginTyped = form.login.trim().toLowerCase()
  useEffect(() => {
    if (!options || !loginTyped) return
    const timer = window.setTimeout(() => {
      void contactsAPI.checkPreRegistrationLogin(loginTyped).then((res) => {
        if (res.success && res.data) setLoginCheck(res.data)
      })
    }, 400)
    return () => window.clearTimeout(timer)
  }, [options, loginTyped])
  const loginTaken = Boolean(loginTyped) && loginCheck?.login === loginTyped && loginCheck.taken

  const canSubmit = Boolean(options) && Boolean(form.planId) && Boolean(form.dueDayId) && !loginTaken && !saving

  const submit = async () => {
    if (!canSubmit) return
    setSaving(true)
    const res = await contactsAPI.promoteToSgp(profile.key, {
      planId: Number(form.planId),
      dueDayId: Number(form.dueDayId),
      login: form.login.trim(),
      password: form.password,
      ...(form.sellerId ? { sellerId: Number(form.sellerId) } : {}),
      ...(form.technicianId ? { technicianId: Number(form.technicianId) } : {})
    })
    setSaving(false)
    if (!res.success || !res.data) {
      toast.error(res.message || t('contacts.promote.failed'))
      return
    }
    if (res.data.filed === 'sgp') toast.success(t('contacts.promote.done'))
    else toast.warning(t('contacts.promote.pending'))
    onDone()
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="promote-sgp-title">
      <div className="modal-panel modern-card w-full max-w-lg space-y-3 p-5 sm:p-6" data-testid="promote-sgp">
        <h2 id="promote-sgp-title" className="section-heading">{t('contacts.promote.title')}</h2>
        <p className="section-description">{t('contacts.promote.intro')}</p>

        {missing.length > 0 ? (
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm" data-testid="promote-sgp-missing">
            <p className="font-medium">{t('contacts.promote.missingTitle')}</p>
            <ul className="mt-1 list-disc ps-5">
              {missing.map((field) => <li key={field}>{t(`contacts.promote.missing.${field}`)}</li>)}
            </ul>
            <button type="button" className="modern-button mt-3" onClick={onEdit}>{t('contacts.promote.fillIn')}</button>
          </div>
        ) : !loaded ? (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : !options || options.plans.length === 0 || options.dueDays.length === 0 ? (
          <p className="text-sm text-[hsl(var(--status-warning))]" data-testid="promote-sgp-no-options">{t('contacts.promote.noOptions')}</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="field-label" htmlFor="promote-plan">{t('contacts.new.plan')}</label>
              <select id="promote-plan" className="modern-input" value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
                <option value="">—</option>
                {options.plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="promote-due">{t('contacts.new.dueDay')}</label>
              <select id="promote-due" className="modern-input" value={form.dueDayId} onChange={(e) => setForm({ ...form, dueDayId: e.target.value })}>
                <option value="">—</option>
                {options.dueDays.map((day) => <option key={day.id} value={day.id}>{day.label}</option>)}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="promote-login">{t('contacts.new.login')}</label>
              <input
                id="promote-login"
                className="modern-input font-mono"
                autoComplete="off"
                value={form.login}
                aria-invalid={loginTaken || undefined}
                onChange={(e) => setForm({ ...form, login: e.target.value.replace(/\s/g, '') })}
              />
              {loginTaken && (
                <p className="mt-1 text-xs text-[hsl(var(--status-warning))]">
                  {t('contacts.new.loginTaken')}
                  {loginCheck?.suggestion && (
                    <>
                      {' '}
                      <button type="button" className="font-semibold underline" onClick={() => setForm({ ...form, login: loginCheck.suggestion ?? form.login })}>
                        {t('contacts.new.useLogin', { login: loginCheck.suggestion })}
                      </button>
                    </>
                  )}
                </p>
              )}
            </div>
            <div>
              <label className="field-label" htmlFor="promote-password">{t('contacts.new.password')}</label>
              <input id="promote-password" className="modern-input font-mono" autoComplete="off" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </div>
            {Boolean(options.sellers?.length) && (
              <div>
                <label className="field-label" htmlFor="promote-seller">{t('contacts.new.seller')}</label>
                <select id="promote-seller" className="modern-input" value={form.sellerId} onChange={(e) => setForm({ ...form, sellerId: e.target.value })}>
                  <option value="">—</option>
                  {options.sellers?.map((seller) => <option key={seller.id} value={seller.id}>{seller.label}</option>)}
                </select>
              </div>
            )}
            {Boolean(options.technicians?.length) && (
              <div>
                <label className="field-label" htmlFor="promote-technician">{t('contacts.new.technician')}</label>
                <select id="promote-technician" className="modern-input" value={form.technicianId} onChange={(e) => setForm({ ...form, technicianId: e.target.value })}>
                  <option value="">—</option>
                  {options.technicians?.map((tech) => <option key={tech.id} value={tech.id}>{tech.label}</option>)}
                </select>
              </div>
            )}
          </div>
        )}

        <p className="text-xs text-muted-foreground">{t('contacts.promote.asaasHint')}</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
          {missing.length === 0 && (
            <button type="button" className="modern-button" disabled={!canSubmit} onClick={() => void submit()}>
              {saving ? t('contacts.promote.submitting') : t('contacts.promote.submit')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
