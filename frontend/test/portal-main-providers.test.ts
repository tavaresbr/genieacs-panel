import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// O portal usa `useToast` em componentes próprios; sem `ToastProvider` na raiz
// (portal-main.tsx) a tela caía em branco. Este teste trava a raiz.
describe('portal-main', () => {
  const src = readFileSync(new URL('../src/portal-main.tsx', import.meta.url), 'utf8')
  it('envolve o portal em ToastProvider e ErrorBoundary', () => {
    expect(src).toMatch(/<ToastProvider>/)
    expect(src).toMatch(/<ErrorBoundary>/)
  })
  it('todo componente do portal que usa useToast está sob o provedor', () => {
    expect(src.indexOf('<ToastProvider>')).toBeLessThan(src.indexOf('<CustomerPortal />'))
  })
})
