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

  test('o CNPJ preenche o cadastro, o provedor nasce com ele, o CNPJ repetido atualiza o cadastro, e o CEP busca o endereço', async ({ page }) => {
    const RECEITA = {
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
      phone: '9832220000'
    }
    // Quem já tem o CNPJ: ninguém na primeira consulta, o próprio provedor
    // criado aqui na segunda.
    let existing: unknown[] = []
    await page.route('**/api/platform/cnpj?*', (route) => route.fulfill({
      json: { success: true, message: 'Dados do CNPJ encontrados', data: { ...RECEITA, existing } }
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

    const [criacao] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/platform/tenants') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Cadastrar provedor', exact: true }).last().click()
    ])
    const criado = (await criacao.json()).data
    await expect(page.getByRole('heading', { name: 'Zeta Fibra foi cadastrado.' })).toBeVisible()
    await shot(page, 'console-31-register-created', { fullPage: false })

    // O mesmo CNPJ de novo: agora ele já é de um provedor, e a tela oferece
    // atualizar o cadastro dele. A Receita "mudou" o número e o bairro.
    existing = [{ id: criado.tenant.id, slug: 'zeta-fibra', name: 'Zeta Fibra', status: 'active', billing: criado.billing }]
    RECEITA.addressNumber = '25'
    RECEITA.district = 'COHAB'
    await page.getByRole('button', { name: 'Cadastrar outro' }).click()
    await page.getByLabel('CNPJ', { exact: true }).fill(CNPJ)
    await expect(page.getByText(/Este CNPJ já está no cadastro de: Zeta Fibra \(zeta-fibra\)/)).toBeVisible()
    await page.getByRole('button', { name: 'Atualizar o cadastro de Zeta Fibra' }).click()

    // Só o que muda, com o gravado e o novo lado a lado.
    await expect(page.getByRole('heading', { name: 'Atualizar o cadastro de Zeta Fibra?' })).toBeVisible()
    const tabela = page.getByRole('table')
    await expect(tabela.getByRole('row')).toHaveCount(3)
    await expect(tabela.getByRole('row', { name: /Número/ })).toContainText('10')
    await expect(tabela.getByRole('row', { name: /Número/ })).toContainText('25')
    await expect(tabela.getByRole('row', { name: /Bairro/ })).toContainText('COHAB')
    await shot(page, 'console-32-register-update-confirm', { fullPage: false })

    const [atualizacao] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/platform/tenants/${criado.tenant.id}/billing`)),
      page.getByRole('button', { name: 'Confirmar atualização' }).click()
    ])
    expect((await atualizacao.json()).data.changed.sort()).toEqual(['addressNumber', 'district'])
    await expect(page.getByText('O cadastro de Zeta Fibra foi atualizado.')).toBeVisible()
    // Aberta de novo, a confirmação não tem mais o que mostrar.
    await page.getByRole('button', { name: 'Atualizar o cadastro de Zeta Fibra' }).click()
    await expect(page.getByText(/já está igual ao formulário/)).toBeVisible()

    // O CEP digitado busca o endereço sozinho; número e complemento ficam.
    await page.route('**/api/platform/cep?*', (route) => route.fulfill({
      json: {
        success: true,
        message: 'Endereço encontrado',
        data: { postalCode: '01310100', addressLine: 'Avenida Paulista', district: 'Bela Vista', city: 'São Paulo', state: 'SP' }
      }
    }))
    await page.getByLabel('CEP', { exact: true }).fill('01310100')
    await expect(page.getByLabel('CEP', { exact: true })).toHaveValue('01310-100')
    await expect(page.getByLabel('Logradouro')).toHaveValue('Avenida Paulista')
    await expect(page.getByLabel('Bairro')).toHaveValue('Bela Vista')
    await expect(page.getByLabel('Cidade')).toHaveValue('São Paulo')
    await expect(page.getByLabel('UF')).toHaveValue('SP')
    await expect(page.getByLabel('Número')).toHaveValue('25')
    await expect(page.getByRole('button', { name: 'Buscar CEP' })).toBeEnabled()
    await page.getByLabel('CEP', { exact: true }).scrollIntoViewIfNeeded()
    await shot(page, 'console-33-register-cep', { fullPage: false })

    await consoleTabs(page).getByRole('button', { name: 'Provedores', exact: true }).click()
    await expect(page).toHaveURL(/tab=tenants/)
    await expect(page.getByText('zeta-fibra')).toBeVisible()
  })
})
