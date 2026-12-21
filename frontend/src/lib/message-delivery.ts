import type { WhatsAppMessage } from '@/lib/api'

/**
 * O tom do balão de uma saída que não foi entregue.
 *
 * `failed`: o servidor recusou, a mensagem não saiu. `unconfirmed`: o envio
 * ficou sem resposta (prazo estourado, conexão cortada) e pode ter chegado;
 * o painel não reenvia sozinho e o atendente confere antes de reenviar, para
 * não mandar a mesma coisa duas vezes. `null`: nada a avisar.
 *
 * Uma mensagem apagada não vira "não confirmado": não há o que reenviar.
 */
export type DeliveryTone = 'unconfirmed' | 'failed' | null

export function deliveryTone(
  message: Pick<WhatsAppMessage, 'direction' | 'deliveryStatus' | 'unconfirmed' | 'deletedAt'>
): DeliveryTone {
  if (message.direction !== 'out' || message.deliveryStatus !== 'failed') return null
  if (message.unconfirmed !== true) return 'failed'
  return message.deletedAt ? null : 'unconfirmed'
}
