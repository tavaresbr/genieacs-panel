'use client'

import { useEffect, useRef, useState } from 'react'
import { contactsAPI, type ContactNotice, type WhatsAppConversation } from '@/lib/api'
import { ContactNoticeBanner, ContactNoticeForm, ContactNoticeModal } from '@/components/contacts/contact-notice'
import { useAuth } from '@/contexts/auth-context'
import { noticeIsActive, shouldOpenNoticeModal, todayIso } from '@/lib/contact-notice'

/** O que o painel do assinante soube do aviso desta conversa. */
export interface PanelNotice {
  conversationId: number
  /** A chave do cadastro (contrato ou `c:<id>`) que o painel usa. */
  key: string | null
  notice: ContactNotice | null
}

/**
 * O aviso fixo na conversa: faixa âmbar no topo da thread e o pop-up
 * obrigatório uma vez por abertura da conversa (trocar de conversa reabre;
 * recarregar o painel não). A fonte é o painel do assinante (`notice`) quando
 * ele está aberto; com o painel fechado, a leitura do aviso pela chave do
 * cadastro da própria conversa.
 */
export function ConversationNotice({ conversation, panelNotice }: {
  conversation: Pick<WhatsAppConversation, 'id' | 'contract' | 'sgpContactId' | 'isGroup'>
  panelNotice: PanelNotice | null
}) {
  const { can } = useAuth()
  const canEdit = can('contacts.edit')
  const canRead = can('contacts.read')
  const ownKey = conversation.contract || (conversation.sgpContactId ? `c:${conversation.sgpContactId}` : null)
  const fromPanel = panelNotice && panelNotice.conversationId === conversation.id ? panelNotice : null
  const key = ownKey ?? fromPanel?.key ?? null

  const [fetched, setFetched] = useState<{ conversationId: number; notice: ContactNotice | null } | null>(null)
  // `undefined` = nenhuma ação ainda; depois de ler/salvar/apagar vale o que a ação devolveu.
  const [override, setOverride] = useState<{ conversationId: number; notice: ContactNotice | null } | null>(null)
  const [modalFor, setModalFor] = useState<number | null>(null)
  const [formFor, setFormFor] = useState<number | null>(null)
  const modal = modalFor === conversation.id
  const form = formFor === conversation.id
  const setModal = (open: boolean) => setModalFor(open ? conversation.id : null)
  const setForm = (open: boolean) => setFormFor(open ? conversation.id : null)
  const shownRef = useRef<string | null>(null)

  useEffect(() => {
    if (conversation.isGroup || !ownKey || !canRead) return undefined
    let alive = true
    void contactsAPI.getNotice(ownKey).then((res) => {
      if (!alive || !res.success) return
      const notice = res.data?.notice ?? null
      setFetched({ conversationId: conversation.id, notice: notice && notice.showOnChat ? notice : null })
    })
    return () => { alive = false }
  }, [conversation.id, conversation.isGroup, ownKey, canRead])

  const pick = (source: { conversationId: number; notice: ContactNotice | null } | null) =>
    source && source.conversationId === conversation.id ? source : null
  const base = pick(override) ?? fromPanel ?? pick(fetched)
  const candidate = base ? base.notice : null
  const notice = !conversation.isGroup && noticeIsActive(candidate, todayIso()) ? candidate : null

  useEffect(() => {
    if (key && shouldOpenNoticeModal(notice, String(conversation.id), shownRef.current)) {
      shownRef.current = String(conversation.id)
      setModalFor(conversation.id)
    }
  }, [notice, key, conversation.id])

  const set = (value: ContactNotice | null) => setOverride({ conversationId: conversation.id, notice: value })

  return (
    <>
      {notice && key && modal && (
        <ContactNoticeModal
          notice={notice}
          contactKey={key}
          onRead={(updated) => { if (updated) set(updated); setModal(false) }}
          onResolved={() => { set(null); setModal(false) }}
        />
      )}
      {key && form && (
        <ContactNoticeForm
          contactKey={key}
          notice={notice}
          onSaved={(saved) => { set(saved.showOnChat ? saved : null); setForm(false) }}
          onDeleted={() => { set(null); setForm(false) }}
          onClose={() => setForm(false)}
        />
      )}
      {notice && (
        <ContactNoticeBanner notice={notice} className="m-2 mb-0 shrink-0" onEdit={canEdit && key ? () => setForm(true) : undefined} />
      )}
    </>
  )
}
