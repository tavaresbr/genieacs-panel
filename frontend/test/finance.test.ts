import { afterEach, describe, expect, it, vi } from 'vitest'

import { apiClient, financeAPI } from '@/lib/api'
import { FINANCE_CATEGORIES, PAYMENT_METHODS, categoryLabelKey, methodLabelKey, statusBadge } from '@/lib/finance'
import en from '@/lib/i18n/locales/en'
import ptBR from '@/lib/i18n/locales/pt-BR'
import { OPERATOR_ROLES, roleHas } from '@/lib/permissions'
import { MENU_SCREENS, visibleMenuScreens } from '@/lib/screens'

const FINANCEIRO = ['/finance/receivables', '/finance/payables']

describe('o bloco Financeiro do menu', () => {
  it('tem contas a receber e a pagar, com finance.manage', () => {
    for (const href of FINANCEIRO) {
      const item = MENU_SCREENS.find((s) => s.href === href)
      expect(item?.permission, href).toBe('finance.manage')
      expect(item?.navGroup, href).toBe('finance')
      expect(item?.group, href).toBe('administration')
    }
  })

  it('só aparece para quem tem a capacidade', () => {
    for (const role of OPERATOR_ROLES) {
      const hrefs = visibleMenuScreens({ can: (p) => roleHas(role, p), isSaas: true, isPlatformAdmin: false })
        .map((s) => s.href)
      for (const href of FINANCEIRO) {
        expect(hrefs.includes(href), `${role} ${href}`).toBe(role === 'owner' || role === 'admin')
      }
    }
  })
})

describe('statusBadge', () => {
  it.each([
    ['open', 'modern-badge-info', 'finance.status.open'],
    ['due_today', 'modern-badge-warning', 'finance.status.dueToday'],
    ['overdue', 'modern-badge-error', 'finance.status.overdue']
  ] as const)('%s tem a mesma cara nas duas listas', (status, className, labelKey) => {
    expect(statusBadge(status, 'payables')).toEqual({ className, labelKey })
    expect(statusBadge(status, 'receivables')).toEqual({ className, labelKey })
  })

  it('quitada é "Paga" no que sai e "Recebida" no que entra', () => {
    const paga = statusBadge('settled', 'payables')
    const recebida = statusBadge('settled', 'receivables')
    expect(paga.className).toBe('modern-badge-success')
    expect(recebida.className).toBe('modern-badge-success')
    expect(ptBR[paga.labelKey]).toBe('Paga')
    expect(ptBR[recebida.labelKey]).toBe('Recebida')
  })
})

describe('categorias e formas de pagamento', () => {
  it('toda categoria e toda forma têm texto em inglês e em português', () => {
    const chaves = [...FINANCE_CATEGORIES.map(categoryLabelKey), ...PAYMENT_METHODS.map(methodLabelKey)]
    expect(chaves).toHaveLength(16)
    for (const chave of chaves) {
      expect(en[chave], chave).toBeTruthy()
      expect(ptBR[chave], chave).toBeTruthy()
    }
  })
})

describe('financeAPI', () => {
  afterEach(() => vi.restoreAllMocks())

  it('leva só os filtros preenchidos, e a planilha é a mesma consulta em CSV', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({ success: true })
    const getBlob = vi.spyOn(apiClient, 'getBlob').mockResolvedValue({ success: true })

    await financeAPI.listPayables({ status: 'overdue', category: undefined, q: '', page: 2 })
    await financeAPI.exportReceivables({ source: 'asaas' })

    expect(get).toHaveBeenCalledWith('/finance/payables?status=overdue&page=2')
    expect(getBlob).toHaveBeenCalledWith('/finance/receivables?source=asaas&format=csv')
  })

  it('nas rotas de contas a receber, o id da linha vai sem o prefixo da origem', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ success: true })
    const remove = vi.spyOn(apiClient, 'delete').mockResolvedValue({ success: true })

    await financeAPI.receiveReceivable('manual:12')
    await financeAPI.receiveAsaasCharge('asaas:pay_1', { paymentDate: '2026-12-29' })
    await financeAPI.removeReceivable('manual:12')

    expect(post).toHaveBeenNthCalledWith(1, '/finance/receivables/12/receive', {})
    expect(post).toHaveBeenNthCalledWith(2, '/finance/receivables/asaas/pay_1/receive', { paymentDate: '2026-12-29' })
    expect(remove).toHaveBeenCalledWith('/finance/receivables/12')
  })

  it('manda o anexo como corpo cru, com o nome na URL', async () => {
    const sendBlob = vi.spyOn(apiClient, 'sendBlob').mockResolvedValue({ success: true })
    const file = new File(['%PDF-'], 'boleto março.pdf', { type: 'application/pdf' })

    await financeAPI.attachPayable(7, file)

    expect(sendBlob).toHaveBeenCalledWith(
      '/finance/payables/7/attachment?name=boleto+mar%C3%A7o.pdf',
      file,
      { 'Content-Type': 'application/octet-stream' }
    )
  })
})
