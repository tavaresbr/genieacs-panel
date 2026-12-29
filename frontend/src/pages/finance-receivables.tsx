import { useTranslation } from '@/contexts/language-context'

/** `/finance/receivables`: contas a receber. */
export default function FinanceReceivablesPage() {
  const { t } = useTranslation()

  return (
    <div className="page-shell">
      <div className="page-frame">
        <header className="page-header">
          <div>
            <p className="page-kicker">{t('finance.kicker')}</p>
            <h1 className="page-title">{t('finance.receivables.title')}</h1>
            <p className="page-description">{t('finance.receivables.description')}</p>
          </div>
        </header>
      </div>
    </div>
  )
}
