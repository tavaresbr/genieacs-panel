import { SignalMeter } from '@/components/ui/signal-meter'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import { portalVerdict } from '@/lib/portal-verdict'

const BADGE: Record<ReturnType<typeof portalVerdict>, string> = {
  ok: 'bg-emerald-400/15 text-emerald-300',
  weak: 'bg-amber-400/15 text-amber-300',
  offline: 'bg-red-400/15 text-red-300'
}

/**
 * O cartão de cima do portal: uma frase sobre a conexão, a régua de sinal e,
 * se o provedor deixou contato, o caminho para falar com ele.
 */
export function PortalVerdictCard({ status, rxPower, hasContact, onContact }: { status: string | null | undefined; rxPower: unknown; hasContact: boolean; onContact?: () => void }) {
  const { t } = useTranslation()
  const verdict = portalVerdict(status, rxPower)
  return (
    <section className="mb-5 rounded-2xl bg-[#0B1D2C] p-5 text-white sm:p-7" aria-labelledby="portal-verdict-title">
      <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${BADGE[verdict]}`}>
        {verdict !== 'ok' && <Icon name="warning" size={14} />}
        {t(`portal.verdict.${verdict}.badge`)}
      </span>
      <h2 id="portal-verdict-title" className="mt-3 text-2xl font-bold leading-snug sm:text-3xl">{t(`portal.verdict.${verdict}.title`)}</h2>
      <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">{t(`portal.verdict.${verdict}.text`)}</p>
      {verdict !== 'offline' && (
        <div className="mt-5 max-w-sm rounded-xl bg-white p-3 text-[#0B1D2C]">
          <SignalMeter value={rxPower} noReading={t('common.na')} />
        </div>
      )}
      {verdict !== 'ok' && hasContact && (
        <button
          type="button"
          onClick={() => {
            onContact?.()
            // No celular o contato mora em outra aba: espera ela aparecer.
            requestAnimationFrame(() => document.getElementById('portal-contact-title')?.scrollIntoView({ block: 'start' }))
          }}
          className="mt-5 inline-flex min-h-11 items-center rounded-lg bg-white px-5 text-sm font-bold text-[#0B1D2C]"
        >
          {t('portal.verdict.contact')}
        </button>
      )}
    </section>
  )
}
