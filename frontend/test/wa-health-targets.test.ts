import { describe, expect, it } from 'vitest'
import { healthSettingsPath, healthTargetPermission } from '@/lib/wa-health-targets'

describe('destinos dos avisos do sino', () => {
  it('cada aba pede a permissão da própria tela', () => {
    expect(healthTargetPermission({ kind: 'tab', tab: 'inbox', inboxFilter: 'unread' })).toBe('whatsapp.read')
    expect(healthTargetPermission({ kind: 'tab', tab: 'botReport' })).toBe('whatsapp.read')
    expect(healthTargetPermission({ kind: 'tab', tab: 'billing' })).toBe('campaigns.read')
    expect(healthTargetPermission({ kind: 'tab', tab: 'referrals' })).toBe('campaigns.read')
    expect(healthTargetPermission({ kind: 'tab', tab: 'optOut' })).toBe('campaigns.read')
    expect(healthTargetPermission({ kind: 'tab', tab: 'campaigns' })).toBe('campaigns.read')
  })

  it('Configurações pede whatsapp.config e abre a aba certa', () => {
    expect(healthTargetPermission({ kind: 'settings', tab: 'chatbot' })).toBe('whatsapp.config')
    expect(healthSettingsPath({ kind: 'settings', tab: 'whatsapp' })).toBe('/settings?tab=whatsapp')
    expect(healthSettingsPath({ kind: 'settings', tab: 'chatbot' })).toBe('/settings?tab=chatbot')
  })
})
