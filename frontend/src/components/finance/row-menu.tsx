'use client'

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'

/** Uma linha do menu: uma ação (`onSelect`) ou um endereço que abre em aba nova (`href`). */
export type RowMenuItem = { icon: string; label: string; danger?: boolean } & (
  { onSelect: () => void; href?: never } | { href: string; onSelect?: never }
)

const MENU_WIDTH = 224

/**
 * O "⋯" de uma linha. A lista vai no `body`, com posição fixa: dentro da tabela
 * a rolagem lateral a cortaria. Fecha com Esc, clique fora, Tab ou rolagem.
 */
export function FinanceRowMenu({ name, items }: {
  /** De quem é a linha, para o nome acessível do botão. */
  name: string
  items: (RowMenuItem | false)[]
}) {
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
    const entries = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    const current = entries.indexOf(document.activeElement as HTMLElement)
    entries[(current + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length]?.focus()
  }

  const entry = (item: RowMenuItem) => {
    const className = `flex min-h-11 w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-secondary ${item.danger ? 'text-[hsl(var(--status-danger))]' : 'text-foreground'}`
    const content = <><Icon name={item.icon} size={16} className="shrink-0" />{item.label}</>
    if (item.href !== undefined) {
      return (
        <a
          key={item.label} role="menuitem" className={className} href={item.href}
          target="_blank" rel="noopener noreferrer" onClick={close}
        >
          {content}
        </a>
      )
    }
    return (
      <button
        key={item.label} type="button" role="menuitem" className={className}
        // O foco volta ao botão antes da ação: a janela que abrir o devolve a ele ao fechar.
        onClick={() => { close(); item.onSelect() }}
      >
        {content}
      </button>
    )
  }

  const label = t('finance.action.more', { name })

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
          {items.map((item) => item && entry(item))}
        </div>,
        document.body
      )}
    </>
  )
}
