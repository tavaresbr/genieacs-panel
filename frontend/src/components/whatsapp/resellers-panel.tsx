'use client'

import { useCallback, useEffect, useState } from 'react'
import { whatsappAPI, type WhatsAppReseller, type WhatsAppResellerList, type WhatsAppResellerStatus } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { StatTile } from '@/components/ui/stat-tile'
import { useTranslation } from '@/contexts/language-context'
import { useAuth } from '@/contexts/auth-context'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { formatMoney } from '@/lib/money'
import { bpFromPercent, centsFromReais, percentFromBp, reaisFromCents, windowMonthsFromInput } from '@/lib/referrals'
import { ContactLink } from './contact-link'
import type { TranslationKey } from '@/lib/i18n'

/** A aba "Revendas": os padrões do programa, quem revende e o que falta pagar a cada um. */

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

export function ResellersPanel() {
  const { t } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const canManage = can('campaigns.manage')

  const [data, setData] = useState<WhatsAppResellerList | null>(null)
  const [loading, setLoading] = useState(true)
  const [bonus, setBonus] = useState('')
  const [commission, setCommission] = useState('')
  const [windowMonths, setWindowMonths] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await whatsappAPI.listResellers()
      if (res.success && res.data) {
        const list = res.data
        setData(list)
        setBonus(reaisFromCents(list.defaults.bonusCents))
        setCommission(percentFromBp(list.defaults.commissionBp))
        setWindowMonths(String(list.defaults.windowMonths))
      } else {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
      }
    } finally {
      setLoading(false)
    }
  }, [t, toast])

  useEffect(() => { void load() }, [load])

  const saveDefaults = async () => {
    const bonusCents = centsFromReais(bonus)
    const commissionBp = bpFromPercent(commission)
    const months = windowMonthsFromInput(windowMonths)
    if (bonusCents === null || commissionBp === null || months === null) {
      toast.error(t('whatsapp.reseller.invalidValues'))
      return
    }
    setSaving(true)
    try {
      const res = await whatsappAPI.saveResellerDefaults({ bonusCents, commissionBp, windowMonths: months })
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.reseller.defaultsSaved'))
      await load()
    } finally {
      setSaving(false)
    }
  }

  const pay = async (reseller: WhatsAppReseller) => {
    const ok = await confirmDialog(t('whatsapp.reseller.payConfirm', {
      amount: formatMoney(reseller.dueCents, 'BRL'),
      name: reseller.name ?? reseller.contract,
      status: t(STATUS_LABEL[reseller.status])
    }))
    if (!ok) return
    setBusyId(reseller.id)
    try {
      const res = await whatsappAPI.payReseller(reseller.id)
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.reseller.paid'))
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

      <div className="modern-card space-y-3 p-4 sm:p-5">
        <h3 className="text-sm font-semibold">{t('whatsapp.reseller.defaultsTitle')}</h3>
        <div className="grid gap-3 sm:grid-cols-4 sm:items-end">
          <div>
            <label className="field-label" htmlFor="reseller-bonus">{t('whatsapp.reseller.bonus')}</label>
            <input id="reseller-bonus" className="modern-input w-full" inputMode="decimal" value={bonus} disabled={!canManage} onChange={(e) => setBonus(e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="reseller-commission">{t('whatsapp.reseller.commission')}</label>
            <input id="reseller-commission" className="modern-input w-full" inputMode="decimal" value={commission} disabled={!canManage} onChange={(e) => setCommission(e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="reseller-window">{t('whatsapp.reseller.window')}</label>
            <input id="reseller-window" className="modern-input w-full" inputMode="numeric" value={windowMonths} disabled={!canManage} onChange={(e) => setWindowMonths(e.target.value)} />
          </div>
          {canManage && (
            <button type="button" className="modern-button" disabled={saving} onClick={() => void saveDefaults()}>
              {t('whatsapp.reseller.defaultsSave')}
            </button>
          )}
        </div>
      </div>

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
    </section>
  )
}
