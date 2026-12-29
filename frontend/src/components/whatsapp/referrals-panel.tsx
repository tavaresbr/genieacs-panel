'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { whatsappAPI, type WhatsAppReferral, type WhatsAppReferralAttachment, type WhatsAppReferralList, type WhatsAppReferralStatus } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { useAuth } from '@/contexts/auth-context'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { ContactLink } from './contact-link'
import type { TranslationKey } from '@/lib/i18n'
import { StatTile } from '@/components/ui/stat-tile'
import { displayDate } from '@/lib/date-format'
import { referralActions } from '@/lib/referrals'
import { formatBRL } from '@/lib/referral-plan-catalog'
import { ATTACHMENT_KINDS, type AttachmentKind } from '@/lib/referral-attachments'
import { safeProofMime } from '@/lib/payment-proof'
import { escapeShouldClose, useDialogFocus } from '@/lib/use-dialog-focus'
import { ResellersPanel, ResellerSettings } from './resellers-panel'

/**
 * "Indique e ganhe": quem cada cliente indicou pelo link dele.
 *
 * O link abre uma página pública no portal do assinante; quem se cadastra cai
 * aqui, ligado ao contrato de quem indicou, e a equipe anda a situação à mão
 * (novo, contatado, virou cliente, recompensa dada).
 */

const STATUSES: WhatsAppReferralStatus[] = ['new', 'contacted', 'won', 'rewarded', 'lost']

const STATUS_LABEL: Record<WhatsAppReferralStatus, TranslationKey> = {
  new: 'whatsapp.referral.sNew',
  contacted: 'whatsapp.referral.sContacted',
  won: 'whatsapp.referral.sWon',
  rewarded: 'whatsapp.referral.sRewarded',
  lost: 'whatsapp.referral.sLost'
}

