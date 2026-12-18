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

// O PDF da revenda saía em branco no tema escuro (texto claro no papel branco).
describe('relatório da revenda: impressão', () => {
  const tab = readFileSync(new URL('../src/components/reseller-portal-tab.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/styles/globals.css', import.meta.url), 'utf8')
  it('imprime no tema claro e devolve o escuro depois', () => {
    expect(tab).toMatch(/classList\.remove\('dark'\)/)
    expect(tab).toMatch(/if \(wasDark\) root\.classList\.add\('dark'\)/)
  })
  it('força texto escuro no relatório impresso', () => {
    expect(css).toMatch(/#print-root \*\s*\{\s*color: #111 !important/)
    expect(css).toMatch(/body\.printing-report > \*:not\(#print-root\)\s*\{\s*display: none !important/)
  })
})
