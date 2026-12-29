import { useCallback, useEffect, useState } from 'react'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { todayInBrazil } from '@/lib/date-format'
import { failureText } from '@/lib/failure-message'
import type { FinanceKind, SummaryPick } from '@/lib/finance'
import { summaryPickFilters, withoutSettled } from '@/lib/finance-form'
import { downloadBlob } from '@/lib/open-blob'

/** Os filtros que as duas listas têm; cada tela soma o seu (categoria, origem). */
export interface FinanceListFilters {
  status: string
  from: string
  to: string
  settledFrom: string
  settledTo: string
  q: string
  page: number
}

interface ApiResult { success: boolean; message?: string }

/**
 * O estado das listas do financeiro: filtros, busca com espera, leitura,
 * releitura depois de gravar, cartões do resumo e exportação. `source` é
 * lido só na montagem.
 */
export function useFinanceList<F extends FinanceListFilters, D extends { rows: unknown[] }>(source: {
  kind: FinanceKind
  initialFilters: () => F
  list: (filters: F) => Promise<ApiResult & { data?: D }>
  exportCsv: (filters: F) => Promise<ApiResult & { blob?: Blob; filename?: string }>
  /** Nome do CSV quando a resposta não traz um. */
  filename: string
}) {
  const { t } = useTranslation()
  const toast = useToast()
  const [{ kind, initialFilters, list, exportCsv: fetchCsv, filename }] = useState(source)
  const [filters, setFilters] = useState<F>(initialFilters)
  const [search, setSearch] = useState('')
  const [data, setData] = useState<D | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  /** Sobe depois de cada gravação: a releitura usa os filtros de agora, não os de quando a ação começou. */
  const [reloadKey, setReloadKey] = useState(0)
  const reload = useCallback(() => setReloadKey((key) => key + 1), [])

  const update = useCallback((patch: Partial<FinanceListFilters> | Partial<F>) =>
    setFilters((now) => ({ ...now, page: 1, ...patch })), [])

  // Resposta lenta de um filtro antigo não sobrescreve a do atual.
  useEffect(() => {
    let stale = false
    setLoading(true)
    void list(filters).then((res) => {
      if (stale) return
      if (res.success && res.data) {
        // A última linha da página foi excluída: volta uma.
        if (res.data.rows.length === 0 && filters.page > 1) {
          setFilters((now) => ({ ...now, page: now.page - 1 }))
          return
        }
        setData(res.data)
        setError('')
      } else {
        setData(null)
        setError(failureText(t('finance.payables.loadFailed'), res))
      }
      setLoading(false)
    })
    return () => { stale = true }
    // `list` não muda depois da montagem.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, reloadKey, t])

  useEffect(() => {
    const q = search.trim()
    if (q === filters.q) return undefined
    const timer = window.setTimeout(() => update({ q }), 300)
    return () => window.clearTimeout(timer)
  }, [search, filters.q, update])

  const pick = (chosen: SummaryPick) => {
    // A caixa de busca também: senão a espera reaplicaria o texto digitado.
    setSearch('')
    update(summaryPickFilters(chosen, kind, todayInBrazil(), filters))
  }

  const settledOnly = Boolean(filters.settledFrom)
  const clearSettled = () => update(withoutSettled(todayInBrazil()))
  // Trocar a situação desfaz o recorte por dia da baixa, que só tem contas quitadas.
  const changeStatus = (status: F['status']) =>
    update({ ...(settledOnly ? withoutSettled(todayInBrazil()) : {}), status })

  const exportCsv = async () => {
    setExporting(true)
    try {
      const res = await fetchCsv({ ...filters, page: 1 })
      if (!res.success || !res.blob) {
        toast.error(failureText(t('finance.action.exportFailed'), res))
        return
      }
      downloadBlob(res.blob, res.filename || filename)
    } finally {
      setExporting(false)
    }
  }

  return {
    filters, update, search, setSearch, data, loading, error, reload,
    pick, settledOnly, clearSettled, changeStatus, exporting, exportCsv
  }
}
