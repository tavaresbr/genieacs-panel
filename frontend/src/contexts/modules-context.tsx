'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { modulesAPI, type ModulesOverview, type PanelModule } from '@/lib/api'
import { useAuth } from '@/contexts/auth-context'

interface ModulesContextValue {
  modules: PanelModule[]
  overview: ModulesOverview | null
  /**
   * O menu mostra o módulo: ligado, liberado para esta pessoa e não escondido
   * por ela em "Meu menu". `true` até a lista chegar: sem ela nada some.
   */
  isModuleEnabled: (code: string | undefined) => boolean
  /** A pessoa pode usar o módulo (ligado e liberado), escondido ou não: vale para as telas de configuração. */
  isModuleUsable: (code: string | undefined) => boolean
  /** A primeira leitura da lista terminou (com sucesso ou não). Quem guarda rota espera por isto. */
  loaded: boolean
  reload: () => Promise<void>
  setOverview: (overview: ModulesOverview) => void
}

const ModulesContext = createContext<ModulesContextValue | null>(null)

/**
 * Os módulos que o provedor ligou e desligou (Configurações > Módulos).
 *
 * A lista vem ao entrar, é trocada pela resposta de cada mudança e é lida de
 * novo quando a pessoa volta para a aba (no máximo a cada 30 segundos), para o
 * menu acompanhar o que outro administrador mudou. Se a leitura falhar, vale
 * o padrão — tudo ligado —, porque esconder o menu de quem não fez nada seria
 * pior do que mostrar um item que o servidor ainda recusa com 403.
 */
export function ModulesProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, user } = useAuth()
  const [overview, setOverview] = useState<ModulesOverview | null>(null)
  const [loaded, setLoaded] = useState(false)
  const modules = useMemo<PanelModule[]>(() => overview?.modules ?? [], [overview])
  const platformSession = Boolean(user?.platform)

  const reload = useCallback(async () => {
    if (!isAuthenticated) {
      setOverview(null)
      setLoaded(false)
      return
    }
    if (platformSession) {
      setOverview(null)
      setLoaded(true)
      return
    }
    const res = await modulesAPI.list()
    if (res.success && res.data) setOverview(res.data)
    setLoaded(true)
  }, [isAuthenticated, platformSession])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    if (!isAuthenticated || platformSession) return undefined
    let last = Date.now()
    const refresh = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 30_000) return
      last = Date.now()
      void reload()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [isAuthenticated, platformSession, reload])

  const value = useMemo<ModulesContextValue>(() => ({
    modules,
    overview,
    isModuleEnabled: (code) => {
      if (!code) return true
      const found = modules.find((item) => item.code === code)
      return found ? found.enabled && found.allowed && !found.hidden : true
    },
    isModuleUsable: (code) => {
      if (!code) return true
      const found = modules.find((item) => item.code === code)
      return found ? found.enabled && found.allowed : true
    },
    loaded,
    reload,
    setOverview
  }), [modules, overview, loaded, reload])

  return <ModulesContext.Provider value={value}>{children}</ModulesContext.Provider>
}

export function useModules(): ModulesContextValue {
  const ctx = useContext(ModulesContext)
  if (!ctx) throw new Error('useModules must be used within ModulesProvider')
  return ctx
}
