'use client'

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import type { Payable } from '@/lib/api'
import { displayDate } from '@/lib/date-format'
import { categoryLabelKey, statusBadge, type FinanceStatus } from '@/lib/finance'
import { formatMoney } from '@/lib/money'

export interface PayableActions {
  onPay: (row: Payable) => void
  onEdit: (row: Payable) => void
  onAttachment: (row: Payable) => void
  onUnpay: (row: Payable) => void
  onDelete: (row: Payable) => void
}

const MENU_WIDTH = 224

/**
 * O "⋯" de uma linha. A lista vai no `body`, com posição fixa: dentro da tabela
 * a rolagem lateral a cortaria. Fecha com Esc, clique fora, Tab ou rolagem.
 */
function RowMenu({ row, onEdit, onAttachment, onUnpay, onDelete }: { row: Payable } & Omit<PayableActions, 'onPay'>) {
  const { t } = useTranslation()
  const [position, setPosition] = useState<{ top?: number; bottom?: number; left: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const open = position !== null

  useEffect(() => {
    if (!open) return undefined
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    const close = () => setPosition(null)
    const away = (event: MouseEvent) => {
      const target = event.target as Node
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close()
    }
    document.addEventListener('mousedown', away)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', away)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open])

  const toggle = () => {
    const box = button.current?.getBoundingClientRect()
    if (open || !box) { setPosition(null); return }
    const left = Math.max(8, Math.min(box.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8))
    // Perto do pé da tela a lista abre para cima.
    setPosition(window.innerHeight - box.bottom < 220
      ? { bottom: window.innerHeight - box.top + 4, left }
      : { top: box.bottom + 4, left })
  }

  const close = () => {
    setPosition(null)
    button.current?.focus()
  }

  const onKeyDown = (event: ReactKeyboardEvent) => {
    // No Tab o foco volta ao botão e o navegador segue dali para o próximo.
    if (event.key === 'Tab') { close(); return }
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    const current = items.indexOf(document.activeElement as HTMLElement)
    items[(current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }

  const item = (icon: string, label: string, run: (row: Payable) => void, danger = false) => (
    <button
      type="button" role="menuitem"
      className={`flex min-h-11 w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-secondary ${danger ? 'text-[hsl(var(--status-danger))]' : 'text-foreground'}`}
      // O foco volta ao botão antes da ação: a janela que abrir o devolve a ele ao fechar.
      onClick={() => { close(); run(row) }}
    >
      <Icon name={icon} size={16} className="shrink-0" />
      {label}
    </button>
  )

  const label = t('finance.action.more', { name: row.supplier })

  return (
    <>
      <button
        ref={button} type="button" className="icon-button shrink-0"
        aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}
      >
        <Icon name="more" size={18} />
      </button>
      {position && createPortal(
        <div
          ref={menu} role="menu" aria-label={label} onKeyDown={onKeyDown}
          style={{ ...position, width: MENU_WIDTH }}
          className="fixed z-2100 rounded-md border border-border bg-card py-1 shadow-lg"
        >
          {item('edit', t('common.edit'), onEdit)}
          {row.hasAttachment && item('paperclip', t('finance.action.viewAttachment'), onAttachment)}
          {row.status === 'settled' && item('refresh', t('finance.action.unpay'), onUnpay)}
          {item('trash', t('common.delete'), onDelete, true)}
        </div>,
        document.body
      )}
    </>
  )
}

function Status({ status }: { status: FinanceStatus }) {
  const { t } = useTranslation()
  const badge = statusBadge(status, 'payables')
  return (
    <span className={`${badge.className} whitespace-nowrap`}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {t(badge.labelKey)}
    </span>
  )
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
      <RowMenu row={row} {...actions} />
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
              <Status status={row.status} />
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
                <td><Status status={row.status} /></td>
                <td>{buttons(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
