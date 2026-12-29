'use client'

import { useId, useState } from 'react'
import { FinanceModal } from '@/components/finance/finance-modal'
import { useTranslation } from '@/contexts/language-context'
import type { FinanceKind } from '@/lib/finance'
import { todayInBrazil } from '@/lib/date-format'
import { amountInput } from '@/lib/finance-form'
import { parseAmountToCents } from '@/lib/utils'

/**
 * A baixa: data e valor efetivo, já preenchidos com hoje e o valor da conta.
 * `onConfirm` devolve a frase do erro a mostrar, ou `null` quando deu certo
 * (quem chama fecha a janela).
 */
export function SettleDialog({ kind, title, defaultAmountCents, fixedAmount = false, warning, onConfirm, onClose }: {
  kind: FinanceKind
  title: string
  defaultAmountCents: number
  /** A quitação é pelo valor da conta, que não se digita (cobrança do Asaas). */
  fixedAmount?: boolean
  /** O que a pessoa precisa saber antes de confirmar. */
  warning?: string
  onConfirm: (settlement: { date: string; amountCents: number }) => Promise<string | null>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const today = todayInBrazil()
  const paying = kind === 'payables'
  const [date, setDate] = useState(today)
  const [amount, setAmount] = useState(() => amountInput(defaultAmountCents))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (busy) return
    const amountCents = parseAmountToCents(amount)
    if (!date || date > today) { setError(t('finance.settle.error.date')); return }
    if (amountCents === null || amountCents <= 0) { setError(t('finance.form.error.amount')); return }
    setError(null)
    setBusy(true)
    try {
      setError(await onConfirm({ date, amountCents }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <FinanceModal
      title={title}
      describedBy={warning ? `${id}-warning` : undefined}
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={(
        <>
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.cancel')}</button>
          {/* `aria-disabled`, e não `disabled`: desativado, o botão perde o foco para o `body`
              e o Esc deixa de fechar a janela depois de um erro. O `submit` já ignora o duplo clique. */}
          <button type="submit" className="modern-button aria-disabled:cursor-not-allowed aria-disabled:opacity-60" aria-disabled={busy}>
            {t(paying ? 'finance.settle.confirmPay' : 'finance.settle.confirmReceive')}
          </button>
        </>
      )}
    >
      {warning && (
        <p id={`${id}-warning`} className="rounded-md border border-[hsl(var(--status-warning))]/40 bg-[hsl(var(--status-warning))]/10 p-3 text-sm">
          {warning}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor={`${id}-date`}>{t(paying ? 'finance.settle.paidDate' : 'finance.settle.receivedDate')}</label>
          <input id={`${id}-date`} type="date" className="modern-input" aria-describedby={warning ? `${id}-warning` : undefined} value={date} max={today} onChange={(event) => setDate(event.target.value)} />
        </div>
        <div>
          <label className="field-label" htmlFor={`${id}-amount`}>{t(paying ? 'finance.settle.paidAmount' : 'finance.settle.receivedAmount')}</label>
          <input id={`${id}-amount`} inputMode="decimal" className="modern-input read-only:bg-secondary" value={amount} readOnly={fixedAmount} onChange={(event) => setAmount(event.target.value)} />
        </div>
      </div>
      {error && <p className="text-sm text-[hsl(var(--status-danger))]" role="alert">{error}</p>}
    </FinanceModal>
  )
}
