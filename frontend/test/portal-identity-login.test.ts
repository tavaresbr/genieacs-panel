import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { maskIdentifier } from '@/lib/document'

describe('maskIdentifier', () => {
  it('mascara CPF enquanto digita', () => {
    expect(maskIdentifier('123')).toBe('123')
    expect(maskIdentifier('1234')).toBe('123.4')
    expect(maskIdentifier('12345678900')).toBe('123.456.789-00')
  })
  it('mascara CNPJ acima de 11 dígitos', () => {
    expect(maskIdentifier('12345678000199')).toBe('12.345.678/0001-99')
  })
  it('deixa o e-mail como foi digitado', () => {
    expect(maskIdentifier('Fulano@Exemplo.com')).toBe('Fulano@Exemplo.com')
  })
})

describe('login do portal por CPF/e-mail', () => {
  const src = readFileSync('src/pages/customer-portal.tsx', 'utf8')
  it('envia identifier no login padrão e mantém o código do cliente como alternativa', () => {
    expect(src).toContain("customerMode === 'identity' ? { identifier, password } : { customerId, password }")
    expect(src).toContain("'/login/identity'")
    expect(src).toContain("'/login/choose'")
    expect(src).toContain('portal-initial-password')
  })
})
