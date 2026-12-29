'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { routersAPI, type RouterClient, type RouterInfo } from '@/lib/api'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'
import { useToast } from '@/components/ui/toast'
import { Icon } from '@/components/ui/icon'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { clientState, countClients, isAutoSuspended, filterClients, PPP_NAME, sortClients, type ClientFilter, type ClientState } from '@/lib/routers'

/** Quanto a lista espera para se atualizar sozinha, com a aba aberta. */
const REFRESH_MS = 30_000
/** O servidor aceita no máximo 200 clientes por pedido em lote. */
const BULK_CHUNK = 200

type Dialog =
  | { kind: 'suspend'; clients: RouterClient[] }
  | { kind: 'plan'; client: RouterClient }
  | { kind: 'new' }
  | null

/**
 * Os clientes PPPoE de uma RB: quem está online, quem está suspenso, e o botão
 * que liga e desliga. Suspender derruba também a sessão em curso — o servidor
 * faz isso, a tela só avisa.
 */
export default function RouterDetailPage() {
  const { t } = useTranslation()
  const { can } = useAuth()
  const toast = useToast()
  const toastRef = useRef(toast)
  useEffect(() => { toastRef.current = toast }, [toast])
  const routerId = Number(useParams().id)
  const canAct = can('routers.act')
  const canConfig = can('routers.config')

  const [router, setRouter] = useState<RouterInfo | null>(null)
  const [clients, setClients] = useState<RouterClient[]>([])
  const [profiles, setProfiles] = useState<string[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [filter, setFilter] = useState<ClientFilter>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState<Dialog>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const loadedRef = useRef(false)
  const seq = useRef(0)

  const load = useCallback(async () => {
    setRefreshing(true)
    const mine = ++seq.current
    const res = await routersAPI.clients(routerId)
    const agentOffline = res.code === 'router_agent_offline'
    if (mine !== seq.current) return
    if (res.success && res.data) {
      setRouter(res.data.router)
      setClients(sortClients(res.data.clients))
      setProfiles(res.data.profiles.filter((name) => PPP_NAME.test(name)))
      setError(null)
      // O que já não existe na RB sai da seleção.
      setSelected((atual) => new Set([...atual].filter((id) => res.data!.clients.some((c) => c.id === id))))
    } else if (res.message || !loadedRef.current) {
      // Com a lista já na tela, uma falha do refresh automático vira aviso e não apaga a tabela.
      const text = agentOffline
        ? `${res.message || t('routers.loadFailed')} ${t('routers.agent.offlineHelp')}`
        : res.message || t('routers.loadFailed')
      if (loadedRef.current) toastRef.current.error(text)
      else setError(text)
    }
    loadedRef.current = true
    setLoaded(true)
    setRefreshing(false)
  }, [routerId, t])

  useEffect(() => {
    // Outro roteador: começa do zero em vez de mostrar os clientes do anterior.
    loadedRef.current = false
    setLoaded(false)
    setClients([])
    setRouter(null)
    setSelected(new Set())
    setError(null)
    void load()
  }, [load])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && dialog === null) void load()
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load, dialog])

  const counts = useMemo(() => countClients(clients), [clients])
  const visible = useMemo(() => filterClients(clients, filter, query), [clients, filter, query])
  const allVisibleSelected = visible.length > 0 && visible.every((c) => selected.has(c.id))

  const toggleSelected = (id: string) => setSelected((atual) => {
    const next = new Set(atual)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const toggleAllVisible = () => setSelected((atual) => {
    const next = new Set(atual)
    if (allVisibleSelected) visible.forEach((c) => next.delete(c.id))
    else visible.forEach((c) => next.add(c.id))
    return next
  })

  const fail = (message?: string) => toast.error(message || t('routers.actionFailed'))

  const enable = async (client: RouterClient) => {
    setBusyId(client.id)
    const res = await routersAPI.setDisabled(routerId, client.id, false)
    setBusyId(null)
    if (res.success) { toast.success(res.message || ''); void load() } else fail(res.message)
  }

  /** Lotes de até 200 (o limite do servidor). Quem falhou continua selecionado e o aviso conta as falhas. */
  const runBulk = async (action: 'enable' | 'disable' | 'kick', ids: string[], reason?: string) => {
    const failed = new Set<string>()
    let done = 0
    for (let i = 0; i < ids.length; i += BULK_CHUNK) {
      const res = await routersAPI.bulk(routerId, action, ids.slice(i, i + BULK_CHUNK), reason)
      if (!res.success || !res.data) { ids.slice(i, i + BULK_CHUNK).forEach((id) => failed.add(id)); continue }
      for (const item of res.data.results) {
        if (item.ok) done += 1
        else failed.add(item.id)
      }
    }
    if (failed.size === 0) toast.success(t('routers.bulk.done', { count: done }))
    else toast.error(t('routers.bulk.partial', { done, failed: failed.size }))
    setSelected(failed)
  }

  const suspend = async (targets: RouterClient[], reason: string) => {
    setDialog(null)
    if (targets.length === 1) {
      const [client] = targets
      setBusyId(client.id)
      const res = await routersAPI.setDisabled(routerId, client.id, true, reason)
      setBusyId(null)
      if (res.success) toast.success(res.message || ''); else fail(res.message)
    } else {
      await runBulk('disable', targets.map((c) => c.id), reason)
      void load()
      return
    }
    setSelected(new Set())
    void load()
  }


  const bulk = async (action: 'enable' | 'kick') => {
    const ids = [...selected]
    if (action === 'kick' && !(await confirmDialog(t('routers.bulk.kickConfirm', { count: ids.length })))) return
    await runBulk(action, ids)
    void load()
  }

  const kick = async (client: RouterClient) => {
    if (!(await confirmDialog(t('routers.kickConfirm', { name: client.name })))) return
    setBusyId(client.id)
    const res = await routersAPI.kick(routerId, client.id)
    setBusyId(null)
    if (res.success) { toast.success(res.message || ''); void load() } else fail(res.message)
  }

  const removeClient = async (client: RouterClient) => {
    if (!(await confirmDialog(t('routers.removeClientConfirm', { name: client.name }), { danger: true }))) return
    setBusyId(client.id)
    const res = await routersAPI.removeClient(routerId, client.id)
    setBusyId(null)
    if (res.success) { toast.success(res.message || ''); void load() } else fail(res.message)
  }

  const selectedClients = clients.filter((c) => selected.has(c.id))

  return (
    <div className="page-shell">
      <div className="page-frame">
        <Link to="/routers" className="mb-3 inline-flex min-h-9 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <Icon name="back" size={16} />
          {t('routers.back')}
        </Link>

        <header className="page-header">
          <div className="min-w-0">
            <h1 className="page-title truncate">{router?.name ?? t('routers.title')}</h1>
            {router && (
              <p className="page-description font-mono text-xs">
                {router.host}:{router.port}{router.version ? ` · RouterOS ${router.version}` : ''}
                {router.transport === 'agent' && (
                  <span className="modern-badge ml-2 align-middle font-sans" title={t('routers.agent.viaAgentHint')} data-testid="via-agent">{t('routers.agent.viaAgent')}</span>
                )}
                {router.transport === 'wireguard' && (
                  <span className="modern-badge ml-2 align-middle font-sans" title={t('routers.tunnel.badgeHint')} data-testid="via-tunnel">{t('routers.tunnel.badge')}</span>
                )}
              </p>
            )}
            {router?.insecure && <p role="status" className="mt-1 text-sm text-destructive" data-testid="router-insecure">{t('routers.insecureHint')}</p>}
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" className="modern-button-secondary" onClick={() => void load()} disabled={refreshing}>
              <Icon name="refresh" size={16} className={refreshing ? 'animate-spin' : ''} />
              {t('routers.refresh')}
            </button>
            {canConfig && (
              <button type="button" className="modern-button" onClick={() => setDialog({ kind: 'new' })} disabled={!loaded || error !== null}>
                <span aria-hidden="true" className="text-lg leading-none">+</span>
                {t('routers.newClient')}
              </button>
            )}
          </div>
        </header>

        {error !== null && <p className="mb-4 text-sm text-destructive" role="alert">{error}</p>}
        {!loaded && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}

        {loaded && error === null && (
          <>
            <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center">
              <input
                type="search"
                className="modern-input sm:max-w-xs"
                placeholder={t('routers.searchPlaceholder')}
                aria-label={t('routers.searchPlaceholder')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="flex flex-wrap gap-1" role="group" aria-label={t('routers.filter.label')}>
                {(['all', 'online', 'offline', 'suspended'] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={filter === item}
                    onClick={() => setFilter(item)}
                    className={`min-h-9 rounded-md border px-3 text-sm font-semibold transition-colors ${filter === item ? 'border-foreground bg-foreground text-background' : 'border-border bg-card text-muted-foreground hover:text-foreground'}`}
                  >
                    {t(`routers.filter.${item}`)} <span className="opacity-70">{counts[item]}</span>
                  </button>
                ))}
              </div>
            </div>

            {visible.length === 0 ? (
              <p className="modern-card p-6 text-center text-sm text-muted-foreground">
                {clients.length === 0 ? t('routers.noClients') : t('routers.noMatch')}
              </p>
            ) : (
              <div className="modern-card overflow-hidden">
                <div className="relative overflow-x-auto">
                  <table className="w-full min-w-3xl text-sm" data-testid="router-clients">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
                        {canAct && (
                          <th className="w-10 px-3 py-2.5">
                            <input type="checkbox" aria-label={t('routers.selectAll')} checked={allVisibleSelected} onChange={toggleAllVisible} />
                          </th>
                        )}
                        <th className="px-3 py-2.5 font-medium">{t('routers.col.client')}</th>
                        {canAct && <th className="px-3 py-2.5 font-medium">{t('routers.col.active')}</th>}
                        <th className="px-3 py-2.5 font-medium">{t('routers.col.plan')}</th>
                        <th className="px-3 py-2.5 font-medium">{t('routers.col.status')}</th>
                        <th className="px-3 py-2.5 font-medium">{t('routers.col.lastSeen')}</th>
                        <th className="px-3 py-2.5 font-medium">{t('routers.col.mac')}</th>
                        {canAct && <th className="w-28 px-3 py-2.5"><span className="sr-only">{t('routers.col.actions')}</span></th>}
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((client) => {
                        const state = clientState(client)
                        const busy = busyId === client.id
                        return (
                          <tr key={client.id} className={`border-b border-border last:border-0 ${state === 'suspended' ? 'text-muted-foreground' : ''}`} data-testid={`client-${client.name}`}>
                            {canAct && (
                              <td className="px-3 py-2.5">
                                <input type="checkbox" aria-label={t('routers.select', { name: client.name })} checked={selected.has(client.id)} onChange={() => toggleSelected(client.id)} />
                              </td>
                            )}
                            <td className="px-3 py-2.5">
                              <div className="font-semibold">{client.name}</div>
                              {client.comment && <div className="text-xs text-muted-foreground">{client.comment}</div>}
                            </td>
                            {canAct && (
                              <td className="px-3 py-2.5">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={!client.disabled}
                                  aria-label={t('routers.switchLabel', { name: client.name })}
                                  disabled={busy}
                                  onClick={() => (client.disabled ? void enable(client) : setDialog({ kind: 'suspend', clients: [client] }))}
                                  className={`relative inline-block h-6 w-11 rounded-full transition-colors disabled:opacity-50 ${client.disabled ? 'bg-muted-foreground/40' : 'bg-[hsl(var(--status-success))]'}`}
                                >
                                  <span className={`absolute top-0.5 size-5 rounded-full bg-white transition-all ${client.disabled ? 'start-0.5' : 'start-5.5'}`} />
                                </button>
                              </td>
                            )}
                            <td className="px-3 py-2.5">{client.profile ?? '—'}</td>
                            <td className="px-3 py-2.5"><StateChip state={state} client={client} /></td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{client.online ? t('routers.now') : (client.lastLoggedOut ?? '—')}</td>
                            <td className="px-3 py-2.5 font-mono text-xs">{client.lastCallerId ?? '—'}</td>
                            {canAct && (
                              <td className="px-3 py-2.5">
                                <div className="flex justify-end">
                                  {client.online && (
                                    <button type="button" className="icon-button size-9" title={t('routers.kick')} aria-label={t('routers.kickAria', { name: client.name })} disabled={busy} onClick={() => void kick(client)}>
                                      <Icon name="power" size={17} />
                                    </button>
                                  )}
                                  {canConfig && <button type="button" className="icon-button size-9" title={t('routers.editClient')} aria-label={t('routers.editClientAria', { name: client.name })} disabled={busy} onClick={() => setDialog({ kind: 'plan', client })}>
                                    <Icon name="edit" size={17} />
                                  </button>}
                                  {canConfig && (
                                    <button type="button" className="icon-button size-9" title={t('routers.removeClient')} aria-label={t('routers.removeClientAria', { name: client.name })} disabled={busy} onClick={() => void removeClient(client)}>
                                      <Icon name="trash" size={17} />
                                    </button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {canAct && selected.size > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto mt-4 flex w-full max-w-4xl flex-wrap items-center gap-2 rounded-xl bg-foreground px-4 py-3 text-background shadow-lg" role="region" aria-label={t('routers.bulk.label')}>
          <strong className="text-sm">{t('routers.bulk.selected', { count: selected.size })}</strong>
          <button type="button" className="modern-button-secondary min-h-9 text-foreground" onClick={() => void bulk('enable')}>{t('routers.bulk.enable')}</button>
          <button type="button" className="modern-button-secondary min-h-9 text-destructive" onClick={() => setDialog({ kind: 'suspend', clients: selectedClients })}>{t('routers.bulk.suspend')}</button>
          <button type="button" className="modern-button-secondary min-h-9 text-foreground" onClick={() => void bulk('kick')}>{t('routers.bulk.kick')}</button>
          <button type="button" className="ms-auto min-h-9 px-2 text-sm underline underline-offset-2" onClick={() => setSelected(new Set())}>{t('routers.bulk.clear')}</button>
        </div>
      )}

      {dialog?.kind === 'suspend' && <SuspendDialog clients={dialog.clients} onClose={() => setDialog(null)} onConfirm={(reason) => void suspend(dialog.clients, reason)} />}
      {dialog?.kind === 'plan' && (
        <PlanDialog
          client={dialog.client}
          profiles={profiles}
          onClose={() => setDialog(null)}
          onDone={() => { setDialog(null); void load() }}
          routerId={routerId}
        />
      )}
      {dialog?.kind === 'new' && (
        <NewClientDialog
          profiles={profiles}
          routerId={routerId}
          onClose={() => setDialog(null)}
          onDone={() => { setDialog(null); void load() }}
        />
      )}
    </div>
  )
}

function StateChip({ state, client }: { state: ClientState; client: RouterClient }) {
  const { t } = useTranslation()
  if (state === 'suspended') return <span className="modern-badge-error"><span className="status-dot" aria-hidden="true" />{isAutoSuspended(client) ? t('routers.state.suspendedAuto') : t('routers.state.suspended')}</span>
  if (state === 'online') {
    return (
      <span className="modern-badge-success">
        <span className="status-dot" aria-hidden="true" />
        {t('routers.state.online')}{client.uptime ? ` · ${client.uptime}` : ''}
      </span>
    )
  }
  if (state === 'never') return <span className="modern-badge"><span className="status-dot" aria-hidden="true" />{t('routers.state.never')}</span>
  return <span className="modern-badge-warning"><span className="status-dot" aria-hidden="true" />{t('routers.state.offline')}</span>
}

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
}

function SuspendDialog({ clients, onClose, onConfirm }: { clients: RouterClient[]; onClose: () => void; onConfirm: (reason: string) => void }) {
  const { t } = useTranslation()
  const [reason, setReason] = useState('')
  const online = clients.filter((c) => c.online).length
  const single = clients.length === 1
  useEscape(onClose)
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="suspend-title">
      <form className="modal-panel modern-card w-full max-w-md space-y-4 p-5 sm:p-6" onSubmit={(e) => { e.preventDefault(); onConfirm(reason.trim()) }}>
        <h2 id="suspend-title" className="text-xl font-semibold">
          {single ? t('routers.suspendDialog.title', { name: clients[0].name }) : t('routers.suspendDialog.titleMany', { count: clients.length })}
        </h2>
        <p className="rounded-md bg-secondary px-3 py-2 text-sm">
          {online > 0 ? t('routers.suspendDialog.bodyOnline', { count: online }) : t('routers.suspendDialog.body')}
        </p>
        <div>
          <label className="field-label" htmlFor="suspend-reason">{t('routers.suspendDialog.reason')}</label>
          <input id="suspend-reason" className="modern-input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          <p className="field-hint">{t('routers.suspendDialog.reasonHint')}</p>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="modern-button-danger">{t('routers.suspendDialog.confirm')}</button>
        </div>
      </form>
    </div>
  )
}

function PlanDialog({ client, profiles, routerId, onClose, onDone }: { client: RouterClient; profiles: string[]; routerId: number; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [profile, setProfile] = useState(client.profile && profiles.includes(client.profile) ? client.profile : (profiles[0] ?? ''))
  const [comment, setComment] = useState(client.comment ?? '')
  const [busy, setBusy] = useState(false)
  useEscape(onClose)
  const profileChanged = Boolean(profile) && profile !== client.profile
  const commentChanged = comment.trim() !== (client.comment ?? '').trim()
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    // Uma chamada por campo mexido: quem só corrige o comentário não troca o plano.
    let message = ''
    if (profileChanged) {
      const res = await routersAPI.setProfile(routerId, client.id, profile)
      if (!res.success) { setBusy(false); toast.error(res.message || t('routers.actionFailed')); return }
      message = res.message || ''
    }
    if (commentChanged) {
      const res = await routersAPI.setComment(routerId, client.id, comment.trim())
      // O plano pode já ter sido trocado: a lista é recarregada mesmo com a falha.
      if (!res.success) { setBusy(false); toast.error(res.message || t('routers.actionFailed')); if (profileChanged) onDone(); return }
      message = message || res.message || ''
    }
    setBusy(false)
    toast.success(message)
    onDone()
  }
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="plan-title">
      <form className="modal-panel modern-card w-full max-w-md space-y-4 p-5 sm:p-6" onSubmit={save}>
        <h2 id="plan-title" className="text-xl font-semibold">{t('routers.editClientAria', { name: client.name })}</h2>
        {profiles.length > 0 && (
          <div>
            <label className="field-label" htmlFor="plan-select">{t('routers.col.plan')}</label>
            <select id="plan-select" className="modern-input" value={profile} onChange={(e) => setProfile(e.target.value)}>
              {profiles.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <p className="field-hint">{t('routers.planDialog.hint')}</p>
          </div>
        )}
        <div>
          <label className="field-label" htmlFor="plan-comment">{t('routers.newClientDialog.comment')}</label>
          <input id="plan-comment" className="modern-input" value={comment} maxLength={120} onChange={(e) => setComment(e.target.value)} />
          <p className="field-hint">{t('routers.newClientDialog.commentHint')}</p>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="modern-button" disabled={busy || (!profileChanged && !commentChanged)}>{t('common.save')}</button>
        </div>
      </form>
    </div>
  )
}

function NewClientDialog({ profiles, routerId, onClose, onDone }: { profiles: string[]; routerId: number; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [comment, setComment] = useState('')
  const [profile, setProfile] = useState(profiles.includes('default') ? 'default' : (profiles[0] ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)
  const valid = PPP_NAME.test(name.trim()) && password.length > 0 && !/["\\\n\r]/.test(password)
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!valid) return
    setBusy(true)
    const res = await routersAPI.createClient(routerId, { name: name.trim(), password, ...(profile ? { profile } : {}), ...(comment.trim() ? { comment: comment.trim() } : {}) })
    setBusy(false)
    if (res.success) { toast.success(res.message || ''); onDone() } else setError(res.message || t('routers.actionFailed'))
  }
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="new-client-title">
      <form className="modal-panel modern-card w-full max-w-md space-y-4 p-5 sm:p-6" onSubmit={save}>
        <h2 id="new-client-title" className="text-xl font-semibold">{t('routers.newClientDialog.title')}</h2>
        <div>
          <label className="field-label" htmlFor="new-login">{t('routers.newClientDialog.login')}</label>
          <input id="new-login" className="modern-input font-mono" value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="none" spellCheck={false} autoFocus />
          <p className="field-hint">{t('routers.newClientDialog.loginHint')}</p>
        </div>
        <div>
          <label className="field-label" htmlFor="new-pass">{t('routers.newClientDialog.password')}</label>
          <input id="new-pass" className="modern-input font-mono" value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
        </div>
        <div>
          <label className="field-label" htmlFor="new-plan">{t('routers.col.plan')}</label>
          <select id="new-plan" className="modern-input" value={profile} onChange={(e) => setProfile(e.target.value)}>
            {profiles.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="new-comment">{t('routers.newClientDialog.comment')}</label>
          <input id="new-comment" className="modern-input" value={comment} maxLength={120} onChange={(e) => setComment(e.target.value)} />
          <p className="field-hint">{t('routers.newClientDialog.commentHint')}</p>
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="modern-button" disabled={busy || !valid}>{t('routers.newClientDialog.confirm')}</button>
        </div>
      </form>
    </div>
  )
}
