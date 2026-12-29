import { useCallback, useEffect, useRef, useState } from 'react'
import { AsaasFreshness } from '@/components/finance/asaas-freshness'
import { FinanceFilters } from '@/components/finance/finance-filters'
import { FinancePagination } from '@/components/finance/finance-pagination'
import { FinanceSummary } from '@/components/finance/finance-summary'
import { ReceivableFormModal } from '@/components/finance/receivable-form'
import { ReceivablesTable } from '@/components/finance/receivables-table'
import { SettleDialog } from '@/components/finance/settle-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { financeAPI, type Receivable, type ReceivableFilters, type ReceivableList } from '@/lib/api'
import { todayInBrazil } from '@/lib/date-format'
import { failureText } from '@/lib/failure-message'
import type { SummaryPick } from '@/lib/finance'
import { defaultPeriod, summaryPickFilters, withoutSettled } from '@/lib/finance-form'
import { downloadBlob } from '@/lib/open-blob'

type Status = NonNullable<ReceivableFilters['status']>
type Source = NonNullable<ReceivableFilters['source']>

interface Filters {
  status: Status
  from: string
  to: string
  settledFrom: string
  settledTo: string
  source: Source
  q: string
  page: number
}

/** A importação do Asaas segue em segundo plano: espera um pouco antes de reler. */
const REFRESH_DELAY_MS = 5000

const initialFilters = (): Filters => ({
  status: 'all', ...defaultPeriod(todayInBrazil()), settledFrom: '', settledTo: '', source: 'all', q: '', page: 1
})

