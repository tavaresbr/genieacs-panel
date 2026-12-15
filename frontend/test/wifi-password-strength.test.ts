import { describe, expect, it } from 'vitest'
import { wifiPasswordStrength } from '@/lib/wifi-password-strength'

describe('wifiPasswordStrength', () => {
  it('vazia e curta', () => {
    expect(wifiPasswordStrength('')).toEqual({ level: 0, label: 'empty' })
    expect(wifiPasswordStrength('abc1234')).toEqual({ level: 1, label: 'short' })
  })
  it('8 caracteres simples é só razoável', () => {
    expect(wifiPasswordStrength('abcdefgh')).toEqual({ level: 2, label: 'ok' })
  })
  it('12 ou mais sobe um nível; mistura de classes sobe mais um', () => {
    expect(wifiPasswordStrength('minhacasaforte')).toEqual({ level: 3, label: 'good' })
    expect(wifiPasswordStrength('MinhaCasa2026!')).toEqual({ level: 4, label: 'strong' })
  })
  it('caractere repetido não ganha pontos por tamanho', () => {
    expect(wifiPasswordStrength('aaaaaaaaaaaaaaaa')).toEqual({ level: 2, label: 'ok' })
    expect(wifiPasswordStrength('abababababababab')).toEqual({ level: 2, label: 'ok' })
  })
})
