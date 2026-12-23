import { describe, expect, it } from 'vitest'
import { failureText } from '../src/lib/failure-message'

describe('failureText', () => {
  it('junta a frase da tela e a razão da API', () => {
    expect(failureText('Não foi possível enviar o teste', { message: 'Sua sessão expirou. Entre de novo.' }))
      .toBe('Não foi possível enviar o teste: Sua sessão expirou. Entre de novo.')
  })

  it('não precisa de dois-pontos quando a frase já termina em pontuação', () => {
    expect(failureText('Falhou.', { message: 'Servidor indisponível.' })).toBe('Falhou. Servidor indisponível.')
  })

  it('devolve só a frase da tela sem razão, vazia ou igual a ela', () => {
    expect(failureText('Falhou')).toBe('Falhou')
    expect(failureText('Falhou', null)).toBe('Falhou')
    expect(failureText('Falhou', { message: '  ' })).toBe('Falhou')
    expect(failureText('Falhou', { message: 'Falhou' })).toBe('Falhou')
  })
})
