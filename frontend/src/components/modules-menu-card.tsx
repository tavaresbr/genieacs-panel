'use client'

import { useState } from 'react'
import { modulesAPI, type PanelModule } from '@/lib/api'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { useModules } from '@/contexts/modules-context'
import { moduleDescriptionKey, moduleNameKey } from '@/components/settings/use-module-actions'

/**
 * "Meu menu" em Minha conta: cada pessoa esconde, só para ela, os módulos que
 * não usa. É preferência: o módulo continua acessível pelo endereço, e os
 * outros usuários não mudam. O que o administrador desligou, ou não liberou
 * para o perfil da pessoa, aparece com cadeado e o motivo.
 */
export function ModulesMenuCard() {
  const { t } = useTranslation()
  const toast = useToast()
  const { modules, setOverview } = useModules()
  const [busy, setBusy] = useState<string | null>(null)

  if (modules.length === 0) return null

  const reasonOf = (item: PanelModule): string | null => {
    if (item.locked) return t('modules.menu.unavailableLocked')
    if (!item.enabled) return t('modules.menu.unavailableOff')
    if (!item.allowed) return t('modules.menu.unavailableRole')
    return null
  }

  const toggle = async (item: PanelModule) => {
    if (busy) return
    const hidden = modules.filter((m) => m.hidden && m.code !== item.code).map((m) => m.code)
    if (!item.hidden) hidden.push(item.code)
    setBusy(item.code)
    try {
      const res = await modulesAPI.setHidden(hidden)
      if (res.success && res.data) setOverview(res.data)
      else toast.error(res.message || t('modules.menu.saveFailed'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="mt-6 border-t border-border pt-6" aria-labelledby="modules-menu-title" data-testid="modules-menu">
      <h2 id="modules-menu-title" className="section-heading">{t('modules.menu.title')}</h2>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('modules.menu.description')}</p>
      <ul className="mt-4 divide-y divide-border">
        {modules.map((item) => {
          const reason = reasonOf(item)
          const name = t(moduleNameKey(item.code))
          return (
            <li key={item.code} className="flex items-center justify-between gap-3 py-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 text-muted-foreground" aria-hidden="true">
                  <Icon name={reason ? 'lock' : item.icon} size={18} />
                </span>
                <div className="min-w-0">
                  <p className={`text-sm font-medium ${reason ? 'text-muted-foreground' : 'text-foreground'}`}>{name}</p>
                  <p className="text-sm text-muted-foreground">{reason ?? t(moduleDescriptionKey(item.code))}</p>
                </div>
              </div>
              {reason ? (
                <span className="modern-badge">{t('modules.menu.badgeUnavailable')}</span>
              ) : (
                <button
                  type="button"
                  role="switch"
                  aria-checked={!item.hidden}
                  aria-label={t('modules.menu.show', { name })}
                  disabled={busy === item.code}
                  onClick={() => void toggle(item)}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
                    item.hidden ? 'bg-muted-foreground/40' : 'bg-primary'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform ${
                      item.hidden ? '' : 'translate-x-5'
                    }`}
                  />
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">{t('modules.menu.footnote')}</p>
    </section>
  )
}

export default ModulesMenuCard
