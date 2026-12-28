import type { TranslationKey } from '@/lib/i18n'

/**
 * Planos por cidade do formulário de cadastro (revenda/indicação).
 *
 * O servidor é quem manda: valida forma, limites e cidade duplicada. Aqui ficam
 * as contas que a tela faz antes de enviar e as frases de cada erro — dinheiro
 * sempre em centavos inteiros, sem passar por float.
 */

export const MAX_CITIES = 40
export const MAX_PLANS_PER_CITY = 30
export const MAX_CITY_NAME = 80
export const MAX_LABEL = 60
export const MAX_DESCRIPTION = 120
export const MAX_PRICE_CENTS = 1_000_000

/** Um plano escolhido para uma cidade, como o painel o guarda (`GET`/`PUT`). */
export interface CatalogPlan {
  planId: string
  label: string
  description: string
  priceCents: number
  discountCents: number
  featured: boolean
}
export interface CatalogCity { name: string; plans: CatalogPlan[] }
export interface PlanCatalog {
  cities: CatalogCity[]
  sgpPlans: { id: string; name: string }[]
  /** Só no PUT: planos antigos que saíram do SGP e foram descartados ao salvar. */
  dropped?: number
}

/** O que a página pública recebe (`signup.catalog`). */
export interface OfferPlan {
  id: string
  label: string
  description: string
  priceCents: number
  discountCents: number
  finalCents: number
  featured: boolean
}
export interface OfferCity { name: string; plans: OfferPlan[] }

/**
 * Cidade comparada sem caixa, sem acento e com espaços colapsados — a MESMA regra
 * do servidor (`normalizeCity`): "Canaã dos  Carajás" == "canaa dos carajas".
 */
export function normalizeCityName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** Reais digitados ("99,90", "1.234,5", "R$ 99.90") em centavos; nulo se inválido. Sem float. */
export function parseReaisToCents(input: string): number | null {
  const text = String(input ?? '').replace(/^\s*R\$\s*/i, '').trim()
  if (!text) return null
  let whole: string
  let fraction: string
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text) || /^\d+(,\d{1,2})?$/.test(text)) {
    const [w, f] = text.split(',')
    whole = w.replace(/\./g, '')
    fraction = f ?? ''
  } else if (/^\d+\.\d{1,2}$/.test(text)) {
    const [w, f] = text.split('.')
    whole = w
    fraction = f
  } else {
    return null
  }
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  if (!Number.isSafeInteger(cents) || cents > MAX_PRICE_CENTS) return null
  return cents
}

/** Centavos no campo (`9990` -> `99,90`). */
export function reaisInput(cents: number): string {
  const safe = Math.max(0, Math.trunc(Number.isFinite(cents) ? cents : 0))
  return `${Math.floor(safe / 100)},${String(safe % 100).padStart(2, '0')}`
}

export function finalCents(priceCents: number, discountCents: number): number {
  return Math.max(0, priceCents - Math.max(0, discountCents))
}

/** Centavos como moeda; o `Intl` está num `try` para uma moeda/locale ruim não derrubar a tela. */
export function formatBRL(cents: number, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale || 'pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
  } catch {
    return `R$ ${reaisInput(cents)}`
  }
}

// ---------------------------------------------------------------- painel (rascunho)

export interface DraftPlan {
  planId: string
  label: string
  description: string
  /** Em reais, como digitado. */
  price: string
  discount: string
  featured: boolean
}
export interface DraftCity { name: string; plans: DraftPlan[] }

export function toDraft(cities: readonly CatalogCity[]): DraftCity[] {
  return cities.map((city) => ({
    name: city.name,
    plans: city.plans.map((plan) => ({
      planId: plan.planId,
      label: plan.label,
      description: plan.description,
      price: reaisInput(plan.priceCents),
      discount: reaisInput(plan.discountCents),
      featured: plan.featured,
    })),
  }))
}

export interface PlanFieldErrors { label?: TranslationKey; price?: TranslationKey; discount?: TranslationKey }

export function planErrors(plan: DraftPlan): PlanFieldErrors {
  const errors: PlanFieldErrors = {}
  const label = plan.label.trim()
  if (!label || label.length > MAX_LABEL) errors.label = 'whatsapp.planCatalog.err.label'
  const price = parseReaisToCents(plan.price)
  if (price === null) errors.price = 'whatsapp.planCatalog.err.price'
  const discount = plan.discount.trim() === '' ? 0 : parseReaisToCents(plan.discount)
  if (discount === null) errors.discount = 'whatsapp.planCatalog.err.discount'
  else if (price !== null && discount > price) errors.discount = 'whatsapp.planCatalog.err.discountTooHigh'
  return errors
}

