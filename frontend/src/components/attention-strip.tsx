import { Link } from 'react-router'
import { Icon } from '@/components/ui/icon'
import { useTranslation } from '@/contexts/language-context'
import { buildAttention, type AttentionKey } from '@/lib/attention'

type Counts = { outages: number, offline: number, signalRisk: number, faults: number }

/**
 * A faixa do alto da Operação: diz quantas coisas pedem atenção agora e leva
 * a cada uma. Resume o que a tela já mostra mais abaixo — não busca nada.
 */
export function AttentionStrip({ counts, availability }: { counts: Counts, availability: number }) {
  const { t } = useTranslation()
  const items = buildAttention(counts)
  const total = items.length
  const title = total === 0 ? t('attention.title.none')
    : total === 1 ? t('attention.title.one')
      : t('attention.title.many', { count: total })

  return (
    <section
      className="mb-5 grid gap-5 rounded-(--radius) bg-[#0B1D2C] p-5 text-[#EEF3F8] sm:p-6 lg:grid-cols-[1fr_minmax(0,1.1fr)] lg:items-center"
      aria-label={title}
      data-testid="attention-strip"
    >
      <div>
        <h2 className="font-heading text-2xl font-semibold leading-tight sm:text-3xl">{title}</h2>
        <p className="mt-1.5 text-sm text-[#9FB3C6]">{t('attention.subtitle', { percent: availability })}</p>
      </div>
      {total > 0 && (
        <ul className="grid gap-2">
          {items.map((item) => {
            const label = t(`attention.item.${item.key}` as `attention.item.${AttentionKey}`, { count: item.count })
            const action = t(`attention.action.${item.key}` as `attention.action.${AttentionKey}`)
            const link = 'inline-flex min-h-9 shrink-0 items-center rounded-md bg-white px-3 text-xs font-semibold text-[#0B1D2C] hover:bg-[#DCE6FF]'
            return (
              <li key={item.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[#25435D] bg-[#13293C] px-3 py-2.5">
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${item.tone === 'danger' ? 'bg-[#5A1B27] text-[#FFC2CC]' : 'bg-[#5A3C0C] text-[#FFD9A0]'}`}>
                  {t(`attention.tone.${item.tone}` as 'attention.tone.danger')}
                </span>
                <span className="min-w-0 flex-1 text-sm">{label}</span>
                {item.to.startsWith('#')
                  ? <a href={item.to} className={link}>{action}</a>
                  : <Link to={item.to} className={link}>{action}</Link>}
              </li>
            )
          })}
        </ul>
      )}
      {total === 0 && <Icon name="check" size={34} className="hidden text-[hsl(var(--status-success))] lg:block lg:justify-self-end" />}
    </section>
  )
}
