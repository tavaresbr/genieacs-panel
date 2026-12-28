'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { contactsAPI, type ContactPaymentProof, type ContactProfileContract } from '@/lib/api'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useTranslation } from '@/contexts/language-context'
import { failureText } from '@/lib/failure-message'
import { formatFileSize } from '@/lib/firmware'
import { formatBrl, formatSgpDate } from '@/lib/sgp'
import { parseAmountToCents } from '@/lib/utils'
import {
  PROOF_ACCEPT,
  proofApiErrorKey,
  safeProofMime,
  sortProofs,
  validateProofFile,
  type ProofMeta
} from '@/lib/payment-proof'
import type { TranslationKey } from '@/lib/i18n/dictionary'

/**
 * A reason for a refused proof upload, in the operator's language: the API's
 * `code` when we know it, else the reason the API layer already worded.
 */
export function proofFailure(
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
  base: string,
  res: { code?: string; message?: string }
): string {
  const key = proofApiErrorKey(res.code)
  return failureText(base, { message: key ? t(key) : res.message })
}

/**
 * The file field: a label, the chooser (the camera on a phone), the chosen
 * file's name and size with "remove", a small preview for an image and an icon
 * for a PDF. The file name is always rendered as text, never as HTML, and the
 * preview's object URL is revoked as soon as it is replaced or the field goes.
 */
