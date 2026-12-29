import { afterEach, describe, expect, it, vi } from 'vitest'

import { downloadBlob, openBlobInTab } from '@/lib/open-blob'

/** O mínimo de navegador que as duas funções usam. */
function navegador(popupBloqueado = false) {
  const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() }
  const link = { href: '', target: '', rel: '', download: '', click: vi.fn(), remove: vi.fn() }
  vi.stubGlobal('window', { open: vi.fn(() => (popupBloqueado ? null : tab)), setTimeout: vi.fn() })
  vi.stubGlobal('document', { createElement: () => link, body: { appendChild: vi.fn() } })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  return { tab, link }
}

const pdf = () => new Blob(['%PDF'], { type: 'application/pdf' })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('openBlobInTab', () => {
  it('leva os bytes à aba aberta antes do download, sem opener', async () => {
    const { tab } = navegador()
    expect(await openBlobInTab(async () => ({ success: true, blob: pdf() }))).toEqual({ ok: true })
    expect(tab.location.href).toBe('blob:x')
    expect(tab.opener).toBeNull()
  })

  it('com o pop-up bloqueado, abre por um link', async () => {
    const { link } = navegador(true)
    await openBlobInTab(async () => ({ success: true, blob: pdf() }))
    expect(link.click).toHaveBeenCalled()
    expect(link.target).toBe('_blank')
  })

  it('fecha a aba quando o servidor recusa', async () => {
    const { tab } = navegador()
    expect(await openBlobInTab(async () => ({ success: false, code: 'not_found', message: 'Sumiu' })))
      .toEqual({ ok: false, code: 'not_found', message: 'Sumiu' })
    expect(tab.close).toHaveBeenCalled()
  })

  it('não abre um tipo que o navegador executaria; o tipo de reserva vale quando o do blob não serve', async () => {
    const { tab } = navegador()
    const html = async () => ({ success: true, blob: new Blob(['<p>'], { type: 'text/html' }) })
    expect(await openBlobInTab(html)).toMatchObject({ ok: false, code: 'unsupported_type' })
    expect(tab.location.href).toBe('')
    expect(await openBlobInTab(html, 'application/pdf')).toEqual({ ok: true })
  })
})

describe('downloadBlob', () => {
  it('baixa com o nome pedido e solta a URL', () => {
    const { link } = navegador()
    downloadBlob(pdf(), 'contas.csv')
    expect(link.download).toBe('contas.csv')
    expect(link.click).toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x')
  })
})
