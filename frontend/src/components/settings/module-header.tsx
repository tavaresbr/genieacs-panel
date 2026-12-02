'use client'

import { useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { useAuth } from '@/contexts/auth-context'
import { useModules } from '@/contexts/modules-context'
import { ROLE_LABEL_KEYS, normalizeRole } from '@/lib/permissions'
import { ModuleAccessDialog, accessSummary } from '@/components/settings/module-access-dialog'
import { useTranslation } from '@/contexts/language-context'
import { formatMoney } from '@/lib/money'
import { moduleDescriptionKey, moduleNameKey, useModuleActions } from '@/components/settings/use-module-actions'

/**
 * A página de um módulo (Configurações > Módulos > WhatsApp): o cabeçalho com
 * o interruptor e a origem do acesso, e logo abaixo a tela de configuração
 * que o módulo já tinha (quem a desenha é `settings.tsx`).
 */
export function ModuleHeader({ code, onBack }: { code: string; onBack: () => void }) {
  const { t } = useTranslation()
  const { modules, busy, canWrite, nameOf, toggle, sourceLabel } = useModuleActions()
  const { can } = useAuth()
  const { setOverview } = useModules()
  const [accessOpen, setAccessOpen] = useState(false)
  const item = modules.find((m) => m.code === code)
  if (!item) return null
  const roleLabel = (role: string) => t(ROLE_LABEL_KEYS[normalizeRole(role)])

  const dependsOn = item.dependsOn.map(nameOf).join(', ')
  const usedBy = modules.filter((m) => m.dependsOn.includes(code)).map((m) => nameOf(m.code)).join(', ')
  const billing = item.source === 'addon' && item.addon
    ? t('modules.about.billingAddon', { amount: formatMoney(item.addon.cycleCents, item.addon.currency) })
    : t('modules.about.billingNone')
  const badge = item.enabled
    ? { cls: 'modern-badge-success', label: t('modules.badge.on') }
    : { cls: 'modern-badge', label: t('modules.badge.off') }

  return (
    <div className="mb-6 space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground lg:min-h-0"
      >
        <Icon name="chevron-left" size={16} />
        {t('modules.page.back')}
      </button>

      <div className="modern-card p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
              <Icon name={item.icon} size={22} />
            </span>
            <div className="min-w-0">
              <h2 className="section-heading">{nameOf(code)}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{t(moduleDescriptionKey(code))}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className={badge.cls}>{badge.label}</span>
            <button
              type="button"
              role="switch"
              aria-checked={item.switchedOn}
              aria-label={t('modules.switchAria', { name: nameOf(code) })}
              disabled={!canWrite || busy === code}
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
          </div>
        </div>

        <dl className="mt-4 grid gap-x-6 gap-y-2 border-t border-border pt-4 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('modules.about.origin')}</dt>
            <dd className="text-right text-foreground">{sourceLabel(item)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('modules.about.billing')}</dt>
            <dd className="text-right text-foreground">{billing}</dd>
          </div>
          {can('operators.manage') && (
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t('modules.about.access')}</dt>
              <dd className="text-right">
                <button
                  type="button"
                  className="text-sm font-medium text-primary hover:underline"
                  aria-label={t('modules.access.buttonAria', { name: nameOf(code) })}
                  onClick={() => setAccessOpen(true)}
                >
                  {accessSummary(item.access, t, roleLabel)}
                </button>
              </dd>
            </div>
          )}
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('modules.about.ifOff')}</dt>
            <dd className="text-right text-foreground">{t('modules.about.ifOffText')}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('modules.about.dependencies')}</dt>
            <dd className="text-right text-foreground">
              {dependsOn || usedBy
                ? [dependsOn && t('modules.dependsOn', { names: dependsOn }), usedBy && t('modules.about.usedBy', { names: usedBy })]
                  .filter(Boolean).join(' · ')
                : t('modules.about.dependenciesNone')}
            </dd>
          </div>
        </dl>
      </div>
      {accessOpen && (
        <ModuleAccessDialog code={code} rule={item.access} onClose={() => setAccessOpen(false)} onSaved={setOverview} />
      )}
    </div>
  )
}

export default ModuleHeader
