'use client'

import { useCallback, useEffect, useState } from 'react'
import { messengerAPI, telegramChatAPI } from '@/lib/api'
import { messengerErrorKey } from '@/lib/messenger'
import { telegramChatErrorKey } from '@/lib/telegram-chat'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'

export type ChannelKind = 'messenger' | 'telegram'

export interface ChannelLink {
  kind: ChannelKind
  busy: boolean
  issued: { url: string; expiresAt: string } | null
  generate: () => Promise<void>
  copy: () => Promise<void>
}

/**
 * O link do Messenger ou do Telegram do assinante, para o atendente mandar
 * (WhatsApp, e-mail, fatura). Quando o assinante o abre, a conversa dele nasce
 * vinculada ao contrato escolhido, sem ninguém procurar o cliente na caixa.
 *
 * O link vale uma vez e por uma semana: cada "gerar" emite um novo, e o antigo
 * continua valendo até vencer ou ser usado. Trocar o contrato esconde o link
 * mostrado, que era de outro contrato.
 */
export function useChannelLink(kind: ChannelKind, contractKey: string | undefined): ChannelLink {
  const { t } = useTranslation()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [issued, setIssued] = useState<ChannelLink['issued']>(null)

  useEffect(() => { setIssued(null) }, [contractKey])

  const generate = useCallback(async () => {
    if (!contractKey) return
    setBusy(true)
    try {
      const res = kind === 'messenger'
        ? await messengerAPI.createLink(contractKey)
        : await telegramChatAPI.createLink(contractKey)
      if (res.success && res.data) setIssued(res.data)
      else toast.error(t(kind === 'messenger' ? messengerErrorKey(res.code) : telegramChatErrorKey(res.code)))
    } finally {
      setBusy(false)
    }
  }, [kind, contractKey, t, toast])

  const copy = useCallback(async () => {
    if (!issued) return
    try {
      await navigator.clipboard.writeText(issued.url)
      toast.success(t('messenger.linkIssue.copied'))
    } catch {
      toast.error(t('messenger.linkIssue.copyFailed'))
    }
  }, [issued, t, toast])

  return { kind, busy, issued, generate, copy }
}

/** O número do contrato ao lado do nome do botão, só quando há mais de um contrato. */
export function ContractTag({ contract }: { contract: string | null }) {
  const { t } = useTranslation()
  if (!contract) return null
  return (
    <span
      className="ms-0.5 rounded-sm bg-secondary px-1.5 text-xs font-semibold text-muted-foreground"
      title={t('contacts.toolbar.forContract', { contract })}
    >
      {contract}
    </span>
  )
}

export function ChannelLinkButton({ link, contract }: { link: ChannelLink; contract: string | null }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      className="modern-button-secondary"
      disabled={link.busy}
      data-testid={`${link.kind}-link-button`}
      onClick={() => void link.generate()}
    >
      <Icon name="chat" size={16} />
      {link.busy ? t('messenger.linkIssue.generating') : t(link.kind === 'messenger' ? 'contacts.toolbar.messenger' : 'contacts.toolbar.telegram')}
      <ContractTag contract={contract} />
    </button>
  )
}

/** O link já gerado, numa faixa abaixo dos botões: o campo, "Copiar" e a validade. */
export function ChannelLinkStrip({ link, contract }: { link: ChannelLink; contract: string | null }) {
  const { t, formatDateTime } = useTranslation()
  if (!link.issued) return null
  const channel = t(link.kind === 'messenger' ? 'contacts.toolbar.messenger' : 'contacts.toolbar.telegram')
  const title = contract ? t('contacts.toolbar.linkOf', { channel, contract }) : t('contacts.toolbar.linkOfOne', { channel })
  return (
    <div
      className="modern-card flex flex-wrap items-center gap-3 px-4 py-3"
      data-testid={`${link.kind}-link-issued`}
    >
      <span className="text-sm text-muted-foreground">{title}</span>
      <input
        className="modern-input min-w-0 flex-1 font-mono text-xs"
        readOnly
        value={link.issued.url}
        aria-label={title}
        onFocus={(event) => event.currentTarget.select()}
      />
      <button type="button" className="modern-button-secondary" onClick={() => void link.copy()}>
        {t('messenger.linkIssue.copy')}
      </button>
      <p className="field-hint w-full">
        {t(link.kind === 'messenger' ? 'messenger.linkIssue.hint' : 'telegramChat.linkIssue.hint', { date: formatDateTime(link.issued.expiresAt) })}
      </p>
    </div>
  )
}
