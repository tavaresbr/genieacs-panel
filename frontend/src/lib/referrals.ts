import type { ReferralStatus } from '@/lib/api'
import type { TranslationKey } from '@/lib/i18n'
import { parseAmountToCents } from '@/lib/utils'

/**
 * A indicação de provedores na tela (0106): o link, o selo de cada indicado e
 * o valor digitado no ajuste do console e na configuração do programa.
 *
 * Quem decide o dinheiro é o servidor — a recompensa, o abatimento na fatura
 * e o piso de R$ 5,00. Aqui só se lê e se formata.
 */

/** O mínimo de uma fatura com crédito: R$ 5,00, o mesmo do cupom. */
export const CREDIT_FLOOR_CENTS = 500

/** O maior ajuste manual e a maior recompensa: R$ 10.000,00 (o servidor confere). */
export const MAX_CREDIT_CENTS = 1_000_000

/**
 * O link de indicação: o que o servidor montou, ou — quando o deploy não sabe
 * o próprio endereço — o cadastro na origem desta página, com o código.
 */
export function referralLink(signupUrl: string | null | undefined, code: string | null | undefined, origin: string) {
  if (signupUrl) return signupUrl
  if (!code) return null
  const base = String(origin || '').replace(/\/+$/, '')
  return base ? `${base}/signup?ref=${encodeURIComponent(code)}` : null
}

