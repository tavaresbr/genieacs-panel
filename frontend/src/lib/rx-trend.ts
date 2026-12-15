/**
 * A tendência do sinal óptico numa janela: o que a página do aparelho diz ao
 * operador antes de virar chamado ("caiu 4 dB em 30 dias").
 *
 * Compara a média do primeiro terço dos pontos com a do último, e não o
 * primeiro com o último ponto — um pico isolado não decide. Pontos sem leitura
 * (`rx: null`) ficam de fora em vez de contar como queda.
 */
export type RxTrendState = 'insufficient' | 'declining' | 'stable' | 'improving'

export type RxTrend = { state: RxTrendState, deltaDb: number, days: number }

/** Quanto, em dB, separa "estável" de "mudou". */
export const RX_TREND_THRESHOLD_DB = 2
const MIN_POINTS = 6
const MIN_SPAN_DAYS = 3

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length

export function analyzeRxTrend(points: readonly { t: number, rx: number | null }[]): RxTrend {
  const valid = points
    .filter((p): p is { t: number, rx: number } => typeof p.rx === 'number' && Number.isFinite(p.rx))
    .sort((a, b) => a.t - b.t)
  if (valid.length < MIN_POINTS) return { state: 'insufficient', deltaDb: 0, days: 0 }
  const spanDays = (valid[valid.length - 1].t - valid[0].t) / 86400
  if (spanDays < MIN_SPAN_DAYS) return { state: 'insufficient', deltaDb: 0, days: Math.round(spanDays) }
  const third = Math.max(1, Math.floor(valid.length / 3))
  const first = mean(valid.slice(0, third).map((p) => p.rx))
  const last = mean(valid.slice(-third).map((p) => p.rx))
  const deltaDb = Math.round((last - first) * 10) / 10
  const state: RxTrendState = deltaDb <= -RX_TREND_THRESHOLD_DB ? 'declining'
    : deltaDb >= RX_TREND_THRESHOLD_DB ? 'improving' : 'stable'
  return { state, deltaDb, days: Math.round(spanDays) }
}
