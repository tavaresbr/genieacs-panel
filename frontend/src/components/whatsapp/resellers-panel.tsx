'use client'

import { useCallback, useEffect, useState } from 'react'
import { whatsappAPI, type WhatsAppReseller, type WhatsAppResellerLogin, type WhatsAppTemplate, type WhatsAppResellerList, type WhatsAppResellerStatus } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { StatTile } from '@/components/ui/stat-tile'
import { useTranslation } from '@/contexts/language-context'
import { useAuth } from '@/contexts/auth-context'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { formatMoney } from '@/lib/money'
import { percentFromBp, type PortalReseller, reaisFromCents, reminderTemplatePayload, reminderTemplateSelectValue, resellerPayOutcome, resellerRatesFromInput } from '@/lib/referrals'
import { ResellerPortalTab } from '@/components/reseller-portal-tab'
import { ContactLink } from './contact-link'
import { ResellerCredentialsDialog } from './reseller-credentials-dialog'
import type { TranslationKey } from '@/lib/i18n'

/** A aba "Revendas": quem revende e o que falta pagar a cada um. Os padrões ficam em "Configurações". */

const STATUS_LABEL: Record<WhatsAppResellerStatus, TranslationKey> = {
  active: 'whatsapp.reseller.sActive',
  suspended: 'whatsapp.reseller.sSuspended',
  ended: 'whatsapp.reseller.sEnded'
}

function statusBadge(status: WhatsAppResellerStatus) {
  if (status === 'active') return 'modern-badge-success'
  if (status === 'suspended') return 'modern-badge-warning'
  return 'modern-badge'
}

