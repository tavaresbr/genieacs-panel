import { describe, expect, it } from 'vitest'
import { formatReceiptAmount, formatReceiptDate, installHint, receiptText } from '../src/lib/portal-receipt'

describe('portal receipt', () => {
  it('formats dates and amounts', () => {
    expect(formatReceiptDate('2026-09-08')).toBe('08/09/2026')
    expect(formatReceiptDate(null)).toBe('—')
    expect(formatReceiptDate('ontem')).toBe('ontem')
    expect(formatReceiptAmount(129.9)).toContain('129,90')
    expect(formatReceiptAmount(null)).toBe('—')
  })

  it('builds the receipt text, leaving out a missing document', () => {
    const labels = { description: 'Desc', amount: 'Valor', due: 'Venc', paidAt: 'Pago', document: 'Doc', contract: 'Contrato' }
    const base = { id: '900122', description: 'Mensalidade', amount: 129.9, dueDate: '2026-09-10', paidAt: '2026-09-08' }
    const text = receiptText(base, { provider: 'Fibra X', contract: '4321', title: 'Comprovante', labels })
    expect(text).toContain('Comprovante — Fibra X')
    expect(text).toContain('Pago: 08/09/2026')
    expect(text).toContain('Doc: 900122')
    expect(receiptText({ ...base, id: null }, { provider: 'Fibra X', contract: '4321', title: 'C', labels })).not.toContain('Doc:')
  })
})

describe('installHint', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
  const android = 'Mozilla/5.0 (Linux; Android 14)'
  it('offers the button when the browser kept the install prompt', () => {
    expect(installHint({ canInstall: true, standalone: false }, android)).toBe('button')
  })
  it('shows the manual hint on iOS, nothing elsewhere or once installed', () => {
    expect(installHint({ canInstall: false, standalone: false }, iphone)).toBe('ios')
    expect(installHint({ canInstall: false, standalone: false }, android)).toBe('none')
    expect(installHint({ canInstall: true, standalone: true }, iphone)).toBe('none')
  })
})
