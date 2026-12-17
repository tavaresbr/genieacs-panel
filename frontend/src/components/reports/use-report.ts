import { useCallback, useEffect, useRef, useState } from 'react'
import { reportsAPI, type ReportParams } from '@/lib/api'
import { useTranslation } from '@/contexts/language-context'

/**
 * Lê um relatório e o relê quando o filtro muda. Resposta lenta de um filtro
 * que já não é o atual não sobrescreve a do atual (como `sales-report-panel`).
 */
export function useReport<T>(slug: string, params: ReportParams) {
  const { t } = useTranslation()
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const pedido = useRef(0)
  const key = JSON.stringify(params)

  useEffect(() => {
    const meu = ++pedido.current
    setLoading(true)
    setError('')
    void reportsAPI.get<T>(slug, JSON.parse(key) as ReportParams).then((res) => {
      if (meu !== pedido.current) return
      if (res.success && res.data) setData(res.data)
      else { setData(null); setError(res.message || t('reports.loadFailed')) }
      setLoading(false)
    })
  }, [slug, key, t])

  return { data, error, loading }
}

/** Baixa a planilha do relatório com o filtro atual. */
export function useReportExport(slug: string, params: ReportParams) {
  const { t } = useTranslation()
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const run = useCallback(async () => {
    setExporting(true)
    setError('')
    try {
      const res = await reportsAPI.exportCsv(slug, params)
      if (!res.success || !res.blob) {
        setError(res.message || t('reports.exportFailed'))
        return
      }
      const url = URL.createObjectURL(res.blob)
      const link = document.createElement('a')
      link.href = url
      link.download = res.filename || `${slug}.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } finally {
      setExporting(false)
    }
  }, [slug, params, t])
  return { exporting, error, run }
}
