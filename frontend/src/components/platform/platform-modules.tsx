'use client'

import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { planModulesAPI, type PlanModulesMatrix } from '@/lib/api'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { formatMoney } from '@/lib/money'
import type { TranslationKey } from '@/lib/i18n/dictionary'

/**
 * Os módulos de cada plano no console (Configurações > Módulos, fase 2), na
 * aba Planos: uma caixa por par módulo × plano. Marcado, o plano INCLUI o
 * módulo; desmarcado, quem está nele só o tem com o add-on avulso — e só
 * quando o add-on do módulo está com "Exigido" ligado no catálogo acima
 * (sem isso nada trava, como sempre foi).
 */
export function PlatformModules() {
  const { t } = useTranslation()
  const toast = useToast()
  const ids = useId()
  const [data, setData] = useState<PlanModulesMatrix | null>(null)
  const [draft, setDraft] = useState<Record<number, Set<string>>>({})
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const res = await planModulesAPI.get()
    if (res.success && res.data) {
      setData(res.data)
      setDraft(Object.fromEntries(res.data.plans.map((plan) => [plan.id, new Set(plan.modules)])))
      setError(null)
    } else {
      setError(res.message || t('platform.modules.loadFailed'))
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  const changedPlans = useMemo(() => {
    if (!data) return []
    return data.plans.filter((plan) => {
      const now = draft[plan.id]
      if (!now) return false
      return now.size !== plan.modules.length || plan.modules.some((code) => !now.has(code))
    })
  }, [data, draft])

  const toggle = (planId: number, code: string) => {
    setDraft((current) => {
      const next = new Set(current[planId] ?? [])
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return { ...current, [planId]: next }
    })
  }

  const save = async () => {
    setSaving(true)
    try {
      for (const plan of changedPlans) {
        const res = await planModulesAPI.set(plan.id, [...(draft[plan.id] ?? [])])
        if (!res.success) {
          toast.error(res.message || t('platform.modules.saveFailed'))
          await load()
          return
        }
      }
      toast.success(t('platform.modules.saved'))
      await load()
    } finally {
      setSaving(false)
    }
  }

  if (error) {
    return (
      <section className="modern-card p-5 sm:p-6">
        <h2 className="section-heading">{t('platform.modules.title')}</h2>
        <p className="mt-3 text-sm text-destructive">{error}</p>
      </section>
    )
  }
  if (!data) return null

  const plans = data.plans.filter((plan) => plan.active)

  return (
    <section className="modern-card p-5 sm:p-6" aria-labelledby={`${ids}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={`${ids}-title`} className="section-heading">{t('platform.modules.title')}</h2>
        <button
          type="button"
          className="modern-button"
          disabled={saving || changedPlans.length === 0}
          onClick={() => void save()}
        >
          {saving ? t('common.saving') : t('platform.modules.save')}
        </button>
      </div>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">{t('platform.modules.description')}</p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">{t('platform.modules.colModule')}</th>
              {plans.map((plan) => (
                <th key={plan.id} scope="col" className="px-3 py-2 text-center font-medium">{plan.name}</th>
              ))}
              <th scope="col" className="py-2 pl-3 text-right font-medium">{t('platform.modules.colAddon')}</th>
            </tr>
          </thead>
          <tbody>
            {data.modules.map((module) => {
              const label = t(`modules.name.${module.code}` as TranslationKey)
              return (
                <tr key={module.code} className="border-b border-border last:border-0">
                  <th scope="row" className="py-2.5 pr-3 text-left font-medium text-foreground">{label}</th>
                  {plans.map((plan) => (
                    <td key={plan.id} className="px-3 py-2.5 text-center">
                      <input
                        type="checkbox"
                        aria-label={t('platform.modules.cellAria', { module: label, plan: plan.name })}
                        checked={draft[plan.id]?.has(module.code) ?? false}
                        onChange={() => toggle(plan.id, module.code)}
                      />
                    </td>
                  ))}
                  <td className="py-2.5 pl-3 text-right text-muted-foreground">
                    {module.addon
                      ? formatMoney(module.addon.priceCents, module.addon.currency)
                      : t('platform.modules.noAddon')}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t('platform.modules.footnote')}</p>
    </section>
  )
}

export default PlatformModules