/** A aba "Configurações": os padrões do programa. Só leitura até o operador clicar em Editar. */
export function ResellerSettings() {
  const { t } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const canManage = can('campaigns.manage')

  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [bonus, setBonus] = useState('')
  const [commission, setCommission] = useState('')
  const [windowMonths, setWindowMonths] = useState('')
  const [reminderTemplate, setReminderTemplate] = useState('')
  const [reminderInitial, setReminderInitial] = useState('')
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([])
  const [templatesState, setTemplatesState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await whatsappAPI.listResellers()
      if (res.success && res.data) {
        const { defaults } = res.data
        setBonus(reaisFromCents(defaults.bonusCents))
        setCommission(percentFromBp(defaults.commissionBp))
        setWindowMonths(String(defaults.windowMonths))
        const saved = reminderTemplateSelectValue(defaults.reminderTemplateId)
        setReminderTemplate(saved)
        setReminderInitial(saved)
      } else {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
      }
    } finally {
      setLoading(false)
    }
  }, [t, toast])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    let alive = true
    void whatsappAPI.listTemplates().then((res) => {
      if (alive && res.success && res.data) {
        setTemplates(res.data.filter((tpl) => tpl.active))
        setTemplatesState('loaded')
      } else if (alive) {
        setTemplatesState('failed')
      }
    }).catch(() => { if (alive) setTemplatesState('failed') })
    return () => { alive = false }
  }, [])

  const cancelEdit = async () => {
    setEditing(false)
    await load()
  }

  const saveDefaults = async () => {
    const rates = resellerRatesFromInput({ bonus, commission, windowMonths })
    if (!rates) {
      toast.error(t('whatsapp.reseller.invalidValues'))
      return
    }
    setSaving(true)
    try {
      const res = await whatsappAPI.saveResellerDefaults({ ...rates, ...reminderTemplatePayload({ selected: reminderTemplate, initial: reminderInitial, templates: templatesState }) })
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.reseller.defaultsSaved'))
      setEditing(false)
      await load()
    } finally {
      setSaving(false)
    }
  }

  const templateName = reminderTemplate
    ? templates.find((tpl) => String(tpl.id) === reminderTemplate)?.name ?? t('whatsapp.reseller.reminderTemplateInactive', { id: reminderTemplate })
    : t('whatsapp.reseller.reminderTemplateNone')
  const readOnly = !canManage || !editing

  return (
    <section className="space-y-5" data-testid="wa-reseller-settings">
      <header>
        <h2 className="section-heading">{t('whatsapp.referral.tabSettings')}</h2>
        <p className="section-description">{t('whatsapp.reseller.settingsHint')}</p>
      </header>

      <div className="modern-card space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t('whatsapp.reseller.defaultsTitle')}</h3>
          {canManage && !editing && (
            <button type="button" className="modern-button-secondary" disabled={loading} onClick={() => setEditing(true)}>
              {t('common.edit')}
            </button>
          )}
        </div>

        {readOnly ? (
          <dl className="grid gap-3 sm:grid-cols-3">
            <div>
              <dt className="field-label">{t('whatsapp.reseller.bonus')}</dt>
              <dd className="text-sm font-medium">{bonus || '—'}</dd>
            </div>
            <div>
              <dt className="field-label">{t('whatsapp.reseller.commission')}</dt>
              <dd className="text-sm font-medium">{commission || '—'}</dd>
            </div>
            <div>
              <dt className="field-label">{t('whatsapp.reseller.window')}</dt>
              <dd className="text-sm font-medium">{windowMonths || '—'}</dd>
            </div>
            <div className="sm:col-span-3">
              <dt className="field-label">{t('whatsapp.reseller.reminderTemplate')}</dt>
              <dd className="text-sm font-medium">{templatesState === 'loading' && reminderTemplate ? t('common.loading') : templateName}</dd>
              <p className="mt-1 text-xs text-muted-foreground">{t('whatsapp.reseller.reminderTemplateHint')}</p>
            </div>
          </dl>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="field-label" htmlFor="reseller-bonus">{t('whatsapp.reseller.bonus')}</label>
                <input id="reseller-bonus" className="modern-input w-full" inputMode="decimal" value={bonus} onChange={(e) => setBonus(e.target.value)} />
              </div>
              <div>
                <label className="field-label" htmlFor="reseller-commission">{t('whatsapp.reseller.commission')}</label>
                <input id="reseller-commission" className="modern-input w-full" inputMode="decimal" value={commission} onChange={(e) => setCommission(e.target.value)} />
              </div>
              <div>
                <label className="field-label" htmlFor="reseller-window">{t('whatsapp.reseller.window')}</label>
                <input id="reseller-window" className="modern-input w-full" inputMode="numeric" value={windowMonths} onChange={(e) => setWindowMonths(e.target.value)} />
              </div>
            </div>
            <div>
              <label className="field-label" htmlFor="reseller-reminder-template">{t('whatsapp.reseller.reminderTemplate')}</label>
              <select id="reseller-reminder-template" className="modern-input w-full sm:max-w-md" value={reminderTemplate} onChange={(e) => setReminderTemplate(e.target.value)}>
                <option value="">{t('whatsapp.reseller.reminderTemplateNone')}</option>
                {templatesState === 'loaded' && reminderTemplate && !templates.some((tpl) => String(tpl.id) === reminderTemplate) && (
                  <option value={reminderTemplate} disabled>{t('whatsapp.reseller.reminderTemplateInactive', { id: reminderTemplate })}</option>
                )}
                {templates.map((tpl) => <option key={tpl.id} value={String(tpl.id)}>{tpl.name}</option>)}
              </select>
              <p className="mt-1 text-xs text-muted-foreground">{t('whatsapp.reseller.reminderTemplateHint')}</p>
              {templatesState === 'failed' && <p className="mt-1 text-xs text-destructive">{t('whatsapp.reseller.reminderTemplatesFailed')}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="modern-button" disabled={saving} onClick={() => void saveDefaults()}>
                {t('whatsapp.reseller.defaultsSave')}
              </button>
              <button type="button" className="modern-button-secondary" disabled={saving} onClick={() => void cancelEdit()}>
                {t('common.cancel')}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  )
}

export function ResellersPanel() {
  const { t } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const canManage = can('campaigns.manage')

  const [data, setData] = useState<WhatsAppResellerList | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [editing, setEditing] = useState<WhatsAppReseller | null>(null)
  const [credentials, setCredentials] = useState<{ name: string; login: WhatsAppResellerLogin } | null>(null)
  const [preview, setPreview] = useState<{ name: string; panel: PortalReseller } | null>(null)

  // Painel da revenda como ela vê, só leitura: nada daqui envia mensagem nem altera dados.
  const openPreview = async (reseller: WhatsAppReseller) => {
    setBusyId(reseller.id)
    try {
      const res = await whatsappAPI.resellerPortalPreview(reseller.id)
      const panel = res.data?.panel
      if (!res.success || !panel || !panel.isReseller) {
        toast.error(res.message || t('whatsapp.reseller.preview.loadFailed'))
        return
      }
      setPreview({ name: reseller.name ?? reseller.contract, panel })
    } finally {
      setBusyId(null)
    }
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await whatsappAPI.listResellers()
      if (res.success && res.data) {
        setData(res.data)
      } else {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
      }
    } finally {
      setLoading(false)
    }
  }, [t, toast])

  useEffect(() => { void load() }, [load])

  const pay = async (reseller: WhatsAppReseller) => {
    const ok = await confirmDialog(t('whatsapp.reseller.payConfirm', {
      amount: formatMoney(reseller.dueCents, 'BRL'),
      name: reseller.name ?? reseller.contract,
      status: t(STATUS_LABEL[reseller.status])
    }))
    if (!ok) return
    setBusyId(reseller.id)
    try {
      const res = await whatsappAPI.payReseller(reseller.id, reseller.dueCents)
      const outcome = resellerPayOutcome(res)
      if (outcome.kind === 'changed') {
        // O devido mudou desde que a lista foi lida: nada foi pago. Atualiza a
        // tela e o operador confere o valor novo antes de confirmar de novo.
        toast.error(outcome.dueCents === null
          ? t('whatsapp.reseller.amountChangedNow')
          : t('whatsapp.reseller.amountChanged', { amount: formatMoney(outcome.dueCents, 'BRL') }))
        await load()
        return
      }
      if (outcome.kind === 'error') {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(t('whatsapp.reseller.paidAmount', { amount: formatMoney(outcome.paidCents, 'BRL') }))
      await load()
    } finally {
      setBusyId(null)
    }
  }

  // A senha nova só volta nesta resposta: vai direto para a janela de cópia.
  const resetPassword = async (reseller: WhatsAppReseller) => {
    const name = reseller.name ?? reseller.contract
    if (reseller.hasLogin && !await confirmDialog(t('whatsapp.reseller.resetPasswordConfirm', { name }), { danger: true })) return
    setBusyId(reseller.id)
    try {
      const res = await whatsappAPI.resetResellerPassword(reseller.id)
      if (!res.success || !res.data) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      setCredentials({ name, login: res.data.login })
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const setStatus = async (reseller: WhatsAppReseller, status: WhatsAppResellerStatus) => {
    setBusyId(reseller.id)
    try {
      const res = await whatsappAPI.updateReseller(reseller.id, { status })
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.reseller.updated'))
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const resellers = data?.resellers ?? []
  const activeCount = resellers.filter((r) => r.status === 'active').length

  return (
    <section className="space-y-5" data-testid="wa-resellers">
      <header>
        <h2 className="section-heading">{t('whatsapp.reseller.title')}</h2>
        <p className="section-description">{t('whatsapp.reseller.description')}</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label={t('whatsapp.reseller.statActive')} value={activeCount} />
        <StatTile label={t('whatsapp.reseller.statLinks')} value={data?.totals.linkCount ?? 0} />
        <StatTile label={t('whatsapp.reseller.statDue')} value={formatMoney(data?.totals.dueCents ?? 0, 'BRL')} />
      </div>

      {resellers.length === 0 ? (
        <div className="modern-card">
          <div className="empty-state">
            <p className="empty-state-title">{loading ? t('common.loading') : t('whatsapp.reseller.empty')}</p>
          </div>
        </div>
      ) : (
        <div className="modern-card overflow-x-auto">
          <table className="modern-table w-full text-sm">
            <thead>
              <tr>
                <th scope="col">{t('whatsapp.reseller.colReseller')}</th>
                <th scope="col">{t('whatsapp.reseller.colRates')}</th>
                <th scope="col">{t('whatsapp.reseller.colLinks')}</th>
                <th scope="col">{t('whatsapp.reseller.colDue')}</th>
                <th scope="col">{t('whatsapp.reseller.colPaid')}</th>
                <th scope="col">{t('whatsapp.reseller.colStatus')}</th>
                <th scope="col"><span className="sr-only">{t('whatsapp.reseller.pay')}</span></th>
              </tr>
            </thead>
            <tbody>
              {resellers.map((reseller) => (
                <tr key={reseller.id} data-reseller-id={reseller.id}>
                  <td className="font-medium">
                    <ContactLink contract={reseller.contract} name={reseller.name ?? reseller.contract} />
                    <span className="block font-mono text-xs text-muted-foreground">{reseller.contract}</span>
                  </td>
                  <td>{formatMoney(reseller.bonusCents, 'BRL')} / {percentFromBp(reseller.commissionBp)}%</td>
                  <td>{reseller.linkCount}</td>
                  <td>{formatMoney(reseller.dueCents, 'BRL')}</td>
                  <td>{formatMoney(reseller.paidCents, 'BRL')}</td>
                  <td><span className={statusBadge(reseller.status)}>{t(STATUS_LABEL[reseller.status])}</span></td>
                  <td className="space-x-2 whitespace-nowrap">
                    {canManage && reseller.dueCents > 0 && (
                      <button type="button" className="modern-button" disabled={busyId === reseller.id} onClick={() => void pay(reseller)}>
                        {t('whatsapp.reseller.pay')}
                      </button>
                    )}
                    {canManage && (
                      <button type="button" className="modern-button-secondary" disabled={busyId === reseller.id} onClick={() => void openPreview(reseller)}>
                        {t('whatsapp.reseller.preview.button')}
                      </button>
                    )}
                    {canManage && (
                      <button type="button" className="modern-button-secondary" disabled={busyId === reseller.id} onClick={() => setEditing(reseller)}>
                        {t('whatsapp.reseller.edit')}
                      </button>
                    )}
                    {canManage && reseller.status !== 'ended' && (
                      <button type="button" className="modern-button-secondary" disabled={busyId === reseller.id} onClick={() => void resetPassword(reseller)}>
                        {t(reseller.hasLogin ? 'whatsapp.reseller.resetPassword' : 'whatsapp.reseller.createPassword')}
                      </button>
                    )}
                    {canManage && reseller.status === 'active' && (
                      <button type="button" className="modern-button-secondary" disabled={busyId === reseller.id} onClick={() => void setStatus(reseller, 'suspended')}>
                        {t('whatsapp.reseller.suspend')}
                      </button>
                    )}
                    {canManage && reseller.status !== 'active' && (
                      <button type="button" className="modern-button-secondary" disabled={busyId === reseller.id} onClick={() => void setStatus(reseller, 'active')}>
                        {t('whatsapp.reseller.reactivate')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {credentials && (
        <ResellerCredentialsDialog name={credentials.name} login={credentials.login} onClose={() => setCredentials(null)} />
      )}
      {preview && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="reseller-preview">
          <div className="modal-panel max-h-[90vh] w-full max-w-4xl overflow-y-auto">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-400 bg-amber-100 px-3 py-2 text-sm text-amber-900">
              <span>{t('whatsapp.reseller.preview.banner', { name: preview.name })}</span>
              <button type="button" className="modern-button-secondary" onClick={() => setPreview(null)}>{t('whatsapp.reseller.preview.back')}</button>
            </div>
            <ResellerPortalTab data={preview.panel} />
          </div>
        </div>
      )}
      {editing && (
        <ResellerEditDialog
          reseller={editing}
          onClose={() => setEditing(null)}
          onDone={() => { setEditing(null); void load() }}
        />
      )}
    </section>
  )
}

/** Ajusta bônus, percentual e prazo de UMA revenda; o percentual só vale para vínculos novos. */
function ResellerEditDialog({ reseller, onClose, onDone }: {
  reseller: WhatsAppReseller
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [bonus, setBonus] = useState(reaisFromCents(reseller.bonusCents))
  const [commission, setCommission] = useState(percentFromBp(reseller.commissionBp))
  const [windowMonths, setWindowMonths] = useState(String(reseller.windowMonths))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = async () => {
    const rates = resellerRatesFromInput({ bonus, commission, windowMonths })
    if (!rates) {
      toast.error(t('whatsapp.reseller.invalidValues'))
      return
    }
    setSaving(true)
    try {
      const res = await whatsappAPI.updateReseller(reseller.id, rates)
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.reseller.updated'))
      onDone()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reseller-edit-title">
      <form
        className="modal-panel modern-card w-full max-w-md space-y-3 p-5 sm:p-6"
        data-testid="reseller-edit"
        onSubmit={(event) => { event.preventDefault(); void submit() }}
      >
        <h2 id="reseller-edit-title" className="section-heading">
          {t('whatsapp.reseller.editTitle', { name: reseller.name ?? reseller.contract })}
        </h2>
        <p className="section-description">{t('whatsapp.reseller.editHint')}</p>
        <div>
          <label className="field-label" htmlFor="reseller-edit-bonus">{t('whatsapp.reseller.bonus')}</label>
          <input id="reseller-edit-bonus" className="modern-input w-full" inputMode="decimal" value={bonus} autoFocus onChange={(e) => setBonus(e.target.value)} />
        </div>
        <div>
          <label className="field-label" htmlFor="reseller-edit-commission">{t('whatsapp.reseller.commission')}</label>
          <input id="reseller-edit-commission" className="modern-input w-full" inputMode="decimal" value={commission} onChange={(e) => setCommission(e.target.value)} />
        </div>
        <div>
          <label className="field-label" htmlFor="reseller-edit-window">{t('whatsapp.reseller.window')}</label>
          <input id="reseller-edit-window" className="modern-input w-full" inputMode="numeric" value={windowMonths} onChange={(e) => setWindowMonths(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="modern-button" disabled={saving}>{t('common.save')}</button>
        </div>
      </form>
    </div>
  )
}