/** Erro do nome de uma cidade no rascunho (vazio, longo ou repetido). */
export function cityNameError(draft: readonly DraftCity[], index: number): TranslationKey | null {
  const name = draft[index]?.name.trim() ?? ''
  if (!name || name.length > MAX_CITY_NAME) return 'whatsapp.planCatalog.err.cityName'
  const key = normalizeCityName(name)
  if (draft.some((city, i) => i !== index && normalizeCityName(city.name) === key)) return 'whatsapp.planCatalog.err.cityDuplicate'
  return null
}

export function draftHasErrors(draft: readonly DraftCity[]): boolean {
  return draft.some((city, index) => cityNameError(draft, index) !== null || city.plans.some((plan) => Object.keys(planErrors(plan)).length > 0))
}

/** O corpo do PUT; nulo se algum campo está inválido. Um destaque por cidade. */
export function draftToPayload(draft: readonly DraftCity[]): { cities: CatalogCity[] } | null {
  if (draftHasErrors(draft)) return null
  return {
    cities: draft.map((city) => {
      let featuredSeen = false
      return {
        name: city.name.trim().replace(/\s+/g, ' '),
        plans: city.plans.map((plan) => {
          const priceCents = parseReaisToCents(plan.price) ?? 0
          const discountCents = plan.discount.trim() === '' ? 0 : parseReaisToCents(plan.discount) ?? 0
          const featured = plan.featured && !featuredSeen
          if (featured) featuredSeen = true
          return {
            planId: plan.planId,
            label: plan.label.trim(),
            description: plan.description.trim(),
            priceCents,
            discountCents,
            featured,
          }
        }),
      }
    }),
  }
}

/** Marca um plano como destaque e tira o das outras da mesma cidade. */
export function setFeatured(city: DraftCity, planId: string, featured: boolean): DraftCity {
  return { ...city, plans: city.plans.map((plan) => ({ ...plan, featured: featured && plan.planId === planId })) }
}

/** Copia as seleções de uma cidade para outra (a de destino é substituída). */
export function copyCityPlans(draft: readonly DraftCity[], from: number, to: number): DraftCity[] {
  const source = draft[from]
  if (!source || from === to || !draft[to]) return [...draft]
  return draft.map((city, index) => (index === to ? { ...city, plans: source.plans.map((plan) => ({ ...plan })) } : city))
}

/** Índice da primeira cidade com campo inválido (ou -1). */
export function firstInvalidCity(draft: readonly DraftCity[]): number {
  return draft.findIndex((city, index) => cityNameError(draft, index) !== null || city.plans.some((plan) => Object.keys(planErrors(plan)).length > 0))
}

/** A mesma foto do rascunho e do salvo? (`alterações não salvas`) */
export function draftSignature(draft: readonly DraftCity[]): string {
  return JSON.stringify(draft)
}

const SAVE_ERROR_KEYS = {
  invalid_catalog: 'whatsapp.planCatalog.error.invalid_catalog',
  duplicate_city: 'whatsapp.planCatalog.error.duplicate_city',
  invalid_plan: 'whatsapp.planCatalog.error.invalid_plan',
  invalid_price: 'whatsapp.planCatalog.error.invalid_price',
  sgp_unavailable: 'whatsapp.planCatalog.error.sgp_unavailable',
} as const

export function catalogSaveErrorKey(code: string | undefined): TranslationKey | null {
  return code && Object.hasOwn(SAVE_ERROR_KEYS, code) ? SAVE_ERROR_KEYS[code as keyof typeof SAVE_ERROR_KEYS] : null
}

// ---------------------------------------------------------------- formulário público

/** A cidade do catálogo que casa com a digitada (comparação normalizada); nula se não há. */
export function findOfferCity(cities: readonly OfferCity[], city: string): OfferCity | null {
  const key = normalizeCityName(city)
  if (!key) return null
  return cities.find((candidate) => normalizeCityName(candidate.name) === key) ?? null
}

const PLAN_SUBMIT_ERROR_KEYS = {
  city_not_served: 'portal.referral.error.cityNotServed',
  plan_not_available: 'portal.referral.error.planNotAvailable',
} as const

/** Erros do envio que dizem respeito à cidade/plano escolhidos. */
export function planSubmitErrorKey(code: string | undefined): TranslationKey | null {
  return code && Object.hasOwn(PLAN_SUBMIT_ERROR_KEYS, code) ? PLAN_SUBMIT_ERROR_KEYS[code as keyof typeof PLAN_SUBMIT_ERROR_KEYS] : null
}
