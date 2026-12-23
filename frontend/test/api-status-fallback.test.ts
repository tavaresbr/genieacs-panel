import { describe, expect, it } from 'vitest'
import { statusFallbackKey } from '../src/lib/api'

describe('statusFallbackKey', () => {
  it('diz o que fazer segundo o status', () => {
    expect(statusFallbackKey(400)).toBe('api.statusInvalid')
    expect(statusFallbackKey(422)).toBe('api.statusInvalid')
    expect(statusFallbackKey(401)).toBe('api.statusUnauthorized')
    expect(statusFallbackKey(404)).toBe('api.statusNotFound')
    expect(statusFallbackKey(409)).toBe('api.statusConflict')
    expect(statusFallbackKey(429)).toBe('api.statusRateLimited')
    expect(statusFallbackKey(500)).toBe('api.statusServer')
    expect(statusFallbackKey(502)).toBe('api.statusUnavailable')
    expect(statusFallbackKey(503)).toBe('api.statusUnavailable')
    expect(statusFallbackKey(504)).toBe('api.statusUnavailable')
  })

  it('mantém a frase de permissão e a genérica onde nada mais se aplica', () => {
    expect(statusFallbackKey(403, 'missing_permission')).toBe('api.missingPermission')
    expect(statusFallbackKey(403)).toBe('api.requestFailed')
    expect(statusFallbackKey(413)).toBe('api.requestFailed')
    expect(statusFallbackKey(undefined)).toBe('api.requestFailed')
  })
})
