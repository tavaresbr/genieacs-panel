import { describe, expect, it } from 'vitest'
import { contractToConfirm, referralToInitial } from '@/lib/referrals'

describe('referralToInitial', () => {
  it('leva nome, WhatsApp e endereço do pedido, sem campos vazios', () => {
    expect(referralToInitial({
      name: 'Ana Prado', phone: '(93) 99777-2222', neighborhood: 'Centro',
      address: { zip: '68040-000', street: 'Rua das Palmeiras', number: '120', complement: null, city: 'Santarém', state: 'PA' }
    })).toEqual({
      name: 'Ana Prado', whatsappPhone: '(93) 99777-2222', district: 'Centro',
      zip: '68040-000', street: 'Rua das Palmeiras', number: '120', city: 'Santarém', state: 'PA'
    })
  })

  it('um pedido simples (sem endereço) leva só o que tem', () => {
    expect(referralToInitial({ name: 'Bia', phone: '(93) 99666-0001', address: null })).toEqual({
      name: 'Bia', whatsappPhone: '(93) 99666-0001'
    })
  })
})

describe('contractToConfirm', () => {
  it('confirma só com exatamente um contrato', () => {
    expect(contractToConfirm([{ contract: '1001' }])).toBe('1001')
  })
  it('sem contrato ou com vários, deixa para a equipe', () => {
    expect(contractToConfirm([])).toBeNull()
    expect(contractToConfirm(undefined)).toBeNull()
    expect(contractToConfirm([{ contract: '1' }, { contract: '2' }])).toBeNull()
  })
})
