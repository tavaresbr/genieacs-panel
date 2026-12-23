import { describe, expect, it } from 'vitest'
import {
  TEXT_ITEM_PREFIX,
  batchShouldStop,
  draftOnLeave,
  createClientTokens,
  createDraftStore,
  findByClientToken,
  newClientToken,
  sendItemKey,
  sendOutcomeUnknown
} from '@/lib/wa-send'

describe('a conversa mudou, pare o lote', () => {
  it('segue enquanto a conversa aberta é a que começou o envio', () => {
    expect(batchShouldStop(7, 7)).toBe(false)
  })

  it('para quando o atendente abriu outra conversa', () => {
    expect(batchShouldStop(7, 8)).toBe(true)
  })

  it('para quando a conversa foi fechada', () => {
    expect(batchShouldStop(7, null)).toBe(true)
  })

  it('para no vai-e-volta: a conversa é a mesma, mas a caixa que enviava saiu da tela', () => {
    expect(batchShouldStop(7, 7, false)).toBe(true)
    expect(batchShouldStop(7, 7, true)).toBe(false)
  })
})

describe('rascunho por conversa', () => {
  it('cada conversa guarda o seu texto', () => {
    const drafts = createDraftStore()
    drafts.save(1, 'oi, tudo bem?')
    drafts.save(2, 'segue o boleto')
    expect(drafts.read(1)).toEqual({ text: 'oi, tudo bem?', isNote: false })
    expect(drafts.read(2)).toEqual({ text: 'segue o boleto', isNote: false })
    expect(drafts.read(3)).toBeNull()
  })

  it('ler não apaga: a caixa devolve o texto ao sair', () => {
    const drafts = createDraftStore()
    drafts.save(1, 'rascunho')
    drafts.read(1)
    expect(drafts.read(1)?.text).toBe('rascunho')
  })

  it('texto vazio (enviado ou apagado) tira o rascunho', () => {
    const drafts = createDraftStore()
    drafts.save(1, 'rascunho')
    drafts.save(1, '   \n')
    expect(drafts.read(1)).toBeNull()
    expect(drafts.size()).toBe(0)
  })

  it('o texto volta como estava, sem aparar', () => {
    const drafts = createDraftStore()
    drafts.save(1, 'linha 1\nlinha 2 ')
    expect(drafts.read(1)?.text).toBe('linha 1\nlinha 2 ')
  })

  it('modo nota ligado com a caixa vazia é preservado', () => {
    const drafts = createDraftStore()
    drafts.save(1, '', true)
    expect(drafts.read(1)).toEqual({ text: '', isNote: true })
    drafts.save(1, '  ', false)
    expect(drafts.read(1)).toBeNull()
  })

  it('o texto em voo não vira rascunho ao sair da caixa', () => {
    expect(draftOnLeave('segue o boleto ', false, 'segue o boleto')).toEqual({ text: '', isNote: false })
    expect(draftOnLeave('nota em voo', true, 'nota em voo')).toEqual({ text: '', isNote: false })
  })

  it('sem envio em curso, ou com outro texto na caixa, o rascunho fica', () => {
    expect(draftOnLeave('rascunho', false, null)).toEqual({ text: 'rascunho', isNote: false })
    expect(draftOnLeave('outro texto', true, 'o que está em voo')).toEqual({ text: 'outro texto', isNote: true })
  })

  it('o envio falhou com a caixa fora da tela: o texto volta a ser rascunho', () => {
    const drafts = createDraftStore()
    const leaving = draftOnLeave('ok', false, 'ok')
    drafts.save(1, leaving.text, leaving.isNote)
    expect(drafts.read(1)).toBeNull()
    drafts.save(1, 'ok', false)
    expect(drafts.read(1)?.text).toBe('ok')
  })

  it('nota interna volta como nota', () => {
    const drafts = createDraftStore()
    drafts.save(1, 'cliente pediu retorno', true)
    expect(drafts.read(1)).toEqual({ text: 'cliente pediu retorno', isNote: true })
  })
})

