'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { modulesAPI, type ModulesOverview, type PanelModule } from '@/lib/api'
import { useAuth } from '@/contexts/auth-context'

interface ModulesContextValue {
  modules: PanelModule[]
  overview: ModulesOverview | null
  /** `true` até a lista chegar: sem ela nada some do menu (o padrão é tudo ligado). */
  isModuleEnabled: (code: string | undefined) => boolean
  reload: () => Promise<void>
  setOverview: (overview: ModulesOverview) => void
}

const ModulesContext = createContext<ModulesContextValue | null>(null)

/**
 * Os módulos que o provedor ligou e desligou (Configurações > Módulos).
 *
 * A lista vem uma vez por sessão e é trocada pela resposta de cada mudança. Se
 * a leitura falhar, vale o padrão — tudo ligado —, porque esconder o menu de
 * quem não fez nada seria pior do que mostrar um item que o servidor ainda
 * recusa com 403.
 */
export function ModulesProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, user } = useAuth()
  const [overview, setOverview] = useState<ModulesOverview | null>(null)
  const modules = useMemo<PanelModule[]>(() => overview?.modules ?? [], [overview])
  const platformSession = Boolean(user?.platform)

  const reload = useCallback(async () => {
    if (!isAuthenticated || platformSession) {
      setOverview(null)
      return
    }
    const res = await modulesAPI.list()
    if (res.success && res.data) setOverview(res.data)
  }, [isAuthenticated, platformSession])

  useEffect(() => {
    void reload()
  }, [reload])

  const value = useMemo<ModulesContextValue>(() => ({
    modules,
    overview,
    isModuleEnabled: (code) => {
      if (!code) return true
      const found = modules.find((item) => item.code === code)
      return found ? found.enabled : true
    },
    reload,
    setOverview
  }), [modules, overview, reload])

  return <ModulesContext.Provider value={value}>{children}</ModulesContext.Provider>
}

export function useModules(): ModulesContextValue {
  const ctx = useContext(ModulesContext)
  if (!ctx) throw new Error('useModules must be used within ModulesProvider')
  return ctx
}
