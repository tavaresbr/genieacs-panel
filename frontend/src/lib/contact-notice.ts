import type { ContactNotice } from '@/lib/api'
import type { TranslationKey } from '@/lib/i18n/dictionary'

/** Limite do texto do aviso (o mesmo do servidor). */
export const NOTICE_MAX_LENGTH = 1000

/** O aviso ainda vale? `expiresAt` ('YYYY-MM-DD') vale até o fim do dia. */
export function noticeIsActive(notice: Pick<ContactNotice, 'expiresAt'> | null | undefined, today: string): boolean {
  if (!notice) return false
  return !notice.expiresAt || notice.expiresAt >= today
}

/** Hoje no relógio de quem usa, como 'YYYY-MM-DD'. */
export function todayIso(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * O pop-up abre quando há um aviso e ele ainda não foi mostrado para este
 * escopo (ficha ou conversa) nesta montagem. `shownScope` é o escopo (chave do
 * cliente ou id da conversa) para o qual já abriu; refetch não muda o escopo e
 * por isso não reabre, trocar de cliente/conversa reabre.
 */
export function shouldOpenNoticeModal(
  notice: Pick<ContactNotice, 'id'> | null | undefined,
  scope: string,
  shownScope: string | null
): boolean {
  return Boolean(notice) && shownScope !== scope
}

/** "tavares, maria", sem repetir quem leu mais de uma vez. */
export function readersText(reads: { by: string }[] | undefined): string {
  const names: string[] = []
  for (const r of reads ?? []) if (r.by && !names.includes(r.by)) names.push(r.by)
  return names.join(', ')
}

export interface NoticeFormValue {
  message: string
  showOnContact: boolean
  showOnChat: boolean
  expiresAt: string
}

export type NoticeFormError = 'required' | 'tooLong' | 'noTarget' | 'pastExpiry'

/** Confere o formulário antes de enviar; `null` = pode enviar. */
export function validateNoticeForm(v: NoticeFormValue, today: string): NoticeFormError | null {
  const text = v.message.trim()
  if (!text) return 'required'
  if (text.length > NOTICE_MAX_LENGTH) return 'tooLong'
  if (!v.showOnContact && !v.showOnChat) return 'noTarget'
  if (v.expiresAt && v.expiresAt < today) return 'pastExpiry'
  return null
}

const FORM_ERROR_KEY: Record<NoticeFormError, TranslationKey> = {
  required: 'contacts.notice.error.message_required',
  tooLong: 'contacts.notice.error.message_too_long',
  noTarget: 'contacts.notice.error.notice_no_target',
  pastExpiry: 'contacts.notice.error.invalid_expiry'
}

export function noticeFormErrorKey(error: NoticeFormError): TranslationKey {
  return FORM_ERROR_KEY[error]
}

const API_CODE_KEY: Record<string, TranslationKey> = {
  message_required: 'contacts.notice.error.message_required',
  message_too_long: 'contacts.notice.error.message_too_long',
  invalid_expiry: 'contacts.notice.error.invalid_expiry',
  notice_no_target: 'contacts.notice.error.notice_no_target'
}

/** A frase traduzida de um `code` da API do aviso, ou `null` se não for um que conhecemos. */
export function noticeApiErrorKey(code: string | null | undefined): TranslationKey | null {
  return (code && API_CODE_KEY[code]) || null
}

/** O corpo do PUT a partir do formulário. */
export function noticePayload(v: NoticeFormValue) {
  return {
    message: v.message.trim(),
    showOnContact: v.showOnContact,
    showOnChat: v.showOnChat,
    expiresAt: v.expiresAt || null
  }
}
