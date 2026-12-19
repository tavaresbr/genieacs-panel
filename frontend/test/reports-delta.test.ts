import { describe, expect, it } from 'vitest'

import { deltaTone, formatDelta } from '@/components/reports/delta'

const labels = { vs: 'vs período anterior', same: 'igual', fresh: 'novo (antes: 0)' }

describe('formatDelta', () => {
  it('sobe, desce e arredonda o percentual', () => {
    expect(formatDelta({ cur: 112, prev: 100, prevText: '100' }, labels)).toBe('▲ 12% vs período anterior (100)')
    expect(formatDelta({ cur: 92, prev: 100, prevText: '100' }, labels)).toBe('▼ 8% vs período anterior (100)')
    expect(formatDelta({ cur: 1001, prev: 1000, prevText: '1.000' }, labels)).toBe('▲ <1% vs período anterior (1.000)')
  })
  it('igual e anterior zero', () => {
    expect(formatDelta({ cur: 5, prev: 5, prevText: '5' }, labels)).toBe('= igual (5)')
    expect(formatDelta({ cur: 0, prev: 0, prevText: '0' }, labels)).toBe('= igual (0)')
    expect(formatDelta({ cur: 3, prev: 0, prevText: '0' }, labels)).toBe('novo (antes: 0)')
  })
  it('anterior negativo usa o módulo', () => {
    expect(formatDelta({ cur: -5, prev: -10, prevText: '-10' }, labels)).toBe('▲ 50% vs período anterior (-10)')
  })
  it('valor inválido não mostra nada', () => {
    expect(formatDelta({ cur: NaN, prev: 1, prevText: '1' }, labels)).toBe('')
  })
})

describe('deltaTone', () => {
  it('subir é bom, salvo quando menos é melhor', () => {
    expect(deltaTone({ cur: 2, prev: 1 })).toBe('good')
    expect(deltaTone({ cur: 1, prev: 2 })).toBe('bad')
    expect(deltaTone({ cur: 2, prev: 1, lowerIsBetter: true })).toBe('bad')
    expect(deltaTone({ cur: 1, prev: 2, lowerIsBetter: true })).toBe('good')
    expect(deltaTone({ cur: 1, prev: 1 })).toBe('neutral')
  })
})
