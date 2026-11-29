'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  whatsappAPI,
  type MetaNoticeBindings,
  type MetaTemplateCreatePayload,
  type MetaNoticeKey,
  type MetaTemplateLink,
  type WhatsAppAccount,
  type WhatsAppMetaTemplate
} from '@/lib/api'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { MetaTemplateCreateForm, draftFromTemplate } from '@/components/whatsapp/meta-template-create'
import { formatRelativeTime } from '@/lib/utils'
import { confirmDialog } from '@/components/ui/confirm-dialog'

const NOTICE_KEYS: MetaNoticeKey[] = ['maintenance', 'outage', 'alert']

type MetaStatus = 'APPROVED' | 'PENDING' | 'IN_APPEAL' | 'REJECTED' | 'PAUSED' | 'DISABLED'
type MetaReason = 'INVALID_FORMAT' | 'ABUSIVE_CONTENT' | 'INCORRECT_CATEGORY' | 'TAG_CONTENT_MISMATCH' | 'SCAM' | 'PROMOTIONAL'
type MetaQuality = 'GREEN' | 'YELLOW' | 'RED'

/** Os status da revisão da Meta que têm nome traduzido, e a cor de cada um. */
const STATUS_BADGE: Record<MetaStatus, string> = {
  APPROVED: 'modern-badge-success',
  PENDING: 'modern-badge-info',
  IN_APPEAL: 'modern-badge-info',
  REJECTED: 'modern-badge-error',
  PAUSED: 'modern-badge-warning',
  DISABLED: 'modern-badge-error'
}
/** Os motivos de recusa que a Meta documenta; outro código aparece cru. */
const REASONS: readonly MetaReason[] = ['INVALID_FORMAT', 'ABUSIVE_CONTENT', 'INCORRECT_CATEGORY', 'TAG_CONTENT_MISMATCH', 'SCAM', 'PROMOTIONAL']
const QUALITY: readonly MetaQuality[] = ['GREEN', 'YELLOW', 'RED']
const isStatus = (v: string | null): v is MetaStatus => v !== null && Object.hasOwn(STATUS_BADGE, v)
const isReason = (v: string): v is MetaReason => (REASONS as readonly string[]).includes(v)
const isQuality = (v: string): v is MetaQuality => (QUALITY as readonly string[]).includes(v)
/** Por quanto tempo uma decisão da Meta fica destacada na lista. */
const RECENT_MS = 24 * 3600 * 1000

/** Se a Meta mudou o status deste modelo nas últimas 24 h. */
export const changedRecently = (m: WhatsAppMetaTemplate, now: number = Date.now()) => {
  if (!m.statusChangedAt) return false
  const quando = new Date(m.statusChangedAt).getTime()
  return Number.isFinite(quando) && now - quando < RECENT_MS
}

/** Se o modelo pede mais que o corpo: mídia no cabeçalho, variável no cabeçalho ou sufixo de botão. */
export const needsExtras = (m: WhatsAppMetaTemplate) =>
  ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(m.headerFormat)
  || (m.headerFormat === 'TEXT' && m.headerParamCount > 0)
  || m.buttons.some((b) => b.urlHasParam)

/** A chave de um modelo no `<select>`: nome e idioma, que juntos o identificam. */
export const metaKey = (m: { name: string; language: string }) => `${m.name}|${m.language}`

/**
 * Os modelos aprovados da Meta dos números oficiais.
 *
 * Aqui o painel sincroniza a lista, pede modelos novos à Meta (que nascem em
 * análise: quem aprova é ela) e liga os avisos automáticos (manutenção, queda,
 * alerta) a um modelo, para o número oficial conseguir mandá-los fora da
 * janela de 24 h. Some sozinho quando o provedor não tem número oficial.
 */
