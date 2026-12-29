import { useCallback, useEffect, useRef, useState } from 'react'
import { FinanceFilters } from '@/components/finance/finance-filters'
import { FinanceModal } from '@/components/finance/finance-modal'
import { FinancePagination } from '@/components/finance/finance-pagination'
import { FinanceSummary, type SummaryPick } from '@/components/finance/finance-summary'
import { openPayableAttachment } from '@/components/finance/payable-attachment'
import { PayableFormModal } from '@/components/finance/payable-form'
import { PayablesTable } from '@/components/finance/payables-table'
import { SettleDialog } from '@/components/finance/settle-dialog'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { financeAPI, type Payable, type PayableFilters, type PayableList } from '@/lib/api'
import { displayDate } from '@/lib/date-format'
import { failureText } from '@/lib/failure-message'
import { FINANCE_CATEGORIES, categoryLabelKey, type FinanceCategory } from '@/lib/finance'
import { defaultPeriod, financeToday } from '@/lib/finance-form'

type Status = NonNullable<PayableFilters['status']>

interface Filters {
  status: Status
  from: string
  to: string
  category: FinanceCategory | ''
  q: string
  page: number
}

const initialFilters = (): Filters => ({ status: 'all', ...defaultPeriod(financeToday()), category: '', q: '', page: 1 })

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
  const request = useRef(0)

  const update = useCallback((patch: Partial<Filters>) => setFilters((now) => ({ ...now, page: 1, ...patch })), [])

  // Resposta lenta de um filtro antigo não sobrescreve a do atual.
  const load = useCallback(async () => {
    const mine = ++request.current
    setLoading(true)
    const res = await financeAPI.listPayables(toQuery(filters))
    if (mine !== request.current) return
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
  }, [filters, t])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    const q = search.trim()
    if (q === filters.q) return undefined
    const timer = window.setTimeout(() => update({ q }), 300)
    return () => window.clearTimeout(timer)
  }, [search, filters.q, update])

  const pick = (chosen: SummaryPick) => {
    const today = financeToday()
    // "Em aberto" soma todos os meses: o período sai para a lista bater com o cartão.
    if (chosen === 'open') update({ status: 'open', from: '', to: '' })
    if (chosen === 'dueToday') update({ status: 'open', from: today, to: today })
    if (chosen === 'overdue') update({ status: 'overdue' })
    if (chosen === 'settled') update({ status: 'paid', ...defaultPeriod(today) })
  }

  const exportCsv = async () => {
    setExporting(true)
    try {
      const res = await financeAPI.exportPayables(toQuery({ ...filters, page: 1 }))
      if (!res.success || !res.blob) {
        toast.error(failureText(t('finance.action.exportFailed'), res))
        return
      }
      const url = URL.createObjectURL(res.blob)
      const link = document.createElement('a')
      link.href = url
      link.download = res.filename || 'contas-a-pagar.csv'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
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
    void load()
    return null
  }

  const unpay = async (row: Payable) => {
    if (!await confirmDialog(t('finance.payables.unpayConfirm', { name: row.supplier }))) return
    const res = await financeAPI.unpayPayable(row.id)
    if (!res.success) { toast.error(failureText(t('finance.payables.unpayFailed'), res)); return }
    toast.success(t('finance.payables.unpaid'))
    void load()
  }

  const remove = async (row: Payable, scope: 'one' | 'following') => {
    setDeleting(null)
    const res = await financeAPI.removePayable(row.id, scope)
    if (!res.success) { toast.error(failureText(t('finance.payables.deleteFailed'), res)); return }
    toast.success(t('finance.payables.deleted'))
    void load()
  }

  const askDelete = async (row: Payable) => {
    // Numa série há duas escolhas, que o "tem certeza?" não oferece.
    if (row.recurrence !== 'none') { setDeleting(row); return }
    if (await confirmDialog(t('finance.payables.deleteConfirm', { name: row.supplier }), { danger: true })) {
      await remove(row, 'one')
    }
  }

  const viewAttachment = async (row: Payable) => {
    const res = await openPayableAttachment(row)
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
          onStatus={(status) => update({ status: status as Status })}
          from={filters.from}
          to={filters.to}
          onPeriod={update}
          periodDisabled={filters.status === 'overdue'}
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
          onSaved={() => { setForm(null); void load() }}
          onChanged={() => void load()}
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
