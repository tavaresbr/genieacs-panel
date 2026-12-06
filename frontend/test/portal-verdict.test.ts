import { describe, expect, it } from 'vitest'
import { portalVerdict } from '@/lib/portal-verdict'

describe('portalVerdict', () => {
  it('offline vence qualquer leitura de sinal', () => {
    expect(portalVerdict('offline', -18)).toBe('offline')
    expect(portalVerdict('offline', null)).toBe('offline')
  })
  it('sinal bom ou ótimo está tudo certo', () => {
    expect(portalVerdict('online', -18)).toBe('ok')
    expect(portalVerdict('online', '-24.5')).toBe('ok')
  })
  it('sinal fraco (−25) e crítico (−27) viram "fraco" nas mesmas bordas do painel', () => {
    expect(portalVerdict('online', -25)).toBe('weak')
    expect(portalVerdict('online', -26.99)).toBe('weak')
    expect(portalVerdict('online', -27)).toBe('weak')
    expect(portalVerdict('online', -24.99)).toBe('ok')
  })
  it('sem leitura (null, vazio, texto) com o equipamento ligado não alarma', () => {
    expect(portalVerdict('online', null)).toBe('ok')
    expect(portalVerdict('online', '')).toBe('ok')
    expect(portalVerdict('online', 'abc')).toBe('ok')
    expect(portalVerdict(undefined, undefined)).toBe('ok')
  })
})
