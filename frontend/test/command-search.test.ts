import { describe, expect, it } from 'vitest'

import { isSearchShortcut, searchCommands } from '@/lib/command-search'

const telas = [
  { href: '/dashboard', label: 'Operação', icon: 'dashboard' },
  { href: '/devices', label: 'Equipamentos', icon: 'devices' },
  { href: '/contacts', label: 'Contatos', icon: 'contacts' }
]
const rotulo = (q: string) => `Buscar equipamentos por "${q}"`

describe('searchCommands', () => {
  it('sem texto lista todas as telas e nenhuma busca de equipamento', () => {
    const r = searchCommands('  ', telas, rotulo)
    expect(r.map((x) => x.href)).toEqual(['/dashboard', '/devices', '/contacts'])
    expect(r.every((x) => x.kind === 'screen')).toBe(true)
  })

  it('acha tela ignorando acento e caixa', () => {
    const r = searchCommands('operacao', telas, rotulo)
    expect(r[0]).toMatchObject({ kind: 'screen', href: '/dashboard' })
  })

  it('sempre termina com a busca em Equipamentos, com o texto escapado na URL', () => {
    const r = searchCommands('joão & cia', telas, rotulo)
    const ultimo = r[r.length - 1]
    expect(ultimo).toMatchObject({ kind: 'devices', label: 'Buscar equipamentos por "joão & cia"' })
    expect(ultimo.href).toBe('/devices?search=jo%C3%A3o%20%26%20cia')
  })

  it('serial que não bate em nenhuma tela ainda devolve a busca de equipamento', () => {
    const r = searchCommands('ZTEGC8A21B04', telas, rotulo)
    expect(r).toHaveLength(1)
    expect(r[0].kind).toBe('devices')
  })

  it('só procura entre as telas recebidas: tela sem permissão não aparece', () => {
    const r = searchCommands('contatos', telas.filter((t) => t.href !== '/contacts'), rotulo)
    expect(r.map((x) => x.href)).not.toContain('/contacts')
  })
})

describe('isSearchShortcut', () => {
  const ev = (o: Partial<{ key: string; ctrlKey: boolean; metaKey: boolean }>) => ({ key: 'k', ctrlKey: false, metaKey: false, ...o })
  it('aceita Ctrl+K e Cmd+K', () => {
    expect(isSearchShortcut(ev({ ctrlKey: true }))).toBe(true)
    expect(isSearchShortcut(ev({ metaKey: true, key: 'K' }))).toBe(true)
  })
  it('recusa k sozinho (quem digita num campo não abre a busca)', () => {
    expect(isSearchShortcut(ev({}))).toBe(false)
  })
})
