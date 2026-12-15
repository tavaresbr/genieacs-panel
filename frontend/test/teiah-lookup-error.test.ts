import { describe, expect, it } from 'vitest'
import { teiahLookupErrorKey } from '@/lib/teiah-lookup-error'

describe('aviso da consulta TeiaH no Novo cliente', () => {
  it('cada motivo tem a sua frase', () => {
    expect(teiahLookupErrorKey('no_credit')).toBe('contacts.new.teiahNoCredit')
    expect(teiahLookupErrorKey('unauthorized')).toBe('contacts.new.teiahUnauthorized')
    expect(teiahLookupErrorKey('unreachable')).toBe('contacts.new.teiahUnreachable')
    expect(teiahLookupErrorKey('timeout')).toBe('contacts.new.teiahUnreachable')
    expect(teiahLookupErrorKey('other')).toBe('contacts.new.teiahOther')
    expect(teiahLookupErrorKey('qualquer coisa nova')).toBe('contacts.new.teiahOther')
  })
})
