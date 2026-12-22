'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { whatsappAPI, type WhatsAppConversation, type WhatsAppPortalTicket } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'
import { useVisibleInterval } from '@/lib/visible-interval'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { ContactLink } from './contact-link'

/** A fila é relida a cada minuto, como o quadro de quedas. */
const POLL_MS = 60_000
const FILTERS = ['open', 'resolved', 'all'] as const
type Filter = (typeof FILTERS)[number]

const ONT_KEY = {
  online: 'whatsapp.portalTickets.ontOnline',
  offline: 'whatsapp.portalTickets.ontOffline',
  unknown: 'whatsapp.portalTickets.ontUnknown',
} as const

function Chamado({ ticket, onChange, onOpenConversation }: {
  ticket: WhatsAppPortalTicket
  onChange: () => void
  onOpenConversation: (conversation: WhatsAppConversation) => void
}) {
  const { t, formatDateTime } = useTranslation()
  const { can } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const aberto = ticket.status === 'open'
  const podeAgir = can('whatsapp.send')

  const responder = async () => {
    setBusy(true)
    try {
      const res = await whatsappAPI.openContactConversation(ticket.contract)
      if (res.success && res.data) onOpenConversation(res.data)
      else toast.error(whatsappErrorMessage(t, res.code))
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(false)
    }
  }

  const resolver = async () => {
    if (!await confirmDialog(t('whatsapp.portalTickets.confirmResolve', { protocol: ticket.protocol }))) return
    setBusy(true)
    try {
      const res = await whatsappAPI.resolvePortalTicket(ticket.id)
      if (res.success) {
        toast.success(t('whatsapp.portalTickets.resolvedToast'))
        onChange()
      } else {
        toast.error(res.message || t('whatsapp.portalTickets.failed'))
      }
    } catch {
      toast.error(t('whatsapp.portalTickets.failed'))
    } finally {
      setBusy(false)
    }
  }

  const detalhes = [
    t(ONT_KEY[ticket.ontStatus]),
    ticket.incident ? t('whatsapp.portalTickets.incident', { node: ticket.incident.nodeName }) : null,
    ticket.phone ? t('whatsapp.portalTickets.callback', { phone: ticket.phone }) : null,
    ticket.preferredTime ? t(`portal.tickets.time.${ticket.preferredTime}`).toLowerCase() : null,
    ticket.sgpTicket ? t('whatsapp.portalTickets.sgp', { id: ticket.sgpTicket }) : null,
  ].filter(Boolean).join(' · ')

  return (
    <div className="rounded-md border border-border p-3 sm:p-4" data-testid="portal-ticket-row">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 font-semibold wrap-anywhere">
          #{ticket.protocol} · <ContactLink contract={ticket.contract} name={ticket.clientName ?? ticket.contract} /> · {t(`portal.tickets.subject.${ticket.subject}`)}
        </p>
        <span className={`shrink-0 ${aberto ? 'modern-badge-error' : 'modern-badge-success'}`}>
          {t(aberto ? 'whatsapp.portalTickets.statusOpen' : 'whatsapp.portalTickets.statusResolved')}
        </span>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{detalhes}</p>
      {ticket.description && <p className="mt-2 whitespace-pre-wrap text-sm wrap-anywhere">{ticket.description}</p>}
      <p className="mt-1 text-xs text-muted-foreground">
        {t('whatsapp.portalTickets.openedAt', { when: formatDateTime(ticket.createdAt) })}
        {!aberto && ticket.resolvedAt
          ? ` · ${t('whatsapp.portalTickets.resolvedAt', { when: formatDateTime(ticket.resolvedAt), who: ticket.resolvedBy ?? '—' })}`
          : ''}
      </p>
      {aberto && podeAgir && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="modern-button" disabled={busy} onClick={() => void responder()}>
            {t('whatsapp.portalTickets.reply')}
          </button>
          <button type="button" className="modern-button-secondary" disabled={busy} onClick={() => void resolver()}>
            {t('whatsapp.portalTickets.resolve')}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * A fila dos chamados que os assinantes abrem no portal. Cada um já chega como
 * nota na conversa do cliente; aqui o atendente vê a situação da ONT, a queda
 * a que o chamado foi ligado, responde pelo WhatsApp e encerra.
 */
export function PortalTicketsPanel({ onOpenConversation }: { onOpenConversation: (conversation: WhatsAppConversation) => void }) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<Filter>('open')
  const [tickets, setTickets] = useState<WhatsAppPortalTicket[] | null>(null)
  const [openCount, setOpenCount] = useState(0)
  const [failed, setFailed] = useState(false)
  const alive = useRef(true)
  // Só a última requisição vale: a resposta atrasada de outro filtro não sobrescreve a lista.
  const seq = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback(async () => {
    const mine = ++seq.current
    try {
      const res = await whatsappAPI.listPortalTickets(filter)
      if (!alive.current || mine !== seq.current) return
      if (res.success && res.data) {
        setTickets(res.data.tickets)
        setOpenCount(res.data.openCount)
        setFailed(false)
      } else {
        setFailed(true)
      }
    } catch {
      if (alive.current && mine === seq.current) setFailed(true)
    }
  }, [filter])

  useEffect(() => { void load() }, [load])
  useVisibleInterval(() => void load(), POLL_MS)

  return (
    <section className="modern-card mb-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="section-heading">{t('whatsapp.portalTickets.title')}</h2>
          <p className="field-hint mt-1">{t('whatsapp.portalTickets.description')}</p>
        </div>
        <span className={openCount > 0 ? 'modern-badge-error' : 'modern-badge-success'} data-testid="portal-tickets-open-count">{t('whatsapp.portalTickets.openCount', { count: openCount })}</span>
      </div>
      <div className="mt-4 max-w-xs">
        <select
          className="modern-input w-full"
          aria-label={t('whatsapp.portalTickets.filter')}
          value={filter}
          onChange={(event) => setFilter(event.target.value as Filter)}
        >
          {FILTERS.map((id) => <option key={id} value={id}>{t(`whatsapp.portalTickets.filter.${id}`)}</option>)}
        </select>
      </div>
      <div className="mt-4 grid gap-3">
        {tickets === null && !failed && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}
        {failed && <p className="text-sm text-destructive" role="alert">{t('whatsapp.portalTickets.failed')}</p>}
        {tickets !== null && tickets.length === 0 && <p className="text-sm text-muted-foreground">{t('whatsapp.portalTickets.empty')}</p>}
        {(tickets ?? []).map((ticket) => (
          <Chamado key={`${ticket.id}-${ticket.status}`} ticket={ticket} onChange={() => void load()} onOpenConversation={onOpenConversation} />
        ))}
      </div>
    </section>
  )
}

export default PortalTicketsPanel
