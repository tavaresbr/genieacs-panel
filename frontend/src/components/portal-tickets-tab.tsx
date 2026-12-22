import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/contexts/language-context'
import {
  TICKET_SUBJECTS,
  TICKET_TIMES,
  ticketErrorKey,
  type PortalTickets,
  type TicketSubject,
  type TicketTime,
} from '@/lib/portal-tickets'

export type PortalTicketRequest = <T>(path: string, init?: RequestInit) => Promise<{ success: boolean; data?: T; code?: string; message?: string }>

type Step = 'subject' | 'details' | 'sent'
const STEPS: Step[] = ['subject', 'details', 'sent']

/**
 * "Chamados" do assinante: o assistente de três passos (assunto, detalhes,
 * enviado) e a lista dos chamados dele. O portal só tem o provedor de idioma,
 * então erro e sucesso viram estado local e frase na tela, sem aviso flutuante.
 */
export function PortalTicketsTab({ data, ontStatus, initialSubject = null, restricted = false, request, onSent, className = '' }: {
  data: PortalTickets
  /** O que o portal já sabe do aparelho; é só aviso na tela, o servidor mede por conta própria. */
  ontStatus: 'online' | 'offline' | null
  initialSubject?: TicketSubject | null
  /** Sessão com a senha inicial: o servidor recusa o chamado até o assinante trocar a senha. */
  restricted?: boolean
  request: PortalTicketRequest
  onSent: () => void
  className?: string
}) {
  const { t, formatDate, formatDateTime } = useTranslation()
  const [view, setView] = useState<'list' | 'wizard'>(initialSubject || data.tickets.length === 0 ? 'wizard' : 'list')
  const [step, setStep] = useState<Step>('subject')
  const [subject, setSubject] = useState<TicketSubject>(initialSubject ?? 'no_internet')
  const [description, setDescription] = useState('')
  const [phone, setPhone] = useState('')
  const [time, setTime] = useState<TicketTime>('morning')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [protocol, setProtocol] = useState('')
  // Ao trocar de passo ou de visão o foco vai para o título novo (leitor de tela).
  const titleRef = useRef<HTMLHeadingElement>(null)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    titleRef.current?.focus()
  }, [view, step])

  if (!data.enabled) return null
  const openCount = data.tickets.filter((ticket) => ticket.status === 'open').length
  const limitReached = openCount >= 3

  const restart = () => {
    setStep('subject')
    setSubject('no_internet')
    setDescription('')
    setPhone('')
    setTime('morning')
    setError('')
    setProtocol('')
    setView('wizard')
  }

  const send = async () => {
    setSending(true)
    setError('')
    try {
      const result = await request<{ id: number; protocol: string }>('/tickets', {
        method: 'POST',
        body: JSON.stringify({
          subject,
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          preferredTime: time,
        }),
      })
      if (result.success && result.data) {
        setProtocol(result.data.protocol)
        setStep('sent')
        onSent()
      } else {
        setError(t(ticketErrorKey(result.code)))
      }
    } catch {
      setError(t('portal.tickets.error.generic'))
    } finally {
      setSending(false)
    }
  }

  const stepLabel = (id: Step) => t(`portal.tickets.step.${id}`)

  return (
    <section className={`modern-card mt-5 p-4 sm:p-5 ${className}`} aria-labelledby="portal-tickets-title" data-testid="portal-tickets">
      {view === 'list' ? (
        <>
          <h2 id="portal-tickets-title" ref={titleRef} tabIndex={-1} className="section-heading outline-none">{t('portal.tickets.mine')}</h2>
          {data.tickets.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">{t('portal.tickets.empty')}</p>
          ) : (
            <ul className="mt-3 grid gap-2">
              {data.tickets.map((ticket) => (
                <li key={ticket.id} className="rounded-md border border-border p-3" data-testid="portal-ticket-item">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 font-semibold wrap-anywhere">#{ticket.protocol} · {t(`portal.tickets.subject.${ticket.subject}`)}</p>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${ticket.status === 'open' ? 'bg-primary/15 text-primary' : 'bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))]'}`}>
                      {t(`portal.tickets.status.${ticket.status}`)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {ticket.status === 'resolved' && ticket.resolvedAt
                      ? t('portal.tickets.resolvedOn', { when: formatDate(ticket.resolvedAt) })
                      : t('portal.tickets.openedOn', { when: formatDateTime(ticket.createdAt) })}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="modern-button mt-4 w-full" onClick={restart}>{t('portal.tickets.new')}</button>
        </>
      ) : (
        <>
          <h2 id="portal-tickets-title" ref={titleRef} tabIndex={-1} className="section-heading outline-none">
            {t(step === 'subject' ? 'portal.tickets.title' : step === 'details' ? 'portal.tickets.detailsTitle' : 'portal.tickets.sentTitle')}
          </h2>
          <ol className="mt-3 grid grid-cols-3 gap-2 text-center text-xs" aria-label={t('portal.tickets.stepsAria')}>
            {STEPS.map((id, index) => (
              <li
                key={id}
                aria-current={step === id ? 'step' : undefined}
                className={`rounded-md border px-2 py-1.5 ${step === id ? 'border-primary bg-primary/10 font-semibold text-foreground' : 'border-border text-muted-foreground'}`}
              >
                {index + 1} {stepLabel(id)}
              </li>
            ))}
          </ol>

          {step === 'subject' && (
            <fieldset className="mt-4">
              <legend className="field-label">{t('portal.tickets.whatsHappening')}</legend>
              <div className="mt-2 grid gap-2">
                {TICKET_SUBJECTS.map((id) => (
                  <label key={id} className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm ${subject === id ? 'border-primary bg-primary/10' : 'border-border'}`}>
                    <span>{t(`portal.tickets.subject.${id}`)}</span>
                    <input
                      type="radio"
                      name="portal-ticket-subject"
                      className="h-4 w-4 accent-[hsl(var(--primary))]"
                      checked={subject === id}
                      onChange={() => setSubject(id)}
                    />
                  </label>
                ))}
              </div>
              {restricted && <p className="mt-3 rounded-md border border-[hsl(var(--status-warning))]/40 bg-[hsl(var(--status-warning))]/10 p-3 text-sm" role="alert">{t('portal.tickets.error.own_password_required')}</p>}
              {limitReached && <p className="mt-3 rounded-md border border-[hsl(var(--status-warning))]/40 bg-[hsl(var(--status-warning))]/10 p-3 text-sm" role="alert">{t('portal.tickets.limitReached')}</p>}
              <button type="button" className="modern-button mt-4 w-full" disabled={restricted || limitReached} onClick={() => setStep('details')}>
                {t('portal.tickets.continue')}
              </button>
              {data.tickets.length > 0 && (
                <button type="button" className="modern-button-secondary mt-2 w-full" onClick={() => setView('list')}>
                  {t('portal.tickets.viewMine')}
                </button>
              )}
            </fieldset>
          )}

          {step === 'details' && (
            <div className="mt-4 grid gap-4">
              {ontStatus && (
                <p className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
                  {t('portal.tickets.ontNow', { state: t(ontStatus === 'online' ? 'portal.metric.statusOnline' : 'portal.outage.noSignal') })}
                </p>
              )}
              <div>
                <label htmlFor="portal-ticket-description" className="field-label">{t('portal.tickets.describe')}</label>
                <textarea
                  id="portal-ticket-description"
                  className="modern-input mt-1 w-full text-sm"
                  rows={3}
                  maxLength={1000}
                  value={description}
                  placeholder={t('portal.tickets.describePlaceholder')}
                  onChange={(event) => setDescription(event.target.value)}
                />
                <p className="field-hint text-right" aria-hidden="true">{description.length}/1000</p>
              </div>
              <div>
                <label htmlFor="portal-ticket-phone" className="field-label">{t('portal.tickets.phone')}</label>
                <input
                  id="portal-ticket-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  className="modern-input mt-1 w-full"
                  maxLength={30}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </div>
              <div>
                <label htmlFor="portal-ticket-time" className="field-label">{t('portal.tickets.time')}</label>
                <select
                  id="portal-ticket-time"
                  className="modern-input mt-1 w-full"
                  value={time}
                  onChange={(event) => setTime(event.target.value as TicketTime)}
                >
                  {TICKET_TIMES.map((id) => <option key={id} value={id}>{t(`portal.tickets.time.${id}`)}</option>)}
                </select>
              </div>
              {error && <p className="rounded-md border border-destructive/40 p-3 text-sm text-destructive" role="alert">{error}</p>}
              <div className="grid gap-2">
                <button type="button" className="modern-button w-full" disabled={sending} onClick={() => void send()}>
                  {t(sending ? 'portal.tickets.sending' : 'portal.tickets.submit')}
                </button>
                <button type="button" className="modern-button-secondary w-full" disabled={sending} onClick={() => { setError(''); setStep('subject') }}>
                  {t('portal.tickets.back')}
                </button>
              </div>
            </div>
          )}

          <div aria-live="polite" data-testid="portal-ticket-protocol">
            {step === 'sent' && (
              <div className="mt-4 rounded-md border border-[hsl(var(--status-success))]/40 bg-[hsl(var(--status-success))]/10 p-3 text-sm">
                <p>{t('portal.tickets.protocol')} <strong>#{protocol}</strong></p>
                <p className="mt-1">{t('portal.tickets.sentHint')}</p>
              </div>
            )}
          </div>
          {step === 'sent' && (
            <div className="mt-3 grid gap-3">
              <button type="button" className="modern-button-secondary w-full" onClick={() => setView('list')}>
                {t('portal.tickets.viewMine')}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
