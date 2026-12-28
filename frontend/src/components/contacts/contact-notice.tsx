'use client'

import { useRef, useState, type FormEvent } from 'react'
import { contactsAPI, type ContactNotice } from '@/lib/api'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'
import { failureText } from '@/lib/failure-message'
import { useDialogFocus } from '@/lib/use-dialog-focus'
import {
  NOTICE_MAX_LENGTH, noticeApiErrorKey, noticeFormErrorKey, noticePayload, readersText, todayIso, validateNoticeForm
} from '@/lib/contact-notice'

/**
 * O aviso fixo de um cliente: o recado que o operador deixa e que o painel faz
 * ler ao abrir a ficha ou a conversa. Três peças, usadas pela ficha e pela
 * conversa do WhatsApp: o pop-up obrigatório, a faixa e o formulário.
 *
 * O texto é do operador e só é mostrado como texto (React escapa; nunca HTML) e
 * nunca vai para log/console.
 */

/** "Escrito por X em DATA · vale até DATA · aparece na ficha", para o pop-up e a faixa. */
function useNoticeMeta() {
  const { t, formatDate } = useTranslation()
  return (notice: ContactNotice, withWhere: boolean) => {
    const parts = [t('contacts.notice.writtenBy', { name: notice.updatedBy || notice.createdBy, date: formatDate(notice.updatedAt || notice.createdAt) })]
    if (notice.expiresAt) parts.push(t('contacts.notice.validUntil', { date: formatDate(notice.expiresAt) }))
    if (withWhere) {
      parts.push(t(notice.showOnContact && notice.showOnChat ? 'contacts.notice.showsBoth'
        : notice.showOnChat ? 'contacts.notice.showsChat' : 'contacts.notice.showsContact'))
    }
    return parts.join(' · ')
  }
}

/** O botão do cabeçalho: âmbar com bolinha quando há aviso, neutro quando não há. */
export function ContactNoticeButton({ hasNotice, onClick }: { hasNotice: boolean; onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      className={hasNotice
        ? 'modern-button-secondary border-amber-500/60 bg-amber-500/10 text-amber-700 dark:text-amber-300'
        : 'modern-button-secondary'}
      data-testid="contact-notice-button"
      onClick={onClick}
    >
      {hasNotice
        ? <span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />
        : <Icon name="warning" size={16} />}
      {t('contacts.notice.button')}
    </button>
  )
}

/** A faixa âmbar com o aviso; `role="note"`. */
export function ContactNoticeBanner({ notice, onEdit, className = '' }: { notice: ContactNotice; onEdit?: () => void; className?: string }) {
  const { t } = useTranslation()
  const meta = useNoticeMeta()
  const readers = readersText(notice.reads)
  return (
    <div
      role="note"
      data-testid="contact-notice-banner"
      className={`flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-3 ${className}`}
    >
      <Icon name="warning" size={20} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-amber-700 dark:text-amber-300">{t('contacts.notice.bannerTitle')}</p>
        <p className="mt-0.5 whitespace-pre-wrap wrap-break-word text-sm text-foreground">{notice.message}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {meta(notice, true)}
          {readers && <> · {t('contacts.notice.readBy', { names: readers })}</>}
        </p>
      </div>
      {onEdit && (
        <button type="button" className="modern-button-secondary shrink-0" onClick={onEdit}>
          {t('contacts.notice.edit')}
        </button>
      )}
    </div>
  )
}

/**
 * O pop-up obrigatório. Não fecha com Esc nem clique fora: só com "Li e entendi".
 * `onRead` recebe o aviso com a leitura já registrada; `onResolved` avisa que o
 * aviso foi apagado como resolvido.
 */
