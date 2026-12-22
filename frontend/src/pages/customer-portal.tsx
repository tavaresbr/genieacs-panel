import { FormEvent, useCallback, useEffect, useState } from 'react'
import { PortalBrandMark } from '@/components/portal-brand-mark'
import type { PaidInvoice } from '@/lib/portal-receipt'
import { PortalPaidInvoices } from '@/components/portal-paid-invoices'
import { PortalInstallCard } from '@/components/portal-install-card'
import { usePortalBrand } from '@/lib/portal-brand'
import { hasContact, mailtoHref, messengerHref, telHref, whatsappHref, type ProviderContact } from '@/lib/portal-contact'
import { Icon } from '@/components/ui/icon'
import { QrCode } from '@/components/qr-code'
import { useWifiStatusFilter, WifiStatusFilterControl } from '@/components/wifi-status-filter'
import { filterWifiByStatus } from '@/lib/wifi-filter'
import { looksLikeBrCode } from '@/lib/qr/encode'
import { ResellerPortalTab, type RemindOutcome } from '@/components/reseller-portal-tab'
import { PortalReferralTab, type PortalReferral } from '@/components/portal-referral-tab'
import { applyReminderSent, type PortalReseller } from '@/lib/referrals'
import { PortalTabBar } from '@/components/portal-tab-bar'
import { PortalTicketsTab } from '@/components/portal-tickets-tab'
import { PortalOutageCard } from '@/components/portal-outage-card'
import type { PortalOutage, PortalTickets, TicketSubject } from '@/lib/portal-tickets'
import { portalTabs, resolvePortalTab, type PortalTab } from '@/lib/portal-tabs'
import { PortalVerdictCard } from '@/components/portal-verdict'
import { LanguageSwitcher } from '@/components/language-switcher'
import { useTranslation } from '@/contexts/language-context'
import { maskIdentifier } from '@/lib/document'
import { getActiveLocale, isCustomerSessionCode, translate } from '@/lib/i18n'
import { billingFailure } from '@/lib/portal-billing'
import { wifiPasswordStrength } from '@/lib/wifi-password-strength'
import { setActiveDateFormat } from '@/lib/date-format'
import { useVisibleInterval } from '@/lib/visible-interval'
import { confirmDialog } from '@/components/ui/confirm-dialog'

type PortalOverview = {
  customerId: string
  status: 'online' | 'offline'
  lastInform: string | null
  lastBoot: string | null
  registered: string | null
  ont: {
    manufacturer: unknown
    model: unknown
    serialNumber: unknown
    hardwareVersion: unknown
    softwareVersion: unknown
    uptimeSeconds: unknown
  }
  optical: { rxPower: unknown; temperature: unknown }
  connectedDevices: unknown
  clients?: Array<{
    name: string | null
    connection: 'wifi' | 'ethernet' | 'unknown'
    active: boolean | null
    /** true/false só quando o roteador deu duas leituras recentes de tráfego; null = não se sabe. */
    heavy?: boolean | null
  }>
  wifi: Array<{
    index: number
    ssid: unknown
    enabled: boolean | null
    connectedDevices: unknown
    hasSavedPassword?: boolean
  }>
  generatedAt: string
}

type PortalInvoice = {
  id: string | null
  description: string | null
  amount: number | null
  dueDate: string | null
  status: string | null
  digitableLine: string | null
  barcode: string | null
  link: string | null
  pix: string | null
  paid: boolean
}

type PortalBilling = {
  contract: {
    contract: string
    clientName: string | null
    document: string | null
    plan: string | null
    status: string | null
    statusLabel: string | null
  }
  invoices: PortalInvoice[]
  trustUnlockAvailable: boolean
  // Senha inicial em uso: a lista vem sem PIX, linha digitável nem link do boleto.
  paymentLocked?: boolean
  generatedAt: string
}

type ApiResult<T> = { success: boolean; message?: string; data?: T; code?: string; nextRemindAt?: string }

type WifiEditor = { index: number; ssid: string; password: string }

