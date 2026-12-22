import { useEffect, useState } from 'react'
import { contactsAPI, tenantAPI, type CityNormalizeResult } from '@/lib/api'
import { canonicalCity, loadCities, normalizeCity } from '@/lib/br-cities'
import { CityStateFields, resetServiceCities } from '@/components/ui/city-state-fields'
import { useToast } from '@/components/ui/toast'
import { useAuth } from '@/contexts/auth-context'
import { useTranslation } from '@/contexts/language-context'

interface Entry { city: string; state: string }

/**
 * The cities the provider serves. Address forms offer them first, so the
 * operator picks from a short list and only goes to the full municipality list
 * for the occasional client elsewhere. Every change is saved at once.
 */
export function ServiceCitiesCard() {
  const { t } = useTranslation()
  const toast = useToast()
  const { can } = useAuth()
  const [cities, setCities] = useState<Entry[]>([])
  const [draft, setDraft] = useState<Entry>({ city: '', state: '' })
  const [busy, setBusy] = useState(false)
  const [fix, setFix] = useState<CityNormalizeResult | null>(null)
  const editable = can('settings.write')

  useEffect(() => {
    let alive = true
    void contactsAPI.serviceCities().then((res) => {
      if (alive && res.success && res.data) setCities(res.data.cities)
    }).catch(() => {})
    return () => { alive = false }
  }, [])

  const save = async (next: Entry[]) => {
    setBusy(true)
    try {
      const res = await tenantAPI.setServiceCities(next)
      if (!res.success || !res.data) { toast.error(res.message || t('settings.serviceCities.failed')); return false }
      setCities(res.data.cities)
      resetServiceCities()
      toast.success(t('settings.serviceCities.saved'))
      return true
    } catch {
      toast.error(t('settings.serviceCities.failed'))
      return false
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    const listed = canonicalCity(await loadCities(draft.state), draft.city)
    if (!listed) return
    const dup = cities.some((c) => c.state === draft.state && normalizeCity(c.city) === normalizeCity(listed))
    if (dup) { setDraft({ city: '', state: draft.state }); return }
    if (await save([...cities, { city: listed, state: draft.state }])) setDraft({ city: '', state: draft.state })
  }

  const runFix = async (apply: boolean) => {
    setBusy(true)
    try {
      const res = await tenantAPI.normalizeCities(apply)
      if (!res.success || !res.data) { toast.error(res.message || t('settings.serviceCities.fixFailed')); return }
      setFix(res.data)
      if (apply) toast.success(t('settings.serviceCities.fixDone', { count: res.data.changed }))
    } catch {
      toast.error(t('settings.serviceCities.fixFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modern-card max-w-3xl p-5 sm:p-6">
      <h2 className="section-heading">{t('settings.serviceCities.title')}</h2>
      <p className="section-description mb-4">{t('settings.serviceCities.description')}</p>
      {cities.length === 0 ? (
        <p className="mb-4 text-sm text-muted-foreground">{t('settings.serviceCities.empty')}</p>
      ) : (
        <ul className="mb-4 flex flex-wrap gap-2" aria-label={t('settings.serviceCities.title')}>
          {cities.map((entry) => (
            <li key={`${entry.state}-${entry.city}`} className="flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1 text-sm">
              <span>{entry.city} · {entry.state}</span>
              {editable && (
                <button
                  type="button"
                  disabled={busy}
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={t('settings.serviceCities.remove', { city: entry.city })}
                  onClick={() => void save(cities.filter((c) => c !== entry))}
                >×</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-6">
          <CityStateFields
            idPrefix="service-city"
            city={draft.city}
            state={draft.state}
            stateClass="sm:col-span-2"
            cityClass="sm:col-span-3"
            onChange={setDraft}
          />
          <button type="button" className="modern-button sm:col-span-1" disabled={busy || !draft.city || !draft.state} onClick={() => void add()}>
            {t('settings.serviceCities.add')}
          </button>
        </div>
      )}
      {editable && (
        <div className="mt-6 border-t border-border pt-5">
          <h3 className="mb-1 font-semibold">{t('settings.serviceCities.fixTitle')}</h3>
          <p className="section-description mb-3">{t('settings.serviceCities.fixDescription')}</p>
          {fix && (
            <div className="mb-3 space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-sm" aria-live="polite">
              <p>
                {fix.applied
                  ? t('settings.serviceCities.fixApplied', { count: fix.changed })
                  : fix.changed > 0
                    ? t('settings.serviceCities.fixPreview', { count: fix.changed, total: fix.scanned })
                    : t('settings.serviceCities.fixNothing')}
              </p>
              {fix.samples.length > 0 && (
                <ul className="list-disc pl-5 text-muted-foreground">
                  {fix.samples.map((sample) => (
                    <li key={`${sample.from}-${sample.to}`}>{sample.from} → {sample.to} ({sample.count})</li>
                  ))}
                </ul>
              )}
              {fix.unmatched > 0 && <p className="text-muted-foreground">{t('settings.serviceCities.fixUnmatched', { count: fix.unmatched })}</p>}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="modern-button-secondary" disabled={busy} onClick={() => void runFix(false)}>
              {t('settings.serviceCities.fixCheck')}
            </button>
            {fix && !fix.applied && fix.changed > 0 && (
              <button type="button" className="modern-button" disabled={busy} onClick={() => void runFix(true)}>
                {t('settings.serviceCities.fixApply', { count: fix.changed })}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
