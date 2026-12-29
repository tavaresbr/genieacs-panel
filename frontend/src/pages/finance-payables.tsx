import { useCallback, useEffect, useState } from 'react'
import { FinanceFilters } from '@/components/finance/finance-filters'
import { FinanceModal } from '@/components/finance/finance-modal'
import { FinancePagination } from '@/components/finance/finance-pagination'
import { FinanceSummary } from '@/components/finance/finance-summary'
import { PayableFormModal } from '@/components/finance/payable-form'
import { PayablesTable } from '@/components/finance/payables-table'
import { SettleDialog } from '@/components/finance/settle-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { financeAPI, type Payable, type PayableFilters, type PayableList } from '@/lib/api'
import { displayDate, todayInBrazil } from '@/lib/date-format'
import { failureText } from '@/lib/failure-message'
import { FINANCE_CATEGORIES, categoryLabelKey, type FinanceCategory, type SummaryPick } from '@/lib/finance'
import { defaultPeriod, summaryPickFilters, withoutSettled } from '@/lib/finance-form'
import { downloadBlob, openBlobInTab } from '@/lib/open-blob'

type Status = NonNullable<PayableFilters['status']>

interface Filters {
  status: Status
  from: string
  to: string
  settledFrom: string
  settledTo: string
  category: FinanceCategory | ''
  q: string
  page: number
}

const initialFilters = (): Filters => ({
  status: 'all', ...defaultPeriod(todayInBrazil()), settledFrom: '', settledTo: '', category: '', q: '', page: 1
})

const toQuery = ({ category, ...filters }: Filters): PayableFilters => ({ ...filters, category: category || undefined })

