import { describe, expect, it } from 'vitest'
import { portalTabs, resolvePortalTab } from '@/lib/portal-tabs'

describe('portalTabs', () => {
  it('sempre tem início e Wi-Fi; faturas e ajuda só com conteúdo', () => {
    expect(portalTabs({ billing: false, contact: false })).toEqual(['home', 'wifi'])
    expect(portalTabs({ billing: true, contact: false })).toEqual(['home', 'wifi', 'billing'])
    expect(portalTabs({ billing: true, contact: true })).toEqual(['home', 'wifi', 'billing', 'help'])
  })
  it('aparelhos só quando o equipamento informou a lista', () => {
    expect(portalTabs({ billing: true, contact: true, devices: true })).toEqual(['home', 'wifi', 'devices', 'billing', 'help'])
    expect(portalTabs({ billing: false, contact: false, devices: false })).toEqual(['home', 'wifi'])
  })
  it('uma aba que deixou de existir volta para o início', () => {
    expect(resolvePortalTab('billing', ['home', 'wifi'])).toBe('home')
    expect(resolvePortalTab('wifi', ['home', 'wifi'])).toBe('wifi')
  })
})
