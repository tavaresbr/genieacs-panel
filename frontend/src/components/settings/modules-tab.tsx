'use client'

import { useMemo, useState } from 'react'
import { addonsAPI, modulesAPI, type PanelModule } from '@/lib/api'
import { addonActivateText, ADDON_REFUSAL_KEYS } from '@/lib/addons'
import { formatMoney } from '@/lib/money'
import { displayDate } from '@/lib/date-format'
import { useModules } from '@/contexts/modules-context'
import { useAuth } from '@/contexts/auth-context'
import { Icon } from '@/components/ui/icon'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n/dictionary'

type Filter = 'all' | 'on' | 'off'

const nameKey = (code: string) => `modules.name.${code}` as TranslationKey
const descriptionKey = (code: string) => `modules.desc.${code}` as TranslationKey

/**
 * Configurações > Módulos: um cartão por módulo, com o interruptor do provedor.
 *
 * Desligar esconde o item do menu e fecha as rotas do módulo (403), mas guarda
 * os dados. Os módulos que dependem do desligado param junto, e a tela diz
 * quais antes de confirmar. A regra é do servidor (`ModuleService`); a
 * confirmação só avisa antes do clique.
 */
export function ModulesTab({ onConfigure }: { onConfigure: (tab: string) => void }) {
  const { t } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const { modules, overview, setOverview, reload } = useModules()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const canWrite = can('settings.write')

  const nameOf = (code: string) => t(nameKey(code))

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return modules.filter((item) => {
      if (filter === 'on' && !item.enabled) return false
      if (filter === 'off' && item.enabled) return false
      if (!needle) return true
      return `${t(nameKey(item.code))} ${t(descriptionKey(item.code))}`.toLowerCase().includes(needle)
    })
  }, [modules, filter, query, t])

  const onCount = modules.filter((item) => item.enabled).length

  /** Os módulos hoje ligados que param se `code` for desligado (direta ou indiretamente). */
  const dependentsOf = (code: string): string[] => {
    const found = new Set<string>()
    const visit = (target: string) => {
      for (const item of modules) {
        if (item.enabled && item.dependsOn.includes(target) && !found.has(item.code)) {
          found.add(item.code)
          visit(item.code)
        }
      }
    }
    visit(code)
    return [...found]
  }

  const toggle = async (item: PanelModule) => {
    if (!canWrite || busy) return
    const turningOn = !item.switchedOn
    if (!turningOn) {
      const stopping = dependentsOf(item.code)
      const text = stopping.length
        ? t('modules.confirmDependents', { name: nameOf(item.code), dependents: stopping.map(nameOf).join(', ') })
        : t('modules.confirmOff', { name: nameOf(item.code) })
      if (!await confirmDialog(text, { danger: true })) return
    }
    setBusy(item.code)
    try {
      const res = await modulesAPI.setEnabled(item.code, turningOn, true)
      if (res.success && res.data) {
        setOverview(res.data)
        toast.success(t(turningOn ? 'modules.turnedOn' : 'modules.turnedOff', { name: nameOf(item.code) }))
      } else {
        toast.error(res.message || t('modules.changeFailed'))
        await reload()
      }
    } finally {
      setBusy(null)
    }
  }

  const annual = overview?.billingCycle === 'annual'

  /** Contratar (ou reativar) o add-on que vende o módulo: confirma a pró-rata e chama o mesmo fluxo da tela de Plano. */
  const hire = async (item: PanelModule, reactivate = false) => {
    const addon = item.addon
    if (!addon || !canWrite || busy) return
    const text = reactivate
      ? t('addons.confirm.reactivate', { name: addon.name })
      : addonActivateText(t, { ...addon, name: nameOf(item.code) }, annual)
    if (!window.confirm(text)) return
    setBusy(item.code)
    try {
      const res = await addonsAPI.activate(addon.code)
      if (res.success) {
        const invoice = res.data?.result.proration?.charge
        if (invoice?.invoiceUrl) window.open(invoice.invoiceUrl, '_blank', 'noopener,noreferrer')
        toast.success(t('modules.hired', { name: nameOf(item.code) }))
      } else {
        const key = res.code ? ADDON_REFUSAL_KEYS[res.code] : undefined
        toast.error(key ? t(key) : (res.message || t('modules.changeFailed')))
      }
      await reload()
    } finally {
      setBusy(null)
    }
  }

  const cancelHire = async (item: PanelModule) => {
    const addon = item.addon
    if (!addon || !canWrite || busy) return
    if (!window.confirm(t('addons.confirm.cancelAtRenewal', { name: nameOf(item.code) }))) return
    setBusy(item.code)
    try {
      const res = await addonsAPI.cancel(addon.code)
      if (!res.success) toast.error(res.message || t('modules.changeFailed'))
      await reload()
    } finally {
      setBusy(null)
    }
  }

  const sourceLabel = (item: PanelModule): string => {
    if (item.source === 'addon') {
      const until = item.addon?.subscription?.cancelAt
      return until ? t('modules.validUntil', { date: displayDate(until) ?? '' }) : t('modules.source.addon')
    }
    if (item.source === 'free') return t('modules.source.free')
    if (item.source === 'locked') return t('modules.source.locked')
    return overview?.plan ? t('modules.source.plan', { plan: overview.plan.name }) : t('modules.source.included')
  }

  const filters: Array<{ id: Filter; label: string }> = [
    { id: 'all', label: t('modules.filter.all') },
    { id: 'on', label: t('modules.filter.on') },
    { id: 'off', label: t('modules.filter.off') }
  ]

  return (
    <section className="space-y-5" aria-labelledby="modules-title">
      <div className="modern-card p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="modules-title" className="section-heading">{t('modules.title')}</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('modules.description')}</p>
          </div>
          {modules.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="modern-badge-info">
                {t('modules.summary', { on: onCount, total: modules.length })}
              </span>
              {overview && overview.addonsCents > 0 && (
                <span className="modern-badge">
                  {t('modules.addonsTotal', { amount: formatMoney(overview.addonsCents, 'BRL') })}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <input
            id="modules-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('modules.search')}
            aria-label={t('modules.searchAria')}
            className="modern-input min-w-48 flex-1"
          />
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('modules.title')}>
            {filters.map((option) => (
              <button
                key={option.id}
                type="button"
                className={filter === option.id ? 'modern-button' : 'modern-button-secondary'}
                aria-pressed={filter === option.id}
                onClick={() => setFilter(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('modules.empty')}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((item) => {
            const stoppedByDependency = item.switchedOn && !item.enabled && !item.locked
            const locked = item.locked
            const badge = locked
              ? { cls: 'modern-badge-warning', label: t('modules.badge.locked') }
              : item.enabled
              ? { cls: 'modern-badge-success', label: t('modules.badge.on') }
              : stoppedByDependency
                ? { cls: 'modern-badge-warning', label: t('modules.badge.stopped') }
                : { cls: 'modern-badge', label: t('modules.badge.off') }
            const missing = item.dependsOn.filter((dep) => !modules.find((m) => m.code === dep)?.enabled)
            return (
              <li key={item.code} className="modern-card flex min-w-0 flex-col gap-3 p-4">
                <div className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-foreground" aria-hidden="true">
                    <Icon name={locked ? 'lock' : item.icon} size={20} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-sm font-semibold text-foreground">{nameOf(item.code)}</h3>
                    <p className="mt-0.5 text-sm text-muted-foreground">{t(descriptionKey(item.code))}</p>
                  </div>
                  <span className={badge.cls}>{badge.label}</span>
                </div>

                {item.dependsOn.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {stoppedByDependency
                      ? t('modules.stoppedBecause', { names: missing.map(nameOf).join(', ') })
                      : t('modules.dependsOn', { names: item.dependsOn.map(nameOf).join(', ') })}
                  </p>
                )}

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">{sourceLabel(item)}</span>
                  <div className="flex items-center gap-3">
                    {locked ? (
                      item.addon?.available && canWrite ? (
                        <button
                          type="button"
                          className="modern-button"
                          disabled={busy === item.code}
                          onClick={() => void hire(item)}
                        >
                          {t('modules.hire', { amount: formatMoney(item.addon.cycleCents, item.addon.currency) })}
                        </button>
                      ) : (
                        <span className="text-xs text-muted-foreground">{t('modules.unavailable')}</span>
                      )
                    ) : (
                      <>
                        {item.source === 'addon' && canWrite && (
                          item.addon?.subscription?.cancelAt ? (
                            <button
                              type="button"
                              className="text-sm font-medium text-primary hover:underline disabled:opacity-50"
                              disabled={busy === item.code}
                              onClick={() => void hire(item, true)}
                            >
                              {t('modules.reactivate')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="text-sm text-muted-foreground hover:underline disabled:opacity-50"
                              disabled={busy === item.code}
                              onClick={() => void cancelHire(item)}
                            >
                              {t('modules.cancelHire')}
                            </button>
                          )
                        )}
                        {item.settingsTab && (
                          <button
                            type="button"
                            className="text-sm font-medium text-primary hover:underline disabled:opacity-50"
                            disabled={!item.enabled}
                            onClick={() => onConfigure(item.settingsTab as string)}
                          >
                            {t('modules.configure')}
                          </button>
                        )}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={item.switchedOn}
                          aria-label={t('modules.switchAria', { name: nameOf(item.code) })}
                          disabled={!canWrite || busy === item.code}
                          onClick={() => void toggle(item)}
                          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
                            item.switchedOn ? 'bg-primary' : 'bg-muted-foreground/40'
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform ${
                              item.switchedOn ? 'translate-x-5' : ''
                            }`}
                          />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export default ModulesTab
