/**
 * Chamados abertos pelo assinante no portal. O servidor decide tudo (contrato,
 * estado da ONT, ligação ao incidente); aqui só estão os formatos e as listas
 * fixas que a tela oferece.
 */
export const TICKET_SUBJECTS = ['no_internet', 'slow', 'wifi', 'billing', 'other'] as const
export type TicketSubject = (typeof TICKET_SUBJECTS)[number]

export const TICKET_TIMES = ['morning', 'afternoon', 'evening'] as const
export type TicketTime = (typeof TICKET_TIMES)[number]

/** `GET /api/customer/outage`: só a área, o início e a previsão; nada mais do incidente. */
export interface PortalOutage {
  active: boolean
  incident: null | { area: string; startedAt: string; eta: string | null }
}

export interface PortalTicketItem {
  id: number
  protocol: string
  subject: TicketSubject
  status: 'open' | 'resolved'
  createdAt: string
  resolvedAt: string | null
}

/** `GET /api/customer/tickets`. */
export interface PortalTickets {
  enabled: boolean
  tickets: PortalTicketItem[]
}

/** Erros que o servidor devolve em `POST /tickets` e a frase de cada um. */
export const TICKET_ERROR_KEYS = {
  invalid_subject: 'portal.tickets.error.invalid_subject',
  invalid_phone: 'portal.tickets.error.invalid_phone',
  description_too_long: 'portal.tickets.error.description_too_long',
  tickets_disabled: 'portal.tickets.error.tickets_disabled',
  tickets_limit: 'portal.tickets.error.tickets_limit',
  own_password_required: 'portal.tickets.error.own_password_required',
} as const

export function ticketErrorKey(code: string | undefined): (typeof TICKET_ERROR_KEYS)[keyof typeof TICKET_ERROR_KEYS] | 'portal.tickets.error.generic' {
  return (code && Object.hasOwn(TICKET_ERROR_KEYS, code)
    ? TICKET_ERROR_KEYS[code as keyof typeof TICKET_ERROR_KEYS]
    : 'portal.tickets.error.generic')
}
