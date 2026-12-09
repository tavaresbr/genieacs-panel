import { describe, expect, it } from 'vitest'
import { providerCodeFromInput } from '../src/lib/reseller-entry'

describe('providerCodeFromInput', () => {
  it('limpa espaço e maiúsculas', () => {
    expect(providerCodeFromInput('  Alfa ')).toBe('alfa')
  })
  it('aceita o endereço inteiro do portal', () => {
    expect(providerCodeFromInput('https://alfa.portal.exemplo.com/?revenda=1')).toBe('alfa')
    expect(providerCodeFromInput('alfa.portal.exemplo.com:443')).toBe('alfa')
  })
  it('descarta o que não cabe num slug', () => {
    expect(providerCodeFromInput('a b_c!')).toBe('abc')
    expect(providerCodeFromInput('')).toBe('')
  })
})
