import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** A revenda sem ONT troca a senha pela rota dela, sem 2FA. */
describe('troca de senha da revenda no portal', () => {
  const page = readFileSync(new URL('../src/pages/customer-portal.tsx', import.meta.url), 'utf8')
  it('usa /reseller/password na sessão de revenda e /password no assinante', () => {
    expect(page).toContain("'/reseller/password'")
    expect(page).toContain("portalRequest('/password'")
    expect(page).toMatch(/resellerOnly\s*\?\s*await portalRequest\('\/reseller\/password'/)
  })
  it('mostra o cartão de senha também na visão só de revenda', () => {
    expect(page).toContain("{reseller && passwordCard('')}")
  })
})