export function ContactNoticeModal({ notice, contactKey, subtitle, onRead, onResolved }: {
  notice: ContactNotice
  contactKey: string
  subtitle?: string
  onRead: (notice: ContactNotice | null) => void
  onResolved: () => void
}) {
  const { t } = useTranslation()
  const { can } = useAuth()
  const toast = useToast()
  const meta = useNoticeMeta()
  const ref = useRef<HTMLDivElement>(null)
  const [resolve, setResolve] = useState(false)
  const [busy, setBusy] = useState(false)
  const canEdit = can('contacts.edit')
  useDialogFocus(ref, '[data-autofocus]')

  const confirm = async () => {
    setBusy(true)
    try {
      if (resolve && canEdit) {
        const res = await contactsAPI.deleteNotice(contactKey, true)
        if (!res.success) { toast.error(failureText(t('contacts.notice.resolveFailed'), res)); return }
        toast.success(t('contacts.notice.resolved'))
        onResolved()
        return
      }
      // Sem permissão de ler contatos não há onde registrar a leitura: só fecha.
      if (!can('contacts.read')) { onRead(null); return }
      const res = await contactsAPI.readNotice(contactKey)
      if (!res.success) { toast.error(failureText(t('contacts.notice.readFailed'), res)); return }
      onRead(res.data?.notice ?? null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" role="alertdialog" aria-modal="true" aria-labelledby="contact-notice-title" aria-describedby="contact-notice-message" data-testid="contact-notice-modal">
      <div ref={ref} className="modal-panel modern-card max-w-xl overflow-hidden p-0">
        <div className="flex items-center gap-3 border-b border-amber-500/40 bg-amber-500/15 px-5 py-4">
          <Icon name="warning" size={28} className="shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0">
            <h2 id="contact-notice-title" className="text-lg font-semibold text-amber-700 dark:text-amber-300">{t('contacts.notice.title')}</h2>
            {subtitle && <p className="truncate text-sm text-muted-foreground">{subtitle}</p>}
          </div>
        </div>
        <div className="space-y-3 px-5 py-4">
          <p id="contact-notice-message" className="whitespace-pre-wrap wrap-break-word rounded-md border border-border bg-muted/40 p-4 text-lg leading-relaxed text-foreground">
            {notice.message}
          </p>
          <p className="text-xs text-muted-foreground">{meta(notice, false)}</p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4">
          {canEdit ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={resolve} disabled={busy} onChange={(e) => setResolve(e.target.checked)} />
              <span>
                {t('contacts.notice.resolvedLabel')}
                {resolve && <span className="block text-xs text-amber-700 dark:text-amber-300">{t('contacts.notice.resolvedHint')}</span>}
              </span>
            </label>
          ) : <span />}
          <button type="button" data-autofocus className="modern-button" disabled={busy} onClick={() => void confirm()}>
            {resolve && canEdit ? t('contacts.notice.resolveConfirm') : t('contacts.notice.ack')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** O formulário de escrever (ou editar) o aviso, em modal. */
export function ContactNoticeForm({ contactKey, notice, onSaved, onDeleted, onClose }: {
  contactKey: string
  notice: ContactNotice | null
  onSaved: (notice: ContactNotice) => void
  onDeleted: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const ref = useRef<HTMLFormElement>(null)
  const today = todayIso()
  const [message, setMessage] = useState(notice?.message ?? '')
  const [showOnContact, setShowOnContact] = useState(notice?.showOnContact ?? true)
  const [showOnChat, setShowOnChat] = useState(notice?.showOnChat ?? true)
  const [expiresAt, setExpiresAt] = useState(notice?.expiresAt ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useDialogFocus(ref, '#contact-notice-text')

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const value = { message, showOnContact, showOnChat, expiresAt }
    const invalid = validateNoticeForm(value, today)
    if (invalid) { setError(t(noticeFormErrorKey(invalid))); return }
    setError(null)
    setBusy(true)
    try {
      const res = await contactsAPI.saveNotice(contactKey, noticePayload(value))
      if (!res.success || !res.data) {
        const key = noticeApiErrorKey(res.code)
        if (key) setError(t(key))
        else toast.error(failureText(t('contacts.notice.saveFailed'), res))
        return
      }
      toast.success(t('contacts.notice.saved'))
      onSaved(res.data.notice)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!await confirmDialog(t('contacts.notice.deleteConfirm'), { danger: true })) return
    setBusy(true)
    try {
      const res = await contactsAPI.deleteNotice(contactKey)
      if (!res.success) { toast.error(failureText(t('contacts.notice.deleteFailed'), res)); return }
      toast.success(t('contacts.notice.deleted'))
      onDeleted()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="contact-notice-form-title" data-testid="contact-notice-form">
      <form ref={ref} onSubmit={(e) => void submit(e)} className="modal-panel modern-card max-w-xl space-y-4 p-5 sm:p-6">
        <div className="space-y-4">
          <div>
            <h2 id="contact-notice-form-title" className="section-heading mb-1">{t('contacts.notice.formTitle')}</h2>
            <p className="section-description">{t('contacts.notice.formIntro')}</p>
          </div>
          <fieldset className="space-y-2">
            <legend className="field-label">{t('contacts.notice.where')}</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={showOnContact} onChange={(e) => setShowOnContact(e.target.checked)} />
              {t('contacts.notice.onContact')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={showOnChat} onChange={(e) => setShowOnChat(e.target.checked)} />
              {t('contacts.notice.onChat')}
            </label>
          </fieldset>
          <div>
            <label className="field-label" htmlFor="contact-notice-text">{t('contacts.notice.message')}</label>
            <textarea
              id="contact-notice-text"
              className="modern-input min-h-32"
              maxLength={NOTICE_MAX_LENGTH}
              value={message}
              placeholder={t('contacts.notice.messagePlaceholder')}
              onChange={(e) => setMessage(e.target.value)}
            />
            <p className="mt-1 text-right text-xs text-muted-foreground">{t('contacts.notice.counter', { count: message.length, max: NOTICE_MAX_LENGTH })}</p>
          </div>
          <div>
            <label className="field-label" htmlFor="contact-notice-expires">{t('contacts.notice.expires')}</label>
            <input
              id="contact-notice-expires" type="date" className="modern-input max-w-48"
              min={today} value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)}
            />
            <p className="mt-1 text-xs text-muted-foreground">{t('contacts.notice.expiresHint')}</p>
          </div>
          {error && <p className="text-sm text-[hsl(var(--status-danger))]" role="alert">{error}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {notice
              ? <button type="button" className="modern-button-danger" disabled={busy} onClick={() => void remove()}>{t('contacts.notice.delete')}</button>
              : <span />}
            <div className="flex gap-2">
              <button type="button" className="modern-button-secondary" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
              <button type="submit" className="modern-button" disabled={busy}>{t('contacts.notice.save')}</button>
            </div>
          </div>
        </div>
      </form>
    </div>
  )
}
