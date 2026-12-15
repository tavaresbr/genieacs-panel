import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// A sessão de revenda sem ONT não alcança `/overview` (401). Se o intervalo da
// visão geral rodasse para ela, o portal a deslogaria sozinho.
describe('portal: sessão de revenda sem ONT', () => {
  const src = readFileSync(new URL('../src/pages/customer-portal.tsx', import.meta.url), 'utf8')
  it('não repete a visão geral quando a sessão é só de revenda', () => {
    expect(src).toMatch(/useVisibleInterval\(\(\) => void loadOverview\(\), 60_000, authenticated && !resellerOnly\)/)
  })
})
