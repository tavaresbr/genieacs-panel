import { describe, expect, it } from 'vitest'

import { buildAttention } from '@/lib/attention'

describe('buildAttention', () => {
  it('sem problema nenhum não devolve item', () => {
    expect(buildAttention({ outages: 0, offline: 0, signalRisk: 0, faults: 0 })).toEqual([])
  })
  it('ordena do mais grave ao menos grave e descarta os zerados', () => {
    const r = buildAttention({ outages: 1, offline: 26, signalRisk: 49, faults: 0 })
    expect(r.map((i) => i.key)).toEqual(['outages', 'offline', 'signal'])
    expect(r.map((i) => i.tone)).toEqual(['danger', 'danger', 'warning'])
  })
  it('cada item leva à lista que ele conta', () => {
    const r = buildAttention({ outages: 1, offline: 2, signalRisk: 3, faults: 4 })
    expect(Object.fromEntries(r.map((i) => [i.key, i.to]))).toEqual({
      outages: '/network-map',
      offline: '/devices?status=offline',
      signal: '/devices?focus=weak-signal',
      faults: '#dashboard-faults'
    })
  })
  it('ignora números inválidos (NaN, negativos) em vez de mostrar "NaN problemas"', () => {
    expect(buildAttention({ outages: NaN, offline: -3, signalRisk: 2, faults: 0 }).map((i) => i.key)).toEqual(['signal'])
  })
})
