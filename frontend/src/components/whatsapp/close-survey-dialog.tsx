'use client'

import { useEffect, useRef, useState } from 'react'
import { useRovingKeys } from '@/lib/use-roving'
import { escapeShouldClose, useDialogFocus } from '@/lib/use-dialog-focus'
import { createPortal } from 'react-dom'
import { whatsappAPI, type ReferralInvitePreview, type SalesPlan, type SaleLostReason, type SaleResult } from '@/lib/api'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'

const REASONS: SaleLostReason[] = ['price', 'competitor', 'no_coverage', 'no_interest', 'other']
type Choice = 'unknown' | 'won' | 'lost'

/**
 * A janela de encerrar.
 *
 * Duas perguntas, cada uma só quando faz sentido:
 * - "Mandar a pesquisa de satisfação?" (`survey`): a pesquisa ("De 1 a 5...") sai
 *   sozinha ao encerrar, e o cliente que responde "obrigado" reabre a conversa —
 *   que então nunca acaba. Quem encerra decide, a cada vez.
 * - "Esta conversa era uma venda. Fechou?" (`sale`): a IA entregou a conversa como
 *   venda; dizer como terminou alimenta o relatório de vendas. "Não sei" não grava.
 */
const CHOICES: Choice[] = ['won', 'lost', 'unknown']
/** O mínimo do motivo do encerramento (o servidor confere o mesmo número). */
export const CLOSE_REASON_MIN = 15

