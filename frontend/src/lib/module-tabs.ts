import type { PanelModule } from '@/lib/api'

/**
 * Abas de Configuração que pertencem a um módulo mas não são a `settingsTab`
 * dele: o chatbot vive sob o WhatsApp.
 */
const TAB_MODULE_OVERRIDES: Record<string, string> = { chatbot: 'whatsapp' }

/** O módulo a que uma aba de Configuração pertence, ou `null` quando ela não é de módulo nenhum. */
export function moduleCodeForTab(modules: readonly PanelModule[], tab: string): string | null {
  const override = TAB_MODULE_OVERRIDES[tab]
  if (override) return override
  return modules.find((m) => m.settingsTab === tab)?.code ?? null
}
