import type { TranslationKey } from '@/lib/i18n/dictionary'

/** O teto do comprovante, o mesmo do servidor: 10 MiB. */
export const PROOF_MAX_BYTES = 10 * 1024 * 1024

/** Os tipos aceitos: foto de PIX (JPEG/PNG/WebP) ou PDF. O servidor confere os bytes de novo. */
export const PROOF_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const

/** O valor do `accept` do campo de arquivo. */
export const PROOF_ACCEPT = PROOF_MIMES.join(',')

export interface ProofFileLike {
  type: string
  size: number
}

/** A chave da frase de erro de um arquivo recusado no cliente, ou `null` se serve. */
export function validateProofFile(file: ProofFileLike): TranslationKey | null {
  if (!(PROOF_MIMES as readonly string[]).includes(file.type)) return 'contacts.proof.error.unsupported_type'
  if (file.size <= 0) return 'contacts.proof.error.empty_file'
  if (file.size > PROOF_MAX_BYTES) return 'contacts.proof.error.file_too_large'
  return null
}

const API_CODE_KEY: Record<string, TranslationKey> = {
  empty_file: 'contacts.proof.error.empty_file',
  invalid_field: 'contacts.proof.error.invalid_field',
  file_too_large: 'contacts.proof.error.file_too_large',
  unsupported_type: 'contacts.proof.error.unsupported_type',
  proof_limit: 'contacts.proof.error.proof_limit',
  not_found: 'contacts.proof.error.not_found'
}

/** A frase traduzida de um `code` da API dos comprovantes, ou `null` para um código desconhecido (cai na frase da camada de API). */
export function proofApiErrorKey(code: string | null | undefined): TranslationKey | null {
  return (code && Object.hasOwn(API_CODE_KEY, code) ? API_CODE_KEY[code] : null) ?? null
}

export interface ProofMeta {
  contract?: string | null
  invoiceId?: string | null
  /** Em reais, número decimal. */
  amount?: number | null
  /** YYYY-MM-DD. */
  paidAt?: string | null
}

/** A query string do upload: só o que veio preenchido; o corpo é o arquivo cru. */
export function proofUploadQuery(fileName: string, meta: ProofMeta = {}): string {
  const params = new URLSearchParams()
  const name = fileName.trim().slice(0, 200)
  if (name) params.set('fileName', name)
  if (meta.contract) params.set('contract', meta.contract)
  if (meta.invoiceId) params.set('invoiceId', meta.invoiceId)
  if (typeof meta.amount === 'number' && Number.isFinite(meta.amount) && meta.amount > 0) params.set('amount', meta.amount.toFixed(2))
  if (meta.paidAt && /^\d{4}-\d{2}-\d{2}$/.test(meta.paidAt)) params.set('paidAt', meta.paidAt)
  const query = params.toString()
  return query ? `?${query}` : ''
}

/** Os mais novos primeiro (anexado por último), sem mexer na lista original. */
export function sortProofs<T extends { id: number; uploadedAt: string }>(proofs: readonly T[]): T[] {
  return [...proofs].sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || b.id - a.id)
}

/** Um tipo que o navegador pode abrir numa aba sem executar nada; qualquer outro vira `null`. */
export function safeProofMime(mime: string | null | undefined): string | null {
  return mime && (PROOF_MIMES as readonly string[]).includes(mime) ? mime : null
}
