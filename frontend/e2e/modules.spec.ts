import { expect, test } from '@playwright/test'
import { DELTA_OWNER, loginViaForm, shot } from './support/demo'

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

  await interruptor.click()
  await expect(page.getByText('Topologia da rede ligado').first()).toBeVisible()
  await expect(interruptor).toHaveAttribute('aria-checked', 'true')
})
