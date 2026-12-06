import { describe, expect, it } from 'vitest'
import { diagnoseDevice } from '@/lib/device-diagnosis'

const now = Date.parse('2026-12-06T12:00:00Z')
const recent = '2026-12-06T11:55:00Z'
const keys = (input: Parameters<typeof diagnoseDevice>[0]) => diagnoseDevice({ ...input, now }).map((d) => d.key)

describe('diagnoseDevice', () => {
  it('sem contato há mais de 1 hora vale sozinho, mesmo com leituras antigas ruins', () => {
    expect(keys({ lastInform: '2026-12-06T10:00:00Z', rxPower: -30, temperature: 90, wanStatus: 'Disconnected' })).toEqual(['offline'])
  })
  it('sem data de inform não afirma que caiu', () => {
    expect(keys({ lastInform: null, rxPower: -20, temperature: 40, wanStatus: 'Connected' })).toEqual(['allGood'])
    expect(keys({ lastInform: 'lixo', rxPower: -20, temperature: 40, wanStatus: 'Connected' })).toEqual(['allGood'])
  })
  it('sinal fraco (−25) e crítico (−27) nas mesmas bordas do painel', () => {
    expect(keys({ lastInform: recent, rxPower: -24.99, temperature: 40, wanStatus: 'Connected' })).toEqual(['allGood'])
    expect(keys({ lastInform: recent, rxPower: -25, temperature: 40, wanStatus: 'Connected' })).toEqual(['rxWeak'])
    expect(keys({ lastInform: recent, rxPower: -27, temperature: 40, wanStatus: 'Connected' })).toEqual(['rxCritical'])
  })
  it('sinal bom com a WAN caída aponta para a WAN', () => {
    expect(keys({ lastInform: recent, rxPower: -19, temperature: 40, wanStatus: 'Disconnected' })).toEqual(['wanDown'])
  })
  it('temperatura alta soma ao resto; vazia ou ilegível é ignorada', () => {
    expect(keys({ lastInform: recent, rxPower: -26, temperature: '72', wanStatus: 'Connected' })).toEqual(['rxWeak', 'hot'])
    expect(keys({ lastInform: recent, rxPower: -19, temperature: '', wanStatus: 'Connected' })).toEqual(['allGood'])
    expect(keys({ lastInform: recent, rxPower: -19, temperature: 'abc', wanStatus: null })).toEqual(['allGood'])
  })
  it('sem leitura de sinal não é sinal ruim', () => {
    expect(keys({ lastInform: recent, rxPower: null, temperature: 40, wanStatus: 'Connected' })).toEqual(['allGood'])
  })
})
