import { describe, expect, it } from 'vitest'
import { formatDocument } from '@/components/whatsapp/reseller-credentials-dialog'

describe('formatDocument', () => {
  it('formata CPF e CNPJ a partir dos dígitos', () => {
    expect(formatDocument('12345678909')).toBe('123.456.789-09')
    expect(formatDocument('11222333000181')).toBe('11.222.333/0001-81')
  })

  it('aceita o que já vem com máscara', () => {
    expect(formatDocument('123.456.789-09')).toBe('123.456.789-09')
  })

  it('deixa como veio o que não é CPF nem CNPJ', () => {
    expect(formatDocument('12345')).toBe('12345')
    expect(formatDocument('')).toBe('')
  })
})
