'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { BILLING_BADGE, BILLING_BORDER, billingLabel, invoiceStatus } from '@/lib/wa-billing-status'
import { Link } from 'react-router'
import { whatsappAPI, type ContactNotice, type SgpInvoice, type WaSubscriberPanel, type WaSubscriberPartError, type WhatsAppMessage, type WhatsAppTemplate } from '@/lib/api'
import { Icon } from '@/components/ui/icon'
import { ContactLink } from '@/components/whatsapp/contact-link'
import { TeiahLeadAddress, type LeadAddress } from '@/components/whatsapp/teiah-lead-address'
import { NewContactModal } from '@/components/whatsapp/new-contact-modal'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { useAuth } from '@/contexts/auth-context'
import { copyToClipboard, formatBrl, formatSgpDate, isSafeExternalUrl, sgpBadge } from '@/lib/sgp'
import { formatBrPhone } from '@/lib/phone'
import { formatDocument } from '@/lib/document'
import { riskBadge } from '@/lib/teiah'
import { contractActionBlocked, invoiceBadge } from '@/lib/sgp-contract-gate'
import type { TranslationKey } from '@/lib/i18n'
import { confirmDialog } from '@/components/ui/confirm-dialog'

/**
 * The "SGP module" beside a WhatsApp thread.
 *
 * The same cards an attendant kept open in the chat tool — who is writing,
 * the contracts found, router access, trust unlock, contract data — with the
 * router half read from the ONT through GenieACS instead of from the ERP, which
 * never knew the address.
 *
 * Nothing here decides who the subscriber is. The server finds the contracts,
 * the server refuses an act on a contract it did not find, and this component
 * only offers what the payload says is there: a card with missing data is not
 * drawn half-filled, it says what is missing.
 */

interface SubscriberPanelProps {
  conversationId: number
  /** The contract the thread shows right now; the panel says when it differs. */
  boundContract?: string | null
  onClose: () => void
  /** The thread's binding changed; the list and header should reload. */
  onBound?: () => void
  /** Hands a text to the reply box. Absent where there is no box to fill. */
  onDraft?: (text: string) => void
  /** Mensagens que o painel acabou de mandar, para o fio mostrar sem recarregar. */
  onSent?: (messages: WhatsAppMessage[]) => void
  /** O aviso fixo que o painel trouxe (já filtrado por `showOnChat`) e a chave do cadastro dele. */
  onNotice?: (notice: ContactNotice | null, key: string | null) => void
}

function Card({ icon, title, children }: { icon: string; title: string; children: ReactNode }) {
  return (
    <section className="rounded-md border border-border bg-card p-3">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
        <Icon name={icon} size={16} />
        {title}
      </h3>
      {children}
    </section>
  )
}

function Field({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="metric-label">{label}</p>
      <p className={`mt-0.5 wrap-break-word text-sm text-foreground ${mono ? 'font-mono' : ''}`}>{children}</p>
    </div>
  )
}

function PartError({ error }: { error: WaSubscriberPartError | null | undefined }) {
  if (!error) return null
  return (
    <p className="mt-2 flex items-start gap-1.5 text-xs text-[hsl(var(--status-warning))]" role="status">
      <Icon name="warning" size={13} className="mt-0.5 shrink-0" />
      {error.message}
    </p>
  )
}

const MATCHED_ON: Record<string, TranslationKey> = {
  manual: 'whatsapp.sgp.matchedManual',
  sgp: 'whatsapp.sgp.matchedSgp',
  conversation: 'whatsapp.sgp.matchedConversation'
}

