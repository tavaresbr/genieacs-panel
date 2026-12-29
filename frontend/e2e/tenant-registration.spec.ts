import { expect, test } from '@playwright/test'
import { ADMIN, consoleTabs, sessionFor, shot } from './support/demo'

/**
 * O cadastro completo de um provedor pelo CNPJ, no console.
 *
 * A Receita é a única coisa encenada: a consulta sai do servidor para um
 * terceiro, e o teste não pode depender dele. O resto — a criação, o cadastro
 * fiscal gravado, a linha na lista — é o backend de verdade.
 *
 * Roda depois das outras suítes do console (ordem alfabética): o provedor que
 * ele cria mudaria as contagens que elas leem.
 */
const CNPJ = '11222333000181'

test.describe('console → Cadastrar provedor', () => {
  test.use({ storageState: sessionFor(ADMIN) })

  test('o CNPJ preenche o cadastro, e o provedor nasce com ele', async ({ page }) => {
    await page.route('**/api/platform/cnpj?*', (route) => route.fulfill({
      json: {
        success: true,
        message: 'Dados do CNPJ encontrados',
        data: {
          taxId: CNPJ,
          legalName: 'ZETA TELECOM LTDA',
          tradeName: 'Zeta Fibra',
          postalCode: '65000000',
          addressLine: 'RUA DAS FLORES',
          addressNumber: '10',
          district: 'CENTRO',
          city: 'SAO LUIS',
          state: 'MA',
          email: 'financeiro@zeta.exemplo.test',
          phone: '9832220000',
          existing: []
        }
      }
    }))

    await page.goto('/platform')
    await consoleTabs(page).getByRole('button', { name: 'Cadastrar provedor', exact: true }).click()
    await expect(page).toHaveURL(/tab=register/)
    await expect(page.getByRole('heading', { name: 'Cadastro completo do provedor' })).toBeVisible()

    // Catorze dígitos válidos: a consulta sai sozinha.
    await page.getByLabel('CNPJ', { exact: true }).fill(CNPJ)
    await expect(page.getByText('Encontrado: ZETA TELECOM LTDA')).toBeVisible()
    await expect(page.getByLabel('CNPJ', { exact: true })).toHaveValue('11.222.333/0001-81')
    await expect(page.getByLabel('Razão social')).toHaveValue('ZETA TELECOM LTDA')
    await expect(page.getByLabel('Cidade')).toHaveValue('SAO LUIS')
    // O nome fantasia vira o nome do painel, e o nome vira o subdomínio.
    await expect(page.getByLabel('Nome', { exact: true })).toHaveValue('Zeta Fibra')
    await expect(page.getByLabel('Subdomínio')).toHaveValue('zeta-fibra')
    await page.waitForLoadState('networkidle')
    await shot(page, 'console-30-register-filled')

    await page.getByRole('button', { name: 'Cadastrar provedor', exact: true }).last().click()
    await expect(page.getByRole('heading', { name: 'Zeta Fibra foi cadastrado.' })).toBeVisible()
    await shot(page, 'console-31-register-created', { fullPage: false })

    await page.getByRole('button', { name: 'Ver provedores' }).click()
    await expect(page).toHaveURL(/tab=tenants/)
    await expect(page.getByText('zeta-fibra')).toBeVisible()
  })
})
