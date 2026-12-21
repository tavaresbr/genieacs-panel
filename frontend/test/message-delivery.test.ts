import { describe, expect, it } from 'vitest'
import { deliveryTone } from '@/lib/message-delivery'

const base = { direction: 'out' as const, deliveryStatus: 'failed' as const, deletedAt: null }

describe('deliveryTone', () => {
  it('saída que o servidor recusou é falha', () => {
    expect(deliveryTone(base)).toBe('failed')
    expect(deliveryTone({ ...base, unconfirmed: false })).toBe('failed')
  })

  it('saída sem confirmação do servidor é "não confirmado", não falha', () => {
    expect(deliveryTone({ ...base, unconfirmed: true })).toBe('unconfirmed')
  })

  it('mensagem recebida nunca tem tom de entrega', () => {
    expect(deliveryTone({ direction: 'in', deliveryStatus: null, deletedAt: null })).toBeNull()
    expect(deliveryTone({ direction: 'in', deliveryStatus: 'failed', unconfirmed: true, deletedAt: null })).toBeNull()
  })

  it('mensagem apagada não é oferecida como "não confirmado"', () => {
    expect(deliveryTone({ ...base, unconfirmed: true, deletedAt: '2026-12-21T10:00:00Z' })).toBeNull()
    // A falha confirmada de uma apagada segue como era antes.
    expect(deliveryTone({ ...base, deletedAt: '2026-12-21T10:00:00Z' })).toBe('failed')
  })

  it('enviada, entregue, lida e na fila não avisam nada', () => {
    for (const deliveryStatus of ['queued', 'sending', 'sent', 'delivered', 'read'] as const) {
      expect(deliveryTone({ ...base, deliveryStatus })).toBeNull()
      expect(deliveryTone({ ...base, deliveryStatus, unconfirmed: true })).toBeNull()
    }
  })
})
