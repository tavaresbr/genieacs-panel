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
  displayName: string
  state: ResellerLinkState
  daysLate: number | null
  /** Em REAIS (decimal) ou nulo — ao contrário dos totais, que vêm em centavos. */
  openAmount: number | null
  dueDate: string | null
  monthsLeft: number | null
}

export type PortalReseller = {
  isReseller: boolean
  summary: { linkCount: number; lateCount: number; dueCents: number; paidCents: number }
  links: PortalResellerLink[]
}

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
