import { expect, test } from '@playwright/test'
import { ADMIN, DELTA_OWNER, consoleTabs, loginViaForm, sessionFor, shot } from './support/demo'

/**
 * Configurações > Módulos, de ponta a ponta: o dono da Delta Link desliga o
 * Topologia da rede, o item some do menu e a rota do módulo passa a recusar; ligar
 * de novo devolve tudo. Termina com o módulo ligado, como encontrou.
 */
test('desliga e liga a Topologia da rede', async ({ page }) => {
  await loginViaForm(page, DELTA_OWNER)
  await page.goto('/settings?tab=modules')
  await expect(page.getByRole('heading', { name: 'Módulos', level: 2 })).toBeVisible()

  const menu = page.getByRole('navigation', { name: 'Principal' })
  const interruptor = page.getByRole('switch', { name: 'Ligar ou desligar Topologia da rede' })
  await expect(interruptor).toHaveAttribute('aria-checked', 'true')
  await shot(page, 'modules-01-list')

  await interruptor.click()
  // A confirmação é o diálogo do painel (e não o do navegador).
  await page.getByTestId('confirm-dialog-confirm').click()
  await expect(page.getByText('Topologia da rede desligado').first()).toBeVisible()
  await expect(interruptor).toHaveAttribute('aria-checked', 'false')
  await expect(menu.getByRole('link', { name: /Topologia da rede/ })).toHaveCount(0)
  await shot(page, 'modules-02-off')

  const recusada = await page.evaluate(async () => {
    const res = await fetch('/api/mapping-data/nodes', { credentials: 'include' })
    return res.status
  })
  expect([401, 403]).toContain(recusada)

  // A tela do módulo desligado não abre: a rota leva ao painel.
  await page.goto('/network-map')
  await expect(page).toHaveURL(/\/dashboard/)
  await page.goto('/settings?tab=modules')

  await interruptor.click()
  await expect(page.getByText('Topologia da rede ligado').first()).toBeVisible()
  await expect(interruptor).toHaveAttribute('aria-checked', 'true')
})

test('abre a página de um módulo, com o cabeçalho e a tela de configuração dele', async ({ page }) => {
  await loginViaForm(page, DELTA_OWNER)
  await page.goto('/settings?tab=modules')
  const cartao = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Ativação automática', level: 3 }) })
  await cartao.getByRole('button', { name: 'Configurar' }).click()

  // O cabeçalho do módulo em cima, e a trilha continua acesa em "Módulos".
  await expect(page.getByRole('heading', { name: 'Ativação automática', level: 2 })).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Ligar ou desligar Ativação automática' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('tab', { name: 'Módulos' })).toHaveAttribute('aria-selected', 'true')
  await shot(page, 'modules-04-module-page')

  await page.getByRole('button', { name: 'Módulos', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Módulos', level: 2 })).toBeVisible()
})

test('Quem pode usar: o administrador tira o Visualizador de um módulo e o resumo muda', async ({ page }) => {
  await loginViaForm(page, DELTA_OWNER)
  await page.goto('/settings?tab=modules')
  const cartao = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Topologia da rede', level: 3 }) })
  const botao = cartao.getByRole('button', { name: 'Mudar quem pode usar Topologia da rede' })
  await expect(botao).toContainText('Todos os perfis')

  await botao.click()
  const dialogo = page.getByTestId('module-access')
  await expect(dialogo).toBeVisible()
  await dialogo.getByRole('checkbox', { name: 'Visualizador' }).uncheck()
  await shot(page, 'modules-05-access-dialog')
  await dialogo.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByText('Acesso ao módulo salvo').first()).toBeVisible()
  await expect(botao).toContainText('Administrador, Técnico')

  // Volta ao padrão.
  await botao.click()
  await page.getByTestId('module-access').getByRole('checkbox', { name: 'Visualizador' }).check()
  await page.getByTestId('module-access').getByRole('button', { name: 'Salvar' }).click()
  await expect(botao).toContainText('Todos os perfis')
})

test('Meu menu: esconder um módulo tira o item só do menu da pessoa', async ({ page }) => {
  await loginViaForm(page, DELTA_OWNER)
  await page.goto('/account')
  const secao = page.getByTestId('modules-menu')
  await expect(secao).toBeVisible()
  const menu = page.getByRole('navigation', { name: 'Principal' })
  const interruptor = secao.getByRole('switch', { name: 'Mostrar Topologia da rede no meu menu' })
  await expect(interruptor).toHaveAttribute('aria-checked', 'true')
  await expect(menu.getByRole('link', { name: /Topologia da rede/ })).toHaveCount(1)

  await interruptor.click()
  await expect(interruptor).toHaveAttribute('aria-checked', 'false')
  await expect(menu.getByRole('link', { name: /Topologia da rede/ })).toHaveCount(0)
  await shot(page, 'modules-06-my-menu')

  // Escondido não é bloqueado: a tela continua abrindo pelo endereço.
  await page.goto('/network-map')
  await expect(page).toHaveURL(/network-map/)

  await page.goto('/account')
  await secao.getByRole('switch', { name: 'Mostrar Topologia da rede no meu menu' }).click()
  await expect(menu.getByRole('link', { name: /Topologia da rede/ })).toHaveCount(1)
})

test.describe('o console', () => {
  test.use({ storageState: sessionFor(ADMIN) })

  test('Planos → Módulos por plano: marca um módulo num plano e desfaz', async ({ page }) => {
    await page.goto('/platform')
    await consoleTabs(page).getByRole('button', { name: 'Planos', exact: true }).click()
    const secao = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Módulos por plano', exact: true }) })
    await expect(secao).toBeVisible()
    const caixa = secao.getByRole('checkbox').first()
    const estava = await caixa.isChecked()
    await caixa.setChecked(!estava)
    await shot(page, 'modules-03-console-matrix')
    await secao.getByRole('button', { name: 'Salvar módulos' }).click()
    await expect(page.getByText('Módulos dos planos salvos').first()).toBeVisible()

    // Volta ao que era.
    await caixa.setChecked(estava)
    await secao.getByRole('button', { name: 'Salvar módulos' }).click()
    await expect(page.getByText('Módulos dos planos salvos').first()).toBeVisible()
  })
})
