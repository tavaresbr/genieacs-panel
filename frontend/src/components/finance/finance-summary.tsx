'use client'

import { useTranslation } from '@/contexts/language-context'
import type { FinanceSummary as Summary, FinanceTotal } from '@/lib/api'
import type { FinanceKind } from '@/lib/finance'
import { formatMoney } from '@/lib/money'
import type { TranslationKey } from '@/lib/i18n/dictionary'

export type SummaryPick = 'open' | 'dueToday' | 'overdue' | 'settled'

const TILES: { pick: SummaryPick; total: keyof Summary; label: Record<FinanceKind, TranslationKey>; tone: string }[] = [
  {
    pick: 'open', total: 'open', tone: 'text-foreground',
    label: { payables: 'finance.status.open', receivables: 'finance.status.open' }
  },
  {
    pick: 'dueToday', total: 'dueToday', tone: 'text-[hsl(var(--status-warning))]',
    label: { payables: 'finance.status.dueToday', receivables: 'finance.status.dueToday' }
  },
  {
    pick: 'overdue', total: 'overdue', tone: 'text-[hsl(var(--status-danger))]',
    label: { payables: 'finance.summary.overdue', receivables: 'finance.summary.overdue' }
  },
  {
    pick: 'settled', total: 'settledMonth', tone: 'text-[hsl(var(--status-success))]',
    label: { payables: 'finance.summary.paidMonth', receivables: 'finance.summary.receivedMonth' }
  }
]

/** Os quatro cartões do topo; cada um é um botão que filtra a lista. */
export function FinanceSummary({ summary, kind, onPick }: {
  summary: Summary
  kind: FinanceKind
  onPick: (pick: SummaryPick) => void
}) {
  const { t } = useTranslation()
  const count = (total: FinanceTotal) =>
    t(total.count === 1 ? 'finance.summary.count.one' : 'finance.summary.count.other', { count: total.count })

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {TILES.map((tile) => (
        <button
          key={tile.pick}
          type="button"
          onClick={() => onPick(tile.pick)}
          className="modern-card block w-full p-4 text-start transition hover:border-primary/60 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="metric-label block">{t(tile.label[kind])}</span>
          <span className={`mt-1 block font-mono text-2xl font-semibold tabular-nums ${tile.tone}`}>
            {formatMoney(summary[tile.total].cents, 'BRL')}
          </span>
          <span className="field-hint block">{count(summary[tile.total])}</span>
        </button>
      ))}
    </div>
  )
}