async function portalRequest<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  const response = await fetch(`/api/customer${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      // Answer in the language the subscriber picked, not the browser default.
      'Accept-Language': getActiveLocale(),
      ...init?.headers,
    },
  })
  const contentType = response.headers.get('content-type') || ''
  const result = contentType.includes('application/json')
    ? await response.json()
    : { success: false, message: translate(getActiveLocale(), 'portal.invalidResponse') }
  if (!response.ok) return { ...result, success: false }
  return result
}

/** Formats an SGP invoice amount in the subscriber's locale as BRL. */
function currency(amount: number | null, intlLocale: string) {
  if (amount === null || !Number.isFinite(amount)) return '—'
  return amount.toLocaleString(intlLocale, { style: 'currency', currency: 'BRL' })
}

function isOverdue(value: string | null) {
  if (!value) return false
  const due = new Date(`${value}T23:59:59`)
  return !Number.isNaN(due.getTime()) && due.getTime() < Date.now()
}

function safeBoletoUrl(value: string | null) {
  if (!value) return null
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null
  } catch {
    return null
  }
}

function MetricCard({
  icon, label, value, helper
}: {
  icon: string
  label: string
  value: string
  helper?: string
}) {
  return (
    <article className="modern-card p-4 sm:p-5">
      <div className="mb-5 flex items-center justify-between">
        <p className="metric-label">{label}</p>
        <span className="rounded-md bg-secondary p-2 text-primary"><Icon name={icon} size={18} /></span>
      </div>
      <p className="wrap-break-word text-xl font-bold tracking-tight">{value}</p>
      {helper && <p className="mt-1 text-xs text-muted-foreground">{helper}</p>}
    </article>
  )
}

export default function CustomerPortal() {
  const { t, formatDate, formatDateTime, intlLocale } = useTranslation()
  const [checkingSession, setCheckingSession] = useState(true)
  const [wantedTab, setWantedTab] = useState<PortalTab>('home')
  const brand = usePortalBrand()
  const brandName = brand.name ?? 'TR69 Controle'
  const [authenticated, setAuthenticated] = useState(false)
  const [customerId, setCustomerId] = useState('')
  // Entrada padrão do assinante: CPF/CNPJ ou e-mail. O código `CSG-…` segue como alternativa.
  const [customerMode, setCustomerMode] = useState<'identity' | 'code'>('identity')
  const [identifier, setIdentifier] = useState('')
  // Vários contratos no mesmo CPF: a senha conferiu e o cliente escolhe qual abrir.
  const [pick, setPick] = useState<{ token: string; options: { id: number; label: string }[] } | null>(null)
  // Entrou com a senha inicial (5 primeiros dígitos do CPF): convida a criar a própria.
  const [initialPassword, setInitialPassword] = useState(false)
  // A revenda sem ONT entra pelo CPF/CNPJ e só vê "Minha revenda".
  const [loginAs, setLoginAs] = useState<'customer' | 'reseller'>(() => (new URLSearchParams(window.location.search).has('revenda') ? 'reseller' : 'customer'))
  const [docNumber, setDocNumber] = useState('')
  const [resellerOnly, setResellerOnly] = useState(false)
  const [password, setPassword] = useState('')
  const [showLoginPassword, setShowLoginPassword] = useState(false)
  const [overview, setOverview] = useState<PortalOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [wifiEditor, setWifiEditor] = useState<WifiEditor | null>(null)
  const [wifiFilter, setWifiFilter] = useWifiStatusFilter('customerPortal.wifiFilter')
  const [wifiSaving, setWifiSaving] = useState(false)
  const [showWifiPassword, setShowWifiPassword] = useState(false)
  const [visibleSavedPasswordIndex, setVisibleSavedPasswordIndex] = useState<number | null>(null)
  const [revealedWifiPasswords, setRevealedWifiPasswords] = useState<Record<number, string>>({})
  const [revealingWifiPasswordIndex, setRevealingWifiPasswordIndex] = useState<number | null>(null)
  // Ver a senha da rede pede a senha do portal de novo: o índice da rede que
  // está pedindo e o que foi digitado (nunca guardado depois do envio).
  const [reauthIndex, setReauthIndex] = useState<number | null>(null)
  const [reauthPassword, setReauthPassword] = useState('')
  // 2FA por WhatsApp: a ação sensível volta com `two_factor_required` e a tela
  // pede o código; `resolve` devolve o que foi digitado (ou `null` ao cancelar).
  const [tfPrompt, setTfPrompt] = useState<{ resolve: (code: string | null) => void } | null>(null)
  const [tfCode, setTfCode] = useState('')
  // Troca da senha do portal (formulário recolhido até o cliente abrir).
  const [pwOpen, setPwOpen] = useState(false)
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' })
  const [pwSaving, setPwSaving] = useState(false)
  const [pwFeedback, setPwFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [billing, setBilling] = useState<PortalBilling | null>(null)
  const [reseller, setReseller] = useState<PortalReseller | null>(null)
  const [referral, setReferral] = useState<PortalReferral | null>(null)
  // Aviso de falha e chamados: extras. Se a consulta falha, simplesmente não aparecem.
  const [outage, setOutage] = useState<PortalOutage | null>(null)
  const [tickets, setTickets] = useState<PortalTickets | null>(null)
  // Assunto pré-escolhido pelo botão do Início; `seq` remonta o assistente a cada clique.
  const [ticketStart, setTicketStart] = useState<{ subject: TicketSubject; seq: number } | null>(null)
  const [providerContact, setProviderContact] = useState<ProviderContact | null>(null)
  const [messengerBusy, setMessengerBusy] = useState(false)
  const [messengerFailed, setMessengerFailed] = useState(false)
  const [billingView, setBillingView] = useState<'open' | 'paid'>('open')
  const [billingLoading, setBillingLoading] = useState(false)
  const [billingError, setBillingError] = useState('')
  const [unlockPending, setUnlockPending] = useState(false)
  const [billingFeedback, setBillingFeedback] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)
  // Keyed by row and by which of the two codes was copied. Keying it on
  // `invoice.id` alone made every id-less invoice light up at once, because
  // `null === null` matched all of them.
  const [copiedCode, setCopiedCode] = useState<string | null>(null)
  const [wifiFeedback, setWifiFeedback] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)

  const notReported = t('portal.notReported')

  /** Values arrive from the ONT as unknown JSON, so anything unusable reads as "not reported". */
  const text = (value: unknown) => {
    if (value === null || value === undefined || value === '') return notReported
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return String(value)
    }
    return notReported
  }

  const dateTime = (value: string | null) => {
    if (!value) return notReported
    const date = new Date(value)
    return Number.isNaN(date.getTime())
      ? notReported
      : formatDateTime(date, { dateStyle: 'medium', timeStyle: 'short' })
  }

  const uptime = (value: unknown) => {
    const seconds = Number(value)
    if (!Number.isFinite(seconds) || seconds < 0) return notReported
    const days = Math.floor(seconds / 86400)
    const hours = Math.floor((seconds % 86400) / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    return [
      days ? t('portal.uptime.days', { count: days }) : '',
      hours ? t('portal.uptime.hours', { count: hours }) : '',
      t('portal.uptime.minutes', { count: minutes }),
    ].filter(Boolean).join(' ')
  }

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const result = await portalRequest<PortalOverview>('/overview')
      if (!result.success || !result.data) {
        if (isCustomerSessionCode(result.code)) setAuthenticated(false)
        setError(result.message || t('portal.error.overview'))
        return
      }
      setOverview(result.data)
    } catch {
      setError(t('portal.error.unreachable'))
    } finally {
      setLoading(false)
    }
  }, [t])

  // An SGP due date is a plain YYYY-MM-DD; anchor it to local midnight so the
  // reader's locale, not UTC, decides the displayed day.
  const invoiceDueDate = (value: string | null) => (value ? formatDate(value) : '—')

  // O contato é opcional e secundário: falhar aqui não vira erro na tela,
  // o cartão simplesmente não aparece.
  const loadProvider = useCallback(async () => {
    try {
      const result = await portalRequest<ProviderContact>('/provider')
      setProviderContact(result.success && result.data ? result.data : null)
    } catch {
      setProviderContact(null)
    }
  }, [])

  // Só quem é revenda tem a aba; qualquer falha aqui deixa o portal como era.
  const loadReseller = useCallback(async () => {
    try {
      const result = await portalRequest<PortalReseller>('/reseller')
      setReseller(result.success && result.data?.isReseller ? result.data : null)
    } catch {
      setReseller(null)
    }
  }, [])

  // O programa de indicação: sem link (sem endereço do portal), a aba não aparece.
  const loadReferral = useCallback(async () => {
    try {
      const result = await portalRequest<PortalReferral>('/referral/mine')
      setReferral(result.success && result.data?.enabled ? result.data : null)
    } catch {
      setReferral(null)
    }
  }, [])

  const loadOutage = useCallback(async () => {
    try {
      const result = await portalRequest<PortalOutage>('/outage')
      setOutage(result.success && result.data ? result.data : null)
    } catch {
      setOutage(null)
    }
  }, [])

  const loadTickets = useCallback(async () => {
    try {
      const result = await portalRequest<PortalTickets>('/tickets')
      setTickets(result.success && result.data?.enabled ? result.data : null)
    } catch {
      setTickets(null)
    }
  }, [])

  // "Lembrar cliente": o servidor confere tudo; aqui só se atualiza a linha.
  const remindClient = useCallback(async (linkId: number): Promise<RemindOutcome> => {
    const result = await portalRequest<{ nextRemindAt: string }>('/reseller/remind', {
      method: 'POST',
      body: JSON.stringify({ linkId }),
    })
    if (result.success && result.data) {
      setReseller((current) => applyReminderSent(current, linkId, result.data?.nextRemindAt ?? null))
      return { ok: true }
    }
    if (isCustomerSessionCode(result.code)) setAuthenticated(false)
    if (result.code === 'too_soon' && result.nextRemindAt) {
      setReseller((current) => applyReminderSent(current, linkId, result.nextRemindAt ?? null))
    } else if (result.code === 'not_late' || result.code === 'no_template') {
      void loadReseller()
    }
    return { ok: false, code: result.code, nextRemindAt: result.nextRemindAt }
  }, [loadReseller])

  const loadPaid = useCallback(() => portalRequest<{ contract: { contract: string }; invoices: PaidInvoice[] }>('/billing/paid'), [])

  const loadBilling = useCallback(async () => {
    setBillingLoading(true)
    try {
      const result = await portalRequest<PortalBilling>('/billing')
      if (!result.success || !result.data) {
        if (isCustomerSessionCode(result.code)) setAuthenticated(false)
        setBilling(null)
        const falha = billingFailure(result, t('portal.billing.temporaryFailure'))
        setBillingError(falha.kind === 'error' ? falha.message : '')
        return
      }
      setBilling(result.data)
      setBillingError('')
    } catch {
      // A rede caiu no meio. Antes isto zerava a mensagem e a seção sumia:
      // o assinante lia "não há fatura". Agora é falha, e falha aparece.
      setBilling(null)
      const falha = billingFailure(null, t('portal.billing.temporaryFailure'))
      setBillingError(falha.kind === 'error' ? falha.message : '')
    } finally {
      setBillingLoading(false)
    }
  }, [t])

  const requestTrustUnlock = async () => {
    if (!await confirmDialog(t('portal.billing.trustUnlockConfirm'))) return
    setUnlockPending(true)
    setBillingFeedback(null)
    try {
      const result = await portalRequest('/billing/trust-unlock', { method: 'POST' })
      setBillingFeedback({
        type: result.success ? 'success' : 'error',
        message: result.message || t(result.success
          ? 'portal.billing.trustUnlockSent'
          : 'portal.billing.trustUnlockFailed')
      })
      if (result.success) await loadBilling()
    } catch {
      setBillingFeedback({ type: 'error', message: t('portal.error.retry') })
    } finally {
      setUnlockPending(false)
    }
  }

  const copyCode = async (key: string, code: string | null) => {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(key)
      setBillingFeedback(null)
      window.setTimeout(() => setCopiedCode((current) => (current === key ? null : current)), 4000)
    } catch {
      setBillingFeedback({ type: 'error', message: t('portal.billing.copyFailed') })
    }
  }

  useEffect(() => {
    let cancelled = false
    void portalRequest<{ customerId: string | null; kind?: 'customer' | 'reseller'; dateFormat?: string; initialPassword?: boolean }>('/session')
      .then((result) => {
        if (cancelled) return
        setAuthenticated(result.success)
        if (result.success) {
          // As datas do portal saem no formato que o provedor escolheu.
          setActiveDateFormat(result.data?.dateFormat)
          setInitialPassword(result.data?.initialPassword === true)
          if (result.data?.kind === 'reseller') {
            // Sessão de revenda sem ONT: só o painel da revenda existe para ela.
            setResellerOnly(true)
            void loadReseller()
            return
          }
          void loadOverview()
          void loadBilling()
          void loadReseller()
          void loadReferral()
          void loadOutage()
          void loadTickets()
          void loadProvider()
        }
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false)
      })
    return () => { cancelled = true }
  }, [loadOverview, loadBilling, loadReseller, loadReferral, loadOutage, loadTickets, loadProvider])

  // A visão geral consulta o ACS do equipamento do cliente: o portal esquecido
  // numa aba de fundo não deve repetir isso a cada minuto. Ao voltar à aba,
  // lê na hora para o cliente não ver um estado antigo.
  // Sessão de revenda sem ONT não tem visão geral: `/overview` responde 401 e o
  // portal tomaria isso por sessão vencida, deslogando a revenda a cada minuto.
  useVisibleInterval(() => void loadOverview(), 60_000, authenticated && !resellerOnly)
  // O aviso de falha acompanha o mesmo ritmo e some sozinho quando a queda acaba.
  useVisibleInterval(() => void loadOutage(), 60_000, authenticated && !resellerOnly)

  useEffect(() => {
    if (authenticated) return
    setResellerOnly(false)
    setOverview(null)
    setWifiEditor(null)
    setShowWifiPassword(false)
    setVisibleSavedPasswordIndex(null)
    setRevealedWifiPasswords({})
    setRevealingWifiPasswordIndex(null)
    setWifiFeedback(null)
    setBilling(null)
    setProviderContact(null)
    setBillingError('')
    setBillingFeedback(null)
    setCopiedCode(null)
  }, [authenticated])

  const login = async (event: FormEvent) => {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      if (loginAs === 'reseller') {
        const entrou = await portalRequest<{ kind: 'reseller' }>('/reseller/login', {
          method: 'POST',
          body: JSON.stringify({ document: docNumber, password }),
        })
        if (!entrou.success) {
          setError(entrou.message || t('portal.login.invalidCredentials'))
          return
        }
        setResellerOnly(true)
        setAuthenticated(true)
        setPassword('')
        setShowLoginPassword(false)
        void portalRequest<{ dateFormat?: string }>('/session')
          .then((session) => { if (session.success) setActiveDateFormat(session.data?.dateFormat) })
        await loadReseller()
        return
      }
      const result = await portalRequest<{ customerId: string; kind?: string; pick?: string; options?: { id: number; label: string }[]; initialPassword?: boolean }>(customerMode === 'identity' ? '/login/identity' : '/login', {
        method: 'POST',
        body: JSON.stringify(customerMode === 'identity' ? { identifier, password } : { customerId, password }),
      })
      if (!result.success) {
        setError(result.message || t('portal.login.invalidCredentials'))
        return
      }
      if (result.data?.kind === 'choose' && result.data.pick && result.data.options) {
        setPick({ token: result.data.pick, options: result.data.options })
        setPassword('')
        return
      }
      setInitialPassword(result.data?.initialPassword === true)
      setAuthenticated(true)
      setPassword('')
      setShowLoginPassword(false)
      void portalRequest<{ dateFormat?: string }>('/session')
        .then((session) => { if (session.success) setActiveDateFormat(session.data?.dateFormat) })
      await loadOverview()
      void loadBilling()
      void loadReseller()
      void loadReferral()
      void loadProvider()
    } catch {
      setError(t('portal.error.retry'))
    } finally {
      setLoading(false)
    }
  }

  const chooseContract = async (accountId: number) => {
    if (!pick) return
    setLoading(true)
    setError('')
    try {
      const result = await portalRequest<{ initialPassword?: boolean }>('/login/choose', {
        method: 'POST',
        body: JSON.stringify({ pick: pick.token, accountId }),
      })
      if (!result.success) {
        setPick(null)
        setError(result.message || t('portal.login.invalidCredentials'))
        return
      }
      setInitialPassword(result.data?.initialPassword === true)
      setPick(null)
      setAuthenticated(true)
      void portalRequest<{ dateFormat?: string }>('/session')
        .then((session) => { if (session.success) setActiveDateFormat(session.data?.dateFormat) })
      await loadOverview()
      void loadBilling()
      void loadReseller()
      void loadReferral()
      void loadProvider()
    } catch {
      setError(t('portal.error.retry'))
    } finally {
      setLoading(false)
    }
  }

  // O botão do Messenger: o servidor emite um link de uso único com o contrato
  // de quem está logado, e a conversa nasce vinculada a ele. Navega na mesma
  // aba (o celular abre o aplicativo), e só para um endereço `m.me` conferido.
  const openMessenger = async () => {
    setMessengerBusy(true)
    setMessengerFailed(false)
    try {
      const result = await portalRequest<{ url: string }>('/messenger-link', { method: 'POST' })
      const href = result.success ? messengerHref(result.data?.url) : null
      if (href) window.location.assign(href)
      else setMessengerFailed(true)
    } catch {
      setMessengerFailed(true)
    } finally {
      setMessengerBusy(false)
    }
  }

  const askTwoFactorCode = () => new Promise<string | null>((resolve) => {
    setTfCode('')
    setTfPrompt({ resolve })
  })

  /**
   * Roda a ação; se o servidor pedir o código de 2FA, pede o envio, mostra o
   * campo e repete a ação com `twoFactorCode`. Até 3 códigos errados.
   */
  const withTwoFactor = async <T,>(run: (code?: string) => Promise<ApiResult<T>>): Promise<ApiResult<T>> => {
    let result = await run()
    for (let tries = 0; tries < 3; tries += 1) {
      const code = result.code
      if (code !== 'two_factor_required' && code !== 'two_factor_expired' && code !== 'two_factor_invalid') return result
      if (code !== 'two_factor_invalid') {
        const sent = await portalRequest<{ required: boolean }>('/2fa/send', { method: 'POST' })
        // Sem WhatsApp no cadastro (senha inicial): não há código a digitar.
        if (!sent.success && sent.code === 'initial_no_channel') return sent as unknown as ApiResult<T>
        if (sent.success && sent.data && sent.data.required === false) return run()
      }
      const typed = await askTwoFactorCode()
      setTfPrompt(null)
      if (!typed) return result
      result = await run(typed)
    }
    return result
  }

  const changePortalPassword = async (event: FormEvent) => {
    event.preventDefault()
    if (pwForm.next !== pwForm.confirm) {
      setPwFeedback({ type: 'error', message: t('portal.password.mismatch') })
      return
    }
    setPwSaving(true)
    setPwFeedback(null)
    try {
      // A revenda sem ONT usa a rota dela e não tem 2FA (o código é por conta de ONT).
      const result = resellerOnly
        ? await portalRequest('/reseller/password', {
          method: 'POST',
          body: JSON.stringify({ currentPassword: pwForm.current, newPassword: pwForm.next })
        })
        : await withTwoFactor((twoFactorCode) => portalRequest('/password', {
          method: 'POST',
          body: JSON.stringify({ currentPassword: pwForm.current, newPassword: pwForm.next, twoFactorCode })
        }))
      if (!result.success) {
        if (isCustomerSessionCode(result.code)) setAuthenticated(false)
        setPwFeedback({ type: 'error', message: result.message || t('portal.error.retry') })
        return
      }
      setPwFeedback({ type: 'success', message: result.message || '' })
      setPwForm({ current: '', next: '', confirm: '' })
      setPwOpen(false)
      setInitialPassword(false)
      // Com a senha própria, o que estava travado passa a valer: recarrega.
      void loadBilling()
      void loadReseller()
    } catch {
      setPwFeedback({ type: 'error', message: t('portal.error.retry') })
    } finally {
      setPwSaving(false)
    }
  }

  const logout = async () => {
    await portalRequest('/logout', { method: 'POST' })
    setAuthenticated(false)
    setOverview(null)
    setReseller(null)
    setReferral(null)
    setOutage(null)
    setTickets(null)
    setCustomerId('')
    setDocNumber('')
    setLoginAs('customer')
    setResellerOnly(false)
    setPassword('')
    setShowLoginPassword(false)
  }

  const openWifiEditor = (index: number, ssid: unknown) => {
    setWifiEditor({ index, ssid: text(ssid), password: '' })
    setShowWifiPassword(false)
    setVisibleSavedPasswordIndex(null)
    setWifiFeedback(null)
  }

  const toggleSavedWifiPassword = async (index: number) => {
    if (visibleSavedPasswordIndex === index) {
      setVisibleSavedPasswordIndex(null)
      return
    }
    if (revealedWifiPasswords[index]) {
      setVisibleSavedPasswordIndex(index)
      return
    }
    // Primeira vez: pede a senha do portal antes de falar com o servidor.
    setWifiFeedback(null)
    setReauthPassword('')
    setReauthIndex((current) => (current === index ? null : index))
  }

  const confirmRevealWifiPassword = async (event: FormEvent, index: number) => {
    event.preventDefault()
    const typed = reauthPassword
    if (!typed.trim()) return
    setRevealingWifiPasswordIndex(index)
    setWifiFeedback(null)
    try {
      const result = await withTwoFactor((twoFactorCode) => portalRequest<{ password: string }>(`/wifi/${index}/password`, {
        method: 'POST',
        body: JSON.stringify({ password: typed, twoFactorCode })
      }))
      setReauthPassword('')
      if (!result.success || !result.data?.password) {
        if (isCustomerSessionCode(result.code)) setAuthenticated(false)
        setWifiFeedback({
          type: 'error',
          message: result.message || t('portal.wifi.error.revealFailed')
        })
        return
      }
      setRevealedWifiPasswords((current) => ({
        ...current,
        [index]: result.data!.password
      }))
      setVisibleSavedPasswordIndex(index)
      setReauthIndex(null)
    } catch {
      setWifiFeedback({
        type: 'error',
        message: t('portal.error.retry')
      })
    } finally {
      setRevealingWifiPasswordIndex(null)
    }
  }

  const saveWifi = async (event: FormEvent) => {
    event.preventDefault()
    if (!wifiEditor) return
    const ssid = wifiEditor.ssid.trim()
    if (!ssid || ssid.length > 32) {
      setWifiFeedback({ type: 'error', message: t('portal.wifi.error.ssidLength') })
      return
    }
    if (wifiEditor.password && !/^[\x20-\x7e]{8,63}$/.test(wifiEditor.password)) {
      setWifiFeedback({ type: 'error', message: t('portal.wifi.error.passwordLength') })
      return
    }

    setWifiSaving(true)
    setWifiFeedback(null)
    try {
      const result = await withTwoFactor((twoFactorCode) => portalRequest<{ index: number; ssid: string }>('/wifi', {
        method: 'PUT',
        body: JSON.stringify({
          index: wifiEditor.index,
          ssid,
          password: wifiEditor.password,
          twoFactorCode
        }),
      }))
      if (!result.success) {
        if (isCustomerSessionCode(result.code)) setAuthenticated(false)
        setWifiFeedback({
          type: 'error',
          message: result.message || t('portal.wifi.error.saveFailed')
        })
        return
      }
      setOverview((current) => current ? {
        ...current,
        wifi: current.wifi.map((network) => (
          network.index === wifiEditor.index
            ? {
                ...network,
                ssid,
                hasSavedPassword: Boolean(wifiEditor.password) || network.hasSavedPassword
              }
            : network
        ))
      } : current)
      setWifiEditor(null)
      setShowWifiPassword(false)
      setWifiFeedback({
        type: 'success',
        message: result.message || t('portal.wifi.success')
      })
    } catch {
      setWifiFeedback({
        type: 'error',
        message: t('portal.error.retry')
      })
    } finally {
      setWifiSaving(false)
    }
  }

  const { visible: visibleWifi, counts: wifiCounts } = filterWifiByStatus(
    overview?.wifi ?? [],
    wifiFilter,
    (network) => network.enabled
  )

  const tabs = portalTabs({ billing: Boolean(billing), contact: hasContact(providerContact), devices: Boolean(overview?.clients), isReseller: Boolean(reseller?.isReseller), referral: Boolean(referral), tickets: Boolean(tickets?.enabled) })
  const tab = resolvePortalTab(wantedTab, tabs)
  // Os chamados mudam do lado da equipe ("Resolvido"): relê ao abrir a aba e a cada minuto enquanto ela está aberta.
  useEffect(() => { if (authenticated && tab === 'tickets') void loadTickets() }, [authenticated, tab, loadTickets])
  useVisibleInterval(() => void loadTickets(), 60_000, authenticated && !resellerOnly && tab === 'tickets')
  // No celular cada aba é uma tela; de `sm` para cima a página mostra tudo.
  const show = (name: PortalTab) => (tab === name ? '' : 'hidden sm:block')

  if (checkingSession) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-5">
        <div className="text-center" aria-live="polite">
          <PortalBrandMark brand={brand} className="mx-auto h-12 w-12" fallbackTitle={brandName} />
          <Icon name="refresh" className="mx-auto mt-5 animate-spin text-primary" />
          <p className="mt-2 text-sm text-muted-foreground">{t('portal.checkingSession')}</p>
        </div>
      </main>
    )
  }

  if (!authenticated) {
    return (
      <main className="min-h-screen bg-background px-4 py-8 sm:flex sm:items-center sm:justify-center">
        <div className="mx-auto w-full max-w-md">
          <header className="mb-8 flex items-center gap-3">
            <PortalBrandMark brand={brand} className="h-12 w-12 shrink-0" fallbackTitle={brandName} />
            <div className="min-w-0">
              <p className="text-lg font-bold">{brandName}</p>
              <p className="text-sm text-muted-foreground">{t('portal.name')}</p>
            </div>
            <LanguageSwitcher collapseOnMobile className="ms-auto shrink-0" />
          </header>
          <section className="modern-card p-5 sm:p-7">
            <p className="page-kicker">{t('portal.login.kicker')}</p>
            <h1 className="text-2xl font-bold">{t('portal.login.title')}</h1>
            <p className="mb-6 mt-2 text-sm leading-6 text-muted-foreground">
              {loginAs === 'customer' && customerMode === 'identity' ? t('portal.login.subtitleIdentity') : t('portal.login.subtitle')}
            </p>
            {pick ? (
              <div className="space-y-3" data-testid="portal-choose">
                <p className="page-kicker">{t('portal.login.chooseKicker')}</p>
                <h2 className="text-xl font-bold">{t('portal.login.chooseTitle')}</h2>
                <p className="text-sm text-muted-foreground">{t('portal.login.chooseHint')}</p>
                {pick.options.map((option) => (
                  <button key={option.id} type="button" className="modern-button-secondary w-full justify-between" disabled={loading} onClick={() => void chooseContract(option.id)}>
                    <span className="truncate text-start">{option.label}</span>
                    <span className="text-primary">{t('portal.login.chooseEnter')}</span>
                  </button>
                ))}
                {error && <div className="rounded-md border border-destructive/35 bg-destructive/10 p-3 text-sm" role="alert">{error}</div>}
                <button type="button" className="inline-flex min-h-10 w-full items-center justify-center text-sm text-primary" onClick={() => { setPick(null); setError('') }}>
                  {t('portal.login.chooseBack')}
                </button>
              </div>
            ) : (
            <form className="space-y-4" onSubmit={login}>
              {loginAs === 'reseller' ? (
                <div>
                  <label className="field-label" htmlFor="reseller-document">{t('portal.login.document')}</label>
                  <input
                    id="reseller-document"
                    className="modern-input font-mono"
                    value={docNumber}
                    onChange={(event) => setDocNumber(event.target.value.replace(/[^\d.\-/]/g, '').slice(0, 18))}
                    inputMode="numeric"
                    autoComplete="username"
                    maxLength={18}
                    placeholder={t('portal.login.documentPlaceholder')}
                    required
                  />
                </div>
              ) : customerMode === 'identity' ? (
                <div>
                  <label className="field-label" htmlFor="customer-identifier">{t('portal.login.identity')}</label>
                  <input
                    id="customer-identifier"
                    className="modern-input"
                    value={identifier}
                    onChange={(event) => setIdentifier(maskIdentifier(event.target.value))}
                    inputMode="email"
                    autoComplete="username"
                    maxLength={254}
                    placeholder={t('portal.login.identityPlaceholder')}
                    required
                  />
                  <p className="field-hint">{t('portal.login.identityHint')}</p>
                </div>
              ) : (
                <div>
                  <label className="field-label" htmlFor="customer-id">{t('portal.login.customerId')}</label>
                  <input
                    id="customer-id"
                    className="modern-input font-mono uppercase"
                    value={customerId}
                    onChange={(event) => setCustomerId(event.target.value.toUpperCase())}
                    autoComplete="username"
                    maxLength={19}
                    placeholder="CSG-XXXXXXX-XXXXXX"
                    required
                  />
                </div>
              )}
              <div>
                <label className="field-label" htmlFor="customer-password">{t('portal.login.password')}</label>
                <div className="relative">
                  <input
                    id="customer-password"
                    className="modern-input pe-12 font-mono"
                    type={showLoginPassword ? 'text' : 'password'}
                    inputMode="text"
                    pattern="[A-Za-z0-9]{5,32}"
                    maxLength={32}
                    value={password}
                    onChange={(event) => setPassword(event.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 32))}
                    autoComplete="current-password"
                    placeholder={t('portal.login.passwordPlaceholder')}
                    required
                  />
                  <button
                    type="button"
                    className="absolute inset-e-1 top-1/2 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-secondary"
                    onClick={() => setShowLoginPassword((visible) => !visible)}
                    aria-label={showLoginPassword ? t('portal.login.hidePassword') : t('portal.login.showPassword')}
                    aria-pressed={showLoginPassword}
                  >
                    <Icon name={showLoginPassword ? 'eye-off' : 'eye'} size={18} />
                  </button>
                </div>
                {loginAs === 'customer' && customerMode === 'identity' && <p className="field-hint">{t('portal.login.initialHint')}</p>}
              </div>
              {error && (
                <div className="rounded-md border border-destructive/35 bg-destructive/10 p-3 text-sm text-foreground" role="alert">
                  {error}
                </div>
              )}
              <button className="modern-button w-full" type="submit" disabled={loading}>
                {loading ? <Icon name="refresh" size={17} className="animate-spin" /> : <Icon name="lock" size={17} />}
                {loading ? t('portal.login.submitting') : t('portal.login.submit')}
              </button>
            </form>
            )}
            {!pick && loginAs === 'customer' && (
              <button
                type="button"
                className="mt-4 inline-flex min-h-10 w-full items-center justify-center text-sm text-primary underline-offset-2 hover:underline"
                onClick={() => { setCustomerMode((mode) => (mode === 'identity' ? 'code' : 'identity')); setError(''); setPassword('') }}
              >
                {customerMode === 'identity' ? t('portal.login.useCode') : t('portal.login.useIdentity')}
              </button>
            )}
            {!pick && <button
              type="button"
              className="mt-2 inline-flex min-h-10 w-full items-center justify-center text-sm text-primary underline-offset-2 hover:underline"
              onClick={() => { setLoginAs((mode) => (mode === 'customer' ? 'reseller' : 'customer')); setError(''); setPassword('') }}
            >
              {loginAs === 'customer' ? t('portal.login.asReseller') : t('portal.login.asCustomer')}
            </button>}
          </section>
          <p className="mt-5 text-center text-xs leading-5 text-muted-foreground">
            {t('portal.login.footer')}
          </p>
          <p className="mt-2 text-center text-xs leading-5 text-muted-foreground">
            <a href="/termos-de-servico.html" target="_blank" rel="noopener" className="inline-flex min-h-10 items-center underline lg:min-h-0">{t('login.termsLink')}</a>
          </p>
        </div>
      </main>
    )
  }

  const passwordCard = (visibility: string) => (
          <section className={`modern-card mt-5 p-4 sm:p-5 ${visibility}`} aria-labelledby="portal-password-title">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="portal-password-title" className="section-heading">{t('portal.password.title')}</h2>
              {!pwOpen && (
                <button type="button" className="modern-button-secondary" onClick={() => { setPwOpen(true); setPwFeedback(null) }}>
                  {t('portal.password.title')}
                </button>
              )}
            </div>
            {pwFeedback && (
              <p
                className={`mt-3 rounded-md border p-3 text-sm ${
                  pwFeedback.type === 'success'
                    ? 'border-[hsl(var(--status-success))]/40 bg-[hsl(var(--status-success))]/10'
                    : 'border-destructive/40 bg-destructive/10'
                }`}
                role={pwFeedback.type === 'error' ? 'alert' : 'status'}
              >
                {pwFeedback.message}
              </p>
            )}
            {pwOpen && (
              <form className="mt-4 grid gap-4 sm:max-w-md" onSubmit={changePortalPassword}>
                <div>
                  <label className="field-label" htmlFor="pw-current">{t('portal.password.current')}</label>
                  <input id="pw-current" type="password" className="modern-input font-mono" maxLength={32} required
                    autoComplete="current-password" value={pwForm.current}
                    onChange={(event) => setPwForm((c) => ({ ...c, current: event.target.value }))} />
                </div>
                <div>
                  <label className="field-label" htmlFor="pw-new">{t('portal.password.new')}</label>
                  <input id="pw-new" type="password" className="modern-input font-mono" minLength={10} maxLength={32} required
                    autoComplete="new-password" value={pwForm.next}
                    onChange={(event) => setPwForm((c) => ({ ...c, next: event.target.value }))} />
                  <p className="field-hint">{t('portal.password.hint')}</p>
                </div>
                <div>
                  <label className="field-label" htmlFor="pw-confirm">{t('portal.password.confirm')}</label>
                  <input id="pw-confirm" type="password" className="modern-input font-mono" minLength={10} maxLength={32} required
                    autoComplete="new-password" value={pwForm.confirm}
                    onChange={(event) => setPwForm((c) => ({ ...c, confirm: event.target.value }))} />
                </div>
                <div className="flex gap-2">
                  <button type="submit" className="modern-button" disabled={pwSaving}>{t('portal.password.save')}</button>
                  <button type="button" className="modern-button-secondary" onClick={() => { setPwOpen(false); setPwForm({ current: '', next: '', confirm: '' }) }}>
                    {t('portal.password.cancel')}
                  </button>
                </div>
              </form>
            )}
          </section>
  )

  if (resellerOnly) {
    return (
      <main className="min-h-screen bg-background">
        <header className="border-b border-border bg-card">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <PortalBrandMark brand={brand} className="h-10 w-10 shrink-0" fallbackTitle={brandName} />
              <p className="line-clamp-2 wrap-break-word font-bold leading-tight">{brand.name ?? t('portal.name')}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <LanguageSwitcher compact className="w-11 sm:hidden" />
              <LanguageSwitcher className="hidden sm:flex" />
              <button type="button" className="modern-button-secondary shrink-0 px-3" onClick={logout}>
                <Icon name="logout" size={17} /> <span className="hidden sm:inline">{t('portal.signOut')}</span>
              </button>
            </div>
          </div>
        </header>
        <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
          {reseller
            ? <ResellerPortalTab data={reseller} onRemind={remindClient} />
            : <p className="text-sm text-muted-foreground" aria-live="polite">{t('portal.checkingSession')}</p>}
          {reseller && passwordCard('')}
        </div>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-background">
      {tfPrompt && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="portal-tf-title">
          <form
            className="modal-panel modern-card flex max-w-sm flex-col gap-4 p-5"
            onSubmit={(event) => {
              event.preventDefault()
              const code = tfCode.replace(/\D/g, '')
              if (code.length === 6) tfPrompt.resolve(code)
            }}
          >
            <h2 id="portal-tf-title" className="section-heading">{t('portal.twoFactor.title')}</h2>
            <p className="text-sm text-muted-foreground">{t('portal.twoFactor.hint')}</p>
            <div>
              <label className="field-label" htmlFor="portal-tf-code">{t('portal.twoFactor.code')}</label>
              <input id="portal-tf-code" className="modern-input font-mono tracking-widest" inputMode="numeric"
                autoComplete="one-time-code" maxLength={6} autoFocus required value={tfCode}
                onChange={(event) => setTfCode(event.target.value.replace(/\D/g, ''))} />
            </div>
            <div className="flex gap-2">
              <button type="submit" className="modern-button" disabled={tfCode.length !== 6}>{t('portal.twoFactor.confirm')}</button>
              <button type="button" className="modern-button-secondary" onClick={() => tfPrompt.resolve(null)}>{t('portal.twoFactor.cancel')}</button>
            </div>
          </form>
        </div>
      )}
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <PortalBrandMark brand={brand} className="h-10 w-10 shrink-0" fallbackTitle={brandName} />
            <div className="min-w-0">
              <p className="line-clamp-2 wrap-break-word font-bold leading-tight">{providerContact?.enabled && providerContact.name ? providerContact.name : t('portal.name')}</p>
              <p className="truncate font-mono text-xs text-muted-foreground">{overview?.customerId || customerId}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* No celular, só o globo e a sigla: o nome do provedor precisa do espaço. */}
            <LanguageSwitcher compact className="w-11 sm:hidden" />
            <LanguageSwitcher className="hidden sm:flex" />
            <button type="button" className="modern-button-secondary shrink-0 px-3" onClick={logout}>
              <Icon name="logout" size={17} /> <span className="hidden sm:inline">{t('portal.signOut')}</span>
            </button>
          </div>
        </div>
      </header>
      {initialPassword && (
        <div className="border-b border-amber-400 bg-amber-100 text-amber-900" role="status" data-testid="portal-initial-password">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm sm:px-6">
            <div>
              <p className="font-semibold">{t('portal.initial.title')}</p>
              <p>{t('portal.initial.body')}</p>
              <p>{t('portal.initial.limits')}</p>
            </div>
            <button type="button" className="modern-button" onClick={() => { setWantedTab('wifi'); setPwOpen(true); setPwFeedback(null) }}>
              {t('portal.initial.action')}
            </button>
          </div>
        </div>
      )}

      <div className="mx-auto max-w-6xl px-4 py-6 pb-24 sm:px-6 sm:py-8 sm:pb-8">
        <div className={`mb-5 flex-row items-end justify-between gap-4 border-b border-border pb-4 sm:mb-6 sm:flex sm:pb-5 ${tab === 'home' ? 'flex' : 'hidden'}`}>
          <div>
            <p className="page-kicker">{t('portal.overview.kicker')}</p>
            <h1 className="page-title">{t('portal.overview.title')}</h1>
            <p className="page-description hidden sm:block">{t('portal.overview.description')}</p>
          </div>
          <button type="button" className="modern-button-secondary self-start" onClick={() => void loadOverview()} disabled={loading}>
            <Icon name="refresh" size={17} className={loading ? 'animate-spin' : ''} />
            {t('portal.overview.refresh')}
          </button>
        </div>

        {error && (
          <section className="modern-card mb-5 border-destructive/40 p-4" role="alert">
            <div className="flex items-start gap-3">
              <Icon name="warning" className="mt-0.5 shrink-0 text-destructive" />
              <div>
                <h2 className="font-semibold">{t('portal.overview.errorTitle')}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{error}</p>
                <button type="button" className="mt-3 text-sm font-semibold text-primary hover:underline" onClick={() => void loadOverview()}>
                  {t('common.retry')}
                </button>
              </div>
            </div>
          </section>
        )}

        {!overview && loading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label={t('portal.overview.loadingAria')}>
            {[0, 1, 2, 3].map((item) => <div key={item} className="h-36 animate-pulse rounded-(--radius) bg-muted" />)}
          </div>
        ) : overview ? (
          <>
            {overview.status === 'offline' && (
              <div className="mb-4 rounded-md border border-[hsl(var(--status-warning))]/40 bg-[hsl(var(--status-warning))]/10 p-4 text-sm">
                {t('portal.overview.offlineWarning')}
              </div>
            )}
            <PortalInstallCard className={show('home')} />
            <PortalOutageCard
              className={show('home')}
              outage={outage}
              ontStatus={overview.status}
              canOpenTicket={Boolean(tickets?.enabled)}
              refreshing={loading}
              onRefresh={() => { void loadOverview(); void loadOutage() }}
              onOpenTicket={() => { setTicketStart((current) => ({ subject: 'no_internet', seq: (current?.seq ?? 0) + 1 })); setWantedTab('tickets') }}
            />
            <div className={show('home')}><PortalVerdictCard status={overview.status} rxPower={overview.optical.rxPower} hasContact={hasContact(providerContact)} onContact={() => setWantedTab('help')} /></div>
            <section className={`grid gap-3 sm:grid-cols-2 lg:grid-cols-4 ${tab === 'home' ? '' : 'max-sm:hidden'}`} aria-label={t('portal.overview.metricsAria')}>
              <MetricCard
                icon="power"
                label={t('portal.metric.status')}
                value={overview.status === 'online' ? t('portal.metric.statusOnline') : t('portal.metric.statusOffline')}
                helper={t('portal.metric.lastInform', { time: dateTime(overview.lastInform) })}
              />
              <MetricCard icon="signal" label={t('portal.metric.rxPower')} value={`${text(overview.optical.rxPower)}${text(overview.optical.rxPower) === notReported ? '' : ' dBm'}`} />
              <MetricCard icon="thermometer" label={t('portal.metric.temperature')} value={`${text(overview.optical.temperature)}${text(overview.optical.temperature) === notReported ? '' : ' °C'}`} />
              <MetricCard icon="phone" label={t('portal.metric.connectedDevices')} value={text(overview.connectedDevices)} helper={t('portal.metric.connectedDevicesHelper')} />
            </section>

            {/* min-w-0: sem ele o item da grade cresce até o número de série e a página rola de lado no celular */}
            <div className="mt-5 grid gap-5 lg:grid-cols-[1.05fr_.95fr]">
              <section className={`modern-card min-w-0 p-5 sm:p-6 ${show('home')}`}>
                <h2 className="section-heading">{t('portal.ont.title')}</h2>
                <p className="section-description mb-5">{t('portal.ont.description')}</p>
                <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                  {[
                    [t('portal.ont.manufacturer'), text(overview.ont.manufacturer)],
                    [t('portal.ont.model'), text(overview.ont.model)],
                    [t('portal.ont.serialNumber'), text(overview.ont.serialNumber)],
                    [t('portal.ont.hardware'), text(overview.ont.hardwareVersion)],
                    [t('portal.ont.software'), text(overview.ont.softwareVersion)],
                    [t('portal.ont.uptime'), uptime(overview.ont.uptimeSeconds)],
                    [t('portal.ont.lastBoot'), dateTime(overview.lastBoot)],
                    [t('portal.ont.registered'), dateTime(overview.registered)],
                  ].map(([label, value]) => (
                    <div key={label} className="border-b border-border pb-3">
                      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
                      <dd className="mt-1 break-all font-mono text-sm">{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              <section className={`modern-card min-w-0 p-5 sm:p-6 ${show('wifi')}`}>
                <h2 className="section-heading">{t('portal.wifi.title')}</h2>
                <p className="section-description mb-5">{t('portal.wifi.description')}</p>
                {overview.wifi.length > 0 && (
                  <WifiStatusFilterControl value={wifiFilter} onChange={setWifiFilter} counts={wifiCounts} className="mb-4" />
                )}
                {wifiFeedback && (
                  <div
                    className={`mb-4 rounded-md border p-3 text-sm ${
                      wifiFeedback.type === 'success'
                        ? 'border-[hsl(var(--status-success))]/40 bg-[hsl(var(--status-success))]/10'
                        : 'border-destructive/40 bg-destructive/10'
                    }`}
                    role={wifiFeedback.type === 'error' ? 'alert' : 'status'}
                    aria-live="polite"
                  >
                    {wifiFeedback.message}
                  </div>
                )}
                {overview.wifi.length && !visibleWifi.length ? (
                  <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                    {t('detail.wifi.filterEmpty')}
                  </p>
                ) : overview.wifi.length ? (
                  <div className="space-y-3">
                    {visibleWifi.map((network) => (
                      <article key={network.index} className="rounded-md border border-border bg-[hsl(var(--surface-subtle))] p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate font-semibold">{text(network.ssid)}</p>
                            <p className="mt-1 text-xs text-muted-foreground">{t('portal.wifi.networkLabel', { index: network.index })}</p>
                          </div>
                          <span className={
                            network.enabled === false
                              ? 'modern-badge-error'
                              : network.enabled === true
                                ? 'modern-badge-success'
                                : 'modern-badge'
                          }>
                            {
                              network.enabled === false
                                ? t('portal.wifi.disabled')
                                : network.enabled === true
                                  ? t('portal.wifi.enabled')
                                  : t('portal.wifi.statusUnknown')
                            }
                          </span>
                        </div>
                        <p className="mt-3 text-sm text-muted-foreground">
                          <strong className="text-foreground">{text(network.connectedDevices)}</strong> {t('portal.wifi.connectedDevices')}
                        </p>
                        <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2">
                          <div className="min-w-0">
                            <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-muted-foreground">{t('portal.wifi.savedPassword')}</p>
                            <p className="mt-1 truncate font-mono text-sm">
                              {network.hasSavedPassword
                                ? (
                                    visibleSavedPasswordIndex === network.index &&
                                    revealedWifiPasswords[network.index]
                                      ? revealedWifiPasswords[network.index]
                                      : '••••••••••••'
                                  )
                                : t('portal.wifi.noSavedPassword')}
                            </p>
                          </div>
                          {network.hasSavedPassword && (
                            <button
                              type="button"
                              className="inline-flex size-10 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary"
                              disabled={revealingWifiPasswordIndex === network.index}
                              onClick={() => void toggleSavedWifiPassword(network.index)}
                              aria-label={
                                visibleSavedPasswordIndex === network.index
                                  ? t('portal.wifi.hideSavedPassword')
                                  : t('portal.wifi.showSavedPassword')
                              }
                              aria-pressed={visibleSavedPasswordIndex === network.index}
                            >
                              <Icon
                                name={
                                  revealingWifiPasswordIndex === network.index
                                    ? 'refresh'
                                    : visibleSavedPasswordIndex === network.index
                                      ? 'eye-off'
                                      : 'eye'
                                }
                                size={18}
                                className={revealingWifiPasswordIndex === network.index ? 'animate-spin' : ''}
                              />
                            </button>
                          )}
                        </div>
                        {reauthIndex === network.index && (
                          <form
                            className="mt-2 flex items-end gap-2"
                            onSubmit={(event) => void confirmRevealWifiPassword(event, network.index)}
                          >
                            <div className="min-w-0 flex-1">
                              <label className="field-label" htmlFor={`wifi-reauth-${network.index}`}>{t('portal.wifi.reauthLabel')}</label>
                              <input
                                id={`wifi-reauth-${network.index}`}
                                className="modern-input font-mono"
                                type="password"
                                value={reauthPassword}
                                maxLength={32}
                                onChange={(event) => setReauthPassword(event.target.value)}
                                autoComplete="current-password"
                                autoFocus
                                required
                              />
                            </div>
                            <button
                              type="submit"
                              className="modern-button"
                              disabled={revealingWifiPasswordIndex === network.index}
                            >
                              {t('portal.wifi.reauthConfirm')}
                            </button>
                          </form>
                        )}
                        <p className="mt-1.5 text-[0.68rem] leading-5 text-muted-foreground">
                          {t('portal.wifi.savedPasswordHint')}
                        </p>
                        {wifiEditor?.index === network.index ? (
                          <form className="mt-4 space-y-4 border-t border-border pt-4" onSubmit={saveWifi}>
                            <div>
                              <label className="field-label" htmlFor={`wifi-ssid-${network.index}`}>{t('portal.wifi.ssidLabel')}</label>
                              <input
                                id={`wifi-ssid-${network.index}`}
                                className="modern-input"
                                value={wifiEditor.ssid}
                                maxLength={32}
                                onChange={(event) => setWifiEditor((current) => (
                                  current ? { ...current, ssid: event.target.value } : current
                                ))}
                                autoComplete="off"
                                required
                              />
                              <p className="field-hint">{t('portal.wifi.ssidHint')}</p>
                            </div>
                            <div>
                              <label className="field-label" htmlFor={`wifi-password-${network.index}`}>{t('portal.wifi.newPassword')}</label>
                              <div className="relative">
                                <input
                                  id={`wifi-password-${network.index}`}
                                  className="modern-input pe-12 font-mono"
                                  type={showWifiPassword ? 'text' : 'password'}
                                  value={wifiEditor.password}
                                  minLength={wifiEditor.password ? 8 : undefined}
                                  maxLength={63}
                                  onChange={(event) => setWifiEditor((current) => (
                                    current ? { ...current, password: event.target.value } : current
                                  ))}
                                  autoComplete="new-password"
                                  placeholder={t('portal.wifi.newPasswordPlaceholder')}
                                />
                                <button
                                  type="button"
                                  className="absolute inset-e-1 top-1/2 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-secondary"
                                  onClick={() => setShowWifiPassword((visible) => !visible)}
                                  aria-label={showWifiPassword ? t('portal.wifi.hidePassword') : t('portal.wifi.showPassword')}
                                  aria-pressed={showWifiPassword}
                                >
                                  <Icon name={showWifiPassword ? 'eye-off' : 'eye'} size={18} />
                                </button>
                              </div>
                              {wifiEditor.password && (() => {
                                const strength = wifiPasswordStrength(wifiEditor.password)
                                const tone = ['', 'bg-destructive', 'bg-[hsl(var(--status-warning))]', 'bg-[hsl(var(--status-success))]', 'bg-[hsl(var(--status-success))]'][strength.level]
                                return (
                                  <div className="mt-2" role="status" aria-live="polite">
                                    <div className="flex gap-1" aria-hidden="true">
                                      {[1, 2, 3, 4].map((step) => (
                                        <span key={step} className={`h-1.5 flex-1 rounded-full ${step <= strength.level ? tone : 'bg-secondary'}`} />
                                      ))}
                                    </div>
                                    <p className="mt-1 text-xs font-semibold">{t(`portal.wifi.strength.${strength.label as 'short'}`)}</p>
                                  </div>
                                )
                              })()}
                              <p className="field-hint">{t('portal.wifi.passwordHint')}</p>
                            </div>
                            <div className="rounded-md border border-[hsl(var(--status-warning))]/35 bg-[hsl(var(--status-warning))]/10 p-3 text-xs leading-5">
                              {t('portal.wifi.disconnectWarning')}
                            </div>
                            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                              <button
                                type="button"
                                className="modern-button-secondary"
                                disabled={wifiSaving}
                                onClick={() => setWifiEditor(null)}
                              >
                                {t('common.cancel')}
                              </button>
                              <button
                                type="submit"
                                className="modern-button"
                                disabled={
                                  wifiSaving ||
                                  (!wifiEditor.password && wifiEditor.ssid.trim() === text(network.ssid))
                                }
                              >
                                <Icon name={wifiSaving ? 'refresh' : 'check'} size={17} className={wifiSaving ? 'animate-spin' : ''} />
                                {wifiSaving ? t('portal.wifi.saving') : t('portal.wifi.save')}
                              </button>
                            </div>
                          </form>
                        ) : (
                          <button
                            type="button"
                            className="modern-button-secondary mt-4 w-full"
                            onClick={() => openWifiEditor(network.index, network.ssid)}
                          >
                            <Icon name="edit" size={17} /> {t('portal.wifi.edit')}
                          </button>
                        )}
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-md border border-dashed border-border p-6 text-center">
                    <Icon name="wifi" className="mx-auto text-muted-foreground" />
                    <p className="mt-2 text-sm font-semibold">{t('portal.wifi.empty')}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{t('portal.wifi.emptyHint')}</p>
                  </div>
                )}
              </section>
            </div>
            <p className="mt-5 text-center text-xs text-muted-foreground">
              {t('portal.footer.updated', { time: dateTime(overview.generatedAt) })}
            </p>
            <p className="mt-2 text-center text-xs text-muted-foreground">
              <a href="/termos-de-servico.html" target="_blank" rel="noopener" className="inline-flex min-h-10 items-center underline lg:min-h-0">{t('login.termsLink')}</a>
            </p>
          </>
        ) : null}

          {billing && (
            <section className={`modern-card mt-5 p-5 sm:p-6 ${show('billing')}`} aria-label={t('portal.billing.title', { plan: billing.contract.plan || t('portal.billing.yourPlan') })}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h2 className="section-heading">
                    {t('portal.billing.title', {
                      plan: billing.contract.plan || t('portal.billing.yourPlan')
                    })}
                  </h2>
                  <p className="section-description">
                    {t('portal.billing.summary', { contract: billing.contract.contract })}
                    {billing.contract.statusLabel ? ` · ${billing.contract.statusLabel}` : ''}
                    {billing.contract.document
                      ? ` · ${t('portal.billing.summaryDocument', { document: billing.contract.document })}`
                      : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="modern-button-secondary"
                    onClick={() => void loadBilling()}
                    disabled={billingLoading}
                  >
                    <Icon name="refresh" size={17} className={billingLoading ? 'animate-spin' : ''} />
                    {t('portal.billing.refresh')}
                  </button>
                  {billing.trustUnlockAvailable && (
                    <button
                      type="button"
                      className="modern-button"
                      onClick={() => void requestTrustUnlock()}
                      disabled={unlockPending}
                    >
                      <Icon name={unlockPending ? 'refresh' : 'unlock'} size={17} className={unlockPending ? 'animate-spin' : ''} />
                      {t(unlockPending ? 'portal.billing.trustUnlockPending' : 'portal.billing.trustUnlock')}
                    </button>
                  )}
                </div>
              </div>

              {billing.paymentLocked && (
                <p className="mt-4 rounded-md border border-amber-400 bg-amber-100 p-3 text-sm text-amber-900" role="status" data-testid="portal-payment-locked">
                  {t('portal.billing.paymentLocked')}
                  {' '}
                  <button type="button" className="font-semibold underline" onClick={() => { setWantedTab('wifi'); setPwOpen(true); setPwFeedback(null) }}>
                    {t('portal.initial.action')}
                  </button>
                </p>
              )}

              {billingFeedback && (
                <div
                  className={`mt-4 rounded-md border p-3 text-sm ${
                    billingFeedback.type === 'success'
                      ? 'border-[hsl(var(--status-success))]/40 bg-[hsl(var(--status-success))]/10'
                      : 'border-destructive/40 bg-destructive/10'
                  }`}
                  role={billingFeedback.type === 'error' ? 'alert' : 'status'}
                  aria-live="polite"
                >
                  {billingFeedback.message}
                </div>
              )}

              <div className="mt-4 inline-flex rounded-md border border-border p-0.5" role="tablist" aria-label={t('portal.billing.viewAria')}>
                {(['open', 'paid'] as const).map((view) => (
                  <button
                    key={view}
                    type="button"
                    role="tab"
                    aria-selected={billingView === view}
                    className={`rounded px-3 py-1.5 text-sm font-medium ${billingView === view ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}
                    onClick={() => setBillingView(view)}
                  >
                    {t(view === 'open' ? 'portal.billing.tab.open' : 'portal.billing.tab.paid')}
                  </button>
                ))}
              </div>

              {billingView === 'paid' ? (
                <PortalPaidInvoices load={loadPaid} provider={brandName} />
              ) : billing.invoices.length === 0 ? (
                <div className="mt-5 rounded-md border border-dashed border-border p-6 text-center">
                  <Icon name="check" className="mx-auto text-[hsl(var(--status-success))]" />
                  <p className="mt-2 text-sm font-semibold">{t('portal.billing.none')}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{t('portal.billing.noneHint')}</p>
                </div>
              ) : (
                <ul className="mt-5 space-y-3">
                  {billing.invoices.map((invoice, index) => {
                    // The same key the copy state uses, so a row without an id
                    // is still distinguishable from every other row without one.
                    const rowKey = invoice.id || `${invoice.dueDate}-${index}`
                    const bankLine = invoice.digitableLine || invoice.barcode
                    return (
                    <li
                      key={rowKey}
                      className="rounded-md border border-border bg-[hsl(var(--surface-subtle))] p-4"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-lg font-bold">{currency(invoice.amount, intlLocale)}</span>
                        <span className={isOverdue(invoice.dueDate) ? 'modern-badge-error' : 'modern-badge'}>
                          {t(isOverdue(invoice.dueDate) ? 'portal.billing.overdueOn' : 'portal.billing.dueOn', {
                            date: invoiceDueDate(invoice.dueDate)
                          })}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {invoice.description || t('portal.billing.defaultDescription')}
                        {invoice.status ? ` · ${invoice.status}` : ''}
                      </p>
                      {invoice.pix && (
                        <div className="mt-3 rounded-md border border-border bg-card p-3">
                          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            {t('portal.billing.pixLabel')}
                          </p>
                          <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-start">
                            {looksLikeBrCode(invoice.pix) && (
                              <div className="shrink-0 self-center rounded-md bg-white p-2 sm:self-start">
                                <QrCode
                                  value={invoice.pix}
                                  size={168}
                                  ariaLabel={t('portal.billing.pixQrAlt')}
                                />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="text-xs text-muted-foreground">{t('portal.billing.pixHint')}</p>
                              <p className="mt-2 break-all font-mono text-[0.7rem] leading-5">{invoice.pix}</p>
                              <button
                                type="button"
                                className="modern-button-secondary mt-2"
                                onClick={() => void copyCode(`${rowKey}:pix`, invoice.pix)}
                              >
                                <Icon name={copiedCode === `${rowKey}:pix` ? 'check' : 'copy'} size={17} />
                                {t(copiedCode === `${rowKey}:pix` ? 'portal.billing.copied' : 'portal.billing.copyPix')}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                      {bankLine && (
                        <p className="mt-3 break-all rounded-md border border-border bg-card px-3 py-2 font-mono text-xs">
                          {bankLine}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {bankLine && (
                          <button
                            type="button"
                            className="modern-button-secondary"
                            onClick={() => void copyCode(`${rowKey}:line`, bankLine)}
                          >
                            <Icon name={copiedCode === `${rowKey}:line` ? 'check' : 'copy'} size={17} />
                            {t(copiedCode === `${rowKey}:line` ? 'portal.billing.copied' : 'portal.billing.copy')}
                          </button>
                        )}
                        {safeBoletoUrl(invoice.link) && (
                          <a
                            className="modern-button-secondary"
                            href={safeBoletoUrl(invoice.link) as string}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <Icon name="external" size={17} /> {t('portal.billing.openBoleto')}
                          </a>
                        )}
                      </div>
                    </li>
                    )
                  })}
                </ul>
              )}

              <p className="mt-4 text-xs text-muted-foreground">
                {t('portal.billing.source', { time: dateTime(billing.generatedAt) })}
              </p>
            </section>
          )}

          {reseller?.isReseller && <ResellerPortalTab data={reseller} onRemind={remindClient} className={show('reseller')} />}
          {referral && <PortalReferralTab data={referral} className={show('referral')} />}
          {tickets?.enabled && (
            <PortalTicketsTab
              key={ticketStart?.seq ?? 0}
              data={tickets}
              ontStatus={overview?.status ?? null}
              initialSubject={ticketStart?.subject ?? null}
              restricted={initialPassword}
              request={portalRequest}
              onSent={() => void loadTickets()}
              className={show('tickets')}
            />
          )}

          {!billing && billingError && (
            <section className={`modern-card mt-5 border-destructive/40 p-4 ${show('home')}`} role="alert">
              <div className="flex items-start gap-3">
                <Icon name="warning" className="mt-0.5 shrink-0 text-destructive" />
                <div>
                  <h2 className="font-semibold">{t('portal.billing.unavailable')}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">{billingError}</p>
                  <button
                    type="button"
                    className="mt-3 text-sm font-semibold text-primary hover:underline"
                    onClick={() => void loadBilling()}
                  >
                    {t('portal.billing.retry')}
                  </button>
                </div>
              </div>
            </section>
          )}

          {overview?.clients && (
            <section className={`modern-card mt-5 p-4 sm:p-5 ${show('devices')}`} aria-labelledby="portal-devices-title">
              <h2 id="portal-devices-title" className="section-heading">{t('portal.devices.title')} ({overview.clients.length})</h2>
              <p className="section-description mb-4">{t('portal.devices.description')}</p>
              {overview.clients.length === 0 ? (
                <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t('portal.devices.empty')}</p>
              ) : (
                <ul className="divide-y divide-border">
                  {overview.clients.map((client, index) => (
                    <li key={`${client.name ?? 'x'}-${index}`} className="flex items-center gap-3 py-3">
                      <Icon name={client.connection === 'ethernet' ? 'server' : 'wifi'} size={20} className="text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{client.name ?? t('portal.devices.unnamed')}</p>
                        {client.connection !== 'unknown' && (
                          <p className="text-xs text-muted-foreground">{client.connection === 'wifi' ? t('portal.devices.viaWifi') : t('portal.devices.viaCable')}</p>
                        )}
                      </div>
                      {client.heavy === true && (
                        <span className="rounded-full bg-[hsl(var(--status-warning))]/15 px-2 py-0.5 text-xs font-semibold text-[hsl(var(--status-warning))]">
                          {t('portal.devices.heavy')}
                        </span>
                      )}
                      {client.active !== null && (
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${client.active ? 'bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))]' : 'bg-secondary text-muted-foreground'}`}>
                          {client.active ? t('portal.devices.active') : t('portal.devices.idle')}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {passwordCard(show('wifi'))}

          {hasContact(providerContact) && (
            <section className={`modern-card mt-5 p-4 sm:p-5 ${show('help')}`} aria-labelledby="portal-contact-title">
              <p className="page-kicker">{t('portal.contact.kicker')}</p>
              <h2 id="portal-contact-title" className="section-heading">
                {providerContact.name ? t('portal.contact.titleNamed', { name: providerContact.name }) : t('portal.contact.title')}
              </h2>
              <div className="mt-4 flex flex-wrap gap-2">
                {whatsappHref(providerContact.whatsapp) && (
                  <a className="modern-button" href={whatsappHref(providerContact.whatsapp) as string} target="_blank" rel="noopener noreferrer">
                    <Icon name="chat" size={17} /> {t('portal.contact.whatsapp')}
                  </a>
                )}
                {providerContact.messenger && !initialPassword && (
                  <button type="button" className="modern-button" disabled={messengerBusy} onClick={() => void openMessenger()}>
                    <Icon name="chat" size={17} /> {t('portal.contact.messenger')}
                  </button>
                )}
                {telHref(providerContact.phone) && (
                  <a className="modern-button-secondary max-w-full" href={telHref(providerContact.phone) as string}>
                    <Icon name="phone" size={17} className="shrink-0" /> <span className="min-w-0 break-all">{providerContact.phone}</span>
                  </a>
                )}
                {mailtoHref(providerContact.email) && (
                  <a className="modern-button-secondary max-w-full" href={mailtoHref(providerContact.email) as string}>
                    <Icon name="document" size={17} className="shrink-0" /> <span className="min-w-0 break-all">{providerContact.email}</span>
                  </a>
                )}
              </div>
              {messengerFailed && (
                <p className="mt-3 text-sm text-destructive" role="alert">{t('portal.contact.messengerFailed')}</p>
              )}
              {providerContact.address && (
                <p className="mt-4 flex items-start gap-2 text-sm text-muted-foreground">
                  <Icon name="pin" size={16} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 wrap-break-word">{providerContact.address}</span>
                </p>
              )}
            </section>
          )}

      </div>
      <PortalTabBar tabs={tabs} active={tab} onChange={setWantedTab} />
    </main>
  )
}