/** O código que veio no link (`?ref=`), como o servidor o lê — ou nada. */
export function referralCodeFromQuery(valor: string | null | undefined) {
  const texto = String(valor ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return texto.length >= 4 && texto.length <= 16 ? texto : null
}

export const REFERRAL_STATUS_KEYS: Record<ReferralStatus, TranslationKey> = {
  pending: 'referrals.status.pending',
  credited: 'referrals.status.credited',
  canceled: 'referrals.status.canceled'
}

export function referralBadgeClass(status: ReferralStatus | string) {
  if (status === 'credited') return 'modern-badge-success'
  if (status === 'pending') return 'modern-badge-warning'
  return 'modern-badge'
}

/**
 * Um ajuste digitado em reais, com sinal: `-10,00` tira dez reais do saldo.
 * Nulo quando não dá para ler, quando é zero ou passa do teto.
 */
export function parseSignedAmountToCents(digitado: string): number | null {
  const texto = String(digitado ?? '').trim()
  const negativo = texto.startsWith('-')
  const centavos = parseAmountToCents(negativo ? texto.slice(1) : texto)
  if (centavos === null || centavos === 0 || centavos > MAX_CREDIT_CENTS) return null
  return negativo ? -centavos : centavos
}

/** A recompensa digitada na configuração: reais, de 0 (desliga) até o teto. */
export function parseRewardToCents(digitado: string): number | null {
  const texto = String(digitado ?? '').trim()
  if (!texto) return 0
  const centavos = parseAmountToCents(texto)
  if (centavos === null || centavos > MAX_CREDIT_CENTS) return null
  return centavos
}

/** O que a equipe pode fazer numa indicação do programa: confirmar o contrato ou conceder a mensalidade. */
export function referralActions(row: {
  status: string
  confirmedAt?: string | null
  rewardStatus?: string | null
  resellerId?: number | null
}): ('confirm' | 'grant')[] {
  if (!row.confirmedAt) {
    return row.status === 'new' || row.status === 'contacted' ? ['confirm'] : []
  }
  if (!row.resellerId && row.rewardStatus === 'due') return ['grant']
  return []
}

/** Reais digitados (`50,00`) em centavos; nulo se não der para ler. */
export function centsFromReais(digitado: string): number | null {
  return parseAmountToCents(digitado)
}

/** Centavos em reais para o campo (`5000` -> `50,00`). */
export function reaisFromCents(cents: number | null | undefined): string {
  return ((cents ?? 0) / 100).toFixed(2).replace('.', ',')
}

/** Porcentagem digitada (`5` ou `5,5`) em pontos-base (500, 550); nulo fora de 0 a 100. */
export function bpFromPercent(digitado: string): number | null {
  const texto = String(digitado ?? '').trim()
  if (!/^\d+([.,]\d+)?$/.test(texto)) return null
  // Porcentagem, não dinheiro: vírgula ou ponto valem como decimal.
  const percent = Number(texto.replace(/,/, '.'))
  if (!Number.isFinite(percent) || percent > 100) return null
  return Math.round(percent * 100)
}

/** Pontos-base em porcentagem para o campo (`550` -> `5,5`). */
export function percentFromBp(bp: number | null | undefined): string {
  return String(Math.round(bp ?? 0) / 100).replace('.', ',')
}

/** A revenda de um contato: a primeira que bate com QUALQUER contrato dele (ou nada). */
export function resellerForContracts<R extends { contract: string }>(
  contracts: readonly string[],
  resellers: readonly R[]
): R | null {
  const wanted = new Set(contracts.map(String))
  return resellers.find((r) => wanted.has(String(r.contract))) ?? null
}

/** O prazo digitado, em meses inteiros de 1 a 60; vazio ou fora disso, nulo. */
export function windowMonthsFromInput(digitado: string): number | null {
  const texto = String(digitado ?? '').trim()
  if (!/^\d+$/.test(texto)) return null
  const meses = Number(texto)
  return meses >= 1 && meses <= 60 ? meses : null
}

/** O que a tela faz com a resposta do acerto da revenda. */
export type ResellerPayOutcome =
  | { kind: 'paid'; paidCents: number }
  | { kind: 'changed'; dueCents: number | null }
  | { kind: 'error' }

/**
 * O servidor só paga se o devido ainda for o que a tela mostrou; senão recusa
 * com 409 `amount_changed` e o valor de agora, e nada foi pago.
 */
export function resellerPayOutcome(res: {
  success: boolean
  code?: string
  dueCents?: number | null
  data?: { paidCents: number } | null
}): ResellerPayOutcome {
  if (res.success) return { kind: 'paid', paidCents: Number(res.data?.paidCents ?? 0) }
  if (res.code === 'amount_changed') {
    return { kind: 'changed', dueCents: typeof res.dueCents === 'number' ? res.dueCents : null }
  }
  return { kind: 'error' }
}

/** Os campos do ajuste de uma revenda, lidos como no padrão do provedor; nulo se algum é inválido. */
export function resellerRatesFromInput(input: { bonus: string; commission: string; windowMonths: string }) {
  const bonusCents = centsFromReais(input.bonus)
  const commissionBp = bpFromPercent(input.commission)
  const windowMonths = windowMonthsFromInput(input.windowMonths)
  if (bonusCents === null || commissionBp === null || windowMonths === null) return null
  return { bonusCents, commissionBp, windowMonths }
}

/** A situação de um cliente da revenda, como o portal mostra (`GET /api/customer/reseller`). */
export type ResellerLinkState = 'ok' | 'late' | 'none' | 'ended'

export type PortalResellerLink = {
  id: number
  displayName: string
  state: ResellerLinkState
  daysLate: number | null
  /** Em REAIS (decimal) ou nulo — ao contrário dos totais, que vêm em centavos. */
  openAmount: number | null
  dueDate: string | null
  monthsLeft: number | null
  /** O botão "Lembrar cliente" aparece (há modelo e o limite de 7 dias não vale). */
  canRemind?: boolean
  /** Até quando o limite de 7 dias vale (ISO); nulo se não há lembrete recente. */
  nextRemindAt?: string | null
}

export type PortalResellerEntry = {
  id: number
  kind: 'bonus' | 'commission' | 'clawback'
  status: 'accrued' | 'held' | 'reversed' | 'paid'
  amountCents: number
  client: string
  createdAt: string
  paidAt: string | null
}

export type PortalReseller = {
  isReseller: boolean
  /** Primeiro nome da revenda (com a inicial do sobrenome). */
  name?: string
  /** O link de indicação dela; nulo sem endereço do portal ou sem segredo. */
  link?: string | null
  rates?: { bonusCents: number; commissionBp: number; windowMonths: number }
  statement?: PortalResellerEntry[]
  summary: { linkCount: number; lateCount: number; dueCents: number; paidCents: number; pendingCount?: number }
  /** Indicações que ainda não viraram cliente: só primeiro nome e situação. */
  pending?: PortalResellerPending[]
  links: PortalResellerLink[]
}

export type PortalResellerPending = { id: number; name: string; status: 'new' | 'contacted' | string; createdAt: string }

/** A chave do selo de situação. "Sem informação" (`none`) não é "em dia". */
export function resellerStateLabelKey(state: string): TranslationKey {
  if (state === 'late') return 'portal.reseller.state.late'
  if (state === 'ended') return 'portal.reseller.state.ended'
  if (state === 'ok') return 'portal.reseller.state.ok'
  return 'portal.reseller.state.none'
}

/** A chave de "restam N meses": singular, plural, ou "cumpridos" quando acabou. */
export function monthsLeftLabel(n: number): TranslationKey {
  if (!Number.isFinite(n) || n <= 0) return 'portal.reseller.monthsDone'
  return n === 1 ? 'portal.reseller.monthsLeftOne' : 'portal.reseller.monthsLeftMany'
}

const DAY_MS = 86_400_000

/** Quantos dias faltam para o próximo lembrete (arredonda para cima, no mínimo 1); nulo sem data válida ou já passada. */
export function daysUntilRemind(nextRemindAt: string | null | undefined, now: number = Date.now()): number | null {
  if (!nextRemindAt) return null
  const at = new Date(nextRemindAt).getTime()
  if (!Number.isFinite(at) || at <= now) return null
  return Math.max(1, Math.ceil((at - now) / DAY_MS))
}

/** "Próximo lembrete em N dias": a chave e as variáveis, ou nulo quando não há espera. */
export function nextRemindLabel(
  nextRemindAt: string | null | undefined,
  now: number = Date.now()
): { key: TranslationKey; vars: { days: number } } | null {
  const days = daysUntilRemind(nextRemindAt, now)
  if (days === null) return null
  return { key: days === 1 ? 'portal.reseller.nextRemindOne' : 'portal.reseller.nextRemindMany', vars: { days } }
}

/** A chave da mensagem de cada recusa do lembrete; código desconhecido cai na genérica. */
export function remindErrorKey(code: string | null | undefined): TranslationKey {
  switch (code) {
    case 'no_template': return 'portal.reseller.remindError.no_template'
    case 'not_late': return 'portal.reseller.remindError.not_late'
    case 'too_soon': return 'portal.reseller.remindError.too_soon'
    case 'dunning_recent': return 'portal.reseller.remindError.dunning_recent'
    case 'outside_hours': return 'portal.reseller.remindError.outside_hours'
    case 'cannot_send': return 'portal.reseller.remindError.cannot_send'
    case 'sgp_unavailable': return 'portal.reseller.remindError.sgp_unavailable'
    case 'link_not_found': return 'portal.reseller.remindError.link_not_found'
    default: return 'portal.reseller.remindError.generic'
  }
}

/** A linha depois do lembrete enviado: o botão some e o limite de 7 dias passa a valer. */
export function withReminderSent(link: PortalResellerLink, nextRemindAt: string | null): PortalResellerLink {
  return { ...link, canRemind: false, nextRemindAt }
}

/** Aplica o lembrete enviado (ou o limite que o servidor informou) ao vínculo certo. */
export function applyReminderSent(data: PortalReseller | null, linkId: number, nextRemindAt: string | null): PortalReseller | null {
  if (!data) return data
  return { ...data, links: data.links.map((l) => (l.id === linkId ? withReminderSent(l, nextRemindAt) : l)) }
}

/** O valor do `<select>` do modelo de lembrete: o id como texto, vazio para "sem modelo". */
export function reminderTemplateSelectValue(id: number | null | undefined): string {
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? String(id) : ''
}

/** De volta do `<select>`: o id, ou nulo para "sem modelo" (o servidor limpa). */
export function reminderTemplateFromSelect(value: string | null | undefined): number | null {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * O que o salvar manda de `reminderTemplateId`: nada quando a lista de modelos
 * ainda não carregou (ou falhou) ou o operador não mexeu no seletor (um id antigo, hoje inativo,
 * não pode travar o resto do salvar); o id novo, ou `null` para limpar, quando mexeu.
 */
export function reminderTemplatePayload(input: {
  selected: string
  initial: string
  templates: 'loading' | 'loaded' | 'failed'
}): { reminderTemplateId?: number | null } {
  if (input.templates !== 'loaded' || input.selected === input.initial) return {}
  return { reminderTemplateId: reminderTemplateFromSelect(input.selected) }
}

/** O pedido da fila vira o que o "Novo cliente" já sabe (nome, WhatsApp, endereço); vazio fica de fora. */
export function referralToInitial(row: {
  name: string
  phone: string
  neighborhood?: string | null
  address?: { zip: string | null; street: string | null; number: string | null; complement: string | null; city: string | null; state: string | null } | null
}) {
  const initial = {
    name: row.name,
    whatsappPhone: row.phone,
    zip: row.address?.zip ?? undefined,
    street: row.address?.street ?? undefined,
    number: row.address?.number ?? undefined,
    complement: row.address?.complement ?? undefined,
    district: row.neighborhood ?? undefined,
    city: row.address?.city ?? undefined,
    state: row.address?.state ?? undefined
  }
  return Object.fromEntries(Object.entries(initial).filter(([, value]) => value)) as Partial<typeof initial>
}

/** O contrato que confirma o pedido: só quando o cliente criado tem exatamente um; com zero ou vários, a equipe confirma à mão. */
export function contractToConfirm(contracts: { contract: string }[] | null | undefined): string | null {
  return contracts && contracts.length === 1 && contracts[0].contract ? contracts[0].contract : null
}

/** Uma célula de CSV: aspas dobradas e prefixo contra fórmula (`=`, `+`, `-`, `@`) quando abre em planilha. */
export function csvCell(value: string | number): string {
  const text = String(value ?? '')
  const isNumber = /^-?\d+([.,]\d+)?$/.test(text)
  const safe = !isNumber && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export type ResellerPeriod = 'all' | 'thisMonth' | 'lastMonth' | 'last3' | 'thisYear' | 'custom'

/** Os filtros do relatório da revenda; `all` / vazio não filtra. */
export type ResellerFilters = {
  period: ResellerPeriod
  /** `YYYY-MM-DD`, só com `period: 'custom'`. */
  from: string
  to: string
  kind: 'all' | PortalResellerEntry['kind']
  entryStatus: 'all' | PortalResellerEntry['status']
  clientState: 'all' | PortalResellerLink['state']
  query: string
}

export const EMPTY_RESELLER_FILTERS: ResellerFilters = {
  period: 'all', from: '', to: '', kind: 'all', entryStatus: 'all', clientState: 'all', query: '',
}

export function hasResellerFilters(f: ResellerFilters): boolean {
  return f.period !== 'all' || f.kind !== 'all' || f.entryStatus !== 'all' || f.clientState !== 'all' || f.query.trim() !== ''
}

/** Início (inclusive) e fim (exclusivo) do período, em milissegundos, no horário local; nulo = sem limite. */
export function resellerPeriodRange(f: Pick<ResellerFilters, 'period' | 'from' | 'to'>, now: Date = new Date()): { start: number | null; end: number | null } {
  const y = now.getFullYear()
  const m = now.getMonth()
  switch (f.period) {
    case 'thisMonth': return { start: new Date(y, m, 1).getTime(), end: new Date(y, m + 1, 1).getTime() }
    case 'lastMonth': return { start: new Date(y, m - 1, 1).getTime(), end: new Date(y, m, 1).getTime() }
    case 'last3': return { start: new Date(y, m - 2, 1).getTime(), end: new Date(y, m + 1, 1).getTime() }
    case 'thisYear': return { start: new Date(y, 0, 1).getTime(), end: new Date(y + 1, 0, 1).getTime() }
    case 'custom': {
      const parse = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`).getTime() : NaN)
      const start = parse(f.from)
      const end = parse(f.to)
      return { start: Number.isFinite(start) ? start : null, end: Number.isFinite(end) ? end + DAY_MS : null }
    }
    default: return { start: null, end: null }
  }
}

/** A data que conta para o período: quando foi pago, se foi; senão quando foi lançado. */
function entryReferenceTime(entry: PortalResellerEntry): number {
  return new Date(entry.status === 'paid' && entry.paidAt ? entry.paidAt : entry.createdAt).getTime()
}

const norm = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** O relatório da revenda já filtrado, com o resumo recalculado sobre o que sobrou. */
export function filterResellerReport(data: PortalReseller, f: ResellerFilters, now: Date = new Date()): PortalReseller {
  const { start, end } = resellerPeriodRange(f, now)
  const query = norm(f.query.trim())
  const matchesName = (name: string) => !query || norm(name).includes(query)
  const statement = (data.statement ?? []).filter((e) => {
    if (f.kind !== 'all' && e.kind !== f.kind) return false
    if (f.entryStatus !== 'all' && e.status !== f.entryStatus) return false
    if (!matchesName(e.client)) return false
    if (start === null && end === null) return true
    const at = entryReferenceTime(e)
    if (!Number.isFinite(at)) return false
    return (start === null || at >= start) && (end === null || at < end)
  })
  const links = data.links.filter((l) => (f.clientState === 'all' || l.state === f.clientState) && matchesName(l.displayName))
  const sum = (status: string) => statement.filter((e) => e.status === status).reduce((t, e) => t + e.amountCents, 0)
  return {
    ...data,
    statement,
    links,
    summary: {
      linkCount: links.length,
      lateCount: links.filter((l) => l.state === 'late').length,
      dueCents: sum('accrued'),
      paidCents: sum('paid'),
    },
  }
}

/** O CSV do relatório da revenda: os clientes vinculados e o extrato, com valores em reais (vírgula decimal). */
export function resellerCsv(
  data: PortalReseller,
  labels: {
    state: (state: string) => string
    kind: (kind: string) => string
    status: (status: string) => string
    header: string[]
    /** Cabeçalho da seção de clientes: cliente, situação, vencimento, dias em atraso. */
    clientHeader: string[]
    /** Título, data, filtro ativo e totais no topo do arquivo (opcional). */
    report?: { title: string; generated: string; filter: string; tiles: string[]; noEntries: string }
  },
  formatDate: (iso: string) => string
): string {
  const reais = (cents: number) => (cents / 100).toFixed(2).replace('.', ',')
  const lines: string[] = []
  const report = labels.report
  if (report) {
    lines.push(csvCell(report.title), csvCell(report.generated))
    if (report.filter) lines.push(csvCell(report.filter))
    const s = data.summary
    const values = [s?.linkCount ?? data.links.length, s?.lateCount ?? 0, reais(s?.dueCents ?? 0), reais(s?.paidCents ?? 0)]
    report.tiles.forEach((tile, i) => lines.push([tile, values[i]].map(csvCell).join(';')))
    lines.push('')
  }
  lines.push(labels.clientHeader.map(csvCell).join(';'))
  for (const link of data.links) {
    lines.push([
      link.displayName, labels.state(link.state), link.dueDate ? formatDate(link.dueDate) : '', link.daysLate || 0,
    ].map(csvCell).join(';'))
  }
  lines.push('')
  lines.push(labels.header.map(csvCell).join(';'))
  if (report && !(data.statement ?? []).length) lines.push(csvCell(report.noEntries))
  for (const entry of data.statement ?? []) {
    lines.push([
      entry.client, labels.kind(entry.kind), labels.status(entry.status), reais(entry.amountCents), formatDate(entry.createdAt),
    ].map(csvCell).join(';'))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}