function ConfirmReferralDialog({ referral, onClose, onDone }: {
  referral: WhatsAppReferral
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [term, setTerm] = useState('')
  const [options, setOptions] = useState<{ contract: string; name: string | null }[]>([])
  const [chosen, setChosen] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)

  const panelRef = useRef<HTMLDivElement>(null)
  useDialogFocus(panelRef, 'input')
  // Esc fecha (menos durante o envio); a janela é modal e o foco fica nela.
  const savingRef = useRef(false)
  useEffect(() => { savingRef.current = saving }, [saving])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !savingRef.current && escapeShouldClose(event, event.target, false)) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Cada busca vale só até a próxima: a resposta velha não sobrescreve a nova, e
  // uma busca que falha também destrava o "procurando".
  useEffect(() => {
    let alive = true
    setSearching(true)
    const timer = setTimeout(() => {
      void whatsappAPI.searchReferralContracts(term.trim())
        .then((res) => {
          if (!alive) return
          const found = res.success && res.data ? res.data.contracts : []
          setOptions(found)
          // O contrato escolhido que saiu da lista não pode ser confirmado às cegas.
          setChosen((current) => (current && found.some((option) => option.contract === current) ? current : null))
        })
        .catch(() => { if (alive) setOptions([]) })
        .finally(() => { if (alive) setSearching(false) })
    }, 250)
    return () => { alive = false; clearTimeout(timer) }
  }, [term])

  const submit = async () => {
    if (!chosen) return
    setSaving(true)
    try {
      const res = await whatsappAPI.confirmReferral(referral.id, chosen)
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.referral.confirmed'))
      onDone()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="referral-confirm-title">
      <div ref={panelRef} className="modal-panel modern-card max-w-xl p-5 sm:p-6">
        <h2 id="referral-confirm-title" className="section-heading mb-1">
          {t('whatsapp.referral.confirmTitle', { name: referral.name })}
        </h2>
        <p className="section-description mb-4">{t('whatsapp.referral.confirmHint')}</p>
        <input
          type="text"
          className="modern-input w-full"
          placeholder={t('whatsapp.referral.confirmSearch')}
          aria-label={t('whatsapp.referral.confirmSearch')}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
        />
        <ul className="mt-3 max-h-64 divide-y divide-border overflow-y-auto" aria-busy={searching}>
          {options.map((option) => (
            <li key={option.contract}>
              <button
                type="button"
                aria-pressed={chosen === option.contract}
                className={`flex w-full items-center justify-between gap-3 px-2 py-2 text-left text-sm hover:bg-muted ${chosen === option.contract ? 'bg-muted font-semibold' : ''}`}
                onClick={() => setChosen(option.contract)}
              >
                <span className="wrap-anywhere">{option.name ?? '—'}</span>
                <span className="font-mono text-xs">{option.contract}</span>
              </button>
            </li>
          ))}
          {!searching && options.length === 0 && (
            <li className="py-3 text-sm text-muted-foreground">{t('whatsapp.referral.confirmNone')}</li>
          )}
        </ul>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onClose} disabled={saving}>{t('common.cancel')}</button>
          <button type="button" className="modern-button" disabled={!chosen || saving} onClick={() => void submit()}>
            {t('whatsapp.referral.confirmSubmit')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** `initialStatus`: o aviso do sino leva direto às indicações novas. */
export function ReferralsPanel({ initialStatus = '' }: { initialStatus?: WhatsAppReferralStatus | '' } = {}) {
  const [tab, setTab] = useState<'customers' | 'resellers' | 'settings'>('customers')
  const { t } = useTranslation()
  return (
    <div className="space-y-5">
      <div className="flex gap-2" role="tablist" aria-label={t('whatsapp.referral.title')}>
        <button type="button" role="tab" aria-selected={tab === 'customers'} className={tab === 'customers' ? 'modern-badge-info' : 'modern-badge'} onClick={() => setTab('customers')}>
          {t('whatsapp.referral.tabCustomers')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'resellers'} className={tab === 'resellers' ? 'modern-badge-info' : 'modern-badge'} onClick={() => setTab('resellers')}>
          {t('whatsapp.referral.tabResellers')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'modern-badge-info' : 'modern-badge'} onClick={() => setTab('settings')}>
          {t('whatsapp.referral.tabSettings')}
        </button>
      </div>
      {tab === 'customers' ? <CustomersReferrals initialStatus={initialStatus} /> : tab === 'resellers' ? <ResellersPanel /> : <ResellerSettings />}
    </div>
  )
}

const ATTACHMENT_CHIP_KEYS: Record<AttachmentKind, TranslationKey> = {
  doc_front: 'whatsapp.referral.attachments.docFront',
  doc_back: 'whatsapp.referral.attachments.docBack',
  address_proof: 'whatsapp.referral.attachments.addressProof'
}

/**
 * Abre um anexo do cadastro numa aba nova. A rota exige a sessão (cabeçalho),
 * então os bytes vêm como blob e a aba recebe um endereço de objeto, revogado
 * depois. A aba é aberta antes do download, para o bloqueador de pop-up ver o
 * clique, e só um tipo que o navegador abre sem executar nada é entregue.
 */
async function openReferralAttachment(referralId: number, attachment: WhatsAppReferralAttachment) {
  const tab = window.open('', '_blank')
  if (!tab) return { ok: false as const, code: 'popup_blocked', message: undefined }
  tab.opener = null
  const res = await whatsappAPI.referralAttachmentFile(referralId, attachment.id)
  const mime = res.success && res.blob ? safeProofMime(res.blob.type) : null
  if (!res.success || !res.blob || !mime) {
    tab.close()
    return { ok: false as const, code: res.code, message: res.message }
  }
  const url = URL.createObjectURL(new Blob([res.blob], { type: mime }))
  tab.location.href = url
  window.setTimeout(() => URL.revokeObjectURL(url), 30 * 60 * 1000)
  return { ok: true as const }
}

/** Os três anexos do cadastro completo, cada um com "Ver"; vazio nas indicações antigas, sem alarme. */
function ReferralAttachmentChips({ referral, canView }: { referral: WhatsAppReferral; canView: boolean }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [busyId, setBusyId] = useState<number | null>(null)
  const attachments = referral.attachments ?? []
  if (attachments.length === 0) {
    return <span className="block" data-testid="referral-no-attachments">{t('whatsapp.referral.attachments.none')}</span>
  }
  const open = async (attachment: WhatsAppReferralAttachment) => {
    setBusyId(attachment.id)
    try {
      const result = await openReferralAttachment(referral.id, attachment)
      if (!result.ok) toast.error(result.code === 'popup_blocked' ? t('whatsapp.referral.attachments.popupBlocked') : result.message || whatsappErrorMessage(t, result.code))
    } finally {
      setBusyId(null)
    }
  }
  return (
    <span className="flex flex-wrap gap-1.5" data-testid="referral-attachments">
      {ATTACHMENT_KINDS.map((kind) => {
        const attachment = attachments.find((item) => item.kind === kind)
        if (!attachment) return null
        return (
          <span key={kind} className="modern-badge inline-flex items-center gap-1.5">
            {t(ATTACHMENT_CHIP_KEYS[kind])}
            {canView && (
              <button type="button" className="underline" disabled={busyId === attachment.id} onClick={() => void open(attachment)}>
                {t('whatsapp.referral.attachments.view')}
              </button>
            )}
          </span>
        )
      })}
    </span>
  )
}

function CustomersReferrals({ initialStatus = '' }: { initialStatus?: WhatsAppReferralStatus | '' }) {
  const { t, formatDateTime } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const canManage = can('campaigns.manage')

  const [data, setData] = useState<WhatsAppReferralList | null>(null)
  const [filter, setFilter] = useState<WhatsAppReferralStatus | '' | 'awaiting'>(initialStatus)
  const [revealed, setRevealed] = useState<Record<number, string>>({})
  const [loading, setLoading] = useState(true)
  const [baseUrl, setBaseUrl] = useState('')
  const [savingUrl, setSavingUrl] = useState(false)
  const [generalLink, setGeneralLink] = useState('')
  const [savingGeneral, setSavingGeneral] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [confirming, setConfirming] = useState<WhatsAppReferral | null>(null)

  // Só a última leitura vale: clicar em "Novo" e logo em "Perdido" não pode
  // mostrar a lista de "Novo" sob a aba "Perdido" se a resposta velha chegar depois.
  const loadSeq = useRef(0)
  const load = useCallback(async () => {
    loadSeq.current += 1
    const mine = loadSeq.current
    setLoading(true)
    try {
      const res = await whatsappAPI.listReferrals(filter === 'awaiting' ? 'new' : filter)
      if (mine !== loadSeq.current) return
      if (res.success && res.data) {
        setData(res.data)
        setBaseUrl((current) => current || res.data?.baseUrl || '')
        setGeneralLink((current) => current || res.data?.generalLink || '')
      } else {
        toast.error(whatsappErrorMessage(t, res.code))
      }
    } finally {
      if (mine === loadSeq.current) setLoading(false)
    }
  }, [filter, t, toast])

  useEffect(() => { void load() }, [load])

  const saveUrl = async () => {
    setSavingUrl(true)
    try {
      const res = await whatsappAPI.setReferralBaseUrl(baseUrl.trim())
      if (!res.success) {
        toast.error(whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('common.save'))
      await load()
    } finally {
      setSavingUrl(false)
    }
  }

  const saveGeneral = async () => {
    setSavingGeneral(true)
    try {
      const res = await whatsappAPI.setReferralGeneralLink(generalLink.trim())
      if (!res.success) {
        toast.error(whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('common.save'))
      await load()
    } finally {
      setSavingGeneral(false)
    }
  }

  const move = async (referral: WhatsAppReferral, status: WhatsAppReferralStatus) => {
    setBusyId(referral.id)
    try {
      const res = await whatsappAPI.updateReferral(referral.id, { status })
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const grant = async (referral: WhatsAppReferral) => {
    setBusyId(referral.id)
    try {
      const res = await whatsappAPI.grantReferral(referral.id)
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.referral.granted'))
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const reveal = async (referral: WhatsAppReferral) => {
    const res = await whatsappAPI.referralDocument(referral.id)
    if (res.success && res.data) {
      const document = res.data.document
      setRevealed((current) => ({ ...current, [referral.id]: document }))
    } else {
      toast.error(res.message || whatsappErrorMessage(t, res.code))
    }
  }

  const rows = data?.referrals ?? []
  const shown = filter === 'awaiting' ? rows.filter((row) => row.signup && row.status === 'new') : rows
  const toGrantCount = rows.filter((row) => row.confirmedAt && row.rewardStatus === 'due').length
  const grantedCount = rows.filter((row) => row.rewardStatus === 'granted').length
  const confirmedCount = rows.filter((row) => row.confirmedAt).length

  const total = data ? STATUSES.reduce((sum, status) => sum + (data.counts[status] ?? 0), 0) : 0

  return (
    <section className="space-y-5" data-testid="wa-referrals">
      <header>
        <h2 className="section-heading">{t('whatsapp.referral.title')}</h2>
        <p className="section-description">{t('whatsapp.referral.description')}</p>
      </header>

      <div className="modern-card space-y-2 p-4 sm:p-5">
        <label className="field-label" htmlFor="referral-base-url">{t('whatsapp.referral.baseUrl')}</label>
        <div className="flex flex-wrap gap-2">
          <input
            id="referral-base-url"
            className="modern-input min-w-0 flex-1"
            value={baseUrl}
            disabled={!canManage}
            placeholder="https://portal.seuprovedor.com.br"
            onChange={(event) => setBaseUrl(event.target.value)}
          />
          {canManage && (
            <button type="button" className="modern-button" disabled={savingUrl} onClick={() => void saveUrl()}>
              {t('whatsapp.referral.baseUrlSave')}
            </button>
          )}
        </div>
        <p className="field-hint">{t('whatsapp.referral.baseUrlHint')}</p>
        {data && !data.baseUrl && <p className="text-sm text-destructive">{t('whatsapp.referral.baseUrlMissing')}</p>}
        {data && !data.linksReady && <p className="text-sm text-destructive">{t('whatsapp.referral.noSecret')}</p>}
      </div>

      <div className="modern-card space-y-2 p-4 sm:p-5">
        <label className="field-label" htmlFor="referral-general-link">{t('whatsapp.referral.generalLink')}</label>
        <div className="flex flex-wrap gap-2">
          <input
            id="referral-general-link"
            className="modern-input min-w-0 flex-1"
            value={generalLink}
            disabled={!canManage}
            placeholder={data?.generalLinkDefault ?? 'https://portal.exemplo.com/indique'}
            onChange={(event) => setGeneralLink(event.target.value)}
          />
          {canManage && (
            <button type="button" className="modern-button" disabled={savingGeneral} onClick={() => void saveGeneral()}>
              {t('whatsapp.referral.generalLinkSave')}
            </button>
          )}
        </div>
        <p className="field-hint">{t('whatsapp.referral.generalLinkHint')}</p>
        {data?.generalLinkDefault && (
          <p className="field-hint">{t('whatsapp.referral.generalLinkDefaultHint', { link: data.generalLinkDefault })}</p>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <StatTile label={t('whatsapp.referral.statTotal')} value={total} />
        {filter === '' && (
          <>
            <StatTile label={t('whatsapp.referral.statConfirmed')} value={confirmedCount} />
            <StatTile label={t('whatsapp.referral.statToGrant')} value={toGrantCount} />
            <StatTile label={t('whatsapp.referral.statGranted')} value={grantedCount} />
          </>
        )}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label={t('whatsapp.referral.title')}>
        <button
          type="button"
          role="tab"
          aria-selected={filter === ''}
          className={filter === '' ? 'modern-badge-info' : 'modern-badge'}
          onClick={() => setFilter('')}
        >
          {t('whatsapp.referral.filterAll')} · {total}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'awaiting'}
          className={filter === 'awaiting' ? 'modern-badge-info' : 'modern-badge'}
          onClick={() => setFilter('awaiting')}
        >
          {t('whatsapp.referral.filterAwaiting')} · {data?.counts.awaiting ?? 0}
        </button>
        {STATUSES.map((status) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={filter === status}
            className={filter === status ? 'modern-badge-info' : 'modern-badge'}
            onClick={() => setFilter(status)}
          >
            {t(STATUS_LABEL[status])} · {data?.counts[status] ?? 0}
          </button>
        ))}
      </div>

      {!data || shown.length === 0 ? (
        <div className="modern-card">
          <div className="empty-state">
            <p className="empty-state-title">{loading ? t('common.loading') : t('whatsapp.referral.empty')}</p>
          </div>
        </div>
      ) : (
        <div className="modern-card overflow-x-auto">
          <table className="modern-table w-full text-sm">
            <thead>
              <tr>
                <th scope="col">{t('whatsapp.referral.colReferred')}</th>
                <th scope="col">{t('whatsapp.referral.colReferrer')}</th>
                <th scope="col">{t('whatsapp.referral.colNeighborhood')}</th>
                <th scope="col">{t('whatsapp.referral.colStatus')}</th>
                <th scope="col">{t('whatsapp.referral.colFreeMonth')}</th>
                <th scope="col"><span className="sr-only">{t('whatsapp.referral.confirm')}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((referral) => (
                <tr key={referral.id} data-referral-id={referral.id}>
                  <td>
                    <span className="font-medium">{referral.name}</span>
                    <span className="block font-mono text-xs text-muted-foreground">{referral.phone}</span>
                    <span className="block text-xs text-muted-foreground">{referral.createdAt ? formatDateTime(referral.createdAt) : '—'}</span>
                    {referral.signup && (
                      <div className="mt-1 space-y-0.5 text-xs text-muted-foreground" data-testid="referral-signup">
                        <span className="block font-mono">
                          {revealed[referral.id] ?? referral.documentMasked}
                          {canManage && !revealed[referral.id] && (
                            <button type="button" className="ms-2 underline" onClick={() => void reveal(referral)}>
                              {t('whatsapp.referral.showDocument')}
                            </button>
                          )}
                        </span>
                        {referral.address && (
                          <span className="block">
                            {[referral.address.street, referral.address.number, referral.address.city && `${referral.address.city}/${referral.address.state ?? ''}`, referral.address.zip].filter(Boolean).join(', ')}
                          </span>
                        )}
                        {(referral.planName || referral.dueDayLabel) && (
                          <span className="block">{[
                            referral.planName,
                            // O valor com desconto oferecido no cadastro.
                            referral.planPriceCents != null && formatBRL(referral.planPriceCents - (referral.planDiscountCents ?? 0)),
                            referral.dueDayLabel
                          ].filter(Boolean).join(' · ')}</span>
                        )}
                        <ReferralAttachmentChips referral={referral} canView={canManage} />
                        {referral.marketingConsent && <span className="modern-badge-info">{t('whatsapp.referral.marketingOk')}</span>}
                        {referral.existingContract && (
                          <span className="modern-badge-warning">{t('whatsapp.referral.alreadyClient', { contract: referral.existingContract })}</span>
                        )}
                      </div>
                    )}
                  </td>
                  <td>
                    {referral.externalReferrer ? (
                      <>
                        <span className="font-medium">{referral.referrerName ?? '—'}</span>
                        {referral.referrerPhone && (
                          <span className="block font-mono text-xs text-muted-foreground">{referral.referrerPhone}</span>
                        )}
                        <span className="block text-xs text-muted-foreground">{t('whatsapp.referral.externalReferrer')}</span>
                      </>
                    ) : (
                      <ContactLink contract={referral.referrerContract} name={referral.referrerName ?? referral.referrerContract} />
                    )}
                  </td>
                  <td>{referral.neighborhood ?? '—'}</td>
                  <td>
                    <select
                      className="modern-input"
                      aria-label={t('whatsapp.referral.colStatus')}
                      value={referral.status}
                      disabled={!canManage || busyId === referral.id}
                      onChange={(event) => void move(referral, event.target.value as WhatsAppReferralStatus)}
                    >
                      {STATUSES.map((status) => (
                        // Ganha e recompensada vêm de Confirmar e Concedida, não do seletor.
                        <option key={status} value={status} disabled={(status === 'won' || status === 'rewarded') && status !== referral.status}>
                          {t(STATUS_LABEL[status])}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="text-xs">
                    {referral.confirmedAt && !referral.resellerId ? (
                      <>
                        <span className="block">{t('whatsapp.referral.confirmedContract', { contract: referral.contract ?? '' })}</span>
                        {referral.rewardStatus === 'due' && <span className="modern-badge-warning">{t('whatsapp.referral.toGrant')}</span>}
                        {referral.rewardStatus === 'granted' && (
                          <span className="text-muted-foreground">{t('whatsapp.referral.grantedOn', { date: displayDate(referral.grantedAt) ?? '—' })}</span>
                        )}
                      </>
                    ) : '—'}
                  </td>
                  <td>
                    {canManage && referralActions(referral).includes('confirm') && (
                      <button type="button" className="modern-button" disabled={busyId === referral.id} onClick={() => setConfirming(referral)}>
                        {t('whatsapp.referral.confirm')}
                      </button>
                    )}
                    {canManage && referral.signup && referral.status === 'new' && (
                      <Link to={`/contacts/new?pedido=${referral.id}`} className="modern-button">
                        {t('whatsapp.referral.review')}
                      </Link>
                    )}
                    {canManage && referral.signup && referral.status === 'new' && (
                      <button type="button" className="modern-button" disabled={busyId === referral.id} onClick={() => void move(referral, 'lost')}>
                        {t('whatsapp.referral.reject')}
                      </button>
                    )}
                    {canManage && referralActions(referral).includes('grant') && (
                      <button type="button" className="modern-button" disabled={busyId === referral.id} onClick={() => void grant(referral)}>
                        {t('whatsapp.referral.grant')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {confirming && (
        <ConfirmReferralDialog
          referral={confirming}
          onClose={() => setConfirming(null)}
          onDone={() => { setConfirming(null); void load() }}
        />
      )}
    </section>
  )
}
