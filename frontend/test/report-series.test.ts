import { describe, expect, it } from 'vitest'
import { daysBetween, fillDays } from '../src/components/reports/series'

describe('as séries do gráfico de evolução', () => {
  it('lista os dias do período, inclusive as pontas', () => {
    expect(daysBetween('2026-02-27', '2026-03-02')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02'])
  })
  it('período invertido ou ilegível não tem dias', () => {
    expect(daysBetween('2026-03-02', '2026-02-27')).toEqual([])
    expect(daysBetween('x', '2026-02-27')).toEqual([])
  })
  it('o dia sem registro vale zero', () => {
    expect(fillDays('2026-01-01', '2026-01-03', new Map([['2026-01-02', 5]]))).toEqual([
      { date: '2026-01-01', value: 0 }, { date: '2026-01-02', value: 5 }, { date: '2026-01-03', value: 0 }
    ])
  })
})
