import type { WhatsAppMessage } from '@/lib/api'

/**
 * O rótulo de quem mandou uma mensagem de saída, no topo do balão.
 *
 * `user`: uma pessoa do painel (o nome vem do servidor); `phone`: digitada
 * direto no celular da empresa (o painel não sabe quem); `bot`, `campaign` e
 * `alert`: envio automático. Sem rótulo: mensagem recebida, ou saída sem
 * origem conhecida (uma pessoa já removida do cadastro, linhas muito antigas).
 */
export type OriginLabel =
  | { kind: 'user'; name: string }
  | { kind: 'phone' | 'bot' | 'campaign' | 'alert' }
  | null

export function originLabel(message: Pick<WhatsAppMessage, 'direction' | 'origin' | 'sentByName'>): OriginLabel {
  if (message.direction !== 'out') return null
  switch (message.origin) {
    case 'user': {
      const name = (message.sentByName ?? '').trim()
      return name ? { kind: 'user', name } : null
    }
    case 'phone':
    case 'bot':
    case 'campaign':
    case 'alert':
      return { kind: message.origin }
    default:
      return null
  }
}
