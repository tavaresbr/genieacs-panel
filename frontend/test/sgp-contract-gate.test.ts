import { describe, expect, it } from 'vitest'
import { contractActionBlocked, invoiceBadge } from '@/lib/sgp-contract-gate'

const base = { contract: '334', boundContract: '585', boundVia: 'phone', searchedDocument: null }

describe('contractActionBlocked', () => {
  it('libera qualquer contrato do cadastro da conversa', () => {
    expect(contractActionBlocked(base)).toBe(false)
    expect(contractActionBlocked({ ...base, contract: '585' })).toBe(false)
  })
  it('sem vínculo ainda, os contratos achados pelo telefone também agem', () => {
    expect(contractActionBlocked({ ...base, boundContract: null })).toBe(false)
  })
  it('contrato achado em busca manual por outro CPF pede o vínculo', () => {
    expect(contractActionBlocked({ ...base, searchedDocument: '15752819000182' })).toBe(true)
    expect(contractActionBlocked({ ...base, contract: '585', searchedDocument: '15752819000182' })).toBe(false)
  })
  it('vínculo só pelo CPF digitado não vale para os outros contratos', () => {
    expect(contractActionBlocked({ ...base, boundVia: 'document' })).toBe(true)
    expect(contractActionBlocked({ ...base, contract: '585', boundVia: 'document' })).toBe(false)
  })
  it('sem contrato escolhido, nada bloqueado', () => {
    expect(contractActionBlocked({ ...base, contract: null })).toBe(false)
  })
})

describe('invoiceBadge', () => {
  it('vencidas vencem a contagem de abertas', () => {
    expect(invoiceBadge({ openCount: 3, overdueCount: 2 })).toEqual({ tone: 'danger', count: 2 })
  })
  it('abertas sem vencida são a vencer', () => {
    expect(invoiceBadge({ openCount: 1, overdueCount: 0 })).toEqual({ tone: 'warning', count: 1 })
  })
  it('sem faturas está em dia', () => {
    expect(invoiceBadge({ openCount: 0, overdueCount: 0 })).toEqual({ tone: 'ok', count: 0 })
  })
  it('sem contagem do servidor não mostra selo', () => {
    expect(invoiceBadge({})).toBeNull()
  })
})
