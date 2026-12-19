import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import ptBR from '@/lib/i18n/locales/pt-BR'

/** O bloco "Indicações em andamento" do painel da revenda (o projeto não renderiza componentes em teste). */
describe('indicações em andamento', () => {
  const tab = readFileSync(new URL('../src/components/reseller-portal-tab.tsx', import.meta.url), 'utf8')
  it('só aparece com indicações pendentes e mostra nome e situação', () => {
    expect(tab).toMatch(/\(data\.pending\?\.length \?\? 0\) > 0 && \(/)
    expect(tab).toContain('data-testid="reseller-pending"')
    expect(tab).toContain('item.name')
    expect(tab).toContain('portal.reseller.pending.contacted')
  })
  it('as chaves existem em pt-BR', () => {
    const t = ptBR as Record<string, string>
    for (const key of ['title', 'hint', 'new', 'contacted']) expect(t[`portal.reseller.pending.${key}`]).toBeTruthy()
  })
})
