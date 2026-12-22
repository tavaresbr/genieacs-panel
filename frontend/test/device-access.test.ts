import { describe, expect, it } from 'vitest'
import { deviceAccessUrl } from '@/lib/device-access'

describe('deviceAccessUrl', () => {
  it('monta o link do painel na porta 8080 para IPv4 válido', () => {
    expect(deviceAccessUrl('192.168.1.1')).toBe('http://192.168.1.1:8080')
    expect(deviceAccessUrl('10.0.0.254')).toBe('http://10.0.0.254:8080')
    expect(deviceAccessUrl('172.16.0.1')).toBe('http://172.16.0.1:8080')
    expect(deviceAccessUrl('223.255.255.254')).toBe('http://223.255.255.254:8080')
    expect(deviceAccessUrl('  100.64.3.9  ')).toBe('http://100.64.3.9:8080')
  })

  it('recusa octeto fora de 0–255 e formato incompleto', () => {
    expect(deviceAccessUrl('256.1.1.1')).toBeNull()
    expect(deviceAccessUrl('1.1.1.999')).toBeNull()
    expect(deviceAccessUrl('1.2.3')).toBeNull()
    expect(deviceAccessUrl('1.2.3.4.5')).toBeNull()
    expect(deviceAccessUrl('1.2.3.')).toBeNull()
    expect(deviceAccessUrl('-1.2.3.4')).toBeNull()
  })

  it('recusa vazio, nulo e 0.0.0.0', () => {
    expect(deviceAccessUrl(null)).toBeNull()
    expect(deviceAccessUrl(undefined)).toBeNull()
    expect(deviceAccessUrl('')).toBeNull()
    expect(deviceAccessUrl('   ')).toBeNull()
    expect(deviceAccessUrl('0.0.0.0')).toBeNull()
  })

  it('não monta link para faixas não alcançáveis', () => {
    for (const ip of ['0.1.2.3', '127.0.0.1', '169.254.10.1', '224.0.0.1', '240.0.0.1', '255.255.255.255']) {
      expect(deviceAccessUrl(ip)).toBeNull()
    }
  })

  it('recusa host com texto, @, / ou espaço', () => {
    expect(deviceAccessUrl('example.com')).toBeNull()
    expect(deviceAccessUrl('evil.com@1.2.3.4')).toBeNull()
    expect(deviceAccessUrl('1.2.3.4/admin')).toBeNull()
    expect(deviceAccessUrl('1.2.3.4:80')).toBeNull()
    expect(deviceAccessUrl('1.2.3. 4')).toBeNull()
    expect(deviceAccessUrl('1.2.3.4 evil')).toBeNull()
    expect(deviceAccessUrl('http://1.2.3.4')).toBeNull()
  })
})