export function ProofFileField({ file, onChange, disabled = false, label }: {
  file: File | null
  onChange: (file: File | null) => void
  disabled?: boolean
  label: string
}) {
  const { t } = useTranslation()
  const id = useId()
  const errorId = `${id}-error`
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<TranslationKey | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const isImage = Boolean(file && file.type.startsWith('image/'))

  useEffect(() => {
    if (!file || !isImage) {
      setPreviewUrl(null)
      return
    }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file, isImage])

  const pick = (chosen: File | null) => {
    if (!chosen) return
    const problem = validateProofFile(chosen)
    setError(problem)
    if (problem) {
      onChange(null)
      if (input.current) input.current.value = ''
      return
    }
    onChange(chosen)
  }

  const remove = () => {
    setError(null)
    onChange(null)
    if (input.current) input.current.value = ''
  }

  return (
    <div>
      <label className="field-label" htmlFor={id}>{label}</label>
      <input
        ref={input}
        id={id}
        type="file"
        className="modern-input w-full"
        accept={PROOF_ACCEPT}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => pick(event.target.files?.[0] ?? null)}
      />
      {error && <p id={errorId} role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{t(error)}</p>}
      {file && (
        <div className="mt-2 flex items-center gap-3 text-sm">
          {previewUrl ? (
            <img src={previewUrl} alt={t('contacts.proof.previewAlt')} className="h-12 w-12 rounded border border-border object-cover" />
          ) : (
            <span className="flex h-12 w-12 items-center justify-center rounded border border-border text-muted-foreground" aria-hidden="true">
              <Icon name="document" size={22} />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{file.name}</span>
            <span className="text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
          </span>
          <button type="button" className="modern-button-secondary" disabled={disabled} onClick={remove}>
            <Icon name="x" size={14} /> {t('contacts.proof.remove')}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * Opens a stored proof in a new tab. The route is authenticated by header, so
 * the bytes come as a blob and the tab gets an object URL (revoked later). The
 * tab is opened before the download so a popup blocker sees a click, and only
 * a type we accept is given to the browser as such.
 */
export async function openPaymentProof(contactKey: string, proof: ContactPaymentProof) {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  const res = await contactsAPI.paymentProofFile(contactKey, proof.id)
  if (!res.success || !res.blob) {
    tab?.close()
    return { ok: false as const, code: res.code, message: res.message }
  }
  const mime = safeProofMime(res.blob.type) ?? safeProofMime(proof.mime)
  if (!mime) {
    tab?.close()
    return { ok: false as const, code: 'unsupported_type', message: undefined }
  }
  const url = URL.createObjectURL(new Blob([res.blob], { type: mime }))
  if (tab) {
    tab.location.href = url
  } else {
    const link = document.createElement('a')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener'
    document.body.appendChild(link)
    link.click()
    link.remove()
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000)
  return { ok: true as const }
}

const todayInBrazil = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())

/**
 * "Comprovantes de pagamento": the proofs the operator attached, kept in the
 * panel only (nothing here is sent to the client). Hidden for someone who may
 * not attach and has nothing to see.
 */
export function PaymentProofsCard({ contactKey, contracts, canSettle, reloadKey }: {
  contactKey: string
  contracts: ContactProfileContract[]
  canSettle: boolean
  /** Bumped by the page after a settlement that carried a proof. */
  reloadKey: number
}) {
  const { t, intlLocale, formatDateTime } = useTranslation()
  const toast = useToast()
  const [proofs, setProofs] = useState<ContactPaymentProof[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [adding, setAdding] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [contract, setContract] = useState('')
  const [amount, setAmount] = useState('')
  const [paidAt, setPaidAt] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const ids = useId()

  const load = useCallback(async () => {
    const res = await contactsAPI.paymentProofs(contactKey)
    if (!res.success || !res.data) {
      setLoadFailed(true)
      return
    }
    setLoadFailed(false)
    setProofs(sortProofs(res.data.proofs ?? []))
  }, [contactKey])

  useEffect(() => { void load() }, [load, reloadKey])

  if (proofs === null && !loadFailed) return null
  if (!canSettle && (proofs === null || proofs.length === 0)) return null

  const cents = amount.trim() ? parseAmountToCents(amount) : null
  const amountInvalid = amount.trim() !== '' && (cents === null || cents <= 0)
  const dateInvalid = paidAt !== '' && paidAt > todayInBrazil()

  const reset = () => {
    setAdding(false)
    setFile(null)
    setContract('')
    setAmount('')
    setPaidAt('')
  }

  const save = async () => {
    if (!file || saving || amountInvalid || dateInvalid) return
    setSaving(true)
    try {
      const meta: ProofMeta = { contract: contract || null, amount: cents !== null ? cents / 100 : null, paidAt: paidAt || null }
      const res = await contactsAPI.uploadPaymentProof(contactKey, file, meta)
      if (!res.success) {
        toast.error(proofFailure(t, t('contacts.proof.attachFailed'), res))
        return
      }
      toast.success(t('contacts.proof.attached'))
      reset()
      await load()
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setSaving(false)
    }
  }

  const open = async (proof: ContactPaymentProof) => {
    if (busyId !== null) return
    setBusyId(proof.id)
    try {
      const res = await openPaymentProof(contactKey, proof)
      if (!res.ok) toast.error(proofFailure(t, t('contacts.proof.openFailed'), res))
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (proof: ContactPaymentProof) => {
    if (busyId !== null) return
    if (!await confirmDialog(t('contacts.proof.deleteConfirm', { name: proof.fileName }), { danger: true })) return
    setBusyId(proof.id)
    try {
      const res = await contactsAPI.deletePaymentProof(contactKey, proof.id)
      if (!res.success) {
        toast.error(proofFailure(t, t('contacts.proof.deleteFailed'), res))
        return
      }
      toast.success(t('contacts.proof.deleted'))
      await load()
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="modern-card mt-5 p-5 sm:p-6" aria-labelledby={`${ids}-title`}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id={`${ids}-title`} className="section-heading">{t('contacts.proof.title')}</h2>
        {canSettle && !adding && (
          <button type="button" className="modern-button-secondary" onClick={() => setAdding(true)}>
            <Icon name="paperclip" size={14} /> {t('contacts.proof.attach')}
          </button>
        )}
      </div>

      {adding && canSettle && (
        <div className="mb-5 grid gap-4 rounded-lg border border-border p-4">
          <ProofFileField file={file} onChange={setFile} disabled={saving} label={t('contacts.proof.fieldLabel')} />
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="field-label" htmlFor={`${ids}-contract`}>{t('contacts.proof.formContract')}</label>
              <select id={`${ids}-contract`} className="modern-input w-full" value={contract} disabled={saving} onChange={(event) => setContract(event.target.value)}>
                <option value="">{t('contacts.proof.formContractNone')}</option>
                {contracts.map((entry) => <option key={entry.key} value={entry.contract}>{entry.contract}</option>)}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor={`${ids}-amount`}>{t('contacts.proof.formAmount')}</label>
              <input
                id={`${ids}-amount`}
                className="modern-input w-full"
                inputMode="decimal"
                value={amount}
                disabled={saving}
                aria-invalid={amountInvalid ? true : undefined}
                onChange={(event) => setAmount(event.target.value.replace(/[^\d.,]/g, ''))}
              />
              {amountInvalid && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{t('contacts.proof.error.invalid_field')}</p>}
            </div>
            <div>
              <label className="field-label" htmlFor={`${ids}-date`}>{t('contacts.proof.formDate')}</label>
              <input
                id={`${ids}-date`}
                type="date"
                className="modern-input w-full"
                value={paidAt}
                max={todayInBrazil()}
                disabled={saving}
                aria-invalid={dateInvalid ? true : undefined}
                onChange={(event) => setPaidAt(event.target.value)}
              />
              {dateInvalid && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{t('contacts.proof.error.invalid_field')}</p>}
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="modern-button-secondary" disabled={saving} onClick={reset}>{t('common.cancel')}</button>
            <button type="button" className="modern-button" disabled={saving || !file || amountInvalid || dateInvalid} onClick={() => void save()}>
              <Icon name="check" size={16} /> {saving ? t('contacts.proof.saving') : t('contacts.proof.save')}
            </button>
          </div>
        </div>
      )}

      {loadFailed && proofs === null ? (
        <p role="alert" className="text-sm text-amber-600 dark:text-amber-400">
          {t('contacts.proof.loadFailed')}{' '}
          <button type="button" className="underline" onClick={() => void load()}>{t('contacts.proof.retry')}</button>
        </p>
      ) : proofs && proofs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('contacts.proof.empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {(proofs ?? []).map((proof) => (
            <li key={proof.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <span className="min-w-0">
                <span className="block">
                  <span className="font-semibold">{proof.amount !== null ? formatBrl(proof.amount, intlLocale) : '—'}</span>
                  <span className="ms-2 text-muted-foreground">
                    {proof.paidAt ? t('contacts.proof.paidOn', { date: formatSgpDate(proof.paidAt, intlLocale) }) : t('contacts.proof.paidUnknown')}
                  </span>
                  {proof.contract && <span className="ms-2 font-mono text-xs text-muted-foreground">{proof.contract}</span>}
                </span>
                <span className="block truncate">
                  {proof.fileName} <span className="text-xs text-muted-foreground">({formatFileSize(proof.size)})</span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {t('contacts.proof.attachedBy', { user: proof.uploadedBy, date: formatDateTime(proof.uploadedAt) })}
                </span>
              </span>
              <span className="flex flex-wrap gap-2">
                <button type="button" className="modern-button-secondary" disabled={busyId !== null} onClick={() => void open(proof)}>
                  <Icon name="external" size={14} /> {t('contacts.proof.open')}
                </button>
                {canSettle && (
                  <button type="button" className="modern-button-secondary" disabled={busyId !== null} onClick={() => void remove(proof)}>
                    <Icon name="trash" size={14} /> {t('contacts.proof.delete')}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
