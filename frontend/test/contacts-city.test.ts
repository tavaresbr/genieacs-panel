import { describe, expect, it } from 'vitest'
import { contactsByCityPath } from '@/lib/contacts-city'

describe('contactsByCityPath', () => {
  it('codifica a cidade na query', () => {
    expect(contactsByCityPath('São Paulo')).toBe('/contacts?city=S%C3%A3o%20Paulo')
    expect(contactsByCityPath('A&B')).toBe('/contacts?city=A%26B')
  })
})
