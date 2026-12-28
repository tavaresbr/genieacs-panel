import { useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'
import { getActiveLocale } from '@/lib/i18n'
import { formatFileSize } from '@/lib/firmware'
import {
  ATTACHMENT_EXPIRY_WARN_MS,
  ATTACHMENT_LABEL_KEYS,
  MAX_DECODE_PIXELS,
  MAX_ATTACHMENT_BYTES,
  RESIZE_JPEG_QUALITY,
  RESIZE_MAX_SIDE,
  attachmentErrorKey,
  fitWithin,
  headerFileName,
  resizedFileName,
  shouldResize,
  type AttachmentKind,
  type UploadedAttachment,
} from '@/lib/referral-attachments'

/** As medidas da imagem sem decodificá-la inteira; nulo se o navegador não consegue ler. */
function imageSize(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    const done = (size: { width: number; height: number } | null) => {
      URL.revokeObjectURL(url)
      resolve(size)
    }
    image.onload = () => done(image.naturalWidth > 0 && image.naturalHeight > 0 ? { width: image.naturalWidth, height: image.naturalHeight } : null)
    image.onerror = () => done(null)
    image.src = url
  })
}

/**
 * Reduz uma foto grande no navegador (lado maior 2000 px, JPEG 0,85). Lê as
 * medidas antes e já decodifica na escala final; se a imagem for gigante
 * (> ~40 MP) ou a leitura falhar, devolve o arquivo como veio: o servidor é
 * quem diz se o tipo serve.
 */
export async function shrinkImage(file: File): Promise<File> {
  if (!shouldResize(file)) return file
  try {
    const size = await imageSize(file)
    if (!size || size.width * size.height > MAX_DECODE_PIXELS) return file
    const { width, height } = fitWithin(size.width, size.height, RESIZE_MAX_SIDE)
    const bitmap = await createImageBitmap(file, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
    const canvas = window.document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) {
      bitmap.close?.()
      return file
    }
    // Fundo branco: PNG/WebP com transparência não pode virar preto no JPEG.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close?.()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', RESIZE_JPEG_QUALITY))
    if (!blob || blob.size >= file.size) return file
    return new File([blob], resizedFileName(file.name), { type: 'image/jpeg' })
  } catch {
    return file
  }
}

type UploadResult = { ok: true; attachment: UploadedAttachment } | { ok: false; code?: string; network?: boolean; aborted?: boolean }

export const UPLOAD_TIMEOUT_MS = 60_000

/** `POST /api/customer/referral/attachments`: o arquivo cru no corpo, sem sessão; 60 s e cancelável. */
export async function uploadReferralAttachment(token: string, kind: AttachmentKind, file: File, controller: AbortController): Promise<UploadResult> {
  const query = new URLSearchParams()
  if (token) query.set('t', token)
  query.set('kind', kind)
  let timedOut = false
  const timer = window.setTimeout(() => { timedOut = true; controller.abort() }, UPLOAD_TIMEOUT_MS)
  try {
    const response = await fetch(`/api/customer/referral/attachments?${query.toString()}`, {
      method: 'POST',
      credentials: 'same-origin',
      signal: controller.signal,
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'Accept-Language': getActiveLocale(),
        'X-File-Name': headerFileName(file.name),
      },
      body: file,
    })
    const contentType = response.headers.get('content-type') || ''
    const result = contentType.includes('application/json') ? await response.json() : {}
    if (response.ok && result?.success && result.data && typeof result.data.ref === 'string' && result.data.ref) {
      return { ok: true, attachment: { ref: result.data.ref, fileName: file.name, size: file.size, mime: file.type, uploadedAt: Date.now() } }
    }
    return { ok: false, code: typeof result?.code === 'string' ? result.code : response.status === 413 ? 'attachment_too_large' : undefined }
  } catch {
    return timedOut ? { ok: false, network: true } : controller.signal.aborted ? { ok: false, aborted: true } : { ok: false, network: true }
  } finally {
    window.clearTimeout(timer)
  }
}

/**
 * Um campo de anexo do cadastro: botão grande (no celular abre câmera/galeria),
 * envio na hora, miniatura ou ícone, "Trocar" e "Remover" e o erro do próprio
 * campo. O id devolvido sobe para a página por `onChange`. Sem toast: a página
 * é pública e não tem o provedor do painel.
 */
