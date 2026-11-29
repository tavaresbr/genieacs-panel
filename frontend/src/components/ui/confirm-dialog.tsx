import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from '@/contexts/language-context'

/**
 * Um "tem certeza?" no estilo do painel, no lugar do `window.confirm`.
 *
 * Duas formas, com o mesmo diálogo e o mesmo resultado (`true` se a pessoa
 * confirmou; `false` se cancelou por botão, Esc ou clique fora). O foco começa
 * em Cancelar: Enter sem querer não encerra nada.
 *
 * - `confirmDialog(mensagem, { danger })`: função solta, chamável de qualquer
 *   lugar. O diálogo é mostrado pelo `ConfirmHost`, montado UMA vez no topo do
 *   app. É a troca direta do `window.confirm`: `if (!await confirmDialog(...))`.
 *   Pedidos que chegam juntos entram numa fila e aparecem um de cada vez.
 * - `useConfirm()`: o mesmo, com o diálogo renderizado pelo próprio componente
 *   (`element`). Já era usado antes do host existir e continua valendo.
 */
export interface ConfirmOptions { danger?: boolean }

type Pending = { message: string; danger: boolean; resolve: (ok: boolean) => void }

const fila: Pending[] = []
const ouvintes = new Set<() => void>()
const avisar = () => ouvintes.forEach((ouvinte) => ouvinte())

/** Sem `ConfirmHost` montado, ninguém mostraria o diálogo: cai no do navegador, que ao menos pergunta. */
export function confirmDialog(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  if (ouvintes.size === 0) return Promise.resolve(window.confirm(message))
  return new Promise<boolean>((resolve) => {
    fila.push({ message, danger: options.danger ?? false, resolve })
    avisar()
  })
}

/** Montado uma vez, acima das rotas: mostra o pedido da vez da fila de `confirmDialog`. */
export function ConfirmHost() {
  const [, forcar] = useState(0)
  useEffect(() => {
    const ouvinte = () => forcar((n) => n + 1)
    ouvintes.add(ouvinte)
    return () => { ouvintes.delete(ouvinte) }
  }, [])

  const atual = fila[0] ?? null
  const terminar = useCallback((ok: boolean) => {
    const pedido = fila.shift()
    pedido?.resolve(ok)
    avisar()
  }, [])

  return atual ? <ConfirmDialog key={fila.length + atual.message} message={atual.message} danger={atual.danger} onDone={terminar} /> : null
}

/** O mesmo diálogo, renderizado pelo próprio componente — ver o cabeçalho do arquivo. */
export function useConfirm(): {
  confirm: (message: string, options?: ConfirmOptions) => Promise<boolean>
  element: ReactNode
} {
  const [pending, setPending] = useState<Pending | null>(null)

  const confirm = useCallback((message: string, options?: ConfirmOptions) => new Promise<boolean>((resolve) => {
    setPending({ message, danger: options?.danger ?? false, resolve })
  }), [])

  const finish = useCallback((ok: boolean) => {
    setPending((current) => {
      current?.resolve(ok)
      return null
    })
  }, [])

  const element = pending ? <ConfirmDialog message={pending.message} danger={pending.danger} onDone={finish} /> : null
  return { confirm, element }
}

function ConfirmDialog({ message, danger, onDone }: { message: string; danger: boolean; onDone: (ok: boolean) => void }) {
  const { t } = useTranslation()
  const cancel = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    cancel.current?.focus()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onDone(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onDone])

  return (
    <div
      className="modal-backdrop" role="alertdialog" aria-modal="true" aria-describedby="confirm-dialog-message"
      onClick={(event) => { if (event.target === event.currentTarget) onDone(false) }}
    >
      <div className="modal-panel modern-card w-full max-w-sm space-y-4 p-5" data-testid="confirm-dialog">
        <p id="confirm-dialog-message" data-testid="confirm-dialog-message" className="text-sm text-foreground whitespace-pre-line">{message}</p>
        <div className="flex justify-end gap-2">
          <button ref={cancel} type="button" className="modern-button-secondary" onClick={() => onDone(false)}>
            {t('common.cancel')}
          </button>
          <button
            type="button" className={danger ? 'modern-button-danger' : 'modern-button'}
            onClick={() => onDone(true)} data-testid="confirm-dialog-confirm"
          >
            {t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
