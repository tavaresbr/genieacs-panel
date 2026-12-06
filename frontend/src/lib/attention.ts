/**
 * O que pede atenção na Operação agora, em ordem de gravidade.
 *
 * Só soma o que o painel JÁ sabe (rompimentos, offline, sinal fraco, falhas):
 * é um resumo com atalho para cada lista, não uma segunda fonte de números.
 * Número inválido ou negativo some, em vez de virar "NaN problemas".
 */
export type AttentionKey = 'outages' | 'offline' | 'signal' | 'faults'
export type AttentionTone = 'danger' | 'warning'

export type AttentionItem = { key: AttentionKey, tone: AttentionTone, count: number, to: string }

export function buildAttention(counts: { outages: number, offline: number, signalRisk: number, faults: number }): AttentionItem[] {
  const rows: AttentionItem[] = [
    { key: 'outages', tone: 'danger', count: counts.outages, to: '/network-map' },
    { key: 'offline', tone: 'danger', count: counts.offline, to: '/devices?status=offline' },
    { key: 'signal', tone: 'warning', count: counts.signalRisk, to: '/devices?focus=weak-signal' },
    { key: 'faults', tone: 'warning', count: counts.faults, to: '#dashboard-faults' }
  ]
  return rows.filter((row) => Number.isFinite(row.count) && row.count > 0)
}
