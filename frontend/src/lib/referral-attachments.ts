import type { TranslationKey } from '@/lib/i18n'

/**
 * Anexos do cadastro completo da página de indicação (pública): frente e verso
 * do documento e o comprovante de endereço. O servidor decide tudo (tipo pelos
 * bytes, tamanho, vínculo ao link); aqui só ficam os formatos, as frases de
 * cada erro e as contas que a página faz antes de enviar.
 */
export const ATTACHMENT_KINDS = ['doc_front', 'doc_back', 'address_proof'] as const
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]

/** O teto do servidor (8 MB); acima disso nem se tenta enviar. */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
/** Imagem maior que isso é reduzida no navegador antes do envio. */
export const RESIZE_THRESHOLD_BYTES = 1.5 * 1024 * 1024
export const RESIZE_MAX_SIDE = 2000
export const RESIZE_JPEG_QUALITY = 0.85

export const ATTACHMENT_LABEL_KEYS: Record<AttachmentKind, TranslationKey> = {
  doc_front: 'portal.referral.attach.docFront',
  doc_back: 'portal.referral.attach.docBack',
  address_proof: 'portal.referral.attach.addressProof',
}

/** Erros do `POST /attachments` e a frase de cada um. */
export const ATTACHMENT_ERROR_KEYS = {
  attachment_too_large: 'portal.referral.attach.error.tooLarge',
  attachment_bad_type: 'portal.referral.attach.error.badType',
  attachment_empty: 'portal.referral.attach.error.empty',
  attachments_limit: 'portal.referral.attach.error.limit',
  upload_busy: 'portal.referral.attach.error.busy',
  rate_limited: 'portal.referral.attach.error.rateLimited',
  invalid_link: 'portal.referral.attach.error.invalidLink',
} as const

export function attachmentErrorKey(code: string | undefined): (typeof ATTACHMENT_ERROR_KEYS)[keyof typeof ATTACHMENT_ERROR_KEYS] | 'portal.referral.attach.error.generic' {
  return (code && Object.hasOwn(ATTACHMENT_ERROR_KEYS, code)
    ? ATTACHMENT_ERROR_KEYS[code as keyof typeof ATTACHMENT_ERROR_KEYS]
    : 'portal.referral.attach.error.generic')
}

/** Erros do envio final que dizem respeito aos anexos. */
export const SUBMIT_ATTACHMENT_ERROR_KEYS = {
  attachments_required: 'portal.referral.attach.error.required',
  invalid_attachment: 'portal.referral.attach.error.invalidAttachment',
} as const

export function submitAttachmentErrorKey(code: string | undefined) {
  return code && Object.hasOwn(SUBMIT_ATTACHMENT_ERROR_KEYS, code)
    ? SUBMIT_ATTACHMENT_ERROR_KEYS[code as keyof typeof SUBMIT_ATTACHMENT_ERROR_KEYS]
    : null
}

/** Um anexo já no servidor: o id que o envio final referencia e o que a tela mostra. */
export interface UploadedAttachment {
  /** A referência opaca que o envio final manda (não é o id da linha). */
  ref: string
  fileName: string
  size: number
  mime: string
  /** Quando subiu (ms): o servidor apaga o que não foi vinculado em 2 h. */
  uploadedAt: number
}

export type AttachmentSlots = Record<AttachmentKind, UploadedAttachment | null>
export const EMPTY_ATTACHMENT_SLOTS: AttachmentSlots = { doc_front: null, doc_back: null, address_proof: null }

export function missingAttachment(slots: AttachmentSlots): AttachmentKind | null {
  return ATTACHMENT_KINDS.find((kind) => !slots[kind]) ?? null
}

/** O corpo do envio final: `{ docFront, docBack, addressProof }`, ou nada enquanto faltar algum. */
export function attachmentIds(slots: AttachmentSlots) {
  const { doc_front: docFront, doc_back: docBack, address_proof: addressProof } = slots
  return docFront && docBack && addressProof
    ? { docFront: docFront.ref, docBack: docBack.ref, addressProof: addressProof.ref }
    : null
}

/** O nome no cabeçalho `X-File-Name`: codificado (o servidor decodifica), cabendo em 255. */
export function headerFileName(name: string): string {
  let text = name.trim()
  let encoded = encodeURIComponent(text)
  while (encoded.length > 255 && text.length > 0) {
    text = text.slice(0, -1)
    encoded = encodeURIComponent(text)
  }
  return encoded
}

/** Depois de quanto tempo o campo avisa que o anexo está perto de expirar (o servidor apaga em 2 h). */
export const ATTACHMENT_EXPIRY_WARN_MS = 100 * 60 * 1000
/** Imagem acima disso (pixels) não é decodificada no navegador: segue o original. */
export const MAX_DECODE_PIXELS = 40_000_000

/** O novo nome de uma imagem reduzida: a mesma base, extensão .jpg. */
export function resizedFileName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '') || 'foto'
  return `${base}.jpg`
}

/** As medidas da imagem reduzida: o lado maior no máximo `maxSide`, sem ampliar. */
export function fitWithin(width: number, height: number, maxSide = RESIZE_MAX_SIDE) {
  const largest = Math.max(width, height)
  if (!(largest > maxSide)) return { width, height }
  const scale = maxSide / largest
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** Só imagem acima do limite é reduzida (PDF e imagem pequena vão como estão). */
export function shouldResize(file: { type: string; size: number }): boolean {
  return file.type.startsWith('image/') && file.size > RESIZE_THRESHOLD_BYTES
}

/** Os dígitos do CEP (no máximo 8) e a máscara 00000-000. */
export function cepDigits(value: string): string {
  return String(value ?? '').replace(/\D/g, '').slice(0, 8)
}
export function maskCep(value: string): string {
  const digits = cepDigits(value)
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits
}

/** `GET /cep/:cep` → `data`. */
export interface CepAddress {
  postalCode: string
  addressLine: string
  district: string
  city: string
  state: string
}

/**
 * O link da revenda aberto no modo de cadastro completo: o mesmo link (que já
 * tem `?t=`) com `cadastro=1`. Nulo quando não há link ou ele não é uma URL.
 */
export function registerClientLink(link: string | null | undefined): string | null {
  if (!link) return null
  try {
    const url = new URL(link)
    url.searchParams.set('cadastro', '1')
    return url.toString()
  } catch {
    return null
  }
}
