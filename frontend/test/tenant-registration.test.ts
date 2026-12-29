import { describe, expect, it } from 'vitest'
import {
  billingChanges, billingPayload, emptyRegistration, isValidCnpj, maskCnpj, slugFromName, suggestedName
} from '@/lib/tenant-registration'

describe('cadastro completo do provedor', () => {
  it('mascara o CNPJ enquanto se digita', () => {
    expect(maskCnpj('11')).toBe('11')
    expect(maskCnpj('11222333')).toBe('11.222.333')
    expect(maskCnpj('11222333000181')).toBe('11.222.333/0001-81')
    expect(maskCnpj('11.222.333/0001-81999')).toBe('11.222.333/0001-81')
  })

  it('confere os dígitos verificadores', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true)
    expect(isValidCnpj('11222333000182')).toBe(false)
    expect(isValidCnpj('00000000000000')).toBe(false)
    expect(isValidCnpj('1122233300018')).toBe(false)
  })

  it('sugere o nome pelo fantasia, ou pela razão social sem o tipo societário', () => {
    expect(suggestedName({ tradeName: 'Tavares Fibra', legalName: 'TAVARES TELECOM LTDA' })).toBe('Tavares Fibra')
    expect(suggestedName({ legalName: 'TAVARES TELECOM LTDA' })).toBe('TAVARES TELECOM')
    expect(suggestedName({ legalName: 'INOVE INTERNET LTDA - ME' })).toBe('INOVE INTERNET')
    expect(suggestedName({ legalName: 'REDE SUL S.A.' })).toBe('REDE SUL')
    expect(suggestedName({})).toBe('')
  })

  it('faz do nome um subdomínio', () => {
    expect(slugFromName('Tavares Fibra')).toBe('tavares-fibra')
    expect(slugFromName('  Conexão & Cia.  ')).toBe('conexao-cia')
  })

  it('manda só o que foi preenchido, com CNPJ e CEP em dígitos', () => {
    expect(billingPayload(emptyRegistration())).toBeUndefined()
    expect(billingPayload({
      ...emptyRegistration(), taxId: '11.222.333/0001-81', postalCode: '65000-000', state: 'ma', city: ' São Luís '
    })).toEqual({ taxId: '11222333000181', postalCode: '65000000', state: 'MA', city: 'São Luís' })
  })

  it('lista só o que a atualização mudaria: preenchido no formulário e diferente do gravado', () => {
    const form = {
      ...emptyRegistration(),
      taxId: '11.222.333/0001-81', legalName: 'MARIA DA SILVA', addressLine: 'TRAVESSA JOAO PESSOA',
      postalCode: '68180-630', city: 'ITAITUBA', state: 'pa'
    }
    const atual = {
      taxId: '11222333000181', legalName: 'MARIA DA SILVA', addressLine: null, postalCode: '68180630',
      city: 'Itaituba', state: 'PA', email: 'fica@exemplo.test'
    }
    expect(billingChanges(form, atual)).toEqual([
      { key: 'addressLine', from: '', to: 'TRAVESSA JOAO PESSOA' },
      { key: 'city', from: 'Itaituba', to: 'ITAITUBA' }
    ])
    expect(billingChanges(emptyRegistration(), atual)).toEqual([])
    expect(billingChanges(form, null).map((c) => c.key)).toEqual(['legalName', 'taxId', 'postalCode', 'addressLine', 'city', 'state'])
  })
})
