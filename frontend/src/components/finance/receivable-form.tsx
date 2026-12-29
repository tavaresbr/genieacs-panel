'use client'

import { useId, useState } from 'react'
import { FinanceModal } from '@/components/finance/finance-modal'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { financeAPI, type Receivable } from '@/lib/api'
import { formatDocument } from '@/lib/document'
import { failureText } from '@/lib/failure-message'
import {
  amountInput, emptyReceivableForm, validateReceivable, type ReceivableForm, type ReceivableFormErrors
} from '@/lib/finance-form'

function formFrom(row: Receivable | null): ReceivableForm {
  if (!row) return emptyReceivableForm()
  return {
    ...emptyReceivableForm(),
    customerName: row.customerName,
    document: row.document ? formatDocument(row.document) : '',
    description: row.description,
    amount: amountInput(row.amountCents),
    dueDate: row.dueDate,
    notes: row.notes ?? ''
  }
}

/** Lançar ou editar uma conta a receber manual. Na edição não há "já foi recebida". */
export function ReceivableFormModal({ receivable, onClose, onSaved }: {
  receivable: Receivable | null
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const id = useId()
  const [form, setForm] = useState(() => formFrom(receivable))
  const [errors, setErrors] = useState<ReceivableFormErrors>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = <K extends keyof ReceivableForm>(key: K, value: ReceivableForm[K]) => setForm((now) => ({ ...now, [key]: value }))
  const fieldId = (key: keyof ReceivableForm) => `${id}-${key}`
  const invalid = (key: keyof ReceivableForm) => ({
    id: fieldId(key),
    'aria-invalid': errors[key] ? true : undefined,
    'aria-describedby': errors[key] ? `${fieldId(key)}-error` : undefined
  })
  const errorText = (key: keyof ReceivableForm) => errors[key] && (
    <p id={`${fieldId(key)}-error`} role="alert" className="mt-1 text-xs text-[hsl(var(--status-danger))]">{t(errors[key])}</p>
  )

  const submit = async () => {
    if (busy) return
    const result = validateReceivable(form)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setFailure(null)
    setBusy(true)
    try {
      if (receivable) {
        const res = await financeAPI.updateReceivable(receivable.id, result.body)
        if (!res.success) { setFailure(failureText(t('finance.form.saveFailed'), res)); return }
        toast.success(t('finance.form.saved'))
      } else {
        const res = await financeAPI.createReceivable(result.body)
        if (!res.success || !res.data) { setFailure(failureText(t('finance.form.saveFailed'), res)); return }
        // A conta já está salva: a falha da baixa é avisada e a janela fecha, para não lançar em dobro.
        const received = form.received ? await financeAPI.receiveReceivable(res.data.row.id) : null
        if (received && !received.success) toast.error(failureText(t('finance.receivables.savedNotReceived'), received))
        else toast.success(t('finance.form.saved'))
      }
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <FinanceModal
      wide
      title={t(receivable ? 'finance.receivables.editTitle' : 'finance.receivables.new')}
      subtitle={receivable ? undefined : t('finance.receivables.intro')}
      initialFocus="input"
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={(
        <>
          {!receivable && (
            <label className="me-auto flex min-h-11 items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="size-4" checked={form.received} onChange={(e) => set('received', e.target.checked)} />
              {t('finance.form.alreadyReceived')}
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
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor={fieldId('customerName')}>{t('finance.column.customer')}</label>
          <input
            {...invalid('customerName')} className="modern-input" maxLength={160} autoComplete="off" required
            value={form.customerName} onChange={(e) => set('customerName', e.target.value)}
          />
          {errorText('customerName')}
        </div>
        <div>
          <label className="field-label" htmlFor={fieldId('document')}>{t('finance.form.document')}</label>
          <input
            {...invalid('document')} className="modern-input" inputMode="numeric" maxLength={18} autoComplete="off"
            placeholder={t('finance.form.optional')} value={form.document} onChange={(e) => set('document', e.target.value)}
          />
          {errorText('document')}
        </div>
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor={fieldId('description')}>{t('finance.column.description')}</label>
          <input {...invalid('description')} className="modern-input" maxLength={255} value={form.description} onChange={(e) => set('description', e.target.value)} />
          {errorText('description')}
        </div>
        <div>
          <label className="field-label" htmlFor={fieldId('amount')}>{t('finance.column.amount')}</label>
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
      </div>

      <div>
        <label className="field-label" htmlFor={fieldId('notes')}>{t('finance.form.notes')}</label>
        <input id={fieldId('notes')} className="modern-input" maxLength={2000} placeholder={t('finance.form.optional')} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
      </div>

      {failure && <p className="text-sm text-[hsl(var(--status-danger))]" role="alert">{failure}</p>}
    </FinanceModal>
  )
}
