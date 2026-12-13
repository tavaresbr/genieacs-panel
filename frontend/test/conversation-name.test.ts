import { describe, expect, it } from 'vitest'
import { nameToCopy } from '@/lib/conversation-name'

describe('nome a copiar da conversa', () => {
  it('prefere o grupo, depois o cadastro, depois o nome do WhatsApp', () => {
    expect(nameToCopy({ isGroup: true, groupName: 'Grupo da rua', clientName: 'X', pushName: 'Y' })).toBe('Grupo da rua')
    expect(nameToCopy({ clientName: 'IVA RODRIGUES DIAS', pushName: 'Iva' })).toBe('IVA RODRIGUES DIAS')
    expect(nameToCopy({ clientName: null, pushName: 'Iva' })).toBe('Iva')
  })

  it('limpa espaços e não devolve nome quando não há', () => {
    expect(nameToCopy({ clientName: '  IVA   RODRIGUES  ' })).toBe('IVA RODRIGUES')
    expect(nameToCopy({ clientName: null, pushName: null })).toBeNull()
    expect(nameToCopy({ clientName: '   ' })).toBeNull()
    expect(nameToCopy({ isGroup: true, groupName: null, clientName: null, pushName: null })).toBeNull()
  })
})
