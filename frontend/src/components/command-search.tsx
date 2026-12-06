'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '@/contexts/auth-context'
import { useModules } from '@/contexts/modules-context'
import { useTenant } from '@/contexts/tenant-context'
import { useTranslation } from '@/contexts/language-context'
import { Icon } from '@/components/ui/icon'
import { searchCommands, isSearchShortcut } from '@/lib/command-search'
import { visibleMenuScreens } from '@/lib/screens'
import { lockBody } from '@/lib/body-lock'

/**
 * A busca global: Ctrl K (ou Cmd K) abre de qualquer tela do painel.
 *
 * Oferece as telas que a sessão já abre (as mesmas do menu) e, para qualquer
 * texto, a busca em Equipamentos — que entende serial, PPPoE, nome e ID do
 * cliente. Não chama API própria: reaproveita a lista que já existe.
 */
export function CommandSearch({ open, onOpenChange }: { open: boolean, onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { can, user } = useAuth()
  const { isSaas } = useTenant()
  const { isModuleEnabled } = useModules()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const screens = useMemo(
    () => visibleMenuScreens({ can, isSaas, isPlatformAdmin: Boolean(user?.isPlatformAdmin), isModuleEnabled })
      .filter((screen) => !screen.platformOnly)
      .map((screen) => ({ href: screen.href, label: t(screen.labelKey), icon: screen.icon })),
    [can, isSaas, user?.isPlatformAdmin, isModuleEnabled, t]
  )
  const results = useMemo(
    () => searchCommands(query, screens, (q) => t('search.devices', { query: q })),
    [query, screens, t]
  )
  // Sem permissão para ver aparelhos, a busca de equipamentos não é oferecida.
  const canSearchDevices = can('devices.list')
  const visible = canSearchDevices ? results : results.filter((r) => r.kind !== 'devices')

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isSearchShortcut(event)) {
        event.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpenChange])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
    const release = lockBody()
    inputRef.current?.focus()
    return release
  }, [open])

  useEffect(() => { setIndex(0) }, [query])

  if (!open) return null

  const go = (href: string) => {
    onOpenChange(false)
    navigate(href)
  }
  const onInputKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); onOpenChange(false) }
    else if (event.key === 'ArrowDown') { event.preventDefault(); setIndex((i) => Math.min(i + 1, visible.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex((i) => Math.max(i - 1, 0)) }
    else if (event.key === 'Enter' && visible[index]) { event.preventDefault(); go(visible[index].href) }
  }

  return (
    <div className="fixed inset-0 z-2500 flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label={t('search.aria')}>
      <button type="button" className="absolute inset-0 cursor-default bg-black/55" onClick={() => onOpenChange(false)} aria-label={t('common.close')} />
      <div className="relative w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl">
        <div className="flex items-center gap-3 border-b border-border px-4">
          <Icon name="search" size={19} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKey}
            placeholder={t('search.placeholder')}
            aria-label={t('search.aria')}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-search-list"
            aria-activedescendant={visible[index] ? `command-${index}` : undefined}
            className="h-14 min-w-0 flex-1 bg-transparent text-base outline-hidden placeholder:text-muted-foreground"
          />
        </div>
        <ul id="command-search-list" role="listbox" className="max-h-80 overflow-y-auto p-2">
          {!query.trim() && <li className="px-3 pb-1 pt-2 text-xs font-semibold text-muted-foreground">{t('search.screens')}</li>}
          {visible.map((result, i) => (
            <li key={result.id} id={`command-${i}`} role="option" aria-selected={i === index}>
              <button
                type="button"
                onMouseEnter={() => setIndex(i)}
                onClick={() => go(result.href)}
                className={`flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-start text-sm ${i === index ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
              >
                <Icon name={result.icon} size={18} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate font-medium">{result.label}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="border-t border-border px-4 py-2 text-xs text-muted-foreground">{t('search.hint')}</div>
      </div>
    </div>
  )
}
