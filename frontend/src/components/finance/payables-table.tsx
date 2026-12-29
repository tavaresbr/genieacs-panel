'use client'

import { FinanceStatusBadge } from '@/components/finance/finance-status'
import { FinanceRowMenu } from '@/components/finance/row-menu'
import { useTranslation } from '@/contexts/language-context'
import type { Payable } from '@/lib/api'
import { displayDate } from '@/lib/date-format'
import { categoryLabelKey } from '@/lib/finance'
import { formatMoney } from '@/lib/money'

export interface PayableActions {
  onPay: (row: Payable) => void
  onEdit: (row: Payable) => void
  onAttachment: (row: Payable) => void
  onUnpay: (row: Payable) => void
  onDelete: (row: Payable) => void
}

/** As contas da página: tabela no computador, cartões no celular. */
export function PayablesTable({ rows, ...actions }: { rows: Payable[] } & PayableActions) {
  const { t } = useTranslation()

  // A segunda linha do fornecedor: a parcela, ou a observação, ou que se repete.
  const detail = (row: Payable) => {
    if (row.installmentNo && row.installmentTotal) {
      return t('finance.payables.installment', { n: row.installmentNo, total: row.installmentTotal })
    }
    return row.notes || (row.recurrence === 'monthly' ? t('finance.form.repeat.monthly') : '—')
  }

  const buttons = (row: Payable) => (
    <div className="flex items-center justify-end gap-2">
      {row.status !== 'settled' && (
        <button type="button" className="modern-button-secondary" onClick={() => actions.onPay(row)}>
          {t('finance.action.pay')}<span className="sr-only"> {row.supplier}</span>
        </button>
      )}
      <FinanceRowMenu
        name={row.supplier}
        items={[
          { icon: 'edit', label: t('common.edit'), onSelect: () => actions.onEdit(row) },
          row.hasAttachment && { icon: 'paperclip', label: t('finance.action.viewAttachment'), onSelect: () => actions.onAttachment(row) },
          row.status === 'settled' && { icon: 'refresh', label: t('finance.action.unpay'), onSelect: () => actions.onUnpay(row) },
          { icon: 'trash', label: t('common.delete'), onSelect: () => actions.onDelete(row), danger: true }
        ]}
      />
    </div>
  )

  return (
    <>
      <ul className="mobile-card-list modern-card divide-y divide-border">
        {rows.map((row) => (
          <li key={row.id} className="space-y-2 p-4 text-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="wrap-anywhere font-semibold text-foreground">{row.supplier}</p>
                <p className="wrap-anywhere text-xs text-muted-foreground">{detail(row)}</p>
              </div>
              <p className="shrink-0 font-mono font-semibold tabular-nums">{formatMoney(row.amountCents, 'BRL')}</p>
            </div>
            <p className="wrap-anywhere">{row.description}</p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">{displayDate(row.dueDate)}</span>
              <span className="modern-badge">{t(categoryLabelKey(row.category))}</span>
              <FinanceStatusBadge status={row.status} kind="payables" />
            </div>
            {buttons(row)}
          </li>
        ))}
      </ul>
      <div className="desktop-table modern-card overflow-x-auto">
        <table className="modern-table">
          <thead>
            <tr>
              <th scope="col">{t('finance.column.dueDate')}</th>
              <th scope="col">{t('finance.column.supplier')}</th>
              <th scope="col">{t('finance.column.description')}</th>
              <th scope="col">{t('finance.column.category')}</th>
              <th scope="col" className="text-end!">{t('finance.column.amount')}</th>
              <th scope="col">{t('finance.filter.status')}</th>
              <th scope="col"><span className="sr-only">{t('common.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="whitespace-nowrap">{displayDate(row.dueDate)}</td>
                <td>
                  <span className="block font-semibold">{row.supplier}</span>
                  <span className="block max-w-56 truncate text-xs text-muted-foreground">{detail(row)}</span>
                </td>
                <td>{row.description}</td>
                <td><span className="modern-badge">{t(categoryLabelKey(row.category))}</span></td>
                <td className="whitespace-nowrap text-end font-mono font-semibold tabular-nums">{formatMoney(row.amountCents, 'BRL')}</td>
                <td><FinanceStatusBadge status={row.status} kind="payables" /></td>
                <td>{buttons(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
