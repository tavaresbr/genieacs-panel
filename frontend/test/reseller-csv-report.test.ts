import { describe, expect, it } from 'vitest'
import { resellerCsv, type PortalReseller } from '@/lib/referrals'

const data = {
  links: [{ id: 1, displayName: 'Marcelo L.', state: 'ok', dueDate: '2027-01-07', daysLate: 0 }],
  statement: [],
  summary: { linkCount: 1, lateCount: 0, dueCents: 0, paidCents: 0 },
} as unknown as PortalReseller

const labels = {
  state: (s: string) => s, kind: (k: string) => k, status: (s: string) => s,
  clientHeader: ['Cliente', 'Situação', 'Vence', 'Atraso'],
  header: ['Cliente', 'Tipo', 'Status', 'Valor', 'Data'],
}

describe('resellerCsv', () => {
  it('abre com título, totais e a lista de clientes, e avisa quando não há lançamentos', () => {
    const csv = resellerCsv(data, {
      ...labels,
      report: { title: 'Relatório', generated: 'Gerado em hoje', filter: '', tiles: ['Vinculados', 'Em atraso', 'A receber', 'Recebido'], noEntries: 'Sem lançamentos' },
    }, (iso) => iso)
    expect(csv).toContain('Relatório')
    expect(csv).toContain('Vinculados;1')
    expect(csv).toContain('A receber;0,00')
    expect(csv).toContain('Marcelo L.')
    expect(csv).toContain('Sem lançamentos')
  })
  it('sem o bloco de relatório mantém o formato antigo', () => {
    expect(resellerCsv(data, labels, (iso) => iso).startsWith('\uFEFFCliente;')).toBe(true)
  })
})
