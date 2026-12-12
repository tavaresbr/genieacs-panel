'use client'

import { useEffect, useMemo, useState } from 'react'
import { modulesAPI, usersAPI, type ModuleAccessRule, type ModulesOverview, type Operator } from '@/lib/api'
import { ROLE_LABEL_KEYS } from '@/lib/permissions'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import type { TranslationKey } from '@/lib/i18n/dictionary'
import { moduleNameKey } from '@/components/settings/use-module-actions'

/** Os perfis que o administrador marca; o proprietário sempre passa e fica fora da lista. */
export const MODULE_ACCESS_ROLES = ['admin', 'tech', 'viewer'] as const

type PersonMode = 'follow' | 'allow' | 'deny'

/**
 * O resumo de uma regra para o botão do cartão: "Todos os perfis",
 * "Administrador, Técnico" ou "Só o proprietário", mais as exceções.
 */
export function accessSummary(
  rule: ModuleAccessRule | null | undefined,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
  roleLabel: (role: string) => string
): string {
  const roles = rule?.roles ?? [...MODULE_ACCESS_ROLES]
  const base = roles.length === MODULE_ACCESS_ROLES.length
    ? t('modules.access.summaryAll')
    : roles.length === 0
      ? t('modules.access.summaryOwnerOnly')
      : MODULE_ACCESS_ROLES.filter((role) => roles.includes(role)).map(roleLabel).join(', ')
  const exceptions = (rule?.allow.length ?? 0) + (rule?.deny.length ?? 0)
  return exceptions > 0 ? t('modules.access.summaryExceptions', { summary: base, count: exceptions }) : base
}

/**
 * "Quem pode usar" um módulo: os perfis marcados e as exceções por pessoa.
 * Vale no menu e na API — quem não tem acesso recebe recusa até digitando o
 * endereço. O proprietário sempre passa. Abre só para quem gerencia a equipe.
 */
export function ModuleAccessDialog({
  code, rule, onClose, onSaved
}: {
  code: string
  rule: ModuleAccessRule | null | undefined
  onClose: () => void
  onSaved: (overview: ModulesOverview) => void
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [roles, setRoles] = useState<string[]>(() => rule?.roles ?? [...MODULE_ACCESS_ROLES])
  const [modes, setModes] = useState<Record<number, PersonMode>>(() => {
    const start: Record<number, PersonMode> = {}
    for (const id of rule?.allow ?? []) start[id] = 'allow'
    for (const id of rule?.deny ?? []) start[id] = 'deny'
    return start
  })
  const [people, setPeople] = useState<Operator[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const name = t(moduleNameKey(code))

  useEffect(() => {
    let alive = true
    void usersAPI.list().then((res) => {
      if (!alive) return
      if (res.success && res.data) setPeople(res.data.users.filter((user) => user.role !== 'owner'))
      else setLoadFailed(true)
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const payload = useMemo<ModuleAccessRule>(() => {
    // Só quem ainda é da equipe: quem saiu não aparece na lista e não deve voltar na regra.
    const current = new Set((people ?? []).map((person) => person.id))
    const keep = ([id]: [string, PersonMode]) => !people || current.has(Number(id))
    return {
      roles,
      allow: Object.entries(modes).filter(keep).filter(([, mode]) => mode === 'allow').map(([id]) => Number(id)),
      deny: Object.entries(modes).filter(keep).filter(([, mode]) => mode === 'deny').map(([id]) => Number(id))
    }
  }, [roles, modes, people])

  const toggleRole = (role: string) =>
    setRoles((current) => (current.includes(role) ? current.filter((r) => r !== role) : [...current, role]))

  const save = async () => {
    setSaving(true)
    try {
      const res = await modulesAPI.setAccess(code, payload)
      if (res.success && res.data) {
        toast.success(t('modules.access.saved'))
        onSaved(res.data)
        onClose()
      } else {
        toast.error(res.message || t('modules.access.saveFailed'))
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="module-access-title" data-testid="module-access">
      <div className="modal-panel modern-card flex max-h-[90vh] w-full max-w-lg flex-col">
        <div className="border-b border-border p-5">
          <h2 id="module-access-title" className="text-base font-semibold text-foreground">
            {t('modules.access.title', { name })}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t('modules.access.description')}</p>
        </div>

        <div className="space-y-5 overflow-y-auto p-5">
          <fieldset>
            <legend className="text-sm font-semibold text-foreground">{t('modules.access.byRole')}</legend>
            <label className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" checked disabled />
              {t(ROLE_LABEL_KEYS.owner)} ({t('modules.access.ownerAlways')})
            </label>
            {MODULE_ACCESS_ROLES.map((role) => (
              <label key={role} className="mt-2 flex items-center gap-2 text-sm text-foreground">
                <input type="checkbox" checked={roles.includes(role)} onChange={() => toggleRole(role)} />
                {t(ROLE_LABEL_KEYS[role])}
              </label>
            ))}
          </fieldset>

          <div>
            <h3 className="text-sm font-semibold text-foreground">{t('modules.access.byPerson')}</h3>
            {loadFailed && <p className="mt-2 text-sm text-destructive">{t('modules.access.loadFailed')}</p>}
            {!people && !loadFailed && <p className="mt-2 text-sm text-muted-foreground">{t('common.saving')}</p>}
            {people && people.length === 0 && (
              <p className="mt-2 text-sm text-muted-foreground">{t('modules.access.noPeople')}</p>
            )}
            {people && people.length > 0 && (
              <ul className="mt-2 divide-y divide-border">
                {people.map((person) => (
                  <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{person.username}</p>
                      <p className="text-xs text-muted-foreground">{t(ROLE_LABEL_KEYS[person.role])}</p>
                    </div>
                    <select
                      className="modern-input w-auto"
                      aria-label={t('modules.access.personAria', { name: person.username, module: name })}
                      value={modes[person.id] ?? 'follow'}
                      onChange={(event) => {
                        const mode = event.target.value as PersonMode
                        setModes((current) => {
                          const next = { ...current }
                          if (mode === 'follow') delete next[person.id]
                          else next[person.id] = mode
                          return next
                        })
                      }}
                    >
                      <option value="follow">{t('modules.access.personFollow')}</option>
                      <option value="allow">{t('modules.access.personAllow')}</option>
                      <option value="deny">{t('modules.access.personDeny')}</option>
                    </select>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-border p-4">
          <button type="button" className="modern-button-secondary" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </button>
          <button type="button" className="modern-button" onClick={() => void save()} disabled={saving || (!people && !loadFailed)}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </div>
    </div>
  )
}

export default ModuleAccessDialog