export function ReferralAttachmentField({ kind, token, value, onChange, onBusyChange }: {
  kind: AttachmentKind
  token: string
  value: UploadedAttachment | null
  onChange: (value: UploadedAttachment | null) => void
  onBusyChange: (busy: boolean) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const errorId = `${id}-error`
  const inputId = `referral-attachment-${kind}`
  const input = useRef<HTMLInputElement>(null)
  const replaceButton = useRef<HTMLButtonElement>(null)
  const run = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const focusAfter = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationKey | null>(null)
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const preview = useRef<string | null>(null)

  const setPreview = (url: string | null) => {
    if (preview.current) URL.revokeObjectURL(preview.current)
    preview.current = url
    setPreviewUrl(url)
  }

  // A página limpou o campo (anexo recusado): a miniatura vai junto.
  useEffect(() => {
    if (!value && preview.current) setPreview(null)
    if (!value) setNotice('')
  }, [value])
  useEffect(() => () => {
    run.current += 1
    controller.current?.abort()
    if (preview.current) URL.revokeObjectURL(preview.current)
  }, [])
  // Depois do envio o foco volta para "Trocar" (o botão que o envio escondeu).
  useEffect(() => {
    if (value && !busy && focusAfter.current) {
      focusAfter.current = false
      replaceButton.current?.focus()
    }
  }, [value, busy])
  // O servidor apaga em 2 h o que não foi vinculado: avisa antes.
  useEffect(() => {
    if (!value) return
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [value])
  const expiring = Boolean(value && now - value.uploadedAt >= ATTACHMENT_EXPIRY_WARN_MS)

  const finish = (ticket: number) => {
    if (ticket !== run.current) return false
    controller.current = null
    setBusy(false)
    onBusyChange(false)
    return true
  }

  const pick = async (original: File | null) => {
    if (!original) return
    const ticket = ++run.current
    controller.current?.abort()
    setError(null)
    setNotice('')
    if (original.size === 0) {
      setError('portal.referral.attach.error.empty')
      return
    }
    const abort = new AbortController()
    controller.current = abort
    setBusy(true)
    onBusyChange(true)
    const file = await shrinkImage(original)
    if (ticket !== run.current) return
    if (file.size > MAX_ATTACHMENT_BYTES) {
      if (finish(ticket)) setError('portal.referral.attach.error.tooLarge')
      return
    }
    const result = await uploadReferralAttachment(token, kind, file, abort)
    if (!finish(ticket)) return
    if (result.ok) {
      setPreview(file.type.startsWith('image/') ? URL.createObjectURL(file) : null)
      focusAfter.current = true
      setNow(Date.now())
      setNotice(t('portal.referral.attach.uploaded', { nome: t(ATTACHMENT_LABEL_KEYS[kind]) }))
      onChange(result.attachment)
    } else if (result.network) {
      setError('portal.referral.attach.error.network')
    } else if (!result.aborted) {
      setError(attachmentErrorKey(result.code))
    }
  }

  const cancel = () => {
    run.current += 1
    controller.current?.abort()
    controller.current = null
    setBusy(false)
    onBusyChange(false)
    input.current?.focus()
  }

  const remove = () => {
    run.current += 1
    controller.current?.abort()
    controller.current = null
    setBusy(false)
    onBusyChange(false)
    setError(null)
    setNotice('')
    setPreview(null)
    onChange(null)
    if (input.current) input.current.value = ''
  }

  const labelText = t(ATTACHMENT_LABEL_KEYS[kind])
  const buttonClass = 'modern-button-secondary cursor-pointer text-sm peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2'

  return (
    <div>
      <p className="field-label" id={`${id}-label`}>{labelText}</p>
      <input
        ref={input}
        id={inputId}
        type="file"
        className="peer sr-only"
        accept="image/*,application/pdf"
        aria-labelledby={`${id}-label`}
        aria-describedby={error ? errorId : undefined}
        aria-invalid={error ? true : undefined}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null
          event.target.value = ''
          void pick(file)
        }}
      />
      {!value && !busy && (
        <label htmlFor={inputId} className={`${buttonClass} flex min-h-14 w-full items-center justify-center gap-2`}>
          <Icon name="paperclip" size={18} />
          {t('portal.referral.attach.choose')}
        </label>
      )}
      {busy && (
        <div className="flex min-h-14 items-center justify-center gap-3 rounded-md border border-dashed border-border text-sm text-muted-foreground">
          <span className="flex items-center gap-2" role="status">
            <Icon name="refresh" size={16} className="animate-spin" />
            {t('portal.referral.attach.uploading')}
          </span>
          <button type="button" className="modern-button-secondary text-sm" onClick={cancel}>{t('portal.referral.attach.cancel')}</button>
        </div>
      )}
      {value && !busy && (
        <div className="flex items-center gap-3 text-sm">
          {previewUrl && previewUrl.startsWith('blob:') ? (
            <img src={previewUrl} alt={labelText} className="h-14 w-14 rounded border border-border object-cover" />
          ) : (
            <span className="flex h-14 w-14 items-center justify-center rounded border border-border text-muted-foreground" aria-hidden="true">
              <Icon name="document" size={24} />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{value.fileName}</span>
            <span className="text-xs text-muted-foreground">{formatFileSize(value.size)}</span>
          </span>
          <button ref={replaceButton} type="button" className={buttonClass} onClick={() => input.current?.click()}>{t('portal.referral.attach.replace')}</button>
          <button type="button" className="modern-button-secondary text-sm" onClick={remove}>
            <Icon name="x" size={14} /> {t('portal.referral.attach.remove')}
          </button>
        </div>
      )}
      {expiring && <p className="mt-1 text-xs text-muted-foreground">{t('portal.referral.attach.expiring')}</p>}
      <p role="status" className="sr-only">{notice}</p>
      {error && <p id={errorId} role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{t(error)}</p>}
    </div>
  )
}
