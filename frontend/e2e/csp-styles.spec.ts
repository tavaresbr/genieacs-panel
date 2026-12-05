import { expect, test, type Page } from '@playwright/test'
import { PROVIDER, sessionFor } from './support/demo'

/**
 * SEC-07: a CSP do painel é `style-src 'self'` para elementos e só o ATRIBUTO
 * `style=""` fica liberado (os marcadores do Leaflet são HTML montado como
 * texto). Aqui, no navegador de verdade: as páginas estáticas aplicam o CSS
 * externo e nada — nem elas, nem o mapa — gera violação de CSP.
 */

/** As violações de CSP que o Chromium escreve no console, e o que `securitypolicyviolation` entrega. */
async function vigiarCsp(page: Page) {
  const violacoes: string[] = []
  page.on('console', (msg) => {
    if (/Content Security Policy|Refused to (apply|load)/i.test(msg.text())) violacoes.push(msg.text())
  })
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      console.error(`Content Security Policy violation: ${e.violatedDirective} ${e.blockedURI}`)
    })
  })
  return violacoes
}

test.describe('as páginas estáticas com CSS externo', () => {
  // O fundo do `body` vem só da folha externa (tema claro, o padrão do Playwright).
  const paginas: Array<[string, string]> = [
    ['/whatsapp-signup.html', 'rgb(244, 246, 245)'],
    ['/messenger-connect.html', 'rgb(244, 246, 245)'],
    ['/termos-de-servico.html', 'rgb(248, 250, 249)'],
    ['/politica-de-privacidade.html', 'rgb(248, 250, 249)'],
    ['/exclusao-de-dados.html', 'rgb(248, 250, 249)'],
    ['/offline.html', 'rgb(246, 245, 241)']
  ]

  for (const [url, esperado] of paginas) {
    test(`${url} aplica a folha de estilo e não viola a CSP`, async ({ page }) => {
      const violacoes = await vigiarCsp(page)
      const resposta = await page.goto(url)
      expect(resposta?.status()).toBe(200)
      const csp = resposta?.headers()['content-security-policy'] ?? ''
      // As duas páginas do SDK do Facebook aceitam o `<style>` que ele injeta; as outras, nenhum.
      const comSdk = ['/whatsapp-signup.html', '/messenger-connect.html'].includes(url)
      expect(csp).toContain(comSdk ? "style-src-elem 'self' 'unsafe-inline'" : "style-src-elem 'self';")
      await page.waitForLoadState('load')
      const cor = await page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor)
      expect(cor).toBe(esperado)
      // Só o SDK do Facebook (`data-fbcssmodules`) injeta `<style>`; a página mesma não tem nenhum.
      expect(await page.locator('style:not([data-fbcssmodules])').count()).toBe(0)
      expect(violacoes).toEqual([])
    })
  }
})

test.describe('o mapa de rede, com marcadores de HTML com style=""', () => {
  test.use({ storageState: sessionFor(PROVIDER) })

  test('abre sem violação de CSP', async ({ page }) => {
    const violacoes = await vigiarCsp(page)
    await page.goto('/network-map')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('.leaflet-container').first()).toBeVisible()
    expect(violacoes).toEqual([])
  })
})
