import { describe, expect, it } from 'vitest'
import { originLabel } from '@/lib/message-origin'

describe('originLabel', () => {
  it('mostra o nome de quem do painel mandou', () => {
    expect(originLabel({ direction: 'out', origin: 'user', sentByName: ' Sabrina ' })).toEqual({ kind: 'user', name: 'Sabrina' })
  })
  it('pessoa sem nome (removida do cadastro) fica sem rótulo', () => {
    expect(originLabel({ direction: 'out', origin: 'user', sentByName: null })).toBeNull()
  })
  it('celular da empresa e envios automáticos têm rótulo próprio', () => {
    expect(originLabel({ direction: 'out', origin: 'phone' })).toEqual({ kind: 'phone' })
    expect(originLabel({ direction: 'out', origin: 'bot' })).toEqual({ kind: 'bot' })
    expect(originLabel({ direction: 'out', origin: 'campaign' })).toEqual({ kind: 'campaign' })
    expect(originLabel({ direction: 'out', origin: 'alert' })).toEqual({ kind: 'alert' })
  })
  it('mensagem recebida e origem desconhecida não levam rótulo', () => {
    expect(originLabel({ direction: 'in', origin: null })).toBeNull()
    expect(originLabel({ direction: 'out', origin: 'system' })).toBeNull()
    expect(originLabel({ direction: 'out' })).toBeNull()
  })
})
