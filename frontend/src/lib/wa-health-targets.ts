/**
 * Para onde cada aviso do sino leva.
 *
 * Um aviso que não leva a lugar nenhum obriga o operador a adivinhar onde se
 * resolve: a fila parada, o comprovante, a indicação nova. Cada linha do sino
 * aponta para a tela onde ela se trata, e a permissão da tela decide se o
 * clique existe (sem permissão a linha continua aparecendo, só não é um botão).
 *
 * Módulo próprio pelo motivo de sempre: o vitest roda em `node`, sem jsdom, e
 * função pura aqui é a forma de a decisão ter teste.
 */
import type { Permission } from '@/lib/permissions'

export type HealthInboxFilter = 'open' | 'unread' | 'noreply'

export type HealthTarget =
  /** Uma aba da própria página do WhatsApp (e, na caixa de entrada, a pilha). */
  | { kind: 'tab'; tab: 'inbox' | 'billing' | 'campaigns' | 'referrals' | 'optOut' | 'botReport'; inboxFilter?: HealthInboxFilter; referralStatus?: 'new' }
  /** Uma aba de Configurações (`/settings?tab=...`). */
  | { kind: 'settings'; tab: 'whatsapp' | 'chatbot' }

/** A permissão de quem pode abrir o destino; a mesma que a tela exige. */
export function healthTargetPermission(target: HealthTarget): Permission {
  if (target.kind === 'settings') return 'whatsapp.config'
  switch (target.tab) {
    case 'billing':
    case 'campaigns':
    case 'referrals':
    case 'optOut':
      return 'campaigns.read'
    default:
      return 'whatsapp.read'
  }
}

/** O endereço de um destino de Configurações. */
export function healthSettingsPath(target: Extract<HealthTarget, { kind: 'settings' }>): string {
  return `/settings?tab=${target.tab}`
}
