'use client'

import { Icon } from '@/components/ui/icon'
import { moduleCodeForTab } from '@/lib/module-tabs'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'

interface Props {
  /** Abre a aba da integração (`sgp`, `teiah`, `whatsapp`, `chatbot`, `telegram`, `messenger`). */
  onOpen: (tab: string) => void
  canTeiah: boolean
  canAsaas: boolean
  canFocusChat: boolean
  canChatbot: boolean
  canTelegram: boolean
  canMessenger: boolean
  /** Um módulo desligado em Configurações > Módulos some dos cartões. */
  moduleEnabled?: (code: string) => boolean
}

interface Card {
  tab: string
  icon: string
  title: TranslationKey
  description: TranslationKey
  group: 'billing' | 'messaging'
}

const GROUPS: Array<{ key: Card['group']; label: TranslationKey }> = [
  { key: 'billing', label: 'settings.integrations.groupBilling' },
  { key: 'messaging', label: 'settings.integrations.groupMessaging' }
]

/**
 * Configuração → Integrações: um card por sistema de fora, e o clique leva à
 * tela de cada um. As telas são as mesmas de antes — só saíram da trilha de
 * abas, que já não cabia numa linha.
 */
export function IntegrationsHub({ onOpen, canTeiah, canAsaas, canFocusChat, canChatbot, canTelegram, canMessenger, moduleEnabled }: Props) {
  const { t } = useTranslation()

  const cards: Card[] = [
    { tab: 'sgp', icon: 'invoice', title: 'settings.tab.sgp', description: 'settings.integrations.sgpDesc', group: 'billing' },
    ...(canAsaas
      ? [{ tab: 'asaas', icon: 'invoice', title: 'settings.tab.asaas', description: 'settings.integrations.asaasDesc', group: 'billing' } as Card]
      : []),
    ...(canTeiah
      ? [{ tab: 'teiah', icon: 'document', title: 'settings.tab.teiah', description: 'settings.integrations.teiahDesc', group: 'billing' } as Card]
      : []),
    { tab: 'whatsapp', icon: 'chat', title: 'sidebar.nav.whatsapp', description: 'settings.integrations.whatsappDesc', group: 'messaging' },
    ...(canTelegram
      ? [{ tab: 'telegram', icon: 'chat', title: 'settings.tab.telegram', description: 'settings.integrations.telegramDesc', group: 'messaging' } as Card]
      : []),
    ...(canMessenger
      ? [{ tab: 'messenger', icon: 'chat', title: 'sidebar.nav.messenger', description: 'settings.integrations.messengerDesc', group: 'messaging' } as Card]
      : []),
    ...(canFocusChat
      ? [{ tab: 'focuschat', icon: 'chat', title: 'settings.tab.focuschat', description: 'settings.integrations.focuschatDesc', group: 'messaging' } as Card]
      : []),
    ...(canChatbot
      ? [{ tab: 'chatbot', icon: 'terminal', title: 'settings.tab.chatbot', description: 'settings.integrations.chatbotDesc', group: 'messaging' } as Card]
      : [])
  ]

  // O cartão de cada aba pertence a um módulo; o chatbot vive sob o WhatsApp.
  const shown = moduleEnabled ? cards.filter((card) => moduleEnabled(moduleCodeForTab([], card.tab) ?? card.tab)) : cards

  return (
    <section>
      <h2 className="section-heading">{t('settings.integrations.title')}</h2>
      <p className="section-description mb-5">{t('settings.integrations.description')}</p>
      {GROUPS.map((group) => {
        const inGroup = shown.filter((card) => card.group === group.key)
        if (inGroup.length === 0) return null
        return (
          <div key={group.key} className="mb-6" data-testid={`integrations-${group.key}`}>
            <h3 className="mb-2 text-xs font-semibold text-muted-foreground">{t(group.label)}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {inGroup.map((card) => (
                <button
                  key={card.tab}
                  type="button"
                  onClick={() => onOpen(card.tab)}
                  className="modern-card group flex h-full items-start gap-3 p-4 text-left transition hover:border-primary/50 hover:shadow-md focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Icon name={card.icon} size={18} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-foreground">{t(card.title)}</span>
                    <span className="mt-0.5 block text-sm leading-5 text-muted-foreground">{t(card.description)}</span>
                  </span>
                  <Icon name="chevron-right" size={16} className="mt-1 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-primary" />
                </button>
              ))}
            </div>
          </div>
        )
      })}
    </section>
  )
}

export default IntegrationsHub
