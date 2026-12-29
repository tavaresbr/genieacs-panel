'use client'

import { useId } from 'react'
import { FinanceStatusBadge } from '@/components/finance/finance-status'
import { FinanceRowMenu, type RowMenuItem } from '@/components/finance/row-menu'
import { useTranslation } from '@/contexts/language-context'
import type { Receivable } from '@/lib/api'
import { displayDate } from '@/lib/date-format'
import { formatDocument } from '@/lib/document'
import { receivableActions } from '@/lib/finance'
import { formatMoney } from '@/lib/money'

export interface ReceivableActions {
  onReceive: (row: Receivable) => void
  onEdit: (row: Receivable) => void
  onUnreceive: (row: Receivable) => void
  onDelete: (row: Receivable) => void
}

/** As contas da página: tabela no computador, cartões no celular. */
export function ReceivablesTable({ rows, ...actions }: { rows: Receivable[] } & ReceivableActions) {
  const { t } = useTranslation()
  const hintId = useId()

  // A segunda linha do cliente: o contrato ou, sem ele, o CPF/CNPJ.
  const detail = (row: Receivable) => {
    if (row.contract) return t('finance.receivables.contract', { contract: row.contract })
    return row.document ? formatDocument(row.document) : '—'
  }

  const source = (row: Receivable) => (
    <span className="modern-badge">{t(row.source === 'asaas' ? 'finance.source.asaas' : 'finance.source.manual')}</span>
  )

  const buttons = (row: Receivable) => {
    const name = row.customerName || row.description || '—'
    const can = receivableActions(row)
    const items: (RowMenuItem | false)[] = [
      can.edit && { icon: 'edit', label: t('common.edit'), onSelect: () => actions.onEdit(row) },
      can.unreceive && { icon: 'refresh', label: t('finance.action.unreceive'), onSelect: () => actions.onUnreceive(row) },
      can.remove && { icon: 'trash', label: t('common.delete'), onSelect: () => actions.onDelete(row), danger: true },
      can.invoiceUrl !== null && { icon: 'external', label: t('finance.action.viewInvoice'), href: can.invoiceUrl }
    ]
    return (
      <div className="flex items-center justify-end gap-2">
        {can.receive && (
          <button type="button" className="modern-button-secondary" onClick={() => actions.onReceive(row)}>
            {t('finance.action.receive')}<span className="sr-only"> {name}</span>
          </button>
        )}
        {can.readOnly && (
          // O motivo está escrito abaixo da lista, para quem não passa o mouse.
          <span className="text-xs whitespace-nowrap text-muted-foreground" aria-describedby={hintId}>
            {t('finance.receivables.readOnly')}
          </span>
        )}
        {items.some(Boolean) && <FinanceRowMenu name={name} items={items} />}
      </div>
    )
  }

  return (
    <>
      <ul className="mobile-card-list modern-card divide-y divide-border">
        {rows.map((row) => (
          <li key={row.id} className="space-y-2 p-4 text-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="wrap-anywhere font-semibold text-foreground">{row.customerName || '—'}</p>
                <p className="wrap-anywhere text-xs text-muted-foreground">{detail(row)}</p>
              </div>
              <p className="shrink-0 font-mono font-semibold tabular-nums">{formatMoney(row.amountCents, 'BRL')}</p>
            </div>
            <p className="wrap-anywhere">{row.description || '—'}</p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">{displayDate(row.dueDate)}</span>
              {source(row)}
              <FinanceStatusBadge status={row.status} kind="receivables" />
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
              <th scope="col">{t('finance.column.customer')}</th>
              <th scope="col">{t('finance.column.description')}</th>
              <th scope="col">{t('finance.column.source')}</th>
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
                  <span className="block font-semibold">{row.customerName || '—'}</span>
                  <span className="block max-w-56 truncate text-xs text-muted-foreground">{detail(row)}</span>
                </td>
                <td>{row.description || '—'}</td>
                <td>{source(row)}</td>
                <td className="whitespace-nowrap text-end font-mono font-semibold tabular-nums">{formatMoney(row.amountCents, 'BRL')}</td>
                <td><FinanceStatusBadge status={row.status} kind="receivables" /></td>
                <td>{buttons(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.some((row) => receivableActions(row).readOnly) && (
        <p id={hintId} className="field-hint">
          <strong>{t('finance.receivables.readOnly')}:</strong> {t('finance.receivables.readOnlyHint')}
        </p>
      )}
    </>
  )
}
