import { useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import { useToast } from '@/components/ui/toast'

export interface PortalReferral {
  enabled: boolean
  link: string | null
  counts: { total: number; won: number; rewarded: number }
  referrals: Array<{ id: number; firstName: string | null; status: 'new' | 'contacted' | 'won' | 'rewarded' | 'lost'; createdAt: string }>
}

const TONE: Record<PortalReferral['referrals'][number]['status'], string> = {
  new: 'bg-muted text-muted-foreground',
  contacted: 'bg-[hsl(var(--status-warning))]/15 text-[hsl(var(--status-warning))]',
  won: 'bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))]',
  rewarded: 'bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))]',
  lost: 'bg-muted text-muted-foreground',
}

/** "Indique e ganhe" do assinante: o link pessoal, compartilhar e a situação de quem ele indicou. */
export function PortalReferralTab({ data, className = '' }: { data: PortalReferral; className?: string }) {
  const { t } = useTranslation()
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  if (!data.enabled || !data.link) return null
  const link = data.link

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      toast.error(t('portal.billing.copyFailed'))
    }
  }

  const share = async () => {
    // O compartilhar nativo existe no celular; no computador o botão copia.
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: t('portal.myReferral.shareTitle'), text: t('portal.myReferral.shareText'), url: link })
        return
      } catch (error) {
        if ((error as { name?: string })?.name === 'AbortError') return
      }
    }
    await copy()
  }

  return (
    <section className={`modern-card mt-5 p-4 sm:p-5 ${className}`} aria-labelledby="portal-referral-title" data-testid="portal-referral">
      <h2 id="portal-referral-title" className="section-heading flex items-center gap-2">
        <Icon name="gift" size={18} />
        {t('portal.myReferral.title')}
      </h2>
      <p className="section-description">{t('portal.myReferral.hint')}</p>
      <div className="mt-3 rounded-md border border-border bg-muted/40 p-3">
        <p className="field-label">{t('portal.myReferral.yourLink')}</p>
        <p className="break-all text-sm" data-testid="portal-referral-link">{link}</p>
      </div>
      <div className="mt-3 flex gap-2">
        <button type="button" className="modern-button flex-1" onClick={() => void share()}>
          <Icon name="share" size={16} /> {t('portal.myReferral.share')}
        </button>
        <button type="button" className="modern-button-secondary flex-1" onClick={() => void copy()}>
          {copied ? t('portal.myReferral.copied') : t('portal.myReferral.copy')}
        </button>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        {([['total', data.counts.total], ['won', data.counts.won], ['rewarded', data.counts.rewarded]] as const).map(([key, value]) => (
          <div key={key} className="rounded-md border border-border p-2">
            <p className="text-xl font-bold">{value}</p>
            <p className="text-xs text-muted-foreground">{t(`portal.myReferral.count.${key}`)}</p>
          </div>
        ))}
      </div>
      <h3 className="mt-4 text-sm font-semibold">{t('portal.myReferral.list')}</h3>
      {data.referrals.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('portal.myReferral.empty')}</p>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {data.referrals.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 truncate">{item.firstName ?? '—'}</span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[item.status]}`}>
                {t(`portal.myReferral.status.${item.status}`)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
