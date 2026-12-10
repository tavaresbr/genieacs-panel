import { useEffect, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/contexts/language-context'
import { formatReceiptAmount, formatReceiptDate, receiptText, type PaidInvoice } from '@/lib/portal-receipt'

type Paid = { contract: { contract: string }; invoices: PaidInvoice[] }

/** O histórico do que o assinante já pagou, cada fatura com seu comprovante. */
export function PortalPaidInvoices({ load, provider }: {
  load: () => Promise<{ success: boolean; data?: Paid; message?: string }>
  provider: string
}) {
  const { t, intlLocale } = useTranslation()
  const toast = useToast()
  const [data, setData] = useState<Paid | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<PaidInvoice | null>(null)

  useEffect(() => {
    let alive = true
    void load().then((res) => {
      if (!alive) return
      if (res.success && res.data) setData(res.data)
      else setFailed(true)
    }).catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [load])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (failed) return <p className="mt-5 text-sm text-muted-foreground" role="alert">{t('portal.billing.paidFailed')}</p>
  if (!data) return <p className="mt-5 text-sm text-muted-foreground">{t('common.loading')}</p>
  if (data.invoices.length === 0) {
    return (
      <div className="mt-5 rounded-md border border-dashed border-border p-6 text-center">
        <p className="text-sm font-semibold">{t('portal.billing.noPaid')}</p>
      </div>
    )
  }

  const text = (invoice: PaidInvoice) => receiptText(invoice, {
    provider,
    contract: data.contract.contract,
    title: t('portal.receipt.title'),
    labels: {
      description: t('portal.receipt.description'),
      amount: t('portal.receipt.amount'),
      due: t('portal.receipt.due'),
      paidAt: t('portal.receipt.paidAt'),
      document: t('portal.receipt.document'),
      contract: t('portal.receipt.contract')
    }
  }, intlLocale)

  const share = async (invoice: PaidInvoice) => {
    const body = text(invoice)
    try {
      if (typeof navigator.share === 'function') await navigator.share({ title: t('portal.receipt.title'), text: body })
      else {
        await navigator.clipboard.writeText(body)
        toast.success(t('portal.receipt.copied'))
      }
    } catch {
      /* compartilhar cancelado */
    }
  }

  return (
    <>
      <ul className="mt-5 space-y-3" data-testid="portal-paid-invoices">
        {data.invoices.map((invoice, index) => (
          <li key={invoice.id || `${invoice.paidAt}-${index}`} className="rounded-md border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-lg font-bold">{formatReceiptAmount(invoice.amount, intlLocale)}</span>
              <span className="modern-badge">{t('portal.billing.paidOn', { date: formatReceiptDate(invoice.paidAt) })}</span>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{invoice.description || t('portal.billing.defaultDescription')}</p>
            <button type="button" className="modern-button-secondary mt-3" onClick={() => setOpen(invoice)}>
              <Icon name="invoice" size={16} /> {t('portal.receipt.open')}
            </button>
          </li>
        ))}
      </ul>

      {open && (
        <div className="modal-backdrop print:static print:bg-white" role="dialog" aria-modal="true" aria-labelledby="portal-receipt-title">
          <div className="modal-panel modern-card w-full max-w-md space-y-3 p-5 sm:p-6 print:shadow-none" data-testid="portal-receipt">
            <h2 id="portal-receipt-title" className="section-heading">{t('portal.receipt.title')}</h2>
            <p className="text-sm text-muted-foreground">{provider}</p>
            <dl className="space-y-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
              <div><dt className="field-label">{t('portal.receipt.description')}</dt><dd>{open.description || '—'}</dd></div>
              <div><dt className="field-label">{t('portal.receipt.amount')}</dt><dd className="text-base font-bold">{formatReceiptAmount(open.amount, intlLocale)}</dd></div>
              <div><dt className="field-label">{t('portal.receipt.due')}</dt><dd>{formatReceiptDate(open.dueDate)}</dd></div>
              <div><dt className="field-label">{t('portal.receipt.paidAt')}</dt><dd>{formatReceiptDate(open.paidAt)}</dd></div>
              {open.id && <div><dt className="field-label">{t('portal.receipt.document')}</dt><dd className="font-mono">{open.id}</dd></div>}
              <div><dt className="field-label">{t('portal.receipt.contract')}</dt><dd className="font-mono">{data.contract.contract}</dd></div>
            </dl>
            <div className="flex flex-wrap justify-end gap-2 print:hidden">
              <button type="button" className="modern-button-secondary" onClick={() => void share(open)}>{t('portal.receipt.share')}</button>
              <button type="button" className="modern-button-secondary" onClick={() => window.print()}>{t('portal.receipt.print')}</button>
              <button type="button" className="modern-button" autoFocus onClick={() => setOpen(null)}>{t('portal.receipt.close')}</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
