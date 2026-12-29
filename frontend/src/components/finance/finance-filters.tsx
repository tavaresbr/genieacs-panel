'use client'

import { useId } from 'react'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'

interface Option { value: string; label: string }

/** Situação, período de vencimento, um select da tela (categoria, origem) e a busca. */
export function FinanceFilters({
  status, statusOptions, onStatus, from, to, onPeriod, periodDisabled, settled, extra, search, onSearch, searchPlaceholder
}: {
  status: string
  statusOptions: Option[]
  onStatus: (value: string) => void
  from: string
  to: string
  onPeriod: (period: { from?: string; to?: string }) => void
  /** Nas vencidas o servidor não olha o período. */
  periodDisabled: boolean
  /** O recorte por dia da baixa ligado por um cartão: aparece e dá para tirar. */
  settled?: { label: string; onClear: () => void }
  extra: { label: string; value: string; options: Option[]; onChange: (value: string) => void }
  search: string
  onSearch: (value: string) => void
  searchPlaceholder: string
}) {
  const { t } = useTranslation()
  const id = useId()

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div role="group" aria-label={t('finance.filter.status')} className="action-segment max-w-full overflow-x-auto">
        {statusOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`modern-button-secondary whitespace-nowrap ${status === option.value ? 'bg-primary/10! text-primary!' : ''}`}
            aria-pressed={status === option.value}
            onClick={() => onStatus(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="grid w-full grid-cols-2 gap-2 sm:w-auto" title={periodDisabled ? t('finance.filter.periodIgnored') : undefined}>
        <div>
          <label className="field-label" htmlFor={`${id}-from`}>{t('finance.filter.from')}</label>
          <input
            id={`${id}-from`} type="date" className="modern-input" value={from} max={to || undefined}
            disabled={periodDisabled || Boolean(settled)} onChange={(event) => onPeriod({ from: event.target.value })}
          />
        </div>
        <div>
          <label className="field-label" htmlFor={`${id}-to`}>{t('finance.filter.to')}</label>
          <input
            id={`${id}-to`} type="date" className="modern-input" value={to} min={from || undefined}
            disabled={periodDisabled || Boolean(settled)} onChange={(event) => onPeriod({ to: event.target.value })}
          />
        </div>
        {periodDisabled && <p className="sr-only">{t('finance.filter.periodIgnored')}</p>}
      </div>
      {settled && (
        <button
          type="button" onClick={settled.onClear}
          className="modern-button-secondary border-primary/40! bg-primary/10! text-primary!"
          aria-label={t('finance.filter.removeChip', { label: settled.label })}
        >
          {settled.label} <Icon name="x" size={14} />
        </button>
      )}
      <div className="w-full sm:w-52">
        <label className="field-label" htmlFor={`${id}-extra`}>{extra.label}</label>
        <select id={`${id}-extra`} className="modern-input" value={extra.value} onChange={(event) => extra.onChange(event.target.value)}>
          {extra.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
      <div className="relative min-w-0 flex-1 basis-60">
        <Icon name="search" size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search" className="modern-input ps-9" value={search} maxLength={100}
          aria-label={searchPlaceholder} placeholder={searchPlaceholder}
          onChange={(event) => onSearch(event.target.value)}
        />
      </div>
    </div>
  )
}
