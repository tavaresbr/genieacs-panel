/**
 * As peças puras do cadastro completo de um provedor pelo console: o CNPJ
 * conferido antes de gastar a consulta, o subdomínio sugerido pelo nome e o
 * corpo que vai para `POST /platform/tenants`. Fora do componente para os
 * testes fixarem sem React.
 */
import type { TenantBilling } from '@/lib/api'

export const onlyDigits = (value: string) => String(value ?? '').replace(/\D/g, '')

/** A máscara do CNPJ enquanto se digita: 12.345.678/0001-99. */
export function maskCnpj(value: string): string {
  const d = onlyDigits(value).slice(0, 14)
  return [
    d.slice(0, 2),
    d.length > 2 ? `.${d.slice(2, 5)}` : '',
    d.length > 5 ? `.${d.slice(5, 8)}` : '',
    d.length > 8 ? `/${d.slice(8, 12)}` : '',
    d.length > 12 ? `-${d.slice(12)}` : ''
  ].join('')
}

/**
 * Os dígitos verificadores do CNPJ. A regra de verdade é a do servidor
 * (`backend/src/utils/taxId.js`); esta só evita a consulta de um número que
 * já se sabe errado.
 */
export function isValidCnpj(value: string): boolean {
  const d = onlyDigits(value)
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false
  const digito = (tamanho: number) => {
    let soma = 0
    let peso = tamanho - 7
    for (let i = 0; i < tamanho; i += 1) {
      soma += Number(d[i]) * peso
      peso = peso === 2 ? 9 : peso - 1
    }
    const resto = soma % 11
    return resto < 2 ? 0 : 11 - resto
  }
  return digito(12) === Number(d[12]) && digito(13) === Number(d[13])
}

/** O nome do provedor como subdomínio: minúsculas, sem acento, hífens. */
export function slugFromName(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/, '')
}

/**
 * O nome do painel que a Receita sugere: o nome fantasia e, sem ele, a razão
 * social sem o tipo societário no fim (LTDA, ME, EIRELI, S.A.).
 */
export function suggestedName(dados: { tradeName?: string | null; legalName?: string | null }): string {
  const fantasia = String(dados.tradeName ?? '').trim()
  if (fantasia) return fantasia.slice(0, 128)
  return String(dados.legalName ?? '')
    .trim()
    .replace(/[\s,-]+(LTDA|ME|EPP|EIRELI|MEI|S\.?\s?A\.?|S\/A)\.?$/i, '')
    .replace(/[\s,-]+(LTDA|ME|EPP|EIRELI)\.?$/i, '')
    .trim()
    .slice(0, 128)
}

export const BILLING_KEYS = [
  'legalName', 'taxId', 'stateRegistration', 'postalCode', 'addressLine', 'addressNumber',
  'addressExtra', 'district', 'city', 'state', 'email', 'phone'
] as const satisfies ReadonlyArray<keyof TenantBilling>

export type RegistrationForm = Record<(typeof BILLING_KEYS)[number], string>

export const emptyRegistration = (): RegistrationForm =>
  Object.fromEntries(BILLING_KEYS.map((chave) => [chave, ''])) as RegistrationForm

/**
 * O cadastro fiscal que vai no corpo: só o que foi preenchido, com CNPJ e CEP
 * em dígitos. `undefined` quando não há nada — o provedor nasce sem cadastro,
 * como no formulário rápido.
 */
export function billingPayload(form: RegistrationForm): Partial<Record<keyof TenantBilling, string>> | undefined {
  const saida: Partial<Record<keyof TenantBilling, string>> = {}
  for (const chave of BILLING_KEYS) {
    let valor = String(form[chave] ?? '').trim()
    if (chave === 'taxId' || chave === 'postalCode') valor = onlyDigits(valor)
    if (chave === 'state') valor = valor.toUpperCase()
    if (valor) saida[chave] = valor
  }
  return Object.keys(saida).length ? saida : undefined
}

export interface BillingChange {
  key: (typeof BILLING_KEYS)[number]
  from: string
  to: string
}

/**
 * O que atualizar o cadastro de um provedor que já existe mudaria: os campos
 * preenchidos no formulário que diferem do que está gravado. Campo vazio no
 * formulário não entra — atualizar pelo CNPJ completa e corrige, não apaga.
 */
export function billingChanges(
  form: RegistrationForm,
  current: Partial<Record<keyof TenantBilling, string | null>> | null | undefined
): BillingChange[] {
  const novo = billingPayload(form) ?? {}
  const saida: BillingChange[] = []
  for (const key of BILLING_KEYS) {
    const to = novo[key]
    if (!to) continue
    const from = String(current?.[key] ?? '').trim()
    if (from !== to) saida.push({ key, from, to })
  }
  return saida
}

/** A máscara do CEP enquanto se digita: 65000-000. */
export function maskCep(value: string): string {
  const d = onlyDigits(value).slice(0, 8)
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d
}

/** O que um CEP sabe dizer: número e complemento não são dele, e ficam. */
export const CEP_FIELDS = ['addressLine', 'district', 'city', 'state'] as const

/**
 * O formulário com o endereço do CEP por cima. Só o que a consulta trouxe
 * substitui: o CEP geral de uma cidade pequena vem sem rua nem bairro, e não
 * pode apagar o que já estava digitado.
 */
export function withCepAddress(
  form: RegistrationForm,
  dados: Partial<Record<(typeof CEP_FIELDS)[number], string | null>>
): RegistrationForm {
  const novo = { ...form }
  for (const chave of CEP_FIELDS) {
    const valor = String(dados[chave] ?? '').trim()
    if (valor) novo[chave] = valor
  }
  return novo
}
