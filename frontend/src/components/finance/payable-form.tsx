'use client'

import { useId, useState } from 'react'
import { FinanceModal } from '@/components/finance/finance-modal'
import { ProofFileField } from '@/components/contacts/payment-proofs'
import { Icon } from '@/components/ui/icon'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { financeAPI, type Payable, type PayableRecurrence } from '@/lib/api'
import { displayDate } from '@/lib/date-format'
import { failureText } from '@/lib/failure-message'
import {
  FINANCE_CATEGORIES, PAYMENT_METHODS, categoryLabelKey, methodLabelKey, type FinanceCategory, type PaymentMethod
} from '@/lib/finance'
import {
  amountInput, emptyPayableForm, validatePayable, type PayableForm, type PayableFormErrors
} from '@/lib/finance-form'
import { openBlobInTab } from '@/lib/open-blob'
import type { TranslationKey } from '@/lib/i18n/dictionary'

const RECURRENCES: { value: PayableRecurrence; labelKey: TranslationKey; hintKey?: TranslationKey }[] = [
  { value: 'none', labelKey: 'finance.form.repeat.none' },
  { value: 'monthly', labelKey: 'finance.form.repeat.monthly', hintKey: 'finance.form.repeat.monthlyHint' },
  { value: 'installments', labelKey: 'finance.form.repeat.installments', hintKey: 'finance.form.repeat.installmentsHint' }
]

function formFrom(payable: Payable | null): PayableForm {
  if (!payable) return emptyPayableForm()
  return {
    ...emptyPayableForm(),
    supplier: payable.supplier,
    category: payable.category,
    description: payable.description,
    amount: amountInput(payable.amountCents),
    dueDate: payable.dueDate,
    paymentMethod: payable.paymentMethod ?? '',
    notes: payable.notes ?? ''
  }
}

/**
 * Lançar ou editar uma conta a pagar. Na edição não há repetição nem "já está
 * paga": o servidor não muda isso num PATCH.
 */
