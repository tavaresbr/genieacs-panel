import { useEffect, useState, type ReactNode } from 'react'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { whatsappAPI, type WhatsAppReferredBy, type WhatsAppReseller } from '@/lib/api'
import { formatMoney } from '@/lib/money'
import { percentFromBp } from '@/lib/referrals'

type Referrer = { contract: string; name: string | null; reseller: boolean }

/** Quem indicou este cliente: o que já está registrado e, para quem gerencia, o botão de registrar. */
export function ReferralSection({ contracts, canManage, version, onChanged, bare = false, onRegisterSgp }: {
  contracts: string[]
  canManage: boolean
  /** Muda quando o vínculo muda em outro lugar da tela, para reler. */
  version: number
  onChanged: () => void
  /** Sem moldura: o formato de campo dentro do "Editar cadastro". */
  bare?: boolean
  /** Cliente só do painel: atalho para cadastrá-lo no SGP, de onde sai o contrato. */
  onRegisterSgp?: () => void
}) {
  const { t } = useTranslation()
  const [found, setFound] = useState<WhatsAppReferredBy[] | null>(null)
  const [registering, setRegistering] = useState(false)
  const key = contracts.join(',')

  useEffect(() => {
    if (contracts.length === 0) { setFound([]); return }
    let alive = true
    void whatsappAPI.referredBy(contracts).then((res) => {
      if (alive) setFound(res.success && res.data ? res.data.referredBy : [])
    })
    return () => { alive = false }
    // `key` stands for the contract list; `version` re-reads after a change.
  }, [key, version]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sem contrato (cliente criado só no painel) não há a quem ligar a indicação: o cartão
  // aparece mesmo assim, para dizer o que falta, em vez de sumir sem explicação.
  if (contracts.length === 0) {
    return bare ? null : (
      <section className="modern-card mt-5 p-5 sm:p-6" data-testid="referral-no-contract">
        <h2 className="section-heading mb-4">{t('contacts.referral.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('contacts.referral.noContract')}</p>
        {onRegisterSgp && (
          <button type="button" className="modern-button mt-3" onClick={onRegisterSgp}>{t('contacts.promote.button')}</button>
        )}
      </section>
    )
  }
  if (found === null) return null
  const current = found[0] ?? null
  const body: ReactNode = current ? (
    <div className="text-sm">
      <p className="font-medium wrap-anywhere">
        {t('contacts.referral.by', { name: current.referrerName ?? current.referrerContract })}
        <span className="ms-2 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold">
          {current.referrerType === 'reseller' ? t('contacts.referral.tagReseller') : t('contacts.referral.tagClient')}
        </span>
      </p>
      <p className="mt-1 text-muted-foreground">
        {current.referrerType === 'reseller'
          ? t('contacts.referral.resellerNote')
          : t(`contacts.referral.reward.${current.rewardStatus}`)}
        {current.manual && ` · ${t('contacts.referral.manual', { who: current.confirmedBy ?? '—' })}`}
      </p>
    </div>
  ) : (
    <p className="text-sm text-muted-foreground">{t('contacts.referral.none')}</p>
  )

  return (
    <>
      {bare ? (
        <div>
          <p className="field-label">{t('contacts.referral.field')}</p>
          {body}
        </div>
      ) : (
        <section className="modern-card mt-5 p-5 sm:p-6">
          <h2 className="section-heading mb-4">{t('contacts.referral.title')}</h2>
          {body}
        </section>
      )}
      {canManage && !current && (
        <div className={bare ? 'mt-2' : 'mt-3'}>
          <button type="button" className="modern-button-secondary" onClick={() => setRegistering(true)}>
            {t('contacts.referral.register')}
          </button>
        </div>
      )}
      {registering && (
        <RegisterReferralDialog
          contracts={contracts}
          onClose={() => setRegistering(false)}
          onDone={() => { setRegistering(false); onChanged() }}
        />
      )}
    </>
  )
}

function RegisterReferralDialog({ contracts, onClose, onDone }: {
  contracts: string[]
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [contract, setContract] = useState(contracts[0] ?? '')
  const [term, setTerm] = useState('')
  const [options, setOptions] = useState<Referrer[]>([])
  const [chosen, setChosen] = useState<Referrer | null>(null)
  const [reseller, setReseller] = useState<WhatsAppReseller | null>(null)
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    setSearching(true)
    const timer = setTimeout(() => {
      void whatsappAPI.searchReferrers(term.trim()).then((res) => {
        if (!alive) return
        setSearching(false)
        setOptions(res.success && res.data ? res.data.referrers.filter((r) => !contracts.includes(r.contract)) : [])
      })
    }, 250)
    return () => { alive = false; clearTimeout(timer) }
  }, [term]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setReseller(null)
    if (!chosen?.reseller) return
    let alive = true
    void whatsappAPI.listResellers().then((res) => {
      if (alive && res.success && res.data) {
        setReseller(res.data.resellers.find((r) => String(r.contract) === chosen.contract) ?? null)
      }
    })
    return () => { alive = false }
  }, [chosen])

  const submit = async () => {
    if (!chosen || !contract) return
    setSaving(true)
    try {
      const res = await whatsappAPI.createManualReferral(contract, chosen.contract)
      if (!res.success) {
        toast.error(res.message || whatsappErrorMessage(t, res.code))
        return
      }
      toast.success(res.message || t('whatsapp.referral.manualCreated'))
      onDone()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="referral-register-title">
      <div className="modal-panel modern-card max-w-xl p-5 sm:p-6">
        <h2 id="referral-register-title" className="section-heading mb-1">{t('contacts.referral.dialogTitle')}</h2>
        <p className="section-description mb-4">{t('contacts.referral.dialogHint')}</p>
        {contracts.length > 1 && (
          <div className="mb-3">
            <label className="field-label" htmlFor="referral-contract">{t('contacts.referral.contract')}</label>
            <select id="referral-contract" className="modern-input w-full" value={contract} onChange={(e) => setContract(e.target.value)}>
              {contracts.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        )}
        <input
          type="text"
          className="modern-input w-full"
          placeholder={t('contacts.referral.search')}
          aria-label={t('contacts.referral.search')}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          autoFocus
        />
        <ul className="mt-3 max-h-56 divide-y divide-border overflow-y-auto" role="listbox">
          {options.map((option) => (
            <li key={option.contract} role="option" aria-selected={chosen?.contract === option.contract}>
              <button
                type="button"
                className={`flex w-full items-center justify-between gap-3 px-2 py-2 text-left text-sm hover:bg-muted ${chosen?.contract === option.contract ? 'bg-muted font-semibold' : ''}`}
                onClick={() => setChosen(option)}
              >
                <span className="wrap-anywhere">
                  {option.name ?? '—'}
                  <span className="ms-2 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold">
                    {option.reseller ? t('contacts.referral.tagReseller') : t('contacts.referral.tagClient')}
                  </span>
                </span>
                <span className="font-mono text-xs">{option.contract}</span>
              </button>
            </li>
          ))}
          {!searching && options.length === 0 && (
            <li className="py-3 text-sm text-muted-foreground">{t('whatsapp.referral.confirmNone')}</li>
          )}
        </ul>
        {chosen && (
          <div className="mt-4 rounded-md border border-border bg-muted/40 p-3 text-sm" aria-live="polite">
            <p className="font-semibold">{t('contacts.referral.willHappen')}</p>
            {chosen.reseller ? (
              <p className="mt-1">
                {reseller
                  ? t('contacts.referral.consequenceReseller', {
                      commission: percentFromBp(reseller.commissionBp),
                      months: String(reseller.windowMonths),
                      bonus: formatMoney(reseller.bonusCents, 'BRL')
                    })
                  : t('contacts.referral.consequenceResellerPlain')}
              </p>
            ) : (
              <p className="mt-1">{t('contacts.referral.consequenceClient')}</p>
            )}
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="modern-button" disabled={!chosen || !contract || saving} onClick={() => void submit()}>
            {t('contacts.referral.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
