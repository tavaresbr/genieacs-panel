import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

describe('Ver como revenda na ficha do contato', () => {
  const ficha = read('pages/contact-detail.tsx')
  const painel = read('components/whatsapp/resellers-panel.tsx')
  const dialogo = read('components/whatsapp/reseller-preview-dialog.tsx')

  it('a ficha abre a visão da revenda só quando já é revenda e o usuário pode gerir campanhas', () => {
    expect(ficha).toContain("ResellerPreviewDialog")
    expect(ficha).toContain("whatsapp.reseller.preview.button")
    // o botão fica no ramo da revenda existente, dentro de canReseller (campaigns.manage)
    expect(ficha).toMatch(/canReseller = can\('campaigns\.manage'\)/)
    expect(ficha).toMatch(/\{previewing && reseller && \(/)
  })

  it('painel e ficha usam o mesmo diálogo, sem duplicar o overlay', () => {
    expect(painel).toContain('ResellerPreviewDialog')
    expect(painel).not.toContain('data-testid="reseller-preview"')
    expect(dialogo).toContain('data-testid="reseller-preview"')
    expect(dialogo).toContain('resellerPortalPreview')
  })

  it('é só leitura: nenhuma rota que altera dados é chamada pelo diálogo', () => {
    expect(dialogo).not.toMatch(/whatsappAPI\.(update|pay|make|remind|end)/)
  })
})