export function MetaTemplatesPanel({ onSynced }: { onSynced?: () => void }) {
  const { t, formatDateTime } = useTranslation()
  const toast = useToast()
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([])
  const [accountId, setAccountId] = useState<number | null>(null)
  const [templates, setTemplates] = useState<WhatsAppMetaTemplate[]>([])
  const [syncing, setSyncing] = useState(false)
  const [bindings, setBindings] = useState<Record<MetaNoticeKey, string>>({ maintenance: '', outage: '', alert: '' })
  const [savingBindings, setSavingBindings] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<WhatsAppMetaTemplate | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)

  const loadAccounts = useCallback(async () => {
    const res = await whatsappAPI.listAccounts()
    if (!res.success || !res.data) return
    const cloud = res.data.filter((a) => a.integration === 'cloud')
    setAccounts(cloud)
    setAccountId((atual) => atual ?? cloud[0]?.id ?? null)
  }, [])

  const loadTemplates = useCallback(async (id: number) => {
    const res = await whatsappAPI.listMetaTemplates({ accountId: id })
    if (res.success && res.data) setTemplates(res.data)
  }, [])

  const loadBindings = useCallback(async () => {
    const res = await whatsappAPI.getMetaNoticeBindings()
    if (!res.success || !res.data) return
    const data: MetaNoticeBindings = res.data
    setBindings({
      maintenance: data.maintenance ? metaKey(data.maintenance) : '',
      outage: data.outage ? metaKey(data.outage) : '',
      alert: data.alert ? metaKey(data.alert) : ''
    })
  }, [])

  useEffect(() => {
    void loadAccounts()
    void loadBindings()
  }, [loadAccounts, loadBindings])

  useEffect(() => {
    if (accountId) void loadTemplates(accountId)
  }, [accountId, loadTemplates])

  const account = accounts.find((a) => a.id === accountId) ?? null
  const recentes = useMemo(() => templates.filter((m) => changedRecently(m)).length, [templates])
  const statusLabel = (status: string | null) =>
    isStatus(status)
      ? t(`whatsapp.metaTemplates.status.${status}`)
      : t('whatsapp.metaTemplates.notApproved', { status: status || '—' })
  const reasonLabel = (reason: string) =>
    isReason(reason) ? t(`whatsapp.metaTemplates.reason.${reason}`) : reason
  // Um aviso é texto livre: só serve modelo com no máximo um parâmetro, que
  // recebe o aviso inteiro — e sem cabeçalho de mídia/variável nem botão
  // dinâmico, que o aviso não teria de onde preencher.
  const forNotices = useMemo(() => templates.filter((m) => m.usable && m.paramCount <= 1 && !needsExtras(m)), [templates])

  const sync = async () => {
    if (!accountId) return
    setSyncing(true)
    try {
      const res = await whatsappAPI.syncMetaTemplates(accountId)
      if (!res.success) {
        toast.error(whatsappErrorMessage(t, res.code))
      } else {
        toast.success(t('whatsapp.metaTemplates.synced', { count: res.data?.length ?? 0 }))
        if (res.data) setTemplates(res.data)
        onSynced?.()
      }
      await loadAccounts()
    } finally {
      setSyncing(false)
    }
  }

  /**
   * Devolve o texto da recusa para o formulário mostrar sem fechar. A recusa da
   * Meta (`http_error`) traz o motivo dela — nome repetido, texto proibido —, e
   * é com ele que a pessoa corrige; as outras viram a frase traduzida.
   */
  const createTemplate = async (payload: MetaTemplateCreatePayload): Promise<string | null> => {
    if (!accountId) return null
    const res = await whatsappAPI.createMetaTemplate(accountId, payload)
    if (!res.success) {
      const texto = whatsappErrorMessage(t, res.code)
      toast.error(texto)
      return res.code === 'http_error' && res.message ? res.message : texto
    }
    toast.success(t('whatsapp.metaTemplates.createSent'))
    setCreating(false)
    await loadTemplates(accountId)
    await loadAccounts()
    onSynced?.()
    return null
  }

  /** Uma ligação em texto: "Modelo «Cobrança»" ou "Aviso de queda". */
  const describeLink = (l: MetaTemplateLink) => (l.kind === 'template'
    ? t('whatsapp.metaTemplates.linkTemplate', { name: l.name })
    : t('whatsapp.metaTemplates.linkNotice', { notice: t(`whatsapp.metaTemplates.notice.${l.key}`) }))

  /**
   * A edição volta o modelo para análise na Meta. Mesmo contrato de
   * `createTemplate`: devolve o texto da recusa para o formulário mostrar.
   */
  const updateTemplate = async (payload: MetaTemplateCreatePayload): Promise<string | null> => {
    if (!accountId || !editing) return null
    const { name: _name, language: _language, ...campos } = payload
    const res = await whatsappAPI.updateMetaTemplate(accountId, editing.id, campos)
    if (!res.success) {
      const texto = whatsappErrorMessage(t, res.code)
      toast.error(texto)
      return (res.code === 'http_error' || res.code === 'meta_refused') && res.message ? res.message : texto
    }
    toast.success(t('whatsapp.metaTemplates.editSent'))
    const links = res.data?.links ?? []
    if (links.length) {
      toast.warning(t('whatsapp.metaTemplates.editLinksPending', { list: links.map(describeLink).join(', ') }))
    }
    setEditing(null)
    await loadTemplates(accountId)
    onSynced?.()
    return null
  }

  /**
   * Apagar pede confirmação; se o modelo estiver em uso, o servidor recusa com
   * a lista das ligações, e só uma segunda confirmação — que mostra a lista —
   * apaga desfazendo-as.
   */
  const deleteTemplate = async (m: WhatsAppMetaTemplate) => {
    if (!accountId) return
    if (!await confirmDialog(t('whatsapp.metaTemplates.deleteConfirm', { name: m.name, language: m.language }), { danger: true })) return
    setDeletingId(m.id)
    try {
      let res = await whatsappAPI.deleteMetaTemplate(accountId, m.id)
      if (!res.success && res.code === 'meta_template_in_use' && res.metaLinks?.length) {
        const list = res.metaLinks.map((l) => `• ${describeLink(l)}`).join('\n')
        if (!await confirmDialog(t('whatsapp.metaTemplates.deleteInUse', { count: res.metaLinks.length, list }), { danger: true })) return
        res = await whatsappAPI.deleteMetaTemplate(accountId, m.id, { unlink: true })
      }
      if (!res.success) {
        toast.error(res.code === 'meta_refused' && res.message ? res.message : whatsappErrorMessage(t, res.code))
        return
      }
      const desfeitos = res.data?.unlinked ?? { templates: 0, notices: 0 }
      toast.success(desfeitos.templates || desfeitos.notices
        ? t('whatsapp.metaTemplates.deletedUnlinked', desfeitos)
        : t('whatsapp.metaTemplates.deletedOk'))
      if (editing?.id === m.id) setEditing(null)
      await loadTemplates(accountId)
      await loadBindings()
      onSynced?.()
    } finally {
      setDeletingId(null)
    }
  }

  const saveBindings = async () => {
    setSavingBindings(true)
    try {
      const payload: Partial<Record<MetaNoticeKey, { name: string; language: string } | null>> = {}
      for (const key of NOTICE_KEYS) {
        const [name, language] = bindings[key] ? bindings[key].split('|') : []
        payload[key] = name ? { name, language } : null
      }
      const res = await whatsappAPI.saveMetaNoticeBindings(payload)
      if (res.success) toast.success(t('common.success'))
      else toast.error(whatsappErrorMessage(t, res.code))
    } finally {
      setSavingBindings(false)
    }
  }

  if (accounts.length === 0) return null

  return (
    <section className="modern-card flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="section-heading">{t('whatsapp.metaTemplates.title')}</h3>
          <p className="section-description">{t('whatsapp.metaTemplates.description')}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {accounts.length > 1 && (
            <select
              aria-label={t('whatsapp.metaTemplates.account')}
              className="modern-input"
              value={accountId ?? ''}
              onChange={(event) => setAccountId(Number(event.target.value))}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.label || a.metaPhoneNumberId || a.name}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="modern-button-secondary"
            disabled={creating || !accountId}
            onClick={() => { setEditing(null); setCreating(true) }}
          >
            <Icon name="edit" size={16} />
            {t('whatsapp.metaTemplates.create')}
          </button>
          <button type="button" className="modern-button" disabled={syncing || !accountId} onClick={() => void sync()}>
            <Icon name="refresh" size={16} className={syncing ? 'animate-spin' : ''} />
            {syncing ? t('whatsapp.metaTemplates.syncing') : t('whatsapp.metaTemplates.sync')}
          </button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {account?.metaTemplatesSyncedAt
          ? t('whatsapp.metaTemplates.lastSync', { when: formatDateTime(account.metaTemplatesSyncedAt) })
          : t('whatsapp.metaTemplates.neverSynced')}
        {' · '}
        {t('whatsapp.metaTemplates.costHint')}
        {' '}
        {t('whatsapp.metaTemplates.autoRefresh')}
      </p>
      {recentes > 0 && (
        <p role="status" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs font-semibold text-foreground">
          <Icon name="info" size={12} className="mr-1 inline" />
          {t('whatsapp.metaTemplates.recentChanges', { count: recentes })}
        </p>
      )}
      <a
        href="https://business.facebook.com/wa/manage/message-templates/"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex w-fit items-center gap-1 text-xs font-semibold text-primary hover:underline"
      >
        <Icon name="external" size={12} />
        {t('whatsapp.cloud.linkTemplates')}
      </a>
      {account?.metaTemplatesError && (
        <p className="break-all font-mono text-xs text-[hsl(var(--status-danger))]">{account.metaTemplatesError}</p>
      )}

      {creating && accountId && (
        <MetaTemplateCreateForm
          key={accountId}
          onSubmit={createTemplate}
          onCancel={() => setCreating(false)}
        />
      )}

      {editing && accountId && (() => {
        const inicial = draftFromTemplate(editing)
        return inicial && (
          <MetaTemplateCreateForm
            key={`edit-${editing.id}`}
            mode="edit"
            initial={inicial}
            lockCategory={editing.status === 'APPROVED'}
            onSubmit={updateTemplate}
            onCancel={() => setEditing(null)}
          />
        )
      })()}

      {templates.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('whatsapp.metaTemplates.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2" role="list">
          {templates.map((m) => (
            <li
              key={m.id}
              className={`rounded-md border p-3 ${changedRecently(m) ? 'border-primary' : 'border-border'}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-foreground">{m.name}</span>
                <span className="modern-badge">{m.language}</span>
                {m.category && <span className="modern-badge">{m.category}</span>}
                <span
                  className={isStatus(m.status) ? STATUS_BADGE[m.status] : 'modern-badge-warning'}
                  title={m.rejectedReason ? t('whatsapp.metaTemplates.rejectedReason', { reason: reasonLabel(m.rejectedReason) }) : undefined}
                >
                  {statusLabel(m.status)}
                </span>
                {m.status === 'APPROVED' && (
                  <span className={m.usable ? 'modern-badge-success' : 'modern-badge-warning'}>
                    {m.usable ? t('whatsapp.metaTemplates.usable') : t('whatsapp.metaTemplates.unsupported')}
                  </span>
                )}
                {m.qualityScore && (
                  <span className="text-xs text-muted-foreground">
                    {t('whatsapp.metaTemplates.quality', {
                      score: isQuality(m.qualityScore) ? t(`whatsapp.metaTemplates.quality.${m.qualityScore}`) : m.qualityScore
                    })}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">
                  {t('whatsapp.metaTemplates.params', { count: m.paramCount })}
                </span>
                {m.headerFormat !== 'NONE' && (
                  <span className="modern-badge-info">
                    {t('whatsapp.metaTemplates.headerBadge', { format: t(`whatsapp.metaTemplates.headerFormat.${m.headerFormat}`) })}
                  </span>
                )}
                {m.buttons.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {t('whatsapp.metaTemplates.buttonsBadge', {
                      list: m.buttons
                        .map((b) => (b.urlHasParam ? t('whatsapp.metaTemplates.buttonDynamic') : b.type))
                        .join(', ')
                    })}
                  </span>
                )}
                <span className="ml-auto flex items-center gap-1">
                  {m.editable && (
                    <button
                      type="button"
                      className="modern-button-secondary text-xs"
                      disabled={deletingId === m.id}
                      onClick={() => { setCreating(false); setEditing(m) }}
                    >
                      <Icon name="edit" size={14} />
                      {t('whatsapp.metaTemplates.edit')}
                    </button>
                  )}
                  {m.hasMetaId && (
                    <button
                      type="button"
                      className="modern-button-secondary text-xs"
                      aria-label={t('whatsapp.metaTemplates.delete')}
                      title={t('whatsapp.metaTemplates.delete')}
                      disabled={deletingId === m.id}
                      onClick={() => void deleteTemplate(m)}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  )}
                </span>
              </div>
              {m.rejectedReason && (
                <p className="mt-2 text-xs font-semibold text-[hsl(var(--status-danger))]">
                  {t('whatsapp.metaTemplates.rejectedReason', { reason: reasonLabel(m.rejectedReason) })}
                </p>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                {m.statusChangedAt && m.previousStatus
                  ? t('whatsapp.metaTemplates.statusChanged', {
                    from: statusLabel(m.previousStatus),
                    to: statusLabel(m.status),
                    when: formatRelativeTime(m.statusChangedAt)
                  })
                  : null}
                {m.statusChangedAt && m.previousStatus && m.syncedAt ? ' · ' : null}
                {m.syncedAt ? t('whatsapp.metaTemplates.updatedAgo', { when: formatRelativeTime(m.syncedAt) }) : null}
              </p>
              {m.bodyText && (
                <p className="mt-2 whitespace-pre-wrap wrap-break-word font-mono text-[0.78rem] leading-6 text-muted-foreground">
                  {m.bodyText}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="border-t border-border pt-4">
        <h4 className="text-sm font-semibold text-foreground">{t('whatsapp.metaTemplates.noticesTitle')}</h4>
        <p className="field-hint">{t('whatsapp.metaTemplates.noticesHint')}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {NOTICE_KEYS.map((key) => (
            <div key={key}>
              <label htmlFor={`meta-notice-${key}`} className="field-label">
                {t(`whatsapp.metaTemplates.notice.${key}`)}
              </label>
              <select
                id={`meta-notice-${key}`}
                className="modern-input w-full"
                value={bindings[key]}
                onChange={(event) => setBindings((c) => ({ ...c, [key]: event.target.value }))}
              >
                <option value="">{t('whatsapp.metaTemplates.noneOption')}</option>
                {/* Uma ligação salva que não está mais na lista continua visível. */}
                {bindings[key] && !forNotices.some((m) => metaKey(m) === bindings[key]) && (
                  <option value={bindings[key]}>{bindings[key].replace('|', ' · ')}</option>
                )}
                {forNotices.map((m) => (
                  <option key={m.id} value={metaKey(m)}>{`${m.name} · ${m.language}`}</option>
                ))}
              </select>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="modern-button-secondary mt-3"
          disabled={savingBindings}
          onClick={() => void saveBindings()}
        >
          {savingBindings ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </section>
  )
}

export default MetaTemplatesPanel