/** `/finance/receivables`: contas a receber. */
export default function FinanceReceivablesPage() {
  const { t } = useTranslation()
  const toast = useToast()
  const [filters, setFilters] = useState<Filters>(initialFilters)
  const [search, setSearch] = useState('')
  const [data, setData] = useState<ReceivableList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  /** `null` fechado; `{ row: null }` conta nova. */
  const [form, setForm] = useState<{ row: Receivable | null } | null>(null)
  const [receiving, setReceiving] = useState<Receivable | null>(null)
  /** Sobe depois de cada gravação: a releitura usa os filtros de agora, não os de quando a ação começou. */
  const [reloadKey, setReloadKey] = useState(0)
  const reload = () => setReloadKey((key) => key + 1)

  const update = useCallback((patch: Partial<Filters>) => setFilters((now) => ({ ...now, page: 1, ...patch })), [])

  // Resposta lenta de um filtro antigo não sobrescreve a do atual.
  useEffect(() => {
    let stale = false
    setLoading(true)
    void financeAPI.listReceivables(filters).then((res) => {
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
  }, [filters, reloadKey, t])

  useEffect(() => {
    const q = search.trim()
    if (q === filters.q) return undefined
    const timer = window.setTimeout(() => update({ q }), 300)
    return () => window.clearTimeout(timer)
  }, [search, filters.q, update])

  // A releitura atrasada do "Atualizar do Asaas" não sobrevive à tela.
  const mounted = useRef(false)
  const delayed = useRef<number | undefined>(undefined)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(delayed.current)
    }
  }, [])

  const pick = (chosen: SummaryPick) =>
    update(summaryPickFilters(chosen, 'receivables', todayInBrazil(), filters) as Partial<Filters>)

  const settledOnly = Boolean(filters.settledFrom)
  const clearSettled = () => update(withoutSettled(todayInBrazil()))
  // Trocar a situação desfaz o recorte por dia do recebimento, que só tem contas recebidas.
  const changeStatus = (status: Status) => update({ ...(settledOnly ? withoutSettled(todayInBrazil()) : {}), status })

  const exportCsv = async () => {
    setExporting(true)
    try {
      const res = await financeAPI.exportReceivables({ ...filters, page: 1 })
      if (!res.success || !res.blob) {
        toast.error(failureText(t('finance.action.exportFailed'), res))
        return
      }
      downloadBlob(res.blob, res.filename || 'contas-a-receber.csv')
    } finally {
      setExporting(false)
    }
  }

  const refreshAsaas = async () => {
    setRefreshing(true)
    const res = await financeAPI.refreshAsaas()
    if (!mounted.current) return
    if (!res.success) {
      setRefreshing(false)
      toast.error(failureText(t('finance.asaas.refreshFailed'), res))
      return
    }
    toast.success(t('finance.asaas.refreshStarted'))
    delayed.current = window.setTimeout(() => { setRefreshing(false); reload() }, REFRESH_DELAY_MS)
  }

  const receive = async (row: Receivable, { date, amountCents }: { date: string; amountCents: number }) => {
    // No Asaas a baixa é sempre pelo valor da cobrança; só a data vai.
    const res = row.source === 'asaas'
      ? await financeAPI.receiveAsaasCharge(row.id, { paymentDate: date })
      : await financeAPI.receiveReceivable(row.id, { receivedAt: date, receivedAmountCents: amountCents })
    if (!res.success) return failureText(t('finance.receivables.receiveFailed'), res)
    toast.success(t('finance.receivables.received'))
    setReceiving(null)
    reload()
    return null
  }

  const unreceive = async (row: Receivable) => {
    if (!await confirmDialog(t('finance.receivables.unreceiveConfirm', { name: row.customerName }))) return
    const res = await financeAPI.unreceiveReceivable(row.id)
    if (!res.success) { toast.error(failureText(t('finance.receivables.unreceiveFailed'), res)); return }
    toast.success(t('finance.receivables.unreceived'))
    reload()
  }

  const remove = async (row: Receivable) => {
    if (!await confirmDialog(t('finance.payables.deleteConfirm', { name: row.customerName }), { danger: true })) return
    const res = await financeAPI.removeReceivable(row.id)
    if (!res.success) { toast.error(failureText(t('finance.payables.deleteFailed'), res)); return }
    toast.success(t('finance.payables.deleted'))
    reload()
  }

  return (
    <div className="page-shell">
      <div className="page-frame space-y-4">
        <header className="page-header">
          <div>
            <p className="page-kicker">{t('finance.kicker')}</p>
            <h1 className="page-title">{t('finance.receivables.title')}</h1>
            <p className="page-description">{t('finance.receivables.description')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="modern-button-secondary" disabled={exporting} onClick={() => void exportCsv()}>
              <Icon name="download" size={17} /> {t('finance.action.export')}
            </button>
            <button type="button" className="modern-button" onClick={() => setForm({ row: null })}>
              <Icon name="plus" size={17} /> {t('finance.receivables.new')}
            </button>
          </div>
        </header>

        {data && <FinanceSummary summary={data.summary} kind="receivables" onPick={pick} />}

        <FinanceFilters
          status={filters.status}
          statusOptions={[
            { value: 'all', label: t('finance.filter.all') },
            { value: 'open', label: t('finance.status.open') },
            { value: 'overdue', label: t('finance.filter.overdue') },
            { value: 'received', label: t('finance.filter.received') }
          ]}
          onStatus={(status) => changeStatus(status as Status)}
          from={filters.from}
          to={filters.to}
          onPeriod={update}
          periodDisabled={filters.status === 'overdue'}
          settled={settledOnly ? { label: t('finance.filter.receivedThisMonth'), onClear: clearSettled } : undefined}
          extra={{
            label: t('finance.column.source'),
            value: filters.source,
            options: [
              { value: 'all', label: t('finance.filter.all') },
              { value: 'asaas', label: t('finance.source.asaas') },
              { value: 'manual', label: t('finance.filter.sourceManual') }
            ],
            onChange: (value) => update({ source: value as Source })
          }}
          search={search}
          onSearch={setSearch}
          searchPlaceholder={t('finance.filter.searchReceivables')}
        />

        {data && <AsaasFreshness asaas={data.asaas} refreshing={refreshing} onRefresh={() => void refreshAsaas()} />}

        {error && !loading && <p className="modern-card py-8 text-center text-sm text-destructive" role="alert">{error}</p>}
        {!data && loading && <p className="modern-card py-8 text-center text-sm text-muted-foreground">{t('common.loading')}</p>}

        {data && (data.rows.length === 0 ? (
          <section className="modern-card empty-state">
            <div className="empty-state-icon"><Icon name="cash-in" size={22} /></div>
            <h2 className="empty-state-title">{t('finance.payables.empty')}</h2>
            <button type="button" className="modern-button mt-5" onClick={() => setForm({ row: null })}>
              <Icon name="plus" size={17} /> {t('finance.receivables.new')}
            </button>
          </section>
        ) : (
          <div className="space-y-4" aria-busy={loading}>
            <ReceivablesTable
              rows={data.rows}
              onReceive={setReceiving}
              onEdit={(row) => setForm({ row })}
              onUnreceive={(row) => void unreceive(row)}
              onDelete={(row) => void remove(row)}
            />
            <FinancePagination
              page={data.page} pageSize={data.pageSize} total={data.total} loading={loading}
              onPage={(page) => update({ page })}
            />
          </div>
        ))}
      </div>

      {form && (
        <ReceivableFormModal
          receivable={form.row}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); reload() }}
        />
      )}
      {receiving && (
        <SettleDialog
          kind="receivables"
          title={t('finance.settle.receiveTitle', { name: receiving.customerName || receiving.description })}
          defaultAmountCents={receiving.amountCents}
          fixedAmount={receiving.source === 'asaas'}
          warning={receiving.source === 'asaas' ? t('finance.settle.asaasWarning') : undefined}
          onConfirm={(settlement) => receive(receiving, settlement)}
          onClose={() => setReceiving(null)}
        />
      )}
    </div>
  )
}
