'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { routersAPI, type RouterAgentInfo, type RouterInfo } from '@/lib/api'
import { useTranslation } from '@/contexts/language-context'
import { useToast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { agentCommand, agentState, type AgentState } from '@/lib/routers'

const BADGE: Record<AgentState, string> = {
  connected: 'modern-badge-success',
  disconnected: 'modern-badge-error',
  never: 'modern-badge',
  outdated: 'modern-badge-warning'
}

/**
 * Seção "Tenho RB em rede privada": só mostra o cartão do agente depois de
 * aberta (quem usa só conexão direta não vê nada a mais). Com alguma RB via
 * agente cadastrada, o cartão aparece direto.
 */
export function AgentSection({ routers }: { routers: Pick<RouterInfo, 'host' | 'port' | 'transport'>[] }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  if (routers.some((router) => router.transport === 'agent')) return <AgentCard routers={routers} />
  return (
    <details className="mt-6" data-testid="agent-section" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-semibold">{t('routers.agent.collapsible')}</summary>
      {open && <div className="mt-3"><AgentCard routers={routers} /></div>}
    </details>
  )
}

export function AgentCard({ routers }: { routers: Pick<RouterInfo, 'host' | 'port' | 'transport'>[] }) {
  const { t, formatDateTime } = useTranslation()
  const toast = useToast()
  const [info, setInfo] = useState<RouterAgentInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // A chave só vive neste estado, enquanto o diálogo está aberto: nunca vai a storage, log ou URL.
  const [issued, setIssued] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await routersAPI.agent.get()
    if (res.success && res.data) { setInfo(res.data); setError(null) } else setError(res.message || t('routers.agent.loadFailed'))
  }, [t])
  useEffect(() => { void load() }, [load])

  const state = agentState(info)
  const command = useMemo(() => agentCommand(window.location.origin, routers), [routers])

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('common.copied'))
    } catch {
      toast.error(t('routers.script.copyFailed'))
    }
  }

  const issue = async () => {
    if (info?.tokenHint && !(await confirmDialog(t('routers.agent.regenerateConfirm'), { danger: true }))) return
    setBusy(true)
    const res = await routersAPI.agent.issueToken()
    setBusy(false)
    if (res.success && res.data) {
      setInfo(res.data.agent)
      setIssued(res.data.token)
    } else {
      toast.error(res.message || t('routers.agent.issueFailed'))
    }
  }

  return (
    <section className="modern-card mt-6 min-w-0 p-5" data-testid="agent-card" aria-labelledby="agent-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="agent-title" className="text-base font-semibold">{t('routers.agent.title')}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('routers.agent.intro')}</p>
        </div>
        <button type="button" className="modern-button-secondary shrink-0" disabled={busy} onClick={() => void issue()}>
          {busy ? t('routers.agent.generating') : t('routers.agent.generate')}
        </button>
      </div>

      {error !== null && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}

      {info && (
        <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-muted-foreground">{t('routers.agent.state')}</dt>
            <dd className="mt-1">
              <span className={`${BADGE[state]} max-w-full`} data-testid="agent-state">
                <span className="status-dot" aria-hidden="true" />
                {t(`routers.agent.state.${state}` as never)}
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('routers.agent.version')}</dt>
            <dd className="mt-1 font-mono">{info.version ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t('routers.agent.lastSeen')}</dt>
            <dd className="mt-1">{info.lastSeenAt ? formatDateTime(info.lastSeenAt) : '—'}</dd>
          </div>
        </dl>
      )}
      {state === 'outdated' && <p className="mt-3 text-sm text-destructive">{t('routers.agent.outdated')}</p>}

      <div className="mt-4 space-y-2">
        <h3 className="text-sm font-semibold">{t('routers.agent.install')}</h3>
        <p className="text-xs text-muted-foreground">{t('routers.agent.installHint')}</p>
        <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-secondary/60 p-3 text-xs leading-5" tabIndex={0} data-testid="agent-command">{command}</pre>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t('routers.agent.installNote')}</p>
          <button type="button" className="modern-button-secondary min-h-9" onClick={() => void copy(command)}>{t('common.copy')}</button>
        </div>
      </div>

      {issued !== null && <TokenDialog token={issued} onCopy={() => void copy(issued)} onClose={() => setIssued(null)} />}
    </section>
  )
}

function TokenDialog({ token, onCopy, onClose }: { token: string; onCopy: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="agent-token-title">
      <div className="modal-panel modern-card w-full max-w-xl space-y-4 p-5 sm:p-6" data-testid="agent-token-dialog">
        <div>
          <h2 id="agent-token-title" className="text-xl font-semibold">{t('routers.agent.tokenTitle')}</h2>
          <p className="mt-1 text-sm text-destructive">{t('routers.agent.tokenWarning')}</p>
        </div>
        <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-secondary/60 p-3 font-mono text-xs leading-5" tabIndex={0} data-testid="agent-token">{token}</pre>
        <p className="text-sm text-muted-foreground">{t('routers.agent.tokenHow')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onCopy}>{t('common.copy')}</button>
          <button type="button" className="modern-button" onClick={onClose}>{t('common.close')}</button>
        </div>
      </div>
    </div>
  )
}