export function CloseSurveyDialog({ busy, conversationId, survey, sale, onChoose, onCancel }: {
  busy: boolean
  conversationId: number
  /** Encerrar mandaria a pesquisa de satisfação. */
  survey: boolean
  /** A conversa é uma venda entregue pela IA e ainda sem resultado. */
  sale: boolean
  /** Devolve se o servidor aceitou; a janela só fecha em sucesso (quem chama fecha). */
  onChoose: (survey: boolean, lead?: SaleResult, noContact?: boolean, reason?: string, referral?: boolean) => Promise<boolean> | void
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const panelRef = useRef<HTMLElement>(null)
  // Foco no motivo ao abrir, Tab preso na janela e foco de volta ao botão Encerrar ao fechar.
  useDialogFocus(panelRef, '#close-reason')
  const [choice, setChoice] = useState<Choice>('unknown')
  const [reason, setReason] = useState<SaleLostReason | ''>('')
  const [closeReason, setCloseReason] = useState('')
  const [invite, setInvite] = useState(false)
  const [inviteByDefault, setInviteByDefault] = useState(false)
  const [preview, setPreview] = useState<ReferralInvitePreview | null>(null)
  const [previewState, setPreviewState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [planId, setPlanId] = useState('')
  const [plans, setPlans] = useState<SalesPlan[]>([])
  const moverEscolha = useRovingKeys('[role="radio"]', (i) => setChoice(CHOICES[i]), { vertical: false })

  // `onCancel` chega como função nova a cada render da página (a lista atualiza
  // sozinha): guardada em ref, ela não refaz o efeito, e o foco não volta ao
  // primeiro botão no meio de uma escolha (o seletor nativo fechava).
  const cancelRef = useRef(onCancel)
  useEffect(() => { cancelRef.current = onCancel }, [onCancel])
  const busyRef = useRef(busy)
  useEffect(() => { busyRef.current = busy }, [busy])
  // Texto digitado que o Esc perderia: guardado em ref para o listener não refazer.
  const typedRef = useRef(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current && escapeShouldClose(event, event.target, typedRef.current)) cancelRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!sale) return
    let vivo = true
    // Sem a lista (sem permissão, falha de rede) o plano é opcional: a pergunta segue.
    void whatsappAPI.listSalesPlans().then((res) => { if (vivo && res.success && res.data) setPlans(res.data) }).catch(() => {})
    return () => { vivo = false }
  }, [sale])

  useEffect(() => {
    let vivo = true
    void whatsappAPI.getReferralInvite(conversationId)
      .then((res) => {
        if (!vivo) return
        if (res.success && res.data) {
          setPreview(res.data)
          setPreviewState('ready')
          // O ajuste do chatbot: a caixa ja vem marcada (o atendente desmarca se nao quiser).
          if (res.data.available && res.data.defaultOn) { setInvite(true); setInviteByDefault(true) }
        } else setPreviewState('failed')
      })
      .catch(() => { if (vivo) setPreviewState('failed') })
    return () => { vivo = false }
  }, [conversationId])

  const result = (): SaleResult | undefined => {
    if (!sale) return undefined
    if (choice === 'won') return { outcome: 'won', ...(planId ? { planId: Number(planId) } : {}) }
    if (choice === 'lost' && reason) return { outcome: 'lost', reason }
    return undefined
  }
  const cleanReason = closeReason.replace(/\s+/g, ' ').trim()
  const reasonOk = cleanReason.length >= CLOSE_REASON_MIN
  useEffect(() => { typedRef.current = cleanReason.length > 0 }, [cleanReason])
  const incomplete = (sale && choice === 'lost' && !reason) || !reasonOk
  const inviteOn = invite && !!preview?.available
  const choose = (surveyOn: boolean, noContact: boolean, referral = false) => onChoose(surveyOn, result(), noContact, cleanReason, referral || undefined)
  const labelOf = (c: Choice): TranslationKey => (c === 'won' ? 'whatsapp.closeSale.won' : c === 'lost' ? 'whatsapp.closeSale.lost' : 'whatsapp.closeSale.unknown')

  return createPortal(
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="close-survey-title">
      <button type="button" className="absolute inset-0 cursor-default" onClick={() => { if (!busy) onCancel() }} aria-label={t('common.close')} tabIndex={-1} />
      <section ref={panelRef} className="modern-card relative w-full max-w-md space-y-4 p-5">
        <div>
          <h2 id="close-survey-title" className="text-lg font-semibold text-foreground">
            {t('whatsapp.closeNoContact.title')}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('whatsapp.closeNoContact.hint')}</p>
          {survey && <p className="mt-1 text-sm text-muted-foreground">{t('whatsapp.closeSurvey.hint')}</p>}
        </div>

        {sale && (
          <fieldset className="space-y-3 rounded-md border border-border p-3">
            <legend className="px-1 text-sm font-medium text-foreground">{t('whatsapp.closeSale.question')}</legend>
            <div className="flex gap-2" role="radiogroup" aria-label={t('whatsapp.closeSale.question')} onKeyDown={moverEscolha}>
              {CHOICES.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={choice === c}
                  tabIndex={choice === c ? 0 : -1}
                  data-active={choice === c}
                  className={`modern-button-secondary min-h-10 flex-1 ${choice === c ? 'ring-2 ring-[hsl(var(--primary))]' : ''}`}
                  onClick={() => setChoice(c)}
                  disabled={busy}
                >
                  {t(labelOf(c))}
                </button>
              ))}
            </div>
            {choice === 'won' && plans.length > 0 && (
              <div>
                <label htmlFor="sale-plan" className="field-label">{t('whatsapp.closeSale.plan')}</label>
                <select id="sale-plan" className="modern-input w-full" value={planId} disabled={busy} onChange={(e) => setPlanId(e.target.value)}>
                  <option value="">{t('whatsapp.closeSale.planNone')}</option>
                  {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
            )}
            {choice === 'lost' && (
              <div>
                <label htmlFor="sale-reason" className="field-label">{t('whatsapp.closeSale.reason')}</label>
                <select id="sale-reason" className="modern-input w-full" value={reason} disabled={busy} onChange={(e) => setReason(e.target.value as SaleLostReason | '')}>
                  <option value="">{t('whatsapp.closeSale.reasonPick')}</option>
                  {REASONS.map((r) => <option key={r} value={r}>{t(`whatsapp.closeSale.${r}` as TranslationKey)}</option>)}
                </select>
              </div>
            )}
          </fieldset>
        )}

        <div>
          <label htmlFor="close-reason" className="field-label">{t('whatsapp.closeReason.label')}</label>
          <textarea
            id="close-reason"
            className="modern-input w-full"
            required
            aria-describedby="close-reason-counter"
            rows={3}
            maxLength={1000}
            value={closeReason}
            placeholder={t('whatsapp.closeReason.placeholder')}
            onChange={(event) => setCloseReason(event.target.value)}
            disabled={busy}
          />
          <p id="close-reason-counter" aria-live="polite" className={`mt-1 text-xs ${reasonOk ? 'text-muted-foreground' : 'text-destructive'}`}>
            {t('whatsapp.closeReason.counter', { count: cleanReason.length, min: CLOSE_REASON_MIN })}
          </p>
        </div>

        <fieldset className="space-y-2 rounded-md border border-border p-3">
          <legend className="sr-only">{t('whatsapp.closeInvite.label')}</legend>
          <label className="flex items-start gap-2 text-sm font-medium text-foreground">
            <input
              type="checkbox"
              className="mt-1"
              checked={inviteOn}
              disabled={busy || previewState !== 'ready' || !preview?.available}
              onChange={(event) => setInvite(event.target.checked)}
            />
            <span>{t('whatsapp.closeInvite.label')}</span>
          </label>
          {previewState === 'loading' && <p className="text-xs text-muted-foreground">{t('whatsapp.closeInvite.loading')}</p>}
          {previewState === 'failed' && <p className="text-xs text-destructive">{t('whatsapp.closeInvite.loadFailed')}</p>}
          {previewState === 'ready' && preview && !preview.available && (
            <p className="text-xs text-muted-foreground">
              {t(`whatsapp.closeInvite.reason.${preview.reason ?? 'unknown'}` as TranslationKey)}
            </p>
          )}
          {inviteOn && preview?.text && (
            <div>
              <p className="text-xs text-muted-foreground">{t('whatsapp.closeInvite.preview')}</p>
              <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-sm text-foreground">{preview.text}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('whatsapp.closeInvite.hint')}</p>
              {inviteByDefault && <p className="mt-1 text-xs text-[hsl(var(--status-success))]">{t('whatsapp.closeInvite.byDefault')}</p>}
            </div>
          )}
        </fieldset>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className="modern-button-secondary" onClick={onCancel} disabled={busy}>
            {t('common.cancel')}
          </button>
          {inviteOn ? (
            <button type="button" className="modern-button" onClick={() => choose(false, false, true)} disabled={busy || incomplete}>
              {t('whatsapp.closeInvite.send')}
            </button>
          ) : (
            <button type="button" className="modern-button-secondary" onClick={() => choose(false, false)} disabled={busy || incomplete}>
              {t('whatsapp.closeNoContact.justClose')}
            </button>
          )}
          {survey && !inviteOn && (
            <button type="button" className="modern-button-secondary" onClick={() => choose(true, false)} disabled={busy || incomplete}>
              {t('whatsapp.closeSurvey.send')}
            </button>
          )}
          {!inviteOn && (
            <button type="button" className="modern-button" onClick={() => choose(false, true)} disabled={busy || incomplete}>
              {t('whatsapp.closeNoContact.confirm')}
            </button>
          )}
        </div>
      </section>
    </div>,
    document.body
  )
}
