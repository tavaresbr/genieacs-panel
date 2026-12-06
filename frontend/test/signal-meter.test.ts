import { describe, expect, it } from 'vitest'

import { rxMeterPosition } from '@/lib/rx-signal'

describe('rxMeterPosition', () => {
  it('sem leitura válida não há marcador', () => {
    for (const v of [null, undefined, '', '   ', 'abc', NaN]) expect(rxMeterPosition(v)).toBeNull()
  })
  it('−34 dBm é a ponta esquerda e −8 dBm a direita', () => {
    expect(rxMeterPosition(-34)).toBe(0)
    expect(rxMeterPosition(-8)).toBe(100)
  })
  it('valores fora da escala ficam presos nas pontas', () => {
    expect(rxMeterPosition(-60)).toBe(0)
    expect(rxMeterPosition(3)).toBe(100)
  })
  it('aceita número em texto, como o GenieACS entrega', () => {
    expect(rxMeterPosition('-21')).toBeCloseTo(50, 5)
  })
  it('um sinal pior fica à esquerda de um melhor', () => {
    expect(rxMeterPosition(-28.6)!).toBeLessThan(rxMeterPosition(-19.8)!)
  })
})
