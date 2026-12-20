/**
 * Séries do gráfico de evolução: funções puras, para o vitest (que roda em
 * `node`) conferir o que a tela desenha.
 */

const DAY_MS = 86_400_000

/** Os dias de `from` a `to` (AAAA-MM-DD), inclusive; vazio se vierem ao contrário ou ilegíveis. */
export function daysBetween(from: string, to: string): string[] {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return []
  const out: string[] = []
  for (let t = a; t <= b; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10))
  return out
}

/** Um valor por dia do período; o dia que não está em `byDay` vale zero. */
export function fillDays(from: string, to: string, byDay: ReadonlyMap<string, number>): { date: string; value: number }[] {
  return daysBetween(from, to).map((date) => ({ date, value: byDay.get(date) ?? 0 }))
}
