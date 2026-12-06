import { describe, expect, it } from 'vitest'

import { analyzeRxTrend } from '@/lib/rx-trend'

const DAY = 86400
const serie = (valores: (number | null)[], passoDias = 1) =>
  valores.map((rx, i) => ({ t: 1_700_000_000 + i * passoDias * DAY, rx }))

describe('analyzeRxTrend', () => {
  it('poucos pontos ou janela curta: sem conclusão', () => {
    expect(analyzeRxTrend(serie([-20, -21, -22])).state).toBe('insufficient')
    expect(analyzeRxTrend(serie([-20, -21, -22, -23, -24, -25, -26], 0.1)).state).toBe('insufficient')
  })
  it('queda lenta e contínua é "declining" e traz a queda em dB', () => {
    const r = analyzeRxTrend(serie([-22, -22.5, -23, -23.5, -24, -24.5, -25, -25.5, -26]))
    expect(r.state).toBe('declining')
    expect(r.deltaDb).toBeLessThanOrEqual(-2)
    expect(r.days).toBe(8)
  })
  it('oscilação pequena é estável', () => {
    expect(analyzeRxTrend(serie([-21, -21.3, -20.8, -21.1, -21.2, -20.9, -21, -21.1])).state).toBe('stable')
  })
  it('melhora de 2 dB ou mais é "improving"', () => {
    expect(analyzeRxTrend(serie([-27, -26.5, -26, -25, -24.5, -24, -23.5, -23, -22.5])).state).toBe('improving')
  })
  it('lacunas (rx nulo) não contam como queda para zero', () => {
    const r = analyzeRxTrend(serie([-21, null, -21, null, -21.2, null, -21, null, -21.1, -21]))
    expect(r.state).toBe('stable')
  })
})
