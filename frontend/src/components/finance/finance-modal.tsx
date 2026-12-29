'use client'

import { useEffect, useId, useRef, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import { lockBody } from '@/lib/body-lock'
import { escapeShouldClose, useDialogFocus } from '@/lib/use-dialog-focus'

/**
 * A janela das telas do financeiro: cabeçalho com fechar, corpo e rodapé.
 * O corpo e o rodapé vivem num `<form>`, e Enter envia. Esc fecha.
 */
export function FinanceModal({ title, subtitle, onClose, onSubmit, footer, children, initialFocus, describedBy, wide = false }: {
  title: string
  subtitle?: string
  onClose: () => void
  onSubmit?: () => void
  footer: ReactNode
  children?: ReactNode
  /** Seletor do campo que recebe o foco ao abrir. */
  initialFocus?: string
  /** Id de um texto que descreve a janela inteira, lido ao abrir. */
  describedBy?: string
  wide?: boolean
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLFormElement>(null)
  const titleId = useId()
  useDialogFocus(ref, initialFocus)
  useEffect(() => lockBody(), [])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSubmit?.()
  }

  return createPortal(
    <div
      className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={describedBy}
      onKeyDown={(event) => { if (event.key === 'Escape' && escapeShouldClose(event, event.target, false)) onClose() }}
    >
      <form
        ref={ref} onSubmit={submit} noValidate tabIndex={-1}
        className={`modal-panel modern-card focus:outline-hidden ${wide ? 'max-w-3xl' : 'max-w-md'}`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border p-5 sm:px-6">
          <div>
            <h2 id={titleId} className="section-heading">{title}</h2>
            {subtitle && <p className="section-description">{subtitle}</p>}
          </div>
          <button type="button" className="icon-button shrink-0" onClick={onClose} aria-label={t('common.close')}>
            <Icon name="x" size={18} />
          </button>
        </div>
        {children && <div className="space-y-4 p-5 sm:px-6">{children}</div>}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-[hsl(var(--surface-subtle))] p-4 sm:px-6">
          {footer}
        </div>
      </form>
    </div>,
    document.body
  )
}
