'use client'

import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { routersAPI, type RouterInfo, type RouterInput, type RouterTransport, type RouterTunnelInfo, type RouterTunnelSecret, type RouterWithSummary } from '@/lib/api'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'
import { useToast } from '@/components/ui/toast'
import { Icon } from '@/components/ui/icon'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { AutosuspendCard } from '@/components/routers/autosuspend-card'
import { AgentSection } from '@/components/routers/agent-card'
import { buildRouterScript, buildTunnelScript, generateRouterPassword, routerFormInput, routerScriptProblem, tunnelFormProblem } from '@/lib/routers'

/**
 * Os roteadores MikroTik do provedor: um cartão por RB, com quantos clientes
 * PPPoE ela tem, quantos estão online e quantos suspensos. Os clientes em si
 * moram na RB — o painel os lê dela a cada abertura, não guarda cópia.
 */
export default function RoutersPage() {
  const { t } = useTranslation()
  const { can } = useAuth()
  const toast = useToast()
  const [routers, setRouters] = useState<RouterWithSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<RouterInfo | 'new' | null>(null)
  const canConfig = can('routers.config')

  const load = useCallback(async () => {
    const res = await routersAPI.list()
    if (res.success && res.data) {
      setRouters(res.data.routers)
      setError(null)
    } else {
      setError(res.message || t('routers.loadFailed'))
    }
  }, [t])

  useEffect(() => { void load() }, [load])

  const remove = async (router: RouterInfo) => {
    if (!(await confirmDialog(`${t('routers.removeConfirm', { name: router.name })} ${t('routers.removeSuspendedNote')}`, { danger: true }))) return
    const res = await routersAPI.remove(router.id)
    if (res.success) {
      toast.success(t('routers.removed', { name: router.name }))
      void load()
    } else {
      toast.error(res.message || t('routers.actionFailed'))
    }
  }

  return (
    <div className="page-shell">
      <div className="page-frame">
        <header className="page-header">
          <div>
            <h1 className="page-title">{t('routers.title')}</h1>
            <p className="page-description">{t('routers.subtitle')}</p>
          </div>
          {canConfig && (
            <button type="button" className="modern-button shrink-0" onClick={() => setEditing('new')}>
              <span aria-hidden="true" className="text-lg leading-none">+</span>
              {t('routers.add')}
            </button>
          )}
        </header>

        {error !== null && <p className="mb-4 text-sm text-destructive">{error}</p>}

        {routers === null && error === null && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}

        {routers !== null && routers.length === 0 && (
          <div className="modern-card p-8 text-center">
            <Icon name="server" size={32} className="mx-auto mb-3 text-muted-foreground" />
            <h2 className="text-base font-semibold">{t('routers.emptyTitle')}</h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{t('routers.emptyBody')}</p>
            {canConfig && (
              <button type="button" className="modern-button mt-4" onClick={() => setEditing('new')}>{t('routers.add')}</button>
            )}
          </div>
        )}

        {routers !== null && routers.length > 0 && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="router-cards">
            {routers.map((router) => {
              const offline = router.summary.status === 'offline'
              return (
                <article key={router.id} className="modern-card flex min-w-0 flex-col p-5" data-testid={`router-card-${router.id}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="truncate text-lg font-semibold">{router.name}</h2>
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        {router.host}:{router.port}{router.version ? ` · RouterOS ${router.version}` : ''}
                      </p>
                      {router.transport === 'agent' && (
                        <span className="modern-badge mt-1.5" title={t('routers.agent.viaAgentHint')} data-testid="via-agent">{t('routers.agent.viaAgent')}</span>
                      )}
                      {router.transport === 'wireguard' && (
                        <span className="modern-badge mt-1.5" title={t('routers.tunnel.badgeHint')} data-testid="via-tunnel">{t('routers.tunnel.badge')}</span>
                      )}
                    </div>
                    <span className={offline ? 'modern-badge-error shrink-0' : 'modern-badge-success shrink-0'}>
                      <span className="status-dot" aria-hidden="true" />
                      {offline ? t('routers.status.offline') : t('routers.status.online')}
                    </span>
                  </div>

                  {router.insecure && (
                    <p className="mt-2 text-xs text-destructive" data-testid="router-insecure">{t('routers.insecureHint')}</p>
                  )}

                  <dl className="my-5 grid grid-cols-3 gap-2">
                    <Stat label={t('routers.stat.clients')} value={router.summary.total} />
                    <Stat label={t('routers.stat.online')} value={router.summary.online} tone="ok" />
                    <Stat label={t('routers.stat.suspended')} value={router.summary.suspended} tone="bad" />
                  </dl>

                  {offline && (
                    <p className="mb-3 text-xs text-destructive">
                      {t('routers.status.offlineReason', { reason: router.summary.error ? t(router.summary.error as never) : (router.lastError ?? '—') })}
                    </p>
                  )}

                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="flex gap-1">
                      {canConfig && (
                        <>
                          <button type="button" className="icon-button size-9" aria-label={t('routers.edit')} title={t('routers.edit')} onClick={() => setEditing(router)}>
                            <Icon name="edit" size={18} />
                          </button>
                          <button type="button" className="icon-button size-9" aria-label={t('routers.remove')} title={t('routers.remove')} onClick={() => void remove(router)}>
                            <Icon name="trash" size={18} />
                          </button>
                        </>
                      )}
                    </div>
                    <Link to={`/routers/${router.id}`} className="modern-button-secondary min-h-9">
                      {t('routers.open')}
                    </Link>
                  </div>
                </article>
              )
            })}
          </div>
        )}

        {canConfig && routers !== null && <AgentSection routers={routers} />}

        {canConfig && <AutosuspendCard />}

        <p className="mt-6 max-w-3xl text-xs text-muted-foreground">{t('routers.accessNote')}</p>
      </div>

      {editing !== null && (
        <RouterFormDialog
          router={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load() }}
        />
      )}
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: number | null; tone?: 'ok' | 'bad' }) {
  return (
    <div className="flex flex-col-reverse">
      <dd
        className={`text-2xl font-semibold leading-none ${tone === 'bad' && value ? 'text-destructive' : ''}`}
        style={tone === 'ok' && value ? { color: 'hsl(var(--status-success))' } : undefined}
      >
        {value === null ? '—' : value}
      </dd>
      <dt className="mt-1 text-xs text-muted-foreground">{label}</dt>
    </div>
  )
}

const TRANSPORTS = ['direct', 'agent', 'wireguard'] as const
const TRANSPORT_LABEL = {
  direct: 'routers.form.transportDirect',
  agent: 'routers.form.transportAgent',
  wireguard: 'routers.form.transportTunnel'
} as const
const TRANSPORT_HINT = {
  direct: 'routers.form.transportDirectHint',
  agent: 'routers.form.transportAgentHint',
  wireguard: 'routers.form.transportTunnelHint'
} as const

/** O túnel recém-alocado de uma RB já salva: o que a tela precisa para mostrar o script. */
export interface IssuedTunnel {
  routerId: number
  tunnel: RouterTunnelSecret
  /** Veio de "Gerar novo script": a RB já tem o túnel antigo, e o script começa removendo-o. */
}

/**
 * Estado de partida do formulário, para o teste desenhar cada situação: o
 * vitest daqui roda sem DOM, então não há como clicar no rádio nem esperar a
 * resposta do servidor. A tela de verdade nunca passa isto.
 */
export interface RouterFormPreset {
  transport?: RouterTransport
  tunnelInfo?: RouterTunnelInfo
  issued?: IssuedTunnel
  username?: string
  password?: string
}

export function RouterFormDialog({ router, onClose, onSaved, preset }: { router: RouterInfo | null; onClose: () => void; onSaved: () => void; preset?: RouterFormPreset }) {
  const { t, formatDateTime } = useTranslation()
  const toast = useToast()
  const [name, setName] = useState(router?.name ?? '')
  const [transport, setTransport] = useState<RouterTransport>(preset?.transport ?? router?.transport ?? 'direct')
  const [host, setHost] = useState(router?.host ?? '')
  const [port, setPort] = useState(router ? String(router.port) : '443')
  const [useTls, setUseTls] = useState(router?.useTls ?? true)
  const [verifyTls, setVerifyTls] = useState(router?.verifyTls ?? false)
  const [username, setUsername] = useState(preset?.username ?? router?.username ?? '')
  const [password, setPassword] = useState(preset?.password ?? '')
  const [allowFrom, setAllowFrom] = useState('')
  const [updateExisting, setUpdateExisting] = useState(false)
  const [busy, setBusy] = useState<'test' | 'save' | 'rekey' | null>(null)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  // `null` é "ainda não perguntei"; `'failed'` é o servidor não ter respondido.
  const [tunnelInfo, setTunnelInfo] = useState<RouterTunnelInfo | 'failed' | null>(preset?.tunnelInfo ?? null)
  // A chave privada da RB só vive neste estado, enquanto o diálogo está aberto: nunca vai a storage, log ou URL.
  const [issued, setIssued] = useState<IssuedTunnel | null>(preset?.issued ?? null)

  const viaTunnel = transport === 'wireguard'

  useEffect(() => {
    // Com o script na tela, Esc não fecha: a chave só aparece agora, e um toque sem querer a perderia.
    if (issued) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, issued])

  // Só pergunta pelo túnel quando ele é escolhido (ou a RB aberta já é dele).
  useEffect(() => {
    if (!viaTunnel || tunnelInfo !== null) return
    let alive = true
    void routersAPI.tunnel.get().then((res) => {
      if (alive) setTunnelInfo(res.success && res.data ? res.data : 'failed')
    })
    return () => { alive = false }
  }, [viaTunnel, tunnelInfo])

  const input = (): RouterInput => routerFormInput({ name, transport, host, port, useTls, verifyTls, username, password })
  // Na criação a senha é obrigatória; na edição, vazia mantém a guardada.
  // Trocar o transporte de uma RB salva também exige a senha de novo.
  const transportChanged = router !== null && transport !== (router.transport ?? 'direct')
  const tunnelReady = tunnelInfo !== null && tunnelInfo !== 'failed' && tunnelInfo.available
  const tunnelProblem = viaTunnel ? tunnelFormProblem({ username, password }) : null
  const filled = Boolean(name.trim() && username.trim() && ((router && !transportChanged) || password))
  // Pelo túnel não há endereço a preencher, mas o túnel precisa existir no servidor.
  // O túnel de uma RB nova só sobe depois do script: antes de salvar não há o que testar.
  const savedTunnel = router !== null && router.transport === 'wireguard' && viaTunnel
  // Uma RB que já é do túnel não aloca nada ao salvar: renomear não depende de o túnel estar disponível.
  const complete = filled && (viaTunnel ? (savedTunnel || tunnelReady) && tunnelProblem === null : Boolean(host.trim()))
  const canTest = viaTunnel ? savedTunnel && filled : complete

  const scriptPort = port ? Number(port) : (useTls ? 443 : 80)
  const scriptProblem = routerScriptProblem({ username, useTls, port: scriptPort })
  const script = buildRouterScript({
    username: username.trim(), password, useTls, port: scriptPort, allowFrom, updateExisting
  })
  const tunnelScript = issued
    ? buildTunnelScript({ tunnel: issued.tunnel, username: username.trim(), password })
    : null
  const copy = async (text: string | null) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('common.copied'))
    } catch {
      toast.error(t('routers.script.copyFailed'))
    }
  }

  const onUseTls = (next: boolean) => {
    setUseTls(next)
    // Acompanha a porta padrão enquanto a pessoa não digitou uma própria.
    if (port === (next ? '80' : '443')) setPort(next ? '443' : '80')
  }

  /** A message do backend, com a dica do que fazer quando o problema é o agente. */
  const withAgentHelp = (res: { message?: string; code?: string }, fallback: string) => {
    const base = res.message || fallback
    if (res.code === 'router_agent_offline') return `${base} ${t('routers.agent.offlineHelp')}`
    if (res.code === 'router_agent_outdated') return `${base} ${t('routers.agent.outdated')}`
    return base
  }

  const test = async () => {
    setBusy('test')
    setTestResult(null)
    // Com o script na tela, ou numa RB do túnel, o teste é o do cadastro guardado: é ele que tem o endereço do túnel.
    // Na edição sem senha nova, idem (o cadastro guardado tem a senha).
    const savedId = issued?.routerId ?? (router && (savedTunnel || !password) ? router.id : undefined)
    const res = await routersAPI.test(input(), savedId)
    setTestResult({ ok: res.success, text: res.success ? (res.message || t('routers.form.testOk')) : withAgentHelp(res, t('routers.actionFailed')) })
    setBusy(null)
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!complete || issued) return
    setBusy('save')
    const res = router ? await routersAPI.update(router.id, input()) : await routersAPI.create(input())
    setBusy(null)
    if (res.success) {
      toast.success(t('routers.saved'))
      // O túnel acabou de ser alocado: o formulário fica aberto, porque o script com a chave só existe agora.
      if (res.data?.tunnel) {
        setTestResult(null)
        setIssued({ routerId: res.data.router.id, tunnel: res.data.tunnel })
      } else {
        onSaved()
      }
    } else {
      setTestResult({ ok: false, text: withAgentHelp(res, t('routers.actionFailed')) })
    }
  }

  const rekey = async () => {
    if (!router) return
    if (!(await confirmDialog(t('routers.tunnel.rekeyConfirm'), { danger: true }))) return
    setBusy('rekey')
    setTestResult(null)
    // Com senha digitada, o script novo leva o usuário com ESSA senha: ela tem de
    // estar gravada no painel antes, senão a RB ficaria com uma senha que o painel não tem.
    if (password) {
      const saved = await routersAPI.update(router.id, input())
      if (!saved.success) {
        setBusy(null)
        setTestResult({ ok: false, text: withAgentHelp(saved, t('routers.actionFailed')) })
        return
      }
    }
    const res = await routersAPI.tunnel.rekey(router.id)
    setBusy(null)
    if (res.success && res.data?.tunnel) {
      setIssued({ routerId: router.id, tunnel: res.data.tunnel })
    } else {
      setTestResult({ ok: false, text: res.message || t('routers.actionFailed') })
    }
  }

  const result = testResult && (
    <p role="status" className={`rounded-md px-3 py-2 text-sm ${testResult.ok ? 'bg-secondary text-foreground' : 'bg-destructive/10 text-destructive'}`}>
      {testResult.text}
    </p>
  )

  // Depois de salvar (ou de gerar de novo): só o script e o que fazer com ele.
  if (issued) {
    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="router-form-title">
        <div className="modal-panel modern-card w-full max-w-xl space-y-4 p-5 sm:p-6" data-testid="router-tunnel-script">
          <div>
            <h2 id="router-form-title" className="text-xl font-semibold">{t('routers.tunnel.scriptTitle')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{name.trim()}</p>
          </div>
          {tunnelScript ? (
            <>
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="alert" data-testid="router-tunnel-secret-warning">
                {t('routers.tunnel.scriptSecret')}
              </p>
              <pre className="max-h-64 overflow-auto rounded-md bg-background p-3 text-xs leading-5" tabIndex={0}>{tunnelScript}</pre>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1 text-xs text-muted-foreground">
                  <p>{t('routers.tunnel.scriptHow')}</p>
                  {!password && <p>{t('routers.tunnel.scriptNoUser')}</p>}
                </div>
                <button type="button" className="modern-button-secondary min-h-9" onClick={() => void copy(tunnelScript)}>{t('common.copy')}</button>
              </div>
            </>
          ) : (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert" data-testid="router-tunnel-script-invalid">
              {t('routers.tunnel.scriptInvalid')}
            </p>
          )}
          {result}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="modern-button-secondary" disabled={busy !== null} onClick={() => void test()}>
              {busy === 'test' ? t('routers.form.testing') : t('routers.form.test')}
            </button>
            <button type="button" className="modern-button" onClick={onSaved}>{t('routers.tunnel.done')}</button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="router-form-title">
      <form className="modal-panel modern-card w-full max-w-xl space-y-4 p-5 sm:p-6" onSubmit={save} data-testid="router-form">
        <div>
          <h2 id="router-form-title" className="text-xl font-semibold">{router ? t('routers.form.editTitle') : t('routers.form.title')}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('routers.form.hint')}</p>
        </div>

        <div>
          <label className="field-label" htmlFor="router-name">{t('routers.form.name')}</label>
          <input id="router-name" className="modern-input" value={name} maxLength={128} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>

        <fieldset className="space-y-2">
          <legend className="field-label">{t('routers.form.transport')}</legend>
          {TRANSPORTS.map((value) => (
            <label key={value} className="flex min-h-9 items-start gap-2 text-sm">
              <input type="radio" name="router-transport" className="mt-1" checked={transport === value} onChange={() => setTransport(value)} data-testid={`transport-${value}`} />
              <span>{t(TRANSPORT_LABEL[value])}</span>
            </label>
          ))}
          <p className="field-hint" data-testid="transport-hint">{t(TRANSPORT_HINT[transport])}</p>
          {transport === 'agent' && <p className="field-hint" data-testid="transport-agent-note">{t('routers.form.transportAgentNote')}</p>}
          {transportChanged && <p className="field-hint font-medium" data-testid="transport-changed">{t('routers.form.transportChangedPassword')}</p>}
        </fieldset>

        {viaTunnel && (
          <div className="space-y-2" data-testid="router-tunnel">
            {tunnelInfo === null && <p className="field-hint" role="status">{t('routers.tunnel.checking')}</p>}
            {tunnelInfo === 'failed' && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="alert" data-testid="router-tunnel-failed">
                <p>{t('routers.tunnel.checkFailed')}</p>
                <button type="button" className="modern-button-secondary mt-2 min-h-9" onClick={() => setTunnelInfo(null)}>{t('routers.tunnel.checkAgain')}</button>
              </div>
            )}
            {tunnelInfo !== null && tunnelInfo !== 'failed' && !tunnelInfo.available && (
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="alert" data-testid="router-tunnel-unavailable">
                {t('routers.tunnel.unavailable')}
              </p>
            )}
            {tunnelReady && tunnelInfo.endpoint && tunnelInfo.port && (
              <p className="field-hint" data-testid="router-tunnel-endpoint">
                {t('routers.tunnel.endpoint', { endpoint: tunnelInfo.endpoint, port: tunnelInfo.port })}
              </p>
            )}
            {tunnelReady && !savedTunnel && <p className="field-hint">{t('routers.tunnel.savedUntested')}</p>}
            {savedTunnel && router.tunnel && (
              <div className="rounded-md border border-border bg-secondary/40 p-3 text-sm" data-testid="router-tunnel-status">
                <p className="font-semibold">{t('routers.tunnel.statusTitle')}</p>
                <p className="mt-1">{t('routers.tunnel.address', { address: router.tunnel.address })}</p>
                <p>
                  {router.tunnel.lastHandshakeAt
                    ? t('routers.tunnel.lastContact', { when: formatDateTime(router.tunnel.lastHandshakeAt) })
                    : t('routers.tunnel.neverConnected')}
                </p>
              </div>
            )}
            {savedTunnel && (
              <div>
                <button type="button" className="modern-button-secondary min-h-9" disabled={busy !== null || !tunnelReady || tunnelProblem !== null} onClick={() => void rekey()} data-testid="router-tunnel-rekey">
                  {busy === 'rekey' ? t('routers.tunnel.rekeying') : t('routers.tunnel.rekey')}
                </button>
                <p className="field-hint mt-1">{t('routers.tunnel.rekeyHint')}</p>
              </div>
            )}
          </div>
        )}

        {!viaTunnel && (
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <div>
              <label className="field-label" htmlFor="router-host">{t('routers.form.host')}</label>
              <input id="router-host" className="modern-input font-mono" value={host} placeholder={transport === 'agent' ? '10.0.0.1' : '203.0.113.10'} onChange={(e) => setHost(e.target.value)} autoCapitalize="none" spellCheck={false} />
            </div>
            <div>
              <label className="field-label" htmlFor="router-port">{t('routers.form.port')}</label>
              <input id="router-port" className="modern-input font-mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} />
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="field-label" htmlFor="router-user">{t('routers.form.username')}</label>
            <input id="router-user" className="modern-input" value={username} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setUsername(e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="router-pass">{t('routers.form.password')}</label>
            <input id="router-pass" type="password" className="modern-input" value={password} autoComplete="new-password"
              placeholder={router ? t('routers.form.passwordKeep') : ''} onChange={(e) => setPassword(e.target.value)} />
          </div>
        </div>

        {viaTunnel && (
          <div className="space-y-2">
            <button type="button" className="modern-button-secondary min-h-9" onClick={() => setPassword(generateRouterPassword())} data-testid="router-tunnel-generate-password">
              {t('routers.script.generatePassword')}
            </button>
            {tunnelProblem && (
              <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="alert" data-testid="router-tunnel-problem">
                {t(tunnelProblem === 'adminUser' ? 'routers.script.adminUser' : `routers.tunnel.${tunnelProblem}`)}
              </p>
            )}
          </div>
        )}

        {!viaTunnel && (
          <div className="space-y-2">
            <label className="flex min-h-9 items-center gap-2 text-sm">
              <input type="checkbox" checked={useTls} onChange={(e) => onUseTls(e.target.checked)} />
              {t('routers.form.useTls')}
            </label>
            {useTls && (
              <label className="flex min-h-9 items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={verifyTls} onChange={(e) => setVerifyTls(e.target.checked)} />
                <span>
                  {t('routers.form.verifyTls')}
                  <span className="field-hint block">{t('routers.form.verifyTlsHint')}</span>
                </span>
              </label>
            )}
          </div>
        )}

        {!viaTunnel && (
          <details className="rounded-md border border-border bg-secondary/40 p-3" data-testid="router-script">
            <summary className="cursor-pointer text-sm font-semibold">{t('routers.script.title')}</summary>
            <div className="mt-3 space-y-3">
              <p className="text-sm text-muted-foreground">{t('routers.script.intro')}</p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <label className="field-label" htmlFor="router-allow">{t('routers.script.allowFrom')}</label>
                  <input id="router-allow" className="modern-input font-mono" value={allowFrom} placeholder="203.0.113.10" onChange={(e) => setAllowFrom(e.target.value)} autoCapitalize="none" spellCheck={false} />
                </div>
                <button type="button" className="modern-button-secondary" onClick={() => setPassword(generateRouterPassword())}>
                  {t('routers.script.generatePassword')}
                </button>
              </div>
              <p className="field-hint">{t('routers.script.allowFromHint')}</p>
              <label className="flex min-h-9 items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />
                <span>
                  {t('routers.script.updateExisting')}
                  <span className="field-hint block">{t('routers.script.updateExistingHint')}</span>
                </span>
              </label>
              {scriptProblem ? (
                <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="alert" data-testid="router-script-problem">
                  {t(`routers.script.${scriptProblem}`)}
                </p>
              ) : script ? (
                <>
                  <pre className="max-h-56 overflow-auto rounded-md bg-background p-3 text-xs leading-5" tabIndex={0}>{script}</pre>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">{t('routers.script.how')}</p>
                    <button type="button" className="modern-button-secondary min-h-9" onClick={() => void copy(script)}>{t('common.copy')}</button>
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t('routers.script.needData')}</p>
              )}
            </div>
          </details>
        )}

        {result}

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className="modern-button-secondary" disabled={!canTest || busy !== null} onClick={() => void test()}>
            {busy === 'test' ? t('routers.form.testing') : t('routers.form.test')}
          </button>
          <button type="submit" className="modern-button" disabled={!complete || busy !== null} data-testid="router-save">
            {busy === 'save' ? t('routers.form.saving') : t('routers.form.save')}
          </button>
        </div>
      </form>
    </div>
  )
}
