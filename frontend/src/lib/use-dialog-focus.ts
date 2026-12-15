import { useEffect, type RefObject } from 'react'

/**
 * Para onde vai o foco ao apertar Tab (ou Shift+Tab) dentro de uma janela
 * modal: dá a volta nas pontas, para o Tab não sair para a página de trás.
 * `null` = deixa o navegador seguir (o foco está no meio). Função pura para ter
 * teste: o vitest do projeto roda em `node`, sem DOM.
 */
export function nextTabIndex(current: number, count: number, shift: boolean): number | null {
  if (count <= 0) return null
  if (current < 0) return shift ? count - 1 : 0
  if (!shift && current === count - 1) return 0
  if (shift && current === 0) return count - 1
  return null
}

/**
 * O Esc fecha a janela? Não quando o evento já foi tratado por outro controle
 * (a lista nativa de um `<select>` fecha com Esc e o mesmo toque não pode
 * fechar também a janela) nem quando há texto digitado para perder.
 */
export function escapeShouldClose(event: { defaultPrevented: boolean }, target: { tagName?: string } | EventTarget | null, hasUnsavedText: boolean): boolean {
  if (event.defaultPrevented) return false
  if (hasUnsavedText) return false
  return (target as { tagName?: string } | null)?.tagName !== 'SELECT'
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

/**
 * Foco de uma janela modal: leva o foco para dentro ao abrir (`initial`, ou o
 * primeiro controle), prende o Tab nela e devolve o foco a quem a abriu ao
 * fechar. O `ref` é o contêiner da janela.
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, initial?: string) {
  useEffect(() => {
    const root = ref.current
    if (!root) return undefined
    const opener = document.activeElement as HTMLElement | null
    const target = (initial ? root.querySelector<HTMLElement>(initial) : null) ?? root.querySelector<HTMLElement>(FOCUSABLE)
    target?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE))
      const index = nextTabIndex(items.findIndex((el) => el === document.activeElement), items.length, event.shiftKey)
      if (index === null) return
      event.preventDefault()
      items[index]?.focus()
    }
    root.addEventListener('keydown', onKey)
    return () => {
      root.removeEventListener('keydown', onKey)
      if (opener && document.contains(opener)) opener.focus()
    }
  // O foco inicial é só da abertura.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
