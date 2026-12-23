import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/contexts/language-context'
import { useToast } from '@/components/ui/toast'
import { portalBrandAPI, type PortalBrandSettings } from '@/lib/api'
import { failureText } from '@/lib/failure-message'

const CORES = ['#2447e8', '#16a34a', '#dc2626', '#ea580c', '#9333ea', '#0891b2'] as const

/** Nome, cor e logo do provedor no portal do assinante. */
export function PortalBrandCard() {
  const { t } = useTranslation()
  const toast = useToast()
  const [saved, setSaved] = useState<PortalBrandSettings | null>(null)
  const [name, setName] = useState('')
  const [color, setColor] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void portalBrandAPI.get().then((res) => {
      if (!res.success || !res.data) return
      setSaved(res.data)
      setName(res.data.name)
      setColor(res.data.color)
    })
  }, [])

  const colorOk = color === '' || /^#[0-9a-f]{6}$/i.test(color)

  const save = async () => {
    setBusy(true)
    const res = await portalBrandAPI.save({ name, color })
    setBusy(false)
    if (res.success && res.data) {
      setSaved(res.data)
      toast.success(t('settings.portalBrand.saved'))
    } else toast.error(res.message || t('settings.portalBrand.saveFailed'))
  }

  const upload = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    const res = await portalBrandAPI.uploadLogo(file)
    setBusy(false)
    if (fileRef.current) fileRef.current.value = ''
    if (res.success && res.data) setSaved(res.data)
    else toast.error(failureText(t('settings.portalBrand.logoFailed'), res))
  }

  const removeLogo = async () => {
    setBusy(true)
    const res = await portalBrandAPI.removeLogo()
    setBusy(false)
    if (res.success && res.data) setSaved(res.data)
  }

  return (
    <div className="mt-5 rounded-md border border-border p-4" data-testid="portal-brand-card">
      <p className="metric-label">{t('settings.portalBrand.title')}</p>
      <p className="mt-1 text-xs text-muted-foreground">{t('settings.portalBrand.hint')}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="field-label">{t('settings.portalBrand.name')}</span>
          <input className="modern-input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)}
            placeholder={t('settings.portalBrand.namePlaceholder')} />
        </label>
        <div>
          <span className="field-label">{t('settings.portalBrand.color')}</span>
          <div className="flex flex-wrap items-center gap-2">
            {CORES.map((c) => (
              <button key={c} type="button" aria-label={c} onClick={() => setColor(c)}
                className={`h-8 w-8 rounded-full border-2 ${color.toLowerCase() === c ? 'border-foreground' : 'border-transparent'}`}
                style={{ backgroundColor: c }} />
            ))}
            <input className="modern-input w-28" value={color} maxLength={7} placeholder="#2447e8"
              aria-invalid={!colorOk} onChange={(e) => setColor(e.target.value)} />
          </div>
          {!colorOk && <p className="mt-1 text-xs text-destructive">{t('settings.portalBrand.colorInvalid')}</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {saved?.hasLogo && (
          <img src={`/api/customer/brand/logo?v=${encodeURIComponent(saved.logoVersion ?? '')}`} alt=""
            className="h-10 w-10 rounded-md border border-border object-contain" />
        )}
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
          onChange={(e) => void upload(e.target.files?.[0])} />
        <button type="button" className="modern-button-secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
          {saved?.hasLogo ? t('settings.portalBrand.logoChange') : t('settings.portalBrand.logoUpload')}
        </button>
        {saved?.hasLogo && (
          <button type="button" className="modern-button-secondary" disabled={busy} onClick={() => void removeLogo()}>
            {t('settings.portalBrand.logoRemove')}
          </button>
        )}
        <span className="text-xs text-muted-foreground">{t('settings.portalBrand.logoHint')}</span>
      </div>
      <div className="mt-4 flex justify-end">
        <button type="button" className="modern-button" disabled={busy || !colorOk} onClick={() => void save()}>
          {t('settings.portalBrand.save')}
        </button>
      </div>
    </div>
  )
}
