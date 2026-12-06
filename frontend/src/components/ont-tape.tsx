import { Link } from 'react-router'
import { useTranslation } from '@/contexts/language-context'
import { liveLabelKey, type LiveBox, type LiveState } from '@/lib/map-status'

const CELL: Record<LiveState, string> = {
  online: 'bg-[hsl(var(--status-success))]',
  weak: 'bg-[hsl(var(--status-warning))]',
  offline: 'bg-[hsl(var(--status-danger))]',
  unknown: 'bg-muted-foreground/30'
}
const LEGEND: LiveState[] = ['online', 'weak', 'offline', 'unknown']

/**
 * O tapete de ONTs: uma linha por caixa, um quadrado por cliente, na cor do
 * estado dele. Uma caixa com problema salta aos olhos sem ler número nenhum.
 * Os dados vêm do estado ao vivo da Topologia (`boxes`); o clique abre o mapa.
 */
export function OntTape({ boxes }: { boxes: readonly LiveBox[] }) {
  const { t } = useTranslation()
  return (
    <section className="modern-card mb-5 p-5 sm:p-6" data-testid="ont-tape">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="section-heading">{t('tape.title')}</h2>
          <p className="section-description">{t('tape.description')}</p>
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label={t('tape.title')}>
          {LEGEND.map((state) => (
            <li key={state} className="flex items-center gap-1.5"><i className={`size-2.5 rounded-[3px] ${CELL[state]}`} />{t(liveLabelKey(state))}</li>
          ))}
        </ul>
      </div>
      {boxes.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">{t('tape.empty')}</p>
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {boxes.map((box) => {
            const problems = box.counts.offline + box.counts.weak
            return (
              <li key={box.node_id}>
                <Link
                  to="/network-map"
                  title={t('tape.open')}
                  className="grid items-center gap-x-4 gap-y-1.5 rounded-md py-2.5 transition-colors hover:bg-muted/50 sm:grid-cols-[10rem_1fr_7rem]"
                >
                  <span className="min-w-0 text-sm font-semibold"><span className="block truncate">{box.name}</span><span className="block text-xs font-normal text-muted-foreground">{t('tape.clients', { count: box.total })}</span></span>
                  <span className="flex flex-wrap gap-[3px]" role="img" aria-label={`${box.name}: ${t('tape.clients', { count: box.total })}, ${t('tape.problems', { count: problems })}`}>
                    {box.cells.map((state, i) => <i key={i} className={`size-[11px] rounded-[3px] ${CELL[state]}`} />)}
                  </span>
                  <span className={`text-xs font-semibold sm:text-end ${box.counts.offline ? 'text-[hsl(var(--status-danger))]' : problems ? 'text-[hsl(var(--status-warning))]' : 'text-muted-foreground'}`}>
                    {problems ? t('tape.problems', { count: problems }) : ''}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
