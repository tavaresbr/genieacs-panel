import { rxBand, rxMeterPosition, type RxBand } from '@/lib/rx-signal'

const BAND_COLOR: Record<RxBand, string> = {
  excellent: 'text-[hsl(var(--status-success))]',
  good: 'text-[hsl(var(--status-success))]',
  poor: 'text-[hsl(var(--status-warning))]',
  danger: 'text-[hsl(var(--status-danger))]',
  unknown: 'text-muted-foreground'
}

/**
 * A régua de sinal óptico: uma faixa vermelha / laranja / verde com um marcador
 * na posição da leitura, e o número ao lado. As zonas usam os mesmos limiares de
 * `rxBand` (−27 e −25 dBm), então a régua e o rótulo nunca discordam.
 */
export function SignalMeter({ value, noReading }: { value: unknown, noReading: string }) {
  const position = rxMeterPosition(value)
  const band = rxBand(value)
  if (position === null) {
    return <span className="text-sm text-muted-foreground">{noReading}</span>
  }
  return (
    <div className="flex min-w-36 items-center gap-2.5" data-testid="signal-meter">
      <div
        className="relative h-1.5 flex-1 rounded-full"
        style={{ background: 'linear-gradient(90deg, hsl(var(--status-danger)) 0 27%, hsl(var(--status-warning)) 27% 38%, hsl(var(--status-success)) 38% 100%)' }}
        aria-hidden="true"
      >
        <i
          className="absolute -top-1 h-3.5 w-[3px] rounded-sm bg-foreground ring-2 ring-card"
          style={{ left: `calc(${position}% - 1.5px)` }}
        />
      </div>
      <span className={`min-w-16 text-end font-mono text-xs font-semibold ${BAND_COLOR[band]}`}>{String(value).replace('.', ',')} dBm</span>
    </div>
  )
}