export function SubscriberPanel({ conversationId, boundContract = null, onClose, onBound, onDraft, onSent, onNotice }: SubscriberPanelProps) {
  const { t, formatDateTime, intlLocale } = useTranslation()
  const { can } = useAuth()
  const toast = useToast()
  const canAct = can('sgp.act')
  // The second copy needs the templates (campaigns.read) and ends in a reply
  // (whatsapp.send); the manual phone is the billing screen's own write.
  const canSecondCopy = Boolean(onDraft) && can('whatsapp.send') && can('campaigns.read')
  const canSendInvoice = can('whatsapp.send')
  const canSavePhone = can('campaigns.manage')

  const [panel, setPanel] = useState<WaSubscriberPanel | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [contract, setContract] = useState<string | null>(null)
  const [document, setDocument] = useState('')
  const [searchedDocument, setSearchedDocument] = useState<string | null>(null)
  // "Cadastrar como novo cliente" from the lead's address card: the Novo
  // cliente form, opened with the phone of this thread and that address.
  const [registering, setRegistering] = useState<LeadAddress | null>(null)
  const [busy, setBusy] = useState<'unlock' | 'resume' | 'ticket' | 'bind' | 'unbind' | 'registration' | 'secondCopy' | 'phone' | `invoice:${string}` | null>(null)
  const [templates, setTemplates] = useState<WhatsAppTemplate[] | null>(null)
  const [templateId, setTemplateId] = useState('')
  const [ticketOpen, setTicketOpen] = useState(false)
  const [ticketText, setTicketText] = useState('')
  const [ticketType, setTicketType] = useState('')
  // The answer to an older request must not overwrite a newer one: switching
  // threads while SGP is slow is exactly when the two cross.
  const requestRef = useRef(0)
  // Vincular, desvincular e salvar o telefone também respondem com o painel
  // inteiro: entram na mesma fila do `load`, senão a resposta lenta de uma
  // conversa caía no painel da seguinte (o componente não é remontado por
  // conversa). Quem chega por último e ainda vale também encerra o "carregando"
  // de um `load` que ela tornou velho.
  const applyPanel = (request: number, data: WaSubscriberPanel) => {
    if (request !== requestRef.current) return false
    setPanel(data)
    setLoading(false)
    return true
  }
  // The panel answer the list was last told about, so one answer is one reload.
  // O aviso fixo do cliente vai para a conversa (faixa e pop-up), que mora acima do painel.
  useEffect(() => {
    if (!panel || panel.notice === undefined) return
    const key = panel.ready ? (panel.contract?.contract ?? panel.contracts.selected ?? null) : null
    onNotice?.(panel.notice, key)
  // Só o painel novo conta; `onNotice` muda a cada render do pai.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel])
  const notifiedRef = useRef<WaSubscriberPanel | null>(null)

  const load = useCallback(async (params: { contract?: string | null; document?: string | null } = {}) => {
    const request = ++requestRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const res = await whatsappAPI.getSubscriberPanel(conversationId, {
        contract: params.contract ?? undefined,
        document: params.document ?? undefined
      })
      if (request !== requestRef.current) return
      if (!res.success || !res.data) {
        setLoadError(res.message || t('detail.sgp.queryFailed'))
        return
      }
      setPanel(res.data)
      setContract(res.data.ready ? res.data.contracts.selected : null)
    } catch {
      if (request === requestRef.current) setLoadError(t('api.requestFailed'))
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [conversationId, t])

  useEffect(() => {
    setPanel(null)
    setContract(null)
    setDocument('')
    setSearchedDocument(null)
    setTicketOpen(false)
    setTicketText('')
    setTicketType('')
    void load()
  }, [conversationId, load])

  // Loaded once per panel, not per thread: the templates are the provider's,
  // not the subscriber's.
  useEffect(() => {
    if (!canSecondCopy) return
    let alive = true
    whatsappAPI.listTemplates({ category: 'cobranca' })
      .then((res) => {
        if (!alive) return
        const rows = res.success && res.data ? res.data.filter((row) => row.active) : []
        setTemplates(rows)
        setTemplateId((current) => current || (rows[0] ? String(rows[0].id) : ''))
      })
      .catch(() => { if (alive) setTemplates([]) })
    return () => { alive = false }
  }, [canSecondCopy])

  // Opening the panel can bind a thread the inbound path had not: the server
  // resolves the number on the way in. The list and the header would say "not
  // linked" until their next poll; they hear it now instead.
  useEffect(() => {
    if (!panel || notifiedRef.current === panel) return
    notifiedRef.current = panel
    if ((panel.attendance.contract ?? null) !== (boundContract ?? null)) onBound?.()
  }, [panel, boundContract, onBound])

  const selectContract = (value: string) => {
    setContract(value)
    setTicketOpen(false)
    void load({ contract: value, document: searchedDocument })
  }

  const search = () => {
    const digits = document.replace(/\D/g, '')
    if (!digits) return
    setSearchedDocument(digits)
    void load({ document: digits })
  }

  // A client the SGP has with no contract: the thread is bound to the
  // registration itself, which the server checks against this same search.
  const bindRegistration = async (registration: { key: string; name: string | null }) => {
    setBusy('registration')
    const request = ++requestRef.current
    try {
      const res = await whatsappAPI.bindSubscriber(conversationId, {
        contract: registration.key,
        document: searchedDocument ?? undefined
      })
      if (!res.success || !res.data) {
        toast.error(res.message || t('detail.sgp.linkFailed'))
        return
      }
      toast.success(t('whatsapp.sgp.registrationBound', { name: registration.name ?? '—' }))
      onBound?.()
      if (!applyPanel(request, res.data)) return
      setSearchedDocument(null)
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  const bind = async () => {
    if (!contract) return
    setBusy('bind')
    const request = ++requestRef.current
    try {
      const res = await whatsappAPI.bindSubscriber(conversationId, {
        contract,
        document: searchedDocument ?? undefined
      })
      if (!res.success || !res.data) {
        toast.error(res.message || t('detail.sgp.linkFailed'))
        return
      }
      toast.success(t('whatsapp.sgp.bound', { contract }))
      // The effect above tells the list: the new answer carries the new contract.
      if (!applyPanel(request, res.data)) return
      setSearchedDocument(null)
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  // A conversa estava no cliente errado: o telefone no SGP não muda, só o
  // vínculo da conversa, e ele não volta sozinho.
  const unbind = async () => {
    if (!await confirmDialog(t('whatsapp.sgp.unbindConfirm'), { danger: true })) return
    setBusy('unbind')
    const request = ++requestRef.current
    try {
      const res = await whatsappAPI.unbindSubscriber(conversationId)
      if (!res.success || !res.data) {
        toast.error(res.message || t('detail.sgp.linkFailed'))
        return
      }
      toast.success(t('whatsapp.sgp.unbound'))
      onBound?.()
      if (!applyPanel(request, res.data)) return
      setSearchedDocument(null)
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  const unlock = async () => {
    if (!contract) return
    if (!await confirmDialog(t('whatsapp.sgp.unlockConfirm', { contract }))) return
    setBusy('unlock')
    try {
      const res = await whatsappAPI.subscriberUnlock(conversationId, contract)
      if (!res.success) {
        toast.error(res.message || t('detail.sgp.queryFailed'))
        return
      }
      toast.success(res.message || t('detail.sgp.unlockSent'))
      void load({ contract, document: searchedDocument })
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  // O comprovante pausou a régua; quem confere no SGP devolve o contrato a ela.
  const resumeDunning = async () => {
    if (!contract) return
    setBusy('resume')
    try {
      const res = await whatsappAPI.subscriberResumeDunning(conversationId, contract)
      if (!res.success) {
        toast.error(res.message || t('api.requestFailed'))
        return
      }
      toast.success(res.message || t('whatsapp.sgp.dunningResumed'))
      setPanel((atual) => (atual && atual.ready ? { ...atual, dunningPause: null } : atual))
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const prepareSecondCopy = async () => {
    if (!contract || !templateId || !onDraft) return
    setBusy('secondCopy')
    try {
      const res = await whatsappAPI.subscriberSecondCopy(conversationId, { contract, template: templateId })
      // O módulo é um por conversa: se saiu da tela (trocou de conversa), o
      // texto desta 2ª via não vai para a caixa da outra, nem o aviso.
      if (!mounted.current) return
      if (!res.success || !res.data) {
        // The server's own sentence: "no open invoice" and "the template cites
        // a field this invoice lacks" are different fixes.
        toast.error(res.message || t('detail.sgp.queryFailed'))
        return
      }
      onDraft(res.data.text)
      toast.success(t('whatsapp.sgp.secondCopyReady'))
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  /**
   * "Enviar na conversa": o servidor relê a fatura no SGP e manda o resumo
   * com o boleto, o PIX e a linha em mensagens separadas. Daqui só vão o
   * contrato e o id da fatura.
   */
  const sendInvoice = async (invoice: SgpInvoice) => {
    if (!contract || invoice.id === null || invoice.id === undefined) return
    const count = 1 + (invoice.pix ? 1 : 0) + (invoice.digitableLine ? 1 : 0)
    if (!await confirmDialog(t('whatsapp.sgp.sendInvoiceConfirm', {
      amount: formatBrl(invoice.amount, intlLocale),
      due: formatSgpDate(invoice.dueDate, intlLocale),
      count
    }))) return
    setBusy(`invoice:${invoice.id}`)
    try {
      const res = await whatsappAPI.subscriberSendInvoice(conversationId, { contract, invoiceId: String(invoice.id) })
      if (!res.success || !res.data) {
        toast.error(res.message || t('api.requestFailed'))
        return
      }
      onSent?.(res.data.messages)
      toast.success(t('whatsapp.sgp.invoiceSent'))
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  const savePhone = async () => {
    if (!contract) return
    if (!await confirmDialog(t('whatsapp.sgp.savePhoneConfirm', { contract }))) return
    setBusy('phone')
    const request = ++requestRef.current
    try {
      const res = await whatsappAPI.subscriberSavePhone(conversationId, contract)
      if (!res.success || !res.data) {
        toast.error(res.message || t('api.requestFailed'))
        return
      }
      toast.success(t('whatsapp.sgp.phoneSaved', { contract }))
      applyPanel(request, res.data)
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  const openTicket = async () => {
    if (!contract || !ticketText.trim()) return
    setBusy('ticket')
    try {
      const res = await whatsappAPI.subscriberTicket(conversationId, {
        contract,
        content: ticketText.trim(),
        ...(ticketType ? { occurrenceType: Number(ticketType) } : {})
      })
      if (!res.success || !res.data) {
        toast.error(res.message || t('detail.sgp.ticketFailed'))
        return
      }
      if (res.data.notified === false) {
        toast.warning(t('detail.sgp.ticketOpenedNotNotified'))
      } else if (res.data.notified && res.data.ticket) {
        toast.success(t('detail.sgp.ticketOpenedNotified', { number: res.data.ticket }))
      } else {
        toast.success(res.data.ticket
          ? t('detail.sgp.ticketOpenedWithNumber', { number: res.data.ticket })
          : res.message || t('detail.sgp.ticketOpened'))
      }
      setTicketOpen(false)
      setTicketText('')
      setTicketType('')
    setTicketType('')
    } catch {
      toast.error(t('api.requestFailed'))
    } finally {
      setBusy(null)
    }
  }

  const copy = async (value: string, done: TranslationKey) => {
    if (await copyToClipboard(value)) toast.success(t(done))
    else toast.error(t('detail.sgp.copyFailed'))
  }

  const header = (
    <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Icon name="database" size={16} />
        {t('whatsapp.sgp.title')}
      </h2>
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="icon-button"
          aria-label={t('common.refresh')}
          disabled={loading}
          onClick={() => void load({ contract, document: searchedDocument })}
        >
          <Icon name="refresh" size={16} className={loading ? 'animate-spin' : ''} />
        </button>
        <button type="button" className="icon-button" aria-label={t('common.close')} onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
    </header>
  )

  if (!panel) {
    return (
      <aside className="flex h-full min-h-0 flex-col bg-[hsl(var(--surface-subtle))]">
        {header}
        <div className="p-4 text-sm text-muted-foreground">
          {loadError ? (
            <div role="alert" className="space-y-3">
              <p>{loadError}</p>
              <button type="button" className="modern-button-secondary" onClick={() => void load()}>
                {t('common.retry')}
              </button>
            </div>
          ) : t('common.loading')}
        </div>
      </aside>
    )
  }

  const { attendance } = panel
  const phone = attendance.phone
  // Qualquer contrato do cadastro da conversa age (o servidor confere pela busca da
  // própria conversa). Só espera o vínculo o contrato de uma busca manual por outro
  // CPF ou o irmão de um vínculo que ninguém conferiu.
  const unbound = contractActionBlocked({
    contract,
    boundContract: attendance.contract,
    boundVia: attendance.boundVia ?? null,
    searchedDocument
  })
  const notMain = Boolean(contract && contract !== attendance.contract)

  return (
    <aside className="flex h-full min-h-0 flex-col bg-[hsl(var(--surface-subtle))]" aria-label={t('whatsapp.sgp.title')}>
      {header}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] xl:pb-3">
        {loadError && <p className="text-xs text-[hsl(var(--status-danger))]" role="alert">{loadError}</p>}

        <Card icon="chat" title={t('whatsapp.sgp.attendance')}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">
                <ContactLink
                  contract={panel.ready ? panel.attendance.contract : null}
                  registration={panel.ready ? panel.attendance.registration : null}
                  name={(panel.ready && panel.attendance.clientName) || attendance.pushName || formatBrPhone(phone) || '—'}
                  className=""
                />
              </p>
              {phone && <p className="font-mono text-xs text-muted-foreground" title={phone}>{formatBrPhone(phone)}</p>}
              {panel.ready && panel.attendance.matchedOn && (
                <p className="mt-1 text-xs text-muted-foreground">{t(MATCHED_ON[panel.attendance.matchedOn])}</p>
              )}
              {/* Admins only (the server sends it to them alone): the risk of the
                  client's last TeiaH consultation, nothing consulted now. */}
              {panel.ready && panel.teiah && (
                <p className="mt-1 flex flex-wrap items-center gap-1 text-xs" data-testid="wa-teiah-badge">
                  <span className="text-muted-foreground">{t('whatsapp.sgp.teiahRisk')}</span>
                  <span className={riskBadge(panel.teiah.risk)}>{panel.teiah.risk}</span>
                  {panel.teiah.score !== null && <span className="text-muted-foreground">{t('whatsapp.sgp.teiahScore', { score: panel.teiah.score })}</span>}
                  {panel.teiah.consultedAt && (
                    <span className="text-muted-foreground">· {formatDateTime(panel.teiah.consultedAt)}</span>
                  )}
                </p>
              )}
            </div>
            {phone && (
              <button
                type="button"
                className="icon-button"
                aria-label={t('common.copy')}
                onClick={() => void copy(phone, 'common.copied')}
              >
                <Icon name="copy" size={15} />
              </button>
            )}
          </div>
          {/* Only where it would change something: a number already saved by
              hand, or a contract with no ONT row to write it on, has nothing
              to gain from the button. */}
          {canSavePhone && phone && panel.ready && panel.contract
            && panel.attendance.matchedOn !== 'manual'
            && panel.router.deviceIds.length > 0 && (
            <button
              type="button"
              className="modern-button-secondary mt-2 w-full"
              disabled={busy !== null || unbound}
              onClick={() => void savePhone()}
            >
              <Icon name="phone" size={15} />
              {t('whatsapp.sgp.savePhone', { contract: panel.contract.contract })}
            </button>
          )}
          {canAct && panel.ready && (attendance.contract || attendance.registration) && (
            <button
              type="button"
              className="modern-button-secondary mt-2 w-full"
              disabled={busy !== null}
              onClick={() => void unbind()}
            >
              <Icon name="x" size={15} />
              {t('whatsapp.sgp.unbind')}
            </button>
          )}
        </Card>

        {can('teiah.act') && panel.teiahReady && (!panel.ready || panel.contracts.items.length === 0) && (
          <Card icon="pin" title={t('whatsapp.sgp.teiahAddress.title')}>
            <TeiahLeadAddress
              onDraft={onDraft}
              onRegister={can('contacts.edit') ? (address) => setRegistering(address) : undefined}
            />
          </Card>
        )}

        {!panel.ready ? (
          <Card icon="info" title={t('whatsapp.sgp.title')}>
            <p className="text-sm text-muted-foreground">{t('whatsapp.sgp.notConfigured')}</p>
          </Card>
        ) : (
          <>
            <Card icon="search" title={t('whatsapp.sgp.contractsFound')}>
              {panel.contract && (
                <div className="mb-2 rounded-md border border-border bg-[hsl(var(--surface-subtle))] p-2">
                  <p className="metric-label">{t('whatsapp.sgp.selectedContract')}</p>
                  <p className="mt-0.5 text-sm font-semibold">
                    {/* O contrato abre o cadastro do cliente no SGP, como o botão "Abrir no SGP". */}
                    {isSafeExternalUrl(panel.sgpUrl) ? (
                      <a
                        href={panel.sgpUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={t('whatsapp.sgp.openSgp')}
                        className="inline-flex max-w-full items-center gap-1 hover:text-primary hover:underline"
                      >
                        <span className="min-w-0 wrap-break-word">
                          <span className="font-mono">#{panel.contract.contract}</span>
                          {panel.contract.name ? ` · ${panel.contract.name}` : ''}
                        </span>
                        <Icon name="external" size={13} className="shrink-0 text-muted-foreground" />
                      </a>
                    ) : (
                      <>
                        <span className="font-mono">#{panel.contract.contract}</span>
                        {panel.contract.name ? ` · ${panel.contract.name}` : ''}
                      </>
                    )}
                  </p>
                  {(() => {
                    const selo = sgpBadge(panel.contract)
                    return <span className={`${selo.className} mt-1`}>{selo.text ?? t(selo.fallbackKey)}</span>
                  })()}
                  {panel.contract.city && (
                    <p className="mt-2 flex items-center gap-1.5 text-sm text-foreground" data-testid="sgp-contract-city" title={t('whatsapp.sgp.city')}>
                      <Icon name="pin" size={14} className="shrink-0 text-muted-foreground" />
                      <span className="sr-only">{t('whatsapp.sgp.city')}: </span>
                      <span className="font-semibold">{panel.contract.city}</span>
                      {panel.contract.uf && <span className="text-muted-foreground">· {panel.contract.uf}</span>}
                    </p>
                  )}
                </div>
              )}

              {panel.contracts.items.length > 1 && (
                <ul className="space-y-1.5" aria-label={t('whatsapp.sgp.selectedContract')} data-testid="sgp-contract-list">
                  {panel.contracts.items.map((item) => {
                    const active = item.contract === contract
                    const main = item.contract === attendance.contract
                    const badge = invoiceBadge(item)
                    return (
                      <li key={item.contract}>
                        <button
                          type="button"
                          className="w-full rounded-md border border-border bg-card p-2 text-left transition hover:border-primary/60 disabled:opacity-60 data-[active=true]:border-primary data-[active=true]:bg-primary/5"
                          data-active={active}
                          aria-pressed={active}
                          disabled={loading}
                          onClick={() => { if (!active) selectContract(item.contract) }}
                        >
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-sm font-semibold">#{item.contract}</span>
                            {(item.statusLabel || item.status) && (
                              <span className="text-xs text-muted-foreground">{item.statusLabel || item.status}</span>
                            )}
                            {main && <span className="modern-badge-info" data-testid="sgp-contract-main">{t('whatsapp.sgp.mainBadge')}</span>}
                            {badge && (
                              <span
                                className={`ml-auto ${badge.tone === 'danger' ? 'modern-badge-error' : badge.tone === 'warning' ? 'modern-badge-warning' : 'modern-badge-success'}`}
                                data-testid="sgp-contract-invoices"
                              >
                                {badge.tone === 'ok'
                                  ? t('whatsapp.sgp.upToDate')
                                  : t(badge.tone === 'danger' ? 'whatsapp.sgp.overdueCount' : 'whatsapp.sgp.openCount', { count: badge.count })}
                              </span>
                            )}
                          </span>
                          {(item.city || item.plan) && (
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              {[item.city ? `${item.city}${item.uf ? ` · ${item.uf}` : ''}` : null, item.plan].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}

              {panel.contracts.items.length > 0 && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t('whatsapp.sgp.contractsCount', { count: panel.contracts.items.length })}
                </p>
              )}
              {panel.contracts.missing && (
                <p className="mt-1.5 text-xs text-[hsl(var(--status-warning))]">{t('whatsapp.sgp.contractMissing')}</p>
              )}
              {panel.contracts.stale && (
                <p className="mt-1.5 text-xs text-[hsl(var(--status-warning))]">{t('whatsapp.sgp.stale')}</p>
              )}
              <PartError error={panel.contracts.error} />

              {panel.contracts.items.length === 0 && !panel.contracts.error && (
                <p className="text-sm text-muted-foreground">
                  {t(panel.contracts.registrations.length > 0
                    ? 'whatsapp.sgp.registrationOnly'
                    : panel.contracts.searched ? 'whatsapp.sgp.noContracts' : 'whatsapp.sgp.unknownNumber')}
                </p>
              )}

              {panel.contracts.registrations.length > 0 && (
                <div className="mt-2">
                  <p className="metric-label">{t('whatsapp.sgp.registrations')}</p>
                  <ul className="mt-1 space-y-1">
                    {panel.contracts.registrations.map((registration) => (
                      <li key={registration.key} className="flex items-center justify-between gap-2 rounded-md border border-border bg-[hsl(var(--surface-subtle))] p-2 text-sm">
                        <span className="min-w-0 wrap-break-word">
                          <span className="font-semibold">
                            <ContactLink contract={null} registration={registration.key} name={registration.name} className="" />
                          </span>
                          {registration.document && (
                            <span className="block font-mono text-xs text-muted-foreground">{formatDocument(registration.document)}</span>
                          )}
                          {isSafeExternalUrl(registration.sgpUrl) && (
                            <a
                              href={registration.sgpUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-0.5 inline-flex items-center gap-1 text-xs text-primary underline"
                            >
                              <Icon name="external" size={12} />
                              {t('whatsapp.sgp.openSgp')}
                            </a>
                          )}
                        </span>
                        {registration.key === attendance.registration ? (
                          <span className="modern-badge-success shrink-0">{t('whatsapp.sgp.registrationLinked')}</span>
                        ) : canAct && (
                          <button
                            type="button"
                            className="modern-button-secondary shrink-0"
                            disabled={busy !== null}
                            onClick={() => void bindRegistration(registration)}
                          >
                            <Icon name="check" size={14} />
                            {t('whatsapp.sgp.registrationBind')}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* The manual search: for a number the panel does not know, or
                  an operator who knows it is someone else's. The binding is
                  still checked on the server against this same search. */}
              {canAct && (
                <div className="mt-2 flex gap-2">
                  <input
                    className="modern-input min-w-0 flex-1"
                    inputMode="numeric"
                    value={document}
                    placeholder={t('whatsapp.sgp.documentPlaceholder')}
                    aria-label={t('whatsapp.sgp.documentPlaceholder')}
                    onChange={(event) => setDocument(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') search() }}
                  />
                  <button
                    type="button"
                    className="modern-button-secondary"
                    disabled={loading || !document.replace(/\D/g, '')}
                    onClick={search}
                  >
                    <Icon name="search" size={15} />
                    {t('whatsapp.sgp.search')}
                  </button>
                </div>
              )}

              {canAct && contract && (notMain || attendance.boundVia === 'document') && (
                <button
                  type="button"
                  className={`${attendance.contract && !unbound ? 'modern-button-secondary' : 'modern-button'} mt-2 w-full`}
                  disabled={busy !== null}
                  onClick={() => void bind()}
                >
                  <Icon name="check" size={15} />
                  {t(attendance.contract && notMain && !unbound ? 'whatsapp.sgp.bindMain' : 'whatsapp.sgp.bind', { contract })}
                </button>
              )}
              {canAct && unbound && (
                <p className="mt-1.5 text-xs text-[hsl(var(--status-warning))]">{t('whatsapp.sgp.bindFirst')}</p>
              )}
              {canAct && !unbound && attendance.boundVia === 'document' && (
                <p className="mt-1.5 text-xs text-[hsl(var(--status-warning))]">{t('whatsapp.sgp.bindingUnverified')}</p>
              )}
            </Card>

            <Card icon="wifi" title={t('whatsapp.sgp.router')}>
              {!panel.router.available ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    {t(panel.router.reason === 'unlinked' ? 'whatsapp.sgp.routerUnlinked' : 'whatsapp.sgp.routerUnreachable')}
                  </p>
                  <PartError error={panel.router.error} />
                  {isSafeExternalUrl(panel.sgpUrl) && (
                    <a
                      className="modern-button mt-2"
                      href={panel.sgpUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Icon name="external" size={15} />
                      {t('whatsapp.sgp.openSgp')}
                    </a>
                  )}
                </>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {panel.router.status && (
                      <span className={panel.router.status === 'online' ? 'modern-badge-success' : 'modern-badge-error'}>
                        {t(panel.router.status === 'online' ? 'whatsapp.sgp.online' : 'whatsapp.sgp.offline')}
                      </span>
                    )}
                    {panel.router.ont?.model && <span className="modern-badge">{panel.router.ont.model}</span>}
                  </div>
                  <div className="flex items-end justify-between gap-2">
                    <Field label={t('whatsapp.sgp.wanIp')} mono>
                      {panel.router.ipAddress || t('whatsapp.sgp.noIp')}
                    </Field>
                    {panel.router.ipAddress && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('common.copy')}
                        onClick={() => void copy(panel.router.available ? panel.router.ipAddress ?? '' : '', 'common.copied')}
                      >
                        <Icon name="copy" size={15} />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label={t('whatsapp.sgp.rxPower')}>
                      {panel.router.rxPower !== null && panel.router.rxPower !== '' ? `${panel.router.rxPower} dBm` : '—'}
                    </Field>
                    <Field label={t('whatsapp.sgp.lastInform')}>
                      {panel.router.lastInform ? formatDateTime(panel.router.lastInform) : '—'}
                    </Field>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {isSafeExternalUrl(panel.sgpUrl) && (
                      <a
                        className="modern-button"
                        href={panel.sgpUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Icon name="external" size={15} />
                        {t('whatsapp.sgp.openSgp')}
                      </a>
                    )}
                    <Link
                      to={`/devices/detail?id=${encodeURIComponent(panel.router.deviceId)}`}
                      className="modern-button"
                    >
                      <Icon name="server" size={15} />
                      {t('whatsapp.inbox.openDevice')}
                    </Link>
                  </div>
                </div>
              )}
            </Card>

            {/* Offered only with an exact contract, and never for a cancelled one:
                SGP would refuse it, and the button would be a promise the ERP
                does not keep. */}
            {canAct && panel.contract && panel.contract.state !== 'cancelled' && (
              <Card icon="unlock" title={t('detail.sgp.unlock')}>
                <button
                  type="button"
                  className="modern-button w-full"
                  disabled={busy !== null || unbound}
                  onClick={() => void unlock()}
                >
                  <Icon name="unlock" size={15} />
                  {busy === 'unlock' ? t('detail.sgp.unlocking') : t('detail.sgp.unlock')}
                </button>
                {panel.contract.state === 'active' && (
                  <p className="mt-1.5 text-xs text-muted-foreground">{t('whatsapp.sgp.unlockActiveHint')}</p>
                )}
                {panel.ticketEnabled && (
                  <div className="mt-2">
                    {!ticketOpen ? (
                      <button type="button" className="modern-button w-full" disabled={unbound} onClick={() => setTicketOpen(true)}>
                        <Icon name="chat" size={15} />
                        {t('detail.sgp.ticket')}
                      </button>
                    ) : (
                      <div>
                        {(panel.ticketTypes?.length ?? 0) > 0 && (
                          <div className="mb-2">
                            <label className="metric-label" htmlFor={`wa-ticket-type-${conversationId}`}>
                              {t('detail.sgp.ticketType')}
                            </label>
                            <select
                              id={`wa-ticket-type-${conversationId}`}
                              className="modern-input mt-1 w-full"
                              value={ticketType}
                              onChange={(event) => setTicketType(event.target.value)}
                            >
                              <option value="">{t('detail.sgp.ticketTypeDefault')}</option>
                              {panel.ticketTypes?.map((entry) => (
                                <option key={entry.id} value={entry.id}>{entry.label}</option>
                              ))}
                            </select>
                          </div>
                        )}
                        <label className="metric-label" htmlFor={`wa-ticket-${conversationId}`}>
                          {t('detail.sgp.ticketLabel')}
                        </label>
                        <textarea
                          id={`wa-ticket-${conversationId}`}
                          className="modern-input mt-1 min-h-20 w-full"
                          value={ticketText}
                          maxLength={4000}
                          onChange={(event) => setTicketText(event.target.value)}
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t('detail.sgp.ticketHint', { contract: panel.contract.contract })}
                        </p>
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            className="modern-button"
                            disabled={busy !== null || unbound || !ticketText.trim()}
                            onClick={() => void openTicket()}
                          >
                            {busy === 'ticket' ? t('detail.sgp.ticketSending') : t('detail.sgp.ticketSend')}
                          </button>
                          <button
                            type="button"
                            className="modern-button-secondary"
                            disabled={busy === 'ticket'}
                            onClick={() => setTicketOpen(false)}
                          >
                            {t('common.cancel')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </Card>
            )}

            {panel.contract && (
              <Card icon="invoice" title={t('whatsapp.sgp.contractData')}>
                <div className="grid gap-2">
                  <Field label={t('detail.sgp.plan')}>{panel.contract.plan || '—'}</Field>
                  <Field label={t('whatsapp.sgp.address')}>{panel.contract.address || '—'}</Field>
                  <Field label={t('whatsapp.sgp.login')} mono>{panel.contract.login || '—'}</Field>
                  {panel.contract.document && (
                    <Field label={t('whatsapp.sgp.document')} mono>{panel.contract.document}</Field>
                  )}
                </div>
              </Card>
            )}

            {panel.contract && (
              <Card icon="invoice" title={t('detail.sgp.openInvoices')}>
                {panel.dunningPause && (
                  <div
                    role="status"
                    className="mb-3 rounded-md border border-[hsl(var(--status-warning)/0.4)] bg-[hsl(var(--status-warning)/0.1)] p-2 text-xs"
                  >
                    <p className="font-semibold text-foreground">
                      {t('whatsapp.sgp.dunningPaused', { until: formatDateTime(panel.dunningPause.until) })}
                    </p>
                    <p className="mt-0.5 text-muted-foreground">
                      {t(panel.dunningPause.reason === 'receipt' ? 'whatsapp.sgp.dunningPausedReceipt' : 'whatsapp.sgp.dunningPausedManual')}
                    </p>
                    {canSendInvoice && (
                      <button
                        type="button"
                        className="modern-button-secondary mt-2 min-h-8 px-2 py-1 text-xs"
                        disabled={busy !== null || unbound}
                        onClick={() => void resumeDunning()}
                      >
                        {t('whatsapp.sgp.dunningResume')}
                      </button>
                    )}
                  </div>
                )}
                {canSecondCopy && !panel.invoices.error && panel.invoices.items.length > 0 && (
                  <div className="mb-3 rounded-md border border-border bg-[hsl(var(--surface-subtle))] p-2">
                    {templates && templates.length === 0 ? (
                      <p className="text-xs text-muted-foreground">{t('whatsapp.sgp.noTemplates')}</p>
                    ) : (
                      <>
                        <label className="metric-label" htmlFor={`wa-second-copy-${conversationId}`}>
                          {t('whatsapp.sgp.secondCopyTemplate')}
                        </label>
                        <select
                          id={`wa-second-copy-${conversationId}`}
                          className="modern-input mt-1 w-full"
                          value={templateId}
                          disabled={!templates}
                          onChange={(event) => setTemplateId(event.target.value)}
                        >
                          {(templates ?? []).map((row) => (
                            <option key={row.id} value={String(row.id)}>{row.name}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="modern-button mt-2 w-full"
                          disabled={busy !== null || unbound || !templateId}
                          onClick={() => void prepareSecondCopy()}
                        >
                          <Icon name="invoice" size={15} />
                          {t('whatsapp.sgp.secondCopy')}
                        </button>
                        <p className="mt-1 text-xs text-muted-foreground">{t('whatsapp.sgp.secondCopyHint')}</p>
                      </>
                    )}
                  </div>
                )}
                {panel.invoices.error ? (
                  <PartError error={panel.invoices.error} />
                ) : panel.invoices.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('detail.sgp.noInvoices')}</p>
                ) : (
                  <ul className="space-y-2" role="list">
                    {panel.invoices.items.map((invoice, index) => {
                      const highlighted = invoice.id !== null && invoice.id === panel.invoices.highlight
                      // A borda pela data: verde a vencer, amarela vence hoje, vermelha vencida.
                      const situacao = invoiceStatus(invoice.dueDate)
                      return (
                        <li
                          key={invoice.id ?? `invoice-${index}`}
                          className={`rounded-md border-2 p-2 ${situacao ? BILLING_BORDER[situacao.status] : 'border-border'}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold">{formatBrl(invoice.amount, intlLocale)}</span>
                            {invoice.dueDate && (
                              <span className="text-xs text-muted-foreground">
                                {t('detail.sgp.dueOn', { date: formatSgpDate(invoice.dueDate, intlLocale) })}
                              </span>
                            )}
                          </div>
                          {situacao && (
                            <span className={`mt-1 inline-flex rounded-full border px-2 py-0.5 text-[0.68rem] font-semibold ${BILLING_BADGE[situacao.status]}`}>
                              {t(billingLabel(situacao.status, situacao.daysOverdue).key, billingLabel(situacao.status, situacao.daysOverdue).vars)}
                            </span>
                          )}
                          {highlighted && (
                            <p className="mt-0.5 text-xs text-muted-foreground">{t('whatsapp.sgp.highlight')}</p>
                          )}
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {invoice.digitableLine && (
                              <button
                                type="button"
                                className="modern-button-secondary min-h-10 px-2 py-1 text-xs lg:min-h-8"
                                onClick={() => void copy(invoice.digitableLine ?? '', 'detail.sgp.copiedLine')}
                              >
                                <Icon name="copy" size={13} />
                                {t('detail.sgp.copyLine')}
                              </button>
                            )}
                            {invoice.pix && (
                              <button
                                type="button"
                                className="modern-button-secondary min-h-10 px-2 py-1 text-xs lg:min-h-8"
                                onClick={() => void copy(invoice.pix ?? '', 'detail.sgp.copiedPix')}
                              >
                                <Icon name="copy" size={13} />
                                {t('detail.sgp.copyPix')}
                              </button>
                            )}
                            {canSendInvoice && contract && (invoice.pix || invoice.digitableLine || invoice.link) && (
                              <button
                                type="button"
                                className="modern-button min-h-10 px-2 py-1 text-xs lg:min-h-8"
                                disabled={busy !== null || unbound}
                                onClick={() => void sendInvoice(invoice)}
                              >
                                <Icon name="chat" size={13} />
                                {busy === `invoice:${invoice.id}` ? t('whatsapp.sgp.sending') : t('whatsapp.sgp.sendInvoice')}
                              </button>
                            )}
                            {isSafeExternalUrl(invoice.link) && (
                              <a
                                className="modern-button-secondary min-h-10 px-2 py-1 text-xs lg:min-h-8"
                                href={invoice.link}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <Icon name="external" size={13} />
                                {t('detail.sgp.openBoleto')}
                              </a>
                            )}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </Card>
            )}
          </>
        )}
      </div>
      {registering && (
        <NewContactModal
          onClose={() => setRegistering(null)}
          initial={{
            name: attendance.pushName || '',
            whatsappPhone: formatBrPhone(attendance.phone) || '',
            ...registering
          }}
        />
      )}
    </aside>
  )
}
