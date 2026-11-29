'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { modulesAPI, type PanelModule } from '@/lib/api'
import { useAuth } from '@/contexts/auth-context'

interface ModulesContextValue {
  modules: PanelModule[]
  /** `true` até a lista chegar: sem ela nada some do menu (o padrão é tudo ligado). */
  isModuleEnabled: (code: string | undefined) => boolean
  reload: () => Promise<void>
  setModules: (modules: PanelModule[]) => void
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
  const [modules, setModules] = useState<PanelModule[]>([])
  const platformSession = Boolean(user?.platform)

  const reload = useCallback(async () => {
    if (!isAuthenticated || platformSession) {
      setModules([])
      return
    }
    const res = await modulesAPI.list()
    if (res.success && res.data) setModules(res.data.modules)
  }, [isAuthenticated, platformSession])

  useEffect(() => {
    void reload()
  }, [reload])

  const value = useMemo<ModulesContextValue>(() => ({
    modules,
    isModuleEnabled: (code) => {
      if (!code) return true
      const found = modules.find((item) => item.code === code)
      return found ? found.enabled : true
    },
    reload,
    setModules
  }), [modules, reload])

  return <ModulesContext.Provider value={value}>{children}</ModulesContext.Provider>
}

export function useModules(): ModulesContextValue {
  const ctx = useContext(ModulesContext)
  if (!ctx) throw new Error('useModules must be used within ModulesProvider')
  return ctx
}
