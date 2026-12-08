import { describe, expect, it } from 'vitest'
import { hexToHslTriplet, readableForeground } from '@/lib/portal-brand'

describe('marca do portal', () => {
  it('converte #rrggbb para o formato dos tokens do tema', () => {
    expect(hexToHslTriplet('#ff0000')).toBe('0 100% 50%')
    expect(hexToHslTriplet('#ffffff')).toBe('0 0% 100%')
    expect(hexToHslTriplet('#16a34a')).toBe('142 76% 36%')
  })

  it('recusa o que não é #rrggbb', () => {
    for (const bad of ['red', '#fff', 'url(x)', '#12345g', '']) expect(hexToHslTriplet(bad)).toBeNull()
  })

  it('escolhe texto escuro em cor clara e claro em cor escura', () => {
    expect(readableForeground('#ffe14d')).toBe('222 47% 11%')
    expect(readableForeground('#1d2f6f')).toBe('0 0% 100%')
  })
})
