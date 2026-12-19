/** Rótulos já traduzidos que o texto de variação usa. */
export type DeltaLabels = {
  /** "vs período anterior" */
  vs: string
  /** "igual ao período anterior" */
  same: string
  /** "novo (antes: 0)" */
  fresh: string
}

export type Delta = { cur: number; prev: number; prevText: string; lowerIsBetter?: boolean }

/**
 * Texto da variação de um número contra o período anterior:
 * "▲ 12% vs período anterior (123)", "▼ 8% ...", "= igual ...".
 * Anterior zero e atual diferente de zero não tem percentual: "novo (antes: 0)".
 */
export function formatDelta(d: Delta, labels: DeltaLabels): string {
  const { cur, prev, prevText } = d
  if (!Number.isFinite(cur) || !Number.isFinite(prev)) return ''
  if (cur === prev) return `= ${labels.same} (${prevText})`
  if (prev === 0) return labels.fresh
  const pct = Math.round((Math.abs(cur - prev) / Math.abs(prev)) * 100)
  const shown = pct === 0 ? '<1' : String(pct)
  return `${cur > prev ? '▲' : '▼'} ${shown}% ${labels.vs} (${prevText})`
}

/** Para a cor: "good", "bad" ou "neutral" conforme a direção e se menos é melhor. */
export function deltaTone(d: Pick<Delta, 'cur' | 'prev' | 'lowerIsBetter'>): 'good' | 'bad' | 'neutral' {
  if (d.cur === d.prev) return 'neutral'
  const up = d.cur > d.prev
  return up === !d.lowerIsBetter ? 'good' : 'bad'
}