export function PayableFormModal({ payable, suppliers, onClose, onSaved, onChanged }: {
  payable: Payable | null
  suppliers: string[]
  onClose: () => void
  onSaved: () => void
  /** O anexo mudou sem a janela fechar. */
  onChanged: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const id = useId()
  const [form, setForm] = useState(() => formFrom(payable))
  const [errors, setErrors] = useState<PayableFormErrors>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [attachment, setAttachment] = useState(payable?.hasAttachment ? payable.attachmentName ?? '' : null)

  const set = <K extends keyof PayableForm>(key: K, value: PayableForm[K]) => setForm((now) => ({ ...now, [key]: value }))
  const fieldId = (key: keyof PayableForm) => `${id}-${key}`
  const invalid = (key: keyof PayableForm) => ({
    id: fieldId(key),
    'aria-invalid': errors[key] ? true : undefined,
    'aria-describedby': errors[key] ? `${fieldId(key)}-error` : undefined
  })
  const errorText = (key: keyof PayableForm) => errors[key] && (
    <p id={`${fieldId(key)}-error`} role="alert" className="mt-1 text-xs text-[hsl(var(--status-danger))]">{t(errors[key])}</p>
  )

  const submit = async () => {
    if (busy) return
    const result = validatePayable(form)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setFailure(null)
    setBusy(true)
    try {
      let savedId: number
      // Mensal lançada já paga: o aviso é o mesmo da baixa.
      let saved = t('finance.form.saved')
      if (payable) {
        const { recurrence: _r, installments: _i, paid: _p, ...changes } = result.body
        const res = await financeAPI.updatePayable(payable.id, changes)
        if (!res.success) { setFailure(failureText(t('finance.form.saveFailed'), res)); return }
        savedId = payable.id
      } else {
        const res = await financeAPI.createPayable(result.body)
        if (!res.success || !res.data) { setFailure(failureText(t('finance.form.saveFailed'), res)); return }
        // Numa parcelada o anexo vai na primeira.
        savedId = res.data.rows[0].id
        const next = res.data.next
        if (next) saved = t('finance.payables.paidWithNext', { date: displayDate(next.dueDate) ?? next.dueDate })
      }
      // A conta já está salva: a falha do anexo é avisada e a janela fecha, para não lançar em dobro.
      const sent = file ? await financeAPI.attachPayable(savedId, file) : null
      if (sent && !sent.success) toast.error(failureText(t('finance.form.attachFailed'), sent))
      else toast.success(saved)
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  const view = async () => {
    if (!payable) return
    const res = await openBlobInTab(() => financeAPI.payableAttachment(payable.id))
    if (!res.ok) toast.error(failureText(t('finance.form.openFailed'), res))
  }

  const detach = async () => {
    if (!payable || !await confirmDialog(t('finance.form.removeAttachmentConfirm'), { danger: true })) return
    const res = await financeAPI.detachPayable(payable.id)
    if (!res.success) { toast.error(failureText(t('finance.form.detachFailed'), res)); return }
    setAttachment(null)
    onChanged()
  }

  const hint = RECURRENCES.find((r) => r.value === form.recurrence)?.hintKey

  return (
    <FinanceModal
      wide
      title={t(payable ? 'finance.payables.editTitle' : 'finance.payables.new')}
      subtitle={payable ? undefined : t('finance.payables.intro')}
      initialFocus="input"
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={(
        <>
          {!payable && (
            <label className="me-auto flex min-h-11 items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="size-4" checked={form.paid} onChange={(e) => set('paid', e.target.checked)} />
              {t('finance.form.alreadyPaid')}
            </label>
          )}
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.cancel')}</button>
          {/* `aria-disabled`, como na baixa: desativado, o botão perde o foco e o Esc deixa de fechar. */}
          <button type="submit" className="modern-button aria-disabled:cursor-not-allowed aria-disabled:opacity-60" aria-disabled={busy}>
            {t('finance.form.save')}
          </button>
        </>
      )}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor={fieldId('supplier')}>{t('finance.column.supplier')}</label>
          <input
            {...invalid('supplier')} className="modern-input" maxLength={160} list={`${id}-suppliers`} autoComplete="off"
            value={form.supplier} onChange={(e) => set('supplier', e.target.value)}
          />
          <datalist id={`${id}-suppliers`}>
            {suppliers.map((name) => <option key={name} value={name} />)}
          </datalist>
          {errorText('supplier')}
        </div>
        <div>
          <label className="field-label" htmlFor={fieldId('category')}>{t('finance.column.category')}</label>
          <select id={fieldId('category')} className="modern-input" value={form.category} onChange={(e) => set('category', e.target.value as FinanceCategory)}>
            {FINANCE_CATEGORIES.map((code) => <option key={code} value={code}>{t(categoryLabelKey(code))}</option>)}
          </select>
        </div>
        <div className="sm:col-span-3">
          <label className="field-label" htmlFor={fieldId('description')}>{t('finance.column.description')}</label>
          <input {...invalid('description')} className="modern-input" maxLength={255} value={form.description} onChange={(e) => set('description', e.target.value)} />
          {errorText('description')}
        </div>
        <div>
          <label className="field-label" htmlFor={fieldId('amount')}>
            {t(form.recurrence === 'installments' ? 'finance.form.eachAmount' : 'finance.column.amount')}
          </label>
          <div className="relative">
            <span className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden="true">R$</span>
            <input {...invalid('amount')} inputMode="decimal" className="modern-input ps-10" placeholder="0,00" value={form.amount} onChange={(e) => set('amount', e.target.value)} />
          </div>
          {errorText('amount')}
        </div>
        <div>
          <label className="field-label" htmlFor={fieldId('dueDate')}>{t('finance.column.dueDate')}</label>
          <input {...invalid('dueDate')} type="date" className="modern-input" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
          {errorText('dueDate')}
        </div>
        <div>
          <label className="field-label" htmlFor={fieldId('paymentMethod')}>{t('finance.form.method')}</label>
          <select id={fieldId('paymentMethod')} className="modern-input" value={form.paymentMethod} onChange={(e) => set('paymentMethod', e.target.value as PaymentMethod | '')}>
            <option value="">{t('finance.form.methodNone')}</option>
            {PAYMENT_METHODS.map((code) => <option key={code} value={code}>{t(methodLabelKey(code))}</option>)}
          </select>
        </div>
      </div>

      {!payable && (
        <fieldset>
          <legend className="field-label">{t('finance.form.repeat')}</legend>
          <div className="grid grid-cols-3 overflow-hidden rounded-md border border-border">
            {RECURRENCES.map((option) => (
              <label
                key={option.value}
                className={`flex min-h-11 cursor-pointer items-center justify-center border-s border-border px-2 text-center text-sm font-semibold first:border-s-0 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset ${form.recurrence === option.value ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-secondary'}`}
              >
                <input
                  type="radio" name={`${id}-recurrence`} className="sr-only"
                  checked={form.recurrence === option.value} onChange={() => set('recurrence', option.value)}
                />
                {t(option.labelKey)}
              </label>
            ))}
          </div>
          {hint && <p className="field-hint">{t(hint)}</p>}
        </fieldset>
      )}

      {!payable && form.recurrence === 'installments' && (
        <div className="max-w-48">
          <label className="field-label" htmlFor={fieldId('installments')}>{t('finance.form.installmentCount')}</label>
          <input {...invalid('installments')} type="number" min={2} max={60} className="modern-input" value={form.installments} onChange={(e) => set('installments', e.target.value)} />
          {errorText('installments')}
        </div>
      )}

      <div>
        <label className="field-label" htmlFor={fieldId('notes')}>{t('finance.form.notes')}</label>
        <input id={fieldId('notes')} className="modern-input" maxLength={2000} placeholder={t('finance.form.optional')} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
      </div>

      <div>
        {attachment !== null && (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <Icon name="paperclip" size={16} className="text-muted-foreground" />
            <span className="min-w-0 flex-1 wrap-anywhere">{t('finance.form.currentAttachment', { name: attachment })}</span>
            <button type="button" className="modern-button-secondary" onClick={() => void view()}>{t('finance.action.viewAttachment')}</button>
            <button type="button" className="modern-button-secondary" onClick={() => void detach()}>{t('finance.form.removeAttachment')}</button>
          </div>
        )}
        <ProofFileField file={file} onChange={setFile} disabled={busy} label={t('finance.form.attachment')} alt={t('finance.form.attachmentPreviewAlt')} />
      </div>

      {failure && <p className="text-sm text-[hsl(var(--status-danger))]" role="alert">{failure}</p>}
    </FinanceModal>
  )
}
