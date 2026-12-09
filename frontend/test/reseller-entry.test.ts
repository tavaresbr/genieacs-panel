import { describe, expect, it } from 'vitest'
import { providerCodeFromInput } from '../src/lib/reseller-entry'

describe('providerCodeFromInput', () => {
  it('limpa espaço e maiúsculas', () => {
    expect(providerCodeFromInput('  TavaresFibra ')).toBe('tavaresfibra')
  })
  it('aceita o endereço inteiro do portal', () => {
    expect(providerCodeFromInput('https://tavaresfibra.portal.tr69.com.br/?revenda=1')).toBe('tavaresfibra')
    expect(providerCodeFromInput('tavaresfibra.portal.tr69.com.br:443')).toBe('tavaresfibra')
  })
  it('descarta o que não cabe num slug', () => {
    expect(providerCodeFromInput('a b_c!')).toBe('abc')
    expect(providerCodeFromInput('')).toBe('')
  })
})
