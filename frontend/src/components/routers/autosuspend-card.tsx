'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  routersAPI,
  type AutosuspendAmbiguous,
  type AutosuspendConfig,
  type AutosuspendPreview,
  type AutosuspendState
} from '@/lib/api'
import { useTranslation } from '@/contexts/language-context'
import { useToast } from '@/components/ui/toast'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { clampInt, parseExemptLogins } from '@/lib/routers'

const money = (value: number | null) =>
  value === null ? '—' : new Intl.NumberFormat(undefined, { style: 'currency', currency: 'BRL' }).format(value)

/** Os logins ambíguos, com o porquê de o painel não mexer neles. */
function AmbiguousList({ items }: { items: AutosuspendAmbiguous[] }) {
  const { t } = useTranslation()
  if (items.length === 0) return null
  return (
    <div data-testid="autosuspend-ambiguous">
      <h3 className="text-sm font-semibold">{t('routers.autosuspend.ambiguous.title', { n: items.length })}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t('routers.autosuspend.ambiguous.intro')}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
        {items.map((item) => (
          <li key={item.login} className="break-words">
            <span className="font-mono text-xs">{item.login}</span>
            {' · '}{t(`routers.autosuspend.ambiguous.${item.reason}`)}
            <span className="text-muted-foreground">
              {' '}({item.contracts.join(', ')} · {item.secrets.map((s) => s.routerName).join(', ')})
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Suspensão automática por inadimplência: liga/desliga, regras, prévia de quem
 * seria suspenso, lista de quem já foi e botão de religar. Só aparece para
 * quem pode configurar os roteadores.
 */
export function AutosuspendCard() {
  const { t, formatDateTime } = useTranslation()
  const toast = useToast()
  const [state, setState] = useState<AutosuspendState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [days, setDays] = useState('7')
  const [max, setMax] = useState('50')
  const [share, setShare] = useState('20')
  const [reactivate, setReactivate] = useState(true)
  const [exempt, setExempt] = useState('')
  const [busy, setBusy] = useState<'save' | 'toggle' | null>(null)
  const [releasing, setReleasing] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ loading: boolean; data: AutosuspendPreview | null; error: string | null } | null>(null)

  const fill = (config: AutosuspendConfig) => {
    setDays(String(config.daysOverdue))
    setMax(String(config.maxPerRun))
    setShare(String(config.maxSharePercent ?? 20))
    setReactivate(config.autoReactivate)
    setExempt(config.exemptLogins.join('\n'))
  }

  const load = useCallback(async (refillForm: boolean) => {
    const res = await routersAPI.autosuspend.get()
    if (res.success && res.data) {
      setState(res.data)
      setError(null)
      if (refillForm) fill(res.data.config)
    } else {
      setError(res.message || t('routers.autosuspend.loadFailed'))
    }
  }, [t])

  useEffect(() => { void load(true) }, [load])

  const buildConfig = (enabled: boolean): AutosuspendConfig => ({
    enabled,
    daysOverdue: clampInt(days, 1, 90),
    maxPerRun: clampInt(max, 1, 200),
    maxSharePercent: clampInt(share, 1, 100),
    autoReactivate: reactivate,
    exemptLogins: parseExemptLogins(exempt)
  })

  const persist = async (config: AutosuspendConfig, kind: 'save' | 'toggle') => {
    setBusy(kind)
    const res = await routersAPI.autosuspend.save(config)
    setBusy(null)
    if (res.success) {
      toast.success(t('routers.autosuspend.saved'))
      await load(true)
    } else {
      toast.error(res.message || t('routers.autosuspend.saveFailed'))
    }
  }

  const toggle = async () => {
    if (!state) return
    const next = !state.config.enabled
    const config = buildConfig(next)
    if (next && !(await confirmDialog(
      t('routers.autosuspend.enableConfirm', { days: config.daysOverdue, max: config.maxPerRun }), { danger: true }
    ))) return
    await persist(config, 'toggle')
  }

  const openPreview = async () => {
    setPreview({ loading: true, data: null, error: null })
    const res = await routersAPI.autosuspend.preview()
    setPreview(res.success && res.data
      ? { loading: false, data: res.data, error: null }
      : { loading: false, data: null, error: res.message || t('routers.autosuspend.previewFailed') })
  }

  const run = async (count: number) => {
    if (!(await confirmDialog(t('routers.autosuspend.runConfirm', { n: count }), { danger: true }))) return
    setPreview((current) => current && { ...current, loading: true })
    const res = await routersAPI.autosuspend.run()
    if (res.success && res.data) {
      if (res.data.aborted) toast.error(t('routers.autosuspend.aborted', { ...res.data.aborted }))
      else toast.success(t('routers.autosuspend.runDone', { suspended: res.data.suspended, reactivated: res.data.reactivated, failed: res.data.failed }))
      setPreview(null)
      void load(false)
    } else {
      toast.error(res.code === 'already_running' ? t('routers.autosuspend.alreadyRunning') : (res.message || t('routers.autosuspend.runFailed')))
      setPreview((current) => current && { ...current, loading: false })
    }
  }

  const release = async (routerId: number, login: string) => {
    if (!(await confirmDialog(t('routers.autosuspend.releaseConfirm', { login })))) return
    const key = `${routerId}:${login}`
    setReleasing(key)
    const res = await routersAPI.autosuspend.release(routerId, login)
    setReleasing(null)
    if (res.success) {
      toast.success(t('routers.autosuspend.released', { login }))
      void load(false)
    } else {
      toast.error(res.message || t('routers.autosuspend.releaseFailed'))
    }
  }

  const sgpReady = state?.sgpReady ?? false
  const enabled = state?.config.enabled ?? false
  const lastRun = state?.lastRun ?? null

  return (
    <section className="modern-card mt-6 min-w-0 space-y-5 p-5" data-testid="autosuspend-card" aria-labelledby="autosuspend-title">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="autosuspend-title" className="text-lg font-semibold">{t('routers.autosuspend.title')}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('routers.autosuspend.intro')}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={t('routers.autosuspend.enable')}
          disabled={!state || !sgpReady || busy !== null}
          onClick={() => void toggle()}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${enabled ? 'bg-primary' : 'bg-muted-foreground/40'}`}
        >
          <span className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform ${enabled ? 'translate-x-5' : ''}`} />
        </button>
      </div>

      {error !== null && <p className="text-sm text-destructive">{error}</p>}
      {state === null && error === null && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}

      {state !== null && (
        <>
          {!sgpReady && (
            <p role="status" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{t('routers.autosuspend.notReady')}</p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="field-label" htmlFor="as-days">{t('routers.autosuspend.days')}</label>
              <input id="as-days" type="number" min={1} max={90} inputMode="numeric" className="modern-input" value={days} onChange={(e) => setDays(e.target.value)} />
            </div>
            <div>
              <label className="field-label" htmlFor="as-max">{t('routers.autosuspend.max')}</label>
              <input id="as-max" type="number" min={1} max={200} inputMode="numeric" className="modern-input" value={max} onChange={(e) => setMax(e.target.value)} />
              <p className="field-hint">{t('routers.autosuspend.maxHint')}</p>
            </div>
            <div>
              <label className="field-label" htmlFor="as-share">{t('routers.autosuspend.share')}</label>
              <input id="as-share" type="number" min={1} max={100} inputMode="numeric" className="modern-input" value={share} onChange={(e) => setShare(e.target.value)} />
              <p className="field-hint">{t('routers.autosuspend.shareHint')}</p>
            </div>
          </div>

          <label className="flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" checked={reactivate} onChange={(e) => setReactivate(e.target.checked)} />
            {t('routers.autosuspend.reactivate')}
          </label>
          <p className="field-hint">{t('routers.autosuspend.disableNote')}</p>

          <div>
            <label className="field-label" htmlFor="as-exempt">{t('routers.autosuspend.exempt')}</label>
            <textarea id="as-exempt" rows={3} className="modern-input font-mono" value={exempt} onChange={(e) => setExempt(e.target.value)} autoCapitalize="none" spellCheck={false} />
            <p className="field-hint">{t('routers.autosuspend.exemptHint')}</p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="modern-button-secondary" disabled={!sgpReady} onClick={() => void openPreview()}>
              {t('routers.autosuspend.preview')}
            </button>
            <button type="button" className="modern-button" disabled={busy !== null} onClick={() => void persist(buildConfig(enabled), 'save')}>
              {busy === 'save' ? t('routers.autosuspend.saving') : t('routers.autosuspend.save')}
            </button>
          </div>

          <div className="border-t border-border pt-4">
            <h3 className="text-sm font-semibold">{t('routers.autosuspend.lastRun.title')}</h3>
            {lastRun === null ? (
              <p className="mt-1 text-sm text-muted-foreground">{t('routers.autosuspend.lastRun.never')}</p>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground" data-testid="autosuspend-lastrun">
                {t('routers.autosuspend.lastRun.summary', {
                  at: formatDateTime(lastRun.at),
                  mode: lastRun.manual ? t('routers.autosuspend.lastRun.manual') : t('routers.autosuspend.lastRun.auto'),
                  suspended: lastRun.suspended, reactivated: lastRun.reactivated, failed: lastRun.failed, checked: lastRun.checked
                })}
                {lastRun.truncated ? ` ${t('routers.autosuspend.lastRun.truncated')}` : ''}
              </p>
            )}
            {lastRun?.aborted && <p role="status" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{t('routers.autosuspend.aborted', { ...lastRun.aborted })}</p>}
            <div className="mt-2"><AmbiguousList items={lastRun?.ambiguous ?? []} /></div>
          </div>

          <div className="border-t border-border pt-4">
            <h3 className="text-sm font-semibold">{t('routers.autosuspend.list.title')}</h3>
            {state.suspended.length === 0 ? (
              <p className="mt-1 text-sm text-muted-foreground">{t('routers.autosuspend.list.empty')}</p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-left text-sm" data-testid="autosuspend-list">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">{t('routers.autosuspend.col.client')}</th>
                      <th className="py-2 pr-3 font-medium">{t('routers.autosuspend.col.login')}</th>
                      <th className="hidden py-2 pr-3 font-medium sm:table-cell">{t('routers.autosuspend.col.router')}</th>
                      <th className="py-2 pr-3 font-medium">{t('routers.autosuspend.col.days')}</th>
                      <th className="hidden py-2 pr-3 font-medium sm:table-cell">{t('routers.autosuspend.col.since')}</th>
                      <th className="py-2"><span className="sr-only">{t('routers.autosuspend.release')}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.suspended.map((row) => {
                      const key = `${row.routerId}:${row.login}`
                      return (
                        <tr key={key} className="border-b border-border last:border-0">
                          <td className="max-w-[12rem] py-2 pr-3">
                            <span className="block truncate">{row.clientName ?? '—'}</span>
                            <span className="block truncate text-xs text-muted-foreground sm:hidden">{row.routerName} · {formatDateTime(row.since)}</span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs">{row.login}</td>
                          <td className="hidden py-2 pr-3 sm:table-cell">{row.routerName}</td>
                          <td className="py-2 pr-3">{row.daysOverdue}</td>
                          <td className="hidden whitespace-nowrap py-2 pr-3 sm:table-cell">{formatDateTime(row.since)}</td>
                          <td className="py-2 text-right">
                            <button type="button" className="modern-button-secondary min-h-9" disabled={releasing === key} onClick={() => void release(row.routerId, row.login)}>
                              {t('routers.autosuspend.release')}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {preview !== null && (
        <PreviewDialog preview={preview} enabled={enabled} onClose={() => setPreview(null)} onRun={(count) => void run(count)} />
      )}
    </section>
  )
}

function PreviewDialog({ preview, enabled, onClose, onRun }: {
  preview: { loading: boolean; data: AutosuspendPreview | null; error: string | null }
  enabled: boolean
  onClose: () => void
  onRun: (count: number) => void
}) {
  const { t } = useTranslation()
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const data = preview.data
  const skipped = data ? ([
    ['noLogin', data.skipped.noLogin],
    ['notOnRouter', data.skipped.notOnRouter],
    ['alreadySuspended', data.skipped.alreadySuspended],
    ['exempt', data.skipped.exempt],
    ['pardoned', data.skipped.pardoned ?? 0],
    ['sgpRefused', data.skipped.sgpRefused],
    ['cancelled', data.skipped.cancelled ?? 0]
  ] as const).filter(([, n]) => n > 0) : []

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="autosuspend-preview-title">
      <div className="modal-panel modern-card flex max-h-[90dvh] w-full max-w-3xl flex-col gap-4 p-5 sm:p-6" data-testid="autosuspend-preview">
        <div>
          <h2 id="autosuspend-preview-title" className="text-xl font-semibold">{t('routers.autosuspend.previewTitle')}</h2>
          {data && <p className="mt-1 text-sm text-muted-foreground">{t('routers.autosuspend.previewSummary', { n: data.candidates.length, checked: data.checked })}</p>}
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {preview.loading && !data && <p className="text-sm text-muted-foreground">{t('common.loading')}</p>}
          {preview.error && <p className="text-sm text-destructive">{preview.error}</p>}
          {data?.breaker?.tripped && <p role="status" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{t('routers.autosuspend.aborted', { candidates: data.breaker.candidates, matched: data.breaker.matched, limit: data.breaker.limit })}</p>}
          {data && data.candidates.length === 0 && <p className="text-sm text-muted-foreground">{t('routers.autosuspend.previewEmpty')}</p>}
          {data && data.candidates.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">{t('routers.autosuspend.col.client')}</th>
                    <th className="py-2 pr-3 font-medium">{t('routers.autosuspend.col.login')}</th>
                    <th className="hidden py-2 pr-3 font-medium sm:table-cell">{t('routers.autosuspend.col.router')}</th>
                    <th className="py-2 pr-3 font-medium">{t('routers.autosuspend.col.days')}</th>
                    <th className="py-2 font-medium">{t('routers.autosuspend.col.amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.candidates.map((row) => (
                    <tr key={`${row.routerId}:${row.login}`} className="border-b border-border last:border-0">
                      <td className="max-w-[10rem] py-2 pr-3 sm:max-w-[14rem]">
                        <span className="block truncate">{row.clientName ?? '—'}</span>
                        <span className="block truncate text-xs text-muted-foreground sm:hidden">{row.routerName}</span>
                      </td>
                      <td className="py-2 pr-3 font-mono text-xs">{row.login}</td>
                      <td className="hidden py-2 pr-3 sm:table-cell">{row.routerName}</td>
                      <td className="py-2 pr-3">{row.daysOverdue}</td>
                      <td className="whitespace-nowrap py-2">{money(row.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data?.truncated && <p role="status" className="rounded-md bg-secondary px-3 py-2 text-sm">{t('routers.autosuspend.truncated')}</p>}
          {data && <AmbiguousList items={data.ambiguous ?? []} />}
          {skipped.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">{t('routers.autosuspend.skipped.title')}</h3>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
                {skipped.map(([key, n]) => <li key={key}>{t(`routers.autosuspend.skipped.${key}`, { n })}</li>)}
              </ul>
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="modern-button-secondary" onClick={onClose}>{t('common.close')}</button>
          <button type="button" className="modern-button" disabled={!enabled || preview.loading || !data || data.candidates.length === 0 || data.breaker?.tripped} onClick={() => data && onRun(data.candidates.length)}>
            {preview.loading && data ? t('routers.autosuspend.running') : t('routers.autosuspend.run')}
          </button>
        </div>
      </div>
    </div>
  )
}