describe('clientToken por item', () => {
  const counter = () => {
    let n = 0
    return () => `t${++n}`
  }

  it('reenviar o mesmo item depois de uma falha reusa o token', () => {
    const tokens = createClientTokens(counter())
    const key = sendItemKey({ body: 'legenda', fileId: 3, isNote: false })
    expect(tokens.tokenFor(key)).toBe('t1')
    expect(tokens.tokenFor(key)).toBe('t1')
  })

  it('itens diferentes têm tokens diferentes', () => {
    const tokens = createClientTokens(counter())
    const a = tokens.tokenFor(sendItemKey({ body: '', fileId: 1, isNote: false }))
    const b = tokens.tokenFor(sendItemKey({ body: '', fileId: 2, isNote: false }))
    expect(a).not.toBe(b)
  })

  it('confirmado o envio, a mesma frase de novo é mensagem nova', () => {
    const tokens = createClientTokens(counter())
    const key = sendItemKey({ body: 'ok', fileId: null, isNote: false })
    const first = tokens.tokenFor(key)
    tokens.confirm(key)
    expect(tokens.tokenFor(key)).not.toBe(first)
  })

  it('mudar o texto, o arquivo ou o modo nota muda o item', () => {
    const base = sendItemKey({ body: 'ok', fileId: null, isNote: false })
    expect(sendItemKey({ body: 'ok!', fileId: null, isNote: false })).not.toBe(base)
    expect(sendItemKey({ body: 'ok', fileId: 1, isNote: false })).not.toBe(base)
    expect(sendItemKey({ body: 'ok', fileId: null, isNote: true })).not.toBe(base)
  })

  it('editar a caixa esquece os tokens de texto pendentes, não os de arquivo', () => {
    const tokens = createClientTokens(counter())
    const text = sendItemKey({ body: 'ok', fileId: null, isNote: false })
    const file = sendItemKey({ body: 'ok', fileId: 4, isNote: false })
    expect(text.startsWith(TEXT_ITEM_PREFIX)).toBe(true)
    const firstText = tokens.tokenFor(text)
    const firstFile = tokens.tokenFor(file)
    tokens.forgetPrefix(TEXT_ITEM_PREFIX)
    expect(tokens.tokenFor(text)).not.toBe(firstText)
    expect(tokens.tokenFor(file)).toBe(firstFile)
  })

  it('a mensagem apareceu no fio: o token dela é esquecido', () => {
    const tokens = createClientTokens(counter())
    const key = sendItemKey({ body: 'ok', fileId: null, isNote: false })
    const first = tokens.tokenFor(key)
    tokens.confirmToken('outro-token')
    expect(tokens.tokenFor(key)).toBe(first)
    tokens.confirmToken(first)
    expect(tokens.tokenFor(key)).not.toBe(first)
  })

  it('gera tokens distintos e não vazios', () => {
    const a = newClientToken()
    const b = newClientToken()
    expect(a.length).toBeGreaterThan(8)
    expect(a).not.toBe(b)
  })
})

describe('envio sem confirmação', () => {
  it('exceção, rede cortada e prazo estourado ficam sem confirmação', () => {
    expect(sendOutcomeUnknown(null)).toBe(true)
    expect(sendOutcomeUnknown({ success: false })).toBe(true)
  })

  it('resposta do proxy (5xx sem código) e sucesso sem mensagem também', () => {
    expect(sendOutcomeUnknown({ success: false, status: 502 })).toBe(true)
    expect(sendOutcomeUnknown({ success: true })).toBe(true)
  })

  it('recusa com código ou 4xx é resposta de verdade', () => {
    expect(sendOutcomeUnknown({ success: false, status: 400, code: 'message_empty' })).toBe(false)
    expect(sendOutcomeUnknown({ success: false, status: 500, code: 'whatsapp_unavailable' })).toBe(false)
    expect(sendOutcomeUnknown({ success: false, status: 413 })).toBe(false)
    expect(sendOutcomeUnknown({ success: true, data: { id: 1 } })).toBe(false)
  })

  it('acha no fio recarregado a mensagem daquele token', () => {
    const rows = [{ id: 2, clientToken: 'b' }, { id: 1, clientToken: 'a' }, { id: 0, clientToken: null }]
    expect(findByClientToken(rows, 'a')?.id).toBe(1)
    expect(findByClientToken(rows, 'z')).toBeNull()
    expect(findByClientToken(rows, undefined)).toBeNull()
  })
})
