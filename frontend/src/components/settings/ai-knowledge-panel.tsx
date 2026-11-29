'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { whatsappAPI, type AiKnowledgeItem, type AiKnowledgeKind, type CoveragePlace } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n'
import { whatsappErrorMessage } from '@/components/whatsapp-connection'
import { confirmDialog } from '@/components/ui/confirm-dialog'

const KINDS: AiKnowledgeKind[] = ['vantagem', 'objecao', 'faq']
const KIND_KEY: Record<AiKnowledgeKind, TranslationKey> = {
  vantagem: 'settings.chatbot.kbKindVantagem',
  objecao: 'settings.chatbot.kbKindObjecao',
  faq: 'settings.chatbot.kbKindFaq'
}
const KIND_CLASS: Record<AiKnowledgeKind, string> = {
  vantagem: 'modern-badge-success',
  objecao: 'modern-badge-warning',
  faq: 'modern-badge-info'
}

interface Rascunho {
  id: number | null
  kind: AiKnowledgeKind
  title: string
  triggers: string
  answer: string
}

const vazio = (): Rascunho => ({ id: null, kind: 'objecao', title: '', triggers: '', answer: '' })

/** A base de conhecimento da IA de vendas e a lista de onde a empresa atende. */
export function AiKnowledgePanel() {
  const { t } = useTranslation()
  const toast = useToast()
  const [itens, setItens] = useState<AiKnowledgeItem[] | null>(null)
  // A 1ª leitura falhou: o motivo e "Tentar novamente" no lugar de uma lista vazia.
  const [erroCarga, setErroCarga] = useState<string | null>(null)
  const [rascunho, setRascunho] = useState<Rascunho | null>(null)
  const [lugares, setLugares] = useState<CoveragePlace[]>([])
  const [editandoApelidos, setEditandoApelidos] = useState<string | null>(null)
  const [apelidos, setApelidos] = useState('')
  const [novoLugar, setNovoLugar] = useState('')
  const [busy, setBusy] = useState(false)
  const [temChaveIa, setTemChaveIa] = useState(true)
  const [escrevendo, setEscrevendo] = useState(false)
  const [textoAnterior, setTextoAnterior] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)

  // Abrir o formulário leva a tela até ele e põe o cursor no título: sem isso, quem edita um
  // item do meio de uma lista longa não vê nada acontecer.
  const abertoId = rascunho === null ? undefined : (rascunho.id ?? 'novo')
  useEffect(() => {
    setTextoAnterior(null)
    if (abertoId === undefined) return
    formRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    titleRef.current?.focus({ preventScroll: true })
  }, [abertoId])

  const carregar = useCallback(async () => {
    const [lista, config] = await Promise.all([whatsappAPI.listAiKnowledge(), whatsappAPI.getBotConfig()])
    if (lista.success && lista.data) { setItens(lista.data); setErroCarga(null) }
    else {
      const motivo = lista.message || t('settings.chatbot.kbLoadFailed')
      setErroCarga(motivo)
      toast.error(motivo)
    }
    if (config.success && config.data) {
      setLugares(config.data.ai.coverage ?? [])
      setTemChaveIa(config.data.ai.hasApiKey)
    }
  }, [t, toast])

  useEffect(() => { void carregar() }, [carregar])

  const salvar = async () => {
    if (!rascunho) return
    const input = { kind: rascunho.kind, title: rascunho.title, triggers: rascunho.triggers, answer: rascunho.answer }
    setBusy(true)
    const res = rascunho.id === null
      ? await whatsappAPI.createAiKnowledge(input)
      : await whatsappAPI.updateAiKnowledge(rascunho.id, input)
    setBusy(false)
    if (res.success) { toast.success(t('settings.chatbot.kbSaved')); setRascunho(null); await carregar() }
    else toast.error(res.message || whatsappErrorMessage(t, res.code))
  }

  const alternar = async (item: AiKnowledgeItem) => {
    const res = await whatsappAPI.updateAiKnowledge(item.id, { active: !item.active })
    if (res.success) await carregar()
    else toast.error(res.message || whatsappErrorMessage(t, res.code))
  }

  const apagar = async (item: AiKnowledgeItem) => {
    if (!await confirmDialog(t('settings.chatbot.kbDeleteConfirm', { name: item.title }), { danger: true })) return
    const res = await whatsappAPI.deleteAiKnowledge(item.id)
    if (res.success) { toast.success(t('settings.chatbot.kbDeleted')); await carregar() }
    else toast.error(res.message || whatsappErrorMessage(t, res.code))
  }

  const gravarLugares = async (proximos: CoveragePlace[]) => {
    const res = await whatsappAPI.updateBotConfig({ ai: { coverage: proximos } })
    if (res.success && res.data) { setLugares(res.data.ai.coverage ?? []); toast.success(t('settings.chatbot.coverageSaved')); return true }
    toast.error(res.message || whatsappErrorMessage(t, res.code))
    return false
  }

  const adicionarLugar = async () => {
    const nome = novoLugar.trim()
    if (!nome) return
    // Mesmo nome (sem diferenciar maiúsculas) não entra duas vezes: a chave e o "remover" dependem do nome.
    if (lugares.some((l) => l.name.toLowerCase() === nome.toLowerCase())) { setNovoLugar(''); return }
    // O texto só some se gravou: se falhar, o operador não digita de novo.
    if (await gravarLugares([...lugares, { name: nome, aliases: [] }])) setNovoLugar('')
  }

  const abrirApelidos = (lugar: CoveragePlace) => {
    setEditandoApelidos(lugar.name)
    setApelidos(lugar.aliases.join(', '))
  }

  const salvarApelidos = async (lugar: CoveragePlace) => {
    const lista = apelidos.split(',').map((a) => a.trim()).filter(Boolean)
    await gravarLugares(lugares.map((l) => (l.name === lugar.name ? { name: l.name, aliases: lista } : l)))
    setEditandoApelidos(null)
  }

  const pendentes = (itens ?? []).filter((i) => i.origin === 'sugerida' && !i.active)
  const demais = (itens ?? []).filter((i) => !(i.origin === 'sugerida' && !i.active))

  const aprovar = async (item: AiKnowledgeItem) => {
    const res = await whatsappAPI.updateAiKnowledge(item.id, { active: true })
    if (res.success) { toast.success(t('settings.chatbot.sugApproved')); await carregar() }
    else toast.error(res.message || whatsappErrorMessage(t, res.code))
  }

  const rejeitar = async (item: AiKnowledgeItem) => {
    if (!await confirmDialog(t('settings.chatbot.sugRejectConfirm', { name: item.title }), { danger: true })) return
    const res = await whatsappAPI.deleteAiKnowledge(item.id)
    if (res.success) { toast.success(t('settings.chatbot.sugRejected')); await carregar() }
    else toast.error(res.message || whatsappErrorMessage(t, res.code))
  }

  const abertoRef = useRef<number | null | undefined>(undefined)
  useEffect(() => { abertoRef.current = rascunho ? rascunho.id : undefined }, [rascunho])
  const patch = (parte: Partial<Rascunho>) => setRascunho((atual) => (atual ? { ...atual, ...parte } : atual))

  // A IA escreve (ou melhora) a resposta. Só rascunho: o texto cai na caixa, e o "Desfazer" devolve o anterior.
  const sugerirResposta = async () => {
    if (!rascunho || !rascunho.title.trim()) return
    setEscrevendo(true)
    const res = await whatsappAPI.draftAiKnowledge({ kind: rascunho.kind, title: rascunho.title, triggers: rascunho.triggers, current: rascunho.answer })
    setEscrevendo(false)
    // O operador fechou o item, ou abriu outro, enquanto a IA escrevia: o texto não é deste.
    if (abertoRef.current !== rascunho.id) return
    if (res.success && res.data?.text) {
      setTextoAnterior(rascunho.answer)
      patch({ answer: res.data.text })
      toast.success(t('settings.chatbot.kbDraftDone'))
    } else toast.error(res.message || whatsappErrorMessage(t, res.code))
  }


  const formulario = rascunho ? (
    <form ref={formRef} className="grid gap-4 rounded-md border border-border p-4" onSubmit={(event) => { event.preventDefault(); void salvar() }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="kb-kind" className="field-label">{t('settings.chatbot.kbKind')}</label>
          <select id="kb-kind" className="modern-input w-full" value={rascunho.kind} onChange={(e) => patch({ kind: e.target.value as AiKnowledgeKind })}>
            {KINDS.map((k) => <option key={k} value={k}>{t(KIND_KEY[k])}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="kb-title" className="field-label">{t('settings.chatbot.kbItemTitle')}</label>
          <input id="kb-title" ref={titleRef} className="modern-input w-full" maxLength={120} required value={rascunho.title} onChange={(e) => patch({ title: e.target.value })} />
        </div>
      </div>
      {rascunho.kind !== 'vantagem' && (
        <div>
          <label htmlFor="kb-triggers" className="field-label">{t('settings.chatbot.kbTriggers')}</label>
          <input id="kb-triggers" className="modern-input w-full" maxLength={300} value={rascunho.triggers} onChange={(e) => patch({ triggers: e.target.value })} />
          <p className="field-hint">{t('settings.chatbot.kbTriggersHint')}</p>
        </div>
      )}
      <div>
        <label htmlFor="kb-answer" className="field-label">{t('settings.chatbot.kbAnswer')}</label>
        <textarea id="kb-answer" className="modern-input w-full text-sm" rows={3} maxLength={600} required value={rascunho.answer} onChange={(e) => patch({ answer: e.target.value })} />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="modern-button-secondary"
            disabled={escrevendo || !temChaveIa || !rascunho.title.trim()}
            onClick={() => void sugerirResposta()}
          >
            {escrevendo ? t('settings.chatbot.kbDrafting') : rascunho.answer.trim() ? t('settings.chatbot.kbImprove') : t('settings.chatbot.kbDraft')}
          </button>
          {textoAnterior !== null && !escrevendo && (
            <button type="button" className="text-sm underline underline-offset-2" onClick={() => { patch({ answer: textoAnterior }); setTextoAnterior(null) }}>
              {t('settings.chatbot.kbDraftUndo')}
            </button>
          )}
        </div>
        <p className="field-hint mt-1">
          {!temChaveIa ? t('settings.chatbot.kbDraftNeedsKey') : !rascunho.title.trim() ? t('settings.chatbot.kbDraftNeedsTitle') : t('settings.chatbot.kbDraftHint')}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="modern-button" disabled={busy}>{t('settings.chatbot.kbSave')}</button>
        <button type="button" className="modern-button-secondary" onClick={() => setRascunho(null)}>{t('common.cancel')}</button>
      </div>
    </form>
  ) : null

  return (
    <>
      {pendentes.length > 0 && (
        <section className="modern-card p-5 sm:p-6" aria-labelledby="ai-sug-title">
          <h2 id="ai-sug-title" className="section-heading">{t('settings.chatbot.sugTitle')}</h2>
          <p className="field-hint mt-1">{t('settings.chatbot.sugIntro')}</p>
          <ul className="mt-4 grid gap-3">
            {pendentes.map((item) => (rascunho?.id === item.id ? <li key={item.id}>{formulario}</li> : (
              <li key={item.id} className="rounded-md border border-dashed border-border p-3">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <span className={`${KIND_CLASS[item.kind]} whitespace-nowrap text-xs`}>{t(KIND_KEY[item.kind])}</span>
                  <span className="wrap-anywhere">{item.title}</span>
                </p>
                {item.triggers && <p className="field-hint wrap-anywhere">{t('settings.chatbot.kbTriggerLabel', { list: item.triggers })}</p>}
                <p className="mt-1 text-sm wrap-anywhere">{item.answer}</p>
                <p className="field-hint mt-1">{t('settings.chatbot.sugReview')}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className="modern-button" onClick={() => void aprovar(item)}>{t('settings.chatbot.sugApprove')}</button>
                  <button type="button" className="modern-button-secondary" onClick={() => setRascunho({ id: item.id, kind: item.kind, title: item.title, triggers: item.triggers, answer: item.answer })}>
                    {t('settings.chatbot.kbEdit')}
                  </button>
                  <button type="button" className="modern-button-secondary" onClick={() => void rejeitar(item)}>{t('settings.chatbot.sugReject')}</button>
                </div>
              </li>
            )))}
          </ul>
        </section>
      )}

      <section className="modern-card p-5 sm:p-6" aria-labelledby="ai-kb-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="ai-kb-title" className="section-heading">{t('settings.chatbot.kbTitle')}</h2>
            <p className="field-hint mt-1">{t('settings.chatbot.kbIntro')}</p>
          </div>
          <button type="button" className="modern-button" disabled={busy} onClick={() => setRascunho(vazio())}>
            {t('settings.chatbot.kbAdd')}
          </button>
        </div>

        {rascunho?.id === null && <div className="mt-4">{formulario}</div>}

        {itens === null && (
          <div className="mt-4 rounded-md border border-border bg-[hsl(var(--surface-subtle))] p-3 text-sm" role={erroCarga ? 'alert' : 'status'}>
            {erroCarga ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[hsl(var(--status-danger))]">{erroCarga}</p>
                <button type="button" className="modern-button-secondary" onClick={() => void carregar()}>{t('common.retry')}</button>
              </div>
            ) : <p className="text-muted-foreground">{t('common.loading')}</p>}
          </div>
        )}

        {itens !== null && demais.length === 0 && <p className="mt-4 text-sm text-muted-foreground">{t('settings.chatbot.kbEmpty')}</p>}

        {itens !== null && demais.length > 0 && (
          <ul className="mt-4 divide-y divide-border">
            {demais.map((item) => (rascunho?.id === item.id ? <li key={item.id} className="py-3">{formulario}</li> : (
              <li key={item.id} className={`flex flex-wrap items-start justify-between gap-3 py-3 ${item.active ? '' : 'opacity-60'}`}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <span className={`${KIND_CLASS[item.kind]} whitespace-nowrap text-xs`}>{t(KIND_KEY[item.kind])}</span>
                    <span className="wrap-anywhere">{item.title}</span>
                    {item.origin === 'exemplo' && <span className="modern-badge-warning whitespace-nowrap text-xs">{t('settings.chatbot.kbExample')}</span>}
                  </p>
                  {item.triggers && <p className="field-hint wrap-anywhere">{t('settings.chatbot.kbTriggerLabel', { list: item.triggers })}</p>}
                  <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">{item.answer}</p>
                  {item.uses > 0 && <p className="field-hint">{t('settings.chatbot.kbUses', { n: String(item.uses) })}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="modern-button-secondary" disabled={item.origin === 'exemplo' && !item.active} onClick={() => void alternar(item)}>
                    {item.active ? t('settings.chatbot.kbDeactivate') : t('settings.chatbot.kbActivate')}
                  </button>
                  <button type="button" className="modern-button-secondary" onClick={() => setRascunho({ id: item.id, kind: item.kind, title: item.title, triggers: item.triggers, answer: item.answer })}>
                    {t('settings.chatbot.kbEdit')}
                  </button>
                  <button type="button" className="modern-button-secondary" onClick={() => void apagar(item)}>{t('settings.chatbot.kbDelete')}</button>
                </div>
              </li>
            )))}
          </ul>
        )}

      </section>

      <section className="modern-card p-5 sm:p-6" aria-labelledby="ai-coverage-title">
        <h2 id="ai-coverage-title" className="section-heading">{t('settings.chatbot.coverageTitle')}</h2>
        <p className="field-hint mt-1">{t('settings.chatbot.coverageIntro')}</p>
        {lugares.length > 0 && (
          <ul className="mt-3 grid gap-2">
            {lugares.map((lugar) => (
              <li key={lugar.name} className="rounded-md border border-border px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 flex-1 wrap-anywhere">
                    <span className="font-medium">{lugar.name}</span>
                    {lugar.aliases.length > 0 && <span className="text-muted-foreground"> · {t('settings.chatbot.coverageAlso', { list: lugar.aliases.join(', ') })}</span>}
                  </p>
                  <div className="flex items-center gap-1">
                    <button type="button" className="min-h-10 rounded-md px-2 text-sm underline underline-offset-2 lg:min-h-0" onClick={() => (editandoApelidos === lugar.name ? setEditandoApelidos(null) : abrirApelidos(lugar))}>
                      {t('settings.chatbot.coverageAliases')}
                    </button>
                    <button
                      type="button"
                      className="inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:text-foreground lg:h-6 lg:w-6"
                      aria-label={t('settings.chatbot.coverageRemove', { name: lugar.name })}
                      onClick={() => void gravarLugares(lugares.filter((l) => l.name !== lugar.name))}
                    >
                      ×
                    </button>
                  </div>
                </div>
                {editandoApelidos === lugar.name && (
                  <form className="mt-2 grid gap-2" onSubmit={(event) => { event.preventDefault(); void salvarApelidos(lugar) }}>
                    <label htmlFor={`aliases-${lugar.name}`} className="field-label">{t('settings.chatbot.coverageAliasesLabel', { name: lugar.name })}</label>
                    <input
                      id={`aliases-${lugar.name}`}
                      className="modern-input w-full"
                      placeholder={t('settings.chatbot.coverageAliasesPlaceholder')}
                      value={apelidos}
                      onChange={(e) => setApelidos(e.target.value)}
                    />
                    <p className="field-hint">{t('settings.chatbot.coverageAliasesHint')}</p>
                    <div className="flex gap-2">
                      <button type="submit" className="modern-button">{t('settings.chatbot.coverageAliasesSave')}</button>
                      <button type="button" className="modern-button-secondary" onClick={() => setEditandoApelidos(null)}>{t('common.cancel')}</button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void adicionarLugar() }}>
          <div className="min-w-0 flex-1">
            <label htmlFor="coverage-new" className="field-label">{t('settings.chatbot.coverageAdd')}</label>
            <input id="coverage-new" className="modern-input w-full" maxLength={80} placeholder={t('settings.chatbot.coveragePlaceholder')} value={novoLugar} onChange={(e) => setNovoLugar(e.target.value)} />
          </div>
          <button type="submit" className="modern-button-secondary">{t('settings.chatbot.coverageAddButton')}</button>
        </form>
      </section>
    </>
  )
}

export default AiKnowledgePanel
