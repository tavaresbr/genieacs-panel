import { useTranslation } from '@/contexts/language-context'

/** `/finance/payables`: contas a pagar. */
export default function FinancePayablesPage() {
  const { t } = useTranslation()

  return (
    <div className="page-shell">
      <div className="page-frame">
        <header className="page-header">
          <div>
            <p className="page-kicker">{t('finance.kicker')}</p>
            <h1 className="page-title">{t('finance.payables.title')}</h1>
            <p className="page-description">{t('finance.payables.description')}</p>
          </div>
        </header>
      </div>
    </div>
  )
}
