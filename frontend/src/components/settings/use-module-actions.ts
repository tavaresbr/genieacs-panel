'use client'

import { useState } from 'react'
import { addonsAPI, modulesAPI, type PanelModule } from '@/lib/api'
import { addonActivateText, ADDON_REFUSAL_KEYS } from '@/lib/addons'
import { displayDate } from '@/lib/date-format'
import { useModules } from '@/contexts/modules-context'
import { useAuth } from '@/contexts/auth-context'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n/dictionary'

export const moduleNameKey = (code: string) => `modules.name.${code}` as TranslationKey
export const moduleDescriptionKey = (code: string) => `modules.desc.${code}` as TranslationKey

/**
 * As ações sobre um módulo (ligar, desligar, contratar, cancelar, reativar),
 * compartilhadas pela lista de Configurações > Módulos e pela página de cada
 * módulo. A regra é do servidor; aqui ficam a confirmação e o aviso.
 */
export function useModuleActions() {
  const { t } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const { modules, overview, setOverview, reload } = useModules()
  const [busy, setBusy] = useState<string | null>(null)
  const canWrite = can('settings.write')

  const nameOf = (code: string) => t(moduleNameKey(code))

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
    if (!await confirmDialog(text)) return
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
    if (!await confirmDialog(t('addons.confirm.cancelAtRenewal', { name: nameOf(item.code) }), { danger: true })) return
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

  return { modules, overview, busy, canWrite, nameOf, dependentsOf, toggle, hire, cancelHire, sourceLabel }
}