/** `/finance/payables`: contas a pagar. */
export default function FinancePayablesPage() {
  const { t } = useTranslation()
  const toast = useToast()
  const [filters, setFilters] = useState<Filters>(initialFilters)
  const [search, setSearch] = useState('')
  const [data, setData] = useState<PayableList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  /** `null` fechado; `{ row: null }` conta nova. */
  const [form, setForm] = useState<{ row: Payable | null } | null>(null)
  const [paying, setPaying] = useState<Payable | null>(null)
  const [deleting, setDeleting] = useState<Payable | null>(null)
  /** Sobe depois de cada gravação: a releitura usa os filtros de agora, não os de quando a ação começou. */
  const [reloadKey, setReloadKey] = useState(0)
  const reload = () => setReloadKey((key) => key + 1)

  const update = useCallback((patch: Partial<Filters>) => setFilters((now) => ({ ...now, page: 1, ...patch })), [])

  // Resposta lenta de um filtro antigo não sobrescreve a do atual.
  useEffect(() => {
    let stale = false
    setLoading(true)
    void financeAPI.listPayables(toQuery(filters)).then((res) => {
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

  const pick = (chosen: SummaryPick) => update(summaryPickFilters(chosen, 'payables', todayInBrazil(), filters) as Partial<Filters>)

  const settledOnly = Boolean(filters.settledFrom)
  const clearSettled = () => update(withoutSettled(todayInBrazil()))
  // Trocar a situação desfaz o recorte por dia do pagamento, que só tem contas pagas.
  const changeStatus = (status: Status) => update({ ...(settledOnly ? withoutSettled(todayInBrazil()) : {}), status })

  const exportCsv = async () => {
    setExporting(true)
    try {
      const res = await financeAPI.exportPayables(toQuery({ ...filters, page: 1 }))
      if (!res.success || !res.blob) {
        toast.error(failureText(t('finance.action.exportFailed'), res))
        return
      }
      downloadBlob(res.blob, res.filename || 'contas-a-pagar.csv')
    } finally {
      setExporting(false)
    }
  }

  const pay = async (row: Payable, { date, amountCents }: { date: string; amountCents: number }) => {
    const res = await financeAPI.payPayable(row.id, { paidAt: date, paidAmountCents: amountCents })
    if (!res.success || !res.data) return failureText(t('finance.payables.payFailed'), res)
    const next = res.data.next
    toast.success(next
      ? t('finance.payables.paidWithNext', { date: displayDate(next.dueDate) ?? next.dueDate })
      : t('finance.payables.paid'))
    setPaying(null)
    reload()
    return null
  }

  const unpay = async (row: Payable) => {
    if (!await confirmDialog(t('finance.payables.unpayConfirm', { name: row.supplier }))) return
    const res = await financeAPI.unpayPayable(row.id)
    if (!res.success) { toast.error(failureText(t('finance.payables.unpayFailed'), res)); return }
    toast.success(t('finance.payables.unpaid'))
    reload()
  }

  const remove = async (row: Payable, scope: 'one' | 'following') => {
    setDeleting(null)
    const res = await financeAPI.removePayable(row.id, scope)
    if (!res.success) { toast.error(failureText(t('finance.payables.deleteFailed'), res)); return }
    toast.success(t('finance.payables.deleted'))
    reload()
  }

  const askDelete = async (row: Payable) => {
    // Numa série há duas escolhas, que o "tem certeza?" não oferece. A paga não
    // as tem: "esta e as próximas" não apaga o que já foi pago.
    if (row.recurrence !== 'none' && row.status !== 'settled') { setDeleting(row); return }
    if (await confirmDialog(t('finance.payables.deleteConfirm', { name: row.supplier }), { danger: true })) {
      await remove(row, 'one')
    }
  }

  const viewAttachment = async (row: Payable) => {
    const res = await openBlobInTab(() => financeAPI.payableAttachment(row.id))
    if (!res.ok) toast.error(failureText(t('finance.form.openFailed'), res))
  }

  return (
    <div className="page-shell">
      <div className="page-frame space-y-4">
        <header className="page-header">
          <div>
            <p className="page-kicker">{t('finance.kicker')}</p>
            <h1 className="page-title">{t('finance.payables.title')}</h1>
            <p className="page-description">{t('finance.payables.description')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="modern-button-secondary" disabled={exporting} onClick={() => void exportCsv()}>
              <Icon name="download" size={17} /> {t('finance.action.export')}
            </button>
            <button type="button" className="modern-button" onClick={() => setForm({ row: null })}>
              <Icon name="plus" size={17} /> {t('finance.payables.new')}
            </button>
          </div>
        </header>

        {data && <FinanceSummary summary={data.summary} kind="payables" onPick={pick} />}

        <FinanceFilters
          status={filters.status}
          statusOptions={[
            { value: 'all', label: t('finance.filter.all') },
            { value: 'open', label: t('finance.status.open') },
            { value: 'overdue', label: t('finance.filter.overdue') },
            { value: 'paid', label: t('finance.filter.paid') }
          ]}
          onStatus={(status) => changeStatus(status as Status)}
          from={filters.from}
          to={filters.to}
          onPeriod={update}
          periodDisabled={filters.status === 'overdue'}
          settled={settledOnly ? { label: t('finance.filter.paidThisMonth'), onClear: clearSettled } : undefined}
          extra={{
            label: t('finance.column.category'),
            value: filters.category,
            options: [
              { value: '', label: t('finance.filter.allCategories') },
              ...FINANCE_CATEGORIES.map((code) => ({ value: code, label: t(categoryLabelKey(code)) }))
            ],
            onChange: (value) => update({ category: value as FinanceCategory | '' })
          }}
          search={search}
          onSearch={setSearch}
          searchPlaceholder={t('finance.filter.searchPayables')}
        />

        {error && !loading && <p className="modern-card py-8 text-center text-sm text-destructive" role="alert">{error}</p>}
        {!data && loading && <p className="modern-card py-8 text-center text-sm text-muted-foreground">{t('common.loading')}</p>}

        {data && (data.rows.length === 0 ? (
          <section className="modern-card empty-state">
            <div className="empty-state-icon"><Icon name="cash-out" size={22} /></div>
            <h2 className="empty-state-title">{t('finance.payables.empty')}</h2>
            <button type="button" className="modern-button mt-5" onClick={() => setForm({ row: null })}>
              <Icon name="plus" size={17} /> {t('finance.payables.new')}
            </button>
          </section>
        ) : (
          <div className="space-y-4" aria-busy={loading}>
            <PayablesTable
              rows={data.rows}
              onPay={setPaying}
              onEdit={(row) => setForm({ row })}
              onAttachment={(row) => void viewAttachment(row)}
              onUnpay={(row) => void unpay(row)}
              onDelete={(row) => void askDelete(row)}
            />
            <FinancePagination
              page={data.page} pageSize={data.pageSize} total={data.total} loading={loading}
              onPage={(page) => update({ page })}
            />
          </div>
        ))}
      </div>

      {form && (
        <PayableFormModal
          payable={form.row}
          suppliers={data?.suppliers ?? []}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); reload() }}
          onChanged={() => reload()}
        />
      )}
      {paying && (
        <SettleDialog
          kind="payables"
          title={t('finance.settle.payTitle', { name: paying.supplier })}
          defaultAmountCents={paying.amountCents}
          onConfirm={(settlement) => pay(paying, settlement)}
          onClose={() => setPaying(null)}
        />
      )}
      {deleting && (
        <FinanceModal
          title={t('finance.payables.seriesTitle')}
          subtitle={t('finance.payables.seriesIntro', { name: deleting.supplier })}
          onClose={() => setDeleting(null)}
          footer={(
            <>
              <button type="button" className="modern-button-secondary" onClick={() => setDeleting(null)}>{t('common.cancel')}</button>
              <button type="button" className="modern-button-danger" onClick={() => void remove(deleting, 'one')}>{t('finance.payables.seriesOne')}</button>
              <button type="button" className="modern-button-danger" onClick={() => void remove(deleting, 'following')}>{t('finance.payables.seriesFollowing')}</button>
            </>
          )}
        />
      )}
    </div>
  )
}
