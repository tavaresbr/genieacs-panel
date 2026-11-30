'use client'

import { Icon } from '@/components/ui/icon'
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
}

/**
 * Configuração → Integrações: um card por sistema de fora, e o clique leva à
 * tela de cada um. As telas são as mesmas de antes — só saíram da trilha de
 * abas, que já não cabia numa linha.
 */
export function IntegrationsHub({ onOpen, canTeiah, canAsaas, canFocusChat, canChatbot, canTelegram, canMessenger, moduleEnabled }: Props) {
  const { t } = useTranslation()

  const cards: Card[] = [
    { tab: 'sgp', icon: 'invoice', title: 'settings.tab.sgp', description: 'settings.integrations.sgpDesc' },
    ...(canAsaas
      ? [{ tab: 'asaas', icon: 'invoice', title: 'settings.tab.asaas', description: 'settings.integrations.asaasDesc' } as Card]
      : []),
    ...(canTeiah
      ? [{ tab: 'teiah', icon: 'document', title: 'settings.tab.teiah', description: 'settings.integrations.teiahDesc' } as Card]
      : []),
    ...(canFocusChat
      ? [{ tab: 'focuschat', icon: 'chat', title: 'settings.tab.focuschat', description: 'settings.integrations.focuschatDesc' } as Card]
      : []),
    { tab: 'whatsapp', icon: 'chat', title: 'sidebar.nav.whatsapp', description: 'settings.integrations.whatsappDesc' },
    ...(canTelegram
      ? [{ tab: 'telegram', icon: 'chat', title: 'settings.tab.telegram', description: 'settings.integrations.telegramDesc' } as Card]
      : []),
    ...(canMessenger
      ? [{ tab: 'messenger', icon: 'chat', title: 'sidebar.nav.messenger', description: 'settings.integrations.messengerDesc' } as Card]
      : []),
    ...(canChatbot
      ? [{ tab: 'chatbot', icon: 'terminal', title: 'settings.tab.chatbot', description: 'settings.integrations.chatbotDesc' } as Card]
      : [])
  ]

  // O cartão de cada aba pertence a um módulo; o chatbot vive sob o WhatsApp.
  const moduleOf: Record<string, string> = { chatbot: 'whatsapp' }
  const shown = moduleEnabled ? cards.filter((card) => moduleEnabled(moduleOf[card.tab] ?? card.tab)) : cards

  return (
    <section>
      <h2 className="section-heading">{t('settings.integrations.title')}</h2>
      <p className="section-description mb-6">{t('settings.integrations.description')}</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((card) => (
          <button
            key={card.tab}
            type="button"
            onClick={() => onOpen(card.tab)}
            className="modern-card group flex h-full flex-col items-start gap-3 p-5 text-left transition hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span className="inline-flex size-11 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name={card.icon} size={22} />
            </span>
            <span className="text-base font-semibold text-foreground">{t(card.title)}</span>
            <span className="flex-1 text-sm leading-6 text-muted-foreground">{t(card.description)}</span>
            <span className="inline-flex items-center gap-1 text-sm font-semibold text-primary">
              {t('settings.integrations.open')}
              <Icon name="chevron-right" size={16} className="transition group-hover:translate-x-0.5" />
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}

export default IntegrationsHub
