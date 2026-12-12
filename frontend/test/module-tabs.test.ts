import { describe, expect, it } from 'vitest'

import { moduleCodeForTab } from '@/lib/module-tabs'
import type { PanelModule } from '@/lib/api'

const modules = [
  { code: 'whatsapp', settingsTab: 'whatsapp' },
  { code: 'telegram', settingsTab: 'telegram' },
  { code: 'network-map', settingsTab: null }
] as PanelModule[]

describe('a aba de Configuração e o módulo dela', () => {
  it('usa a settingsTab do módulo', () => {
    expect(moduleCodeForTab(modules, 'telegram')).toBe('telegram')
    expect(moduleCodeForTab(modules, 'whatsapp')).toBe('whatsapp')
  })

  it('o chatbot vive sob o WhatsApp, mesmo sem ser a aba dele', () => {
    expect(moduleCodeForTab(modules, 'chatbot')).toBe('whatsapp')
    expect(moduleCodeForTab([], 'chatbot')).toBe('whatsapp')
  })

  it('aba que não é de módulo nenhum devolve null', () => {
    expect(moduleCodeForTab(modules, 'security')).toBeNull()
    expect(moduleCodeForTab(modules, 'general')).toBeNull()
  })
})
