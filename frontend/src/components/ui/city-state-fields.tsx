import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { contactsAPI } from '@/lib/api'
import { BR_STATES, canonicalCity, isBrState, loadCities, normalizeCity } from '@/lib/br-cities'
import { useTranslation } from '@/contexts/language-context'

export interface ServiceCity { city: string; state: string }

let serviceCitiesCache: Promise<ServiceCity[]> | null = null

/** The provider's own cities, read once per page load (and again after a failure). */
export function useServiceCities(): ServiceCity[] {
  const [cities, setCities] = useState<ServiceCity[]>([])
  useEffect(() => {
    let alive = true
    serviceCitiesCache ??= contactsAPI.serviceCities()
      .then((res) => (res.success && res.data ? res.data.cities : []))
      .catch(() => { serviceCitiesCache = null; return [] })
    void serviceCitiesCache.then((list) => { if (alive) setCities(list) })
    return () => { alive = false }
  }, [])
  return cities
}

/** Forget the cached list, after the settings screen changed it. */
export const resetServiceCities = () => { serviceCitiesCache = null }

const OPTION_LIMIT = 80

/**
 * State and city as pick lists: the state is a select; the city a search box
 * whose value can only be a listed municipality (a leftover free-text value is
 * shown with a warning until the operator picks one). The provider's own
 * cities come first and set both fields at once.
 */
export function CityStateFields({ idPrefix, city, state, onChange, cityClass, stateClass }: {
  idPrefix: string
  city: string
  state: string
  onChange: (next: { city: string; state: string }) => void
  cityClass?: string
  stateClass?: string
}) {
  const { t } = useTranslation()
  const mine = useServiceCities()
  const uf = state.trim().toUpperCase()
  const [list, setList] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const listId = useId()
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    void loadCities(uf).then((cities) => { if (alive) setList(cities) })
    return () => { alive = false }
  }, [uf])

  const listed = Boolean(city.trim()) && (!isBrState(uf) || !list.length || canonicalCity(list, city) !== null)
  const text = query ?? city

  const options = useMemo(() => {
    const wanted = normalizeCity(query ?? '')
    const match = (name: string) => !wanted || normalizeCity(name).includes(wanted)
    const own = mine.filter((c) => match(c.city)).map((c) => ({ city: c.city, state: c.state, own: true }))
    const rest = list.filter(match).slice(0, OPTION_LIMIT).map((name) => ({ city: name, state: uf, own: false }))
    return [...own, ...rest.filter((r) => !own.some((o) => o.state === r.state && normalizeCity(o.city) === normalizeCity(r.city)))]
  }, [mine, list, query, uf])

  const pick = (option: { city: string; state: string }) => {
    onChange({ city: option.city, state: option.state })
    setQuery(null)
    setOpen(false)
  }

  const close = () => {
    setOpen(false)
    if (query === null) return
    // Typing only searches: a name that is not a listed city is dropped.
    const exact = canonicalCity(list, query)
    if (exact && uf) onChange({ city: exact, state: uf })
    setQuery(null)
  }

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, options.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
    else if (event.key === 'Enter' && open && options[active]) { event.preventDefault(); pick(options[active]) }
    else if (event.key === 'Escape') { setOpen(false); setQuery(null) }
  }

  return (
    <>
      <div className={stateClass}>
        <label className="field-label" htmlFor={`${idPrefix}-state`}>{t('contacts.profile.addressPart.state')}</label>
        <select
          id={`${idPrefix}-state`}
          className="modern-input"
          value={isBrState(uf) ? uf : ''}
          onChange={(event) => {
            const next = event.target.value
            // A city of another state cannot stay: keep it only if the new state lists it.
            void loadCities(next).then((cities) => onChange({ state: next, city: canonicalCity(cities, city) ?? '' }))
          }}
        >
          <option value="">{t('contacts.cityPicker.statePlaceholder')}</option>
          {BR_STATES.map(([code, name]) => <option key={code} value={code}>{code} · {name}</option>)}
        </select>
      </div>
      <div className={cityClass} ref={box} onBlur={(event) => { if (!box.current?.contains(event.relatedTarget as Node)) close() }}>
        <label className="field-label" htmlFor={`${idPrefix}-city`}>{t('contacts.profile.addressPart.city')}</label>
        <div className="relative">
          <input
            id={`${idPrefix}-city`}
            className="modern-input"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            autoComplete="off"
            placeholder={t('contacts.cityPicker.search')}
            value={text}
            onFocus={() => setOpen(true)}
            onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0) }}
            onKeyDown={onKey}
          />
          {open && (
            <ul
              id={listId}
              role="listbox"
              className="absolute z-30 mt-1 max-h-60 w-full overflow-auto rounded-xl border border-border bg-card p-1 text-sm shadow-lg"
            >
              {!isBrState(uf) && !options.length && (
                <li className="px-3 py-2 text-muted-foreground">{t('contacts.cityPicker.pickState')}</li>
              )}
              {isBrState(uf) && !options.length && (
                <li className="px-3 py-2 text-muted-foreground">{t('contacts.cityPicker.empty')}</li>
              )}
              {options.map((option, index) => (
                <li
                  key={`${option.state}-${option.city}-${option.own}`}
                  role="option"
                  aria-selected={index === active}
                  tabIndex={-1}
                  className={`flex cursor-pointer items-center justify-between rounded-lg px-3 py-1.5 ${index === active ? 'bg-primary/15' : 'hover:bg-muted'}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(option)}
                >
                  <span>{option.city}</span>
                  <span className="text-xs text-muted-foreground">
                    {option.own ? `★ ${option.state}` : option.state}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {city.trim() && !listed && query === null && (
          <p className="field-hint text-amber-600 dark:text-amber-400">{t('contacts.cityPicker.notListed')}</p>
        )}
      </div>
    </>
  )
}
