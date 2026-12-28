import { describe, expect, it } from 'vitest'
import {
  PROOF_MAX_BYTES, proofApiErrorKey, proofUploadQuery, safeProofMime, sortProofs, validateProofFile
} from '../src/lib/payment-proof'

describe('validateProofFile', () => {
  it('aceita JPEG, PNG, WebP e PDF até 10 MiB', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']) {
      expect(validateProofFile({ type, size: 1024 })).toBeNull()
    }
    expect(validateProofFile({ type: 'application/pdf', size: PROOF_MAX_BYTES })).toBeNull()
  })
  it('recusa tipo fora da lista, arquivo vazio e acima do teto', () => {
    expect(PROOF_MAX_BYTES).toBe(10 * 1024 * 1024)
    expect(validateProofFile({ type: 'image/gif', size: 10 })).toBe('contacts.proof.error.unsupported_type')
    expect(validateProofFile({ type: 'text/html', size: 10 })).toBe('contacts.proof.error.unsupported_type')
    expect(validateProofFile({ type: '', size: 10 })).toBe('contacts.proof.error.unsupported_type')
    expect(validateProofFile({ type: 'image/png', size: 0 })).toBe('contacts.proof.error.empty_file')
    expect(validateProofFile({ type: 'image/png', size: PROOF_MAX_BYTES + 1 })).toBe('contacts.proof.error.file_too_large')
  })
})

describe('proofApiErrorKey', () => {
  it('traduz os códigos do contrato e deixa o resto para a frase genérica', () => {
    expect(proofApiErrorKey('proof_limit')).toBe('contacts.proof.error.proof_limit')
    expect(proofApiErrorKey('not_found')).toBe('contacts.proof.error.not_found')
    expect(proofApiErrorKey('whatever')).toBeNull()
    expect(proofApiErrorKey('toString')).toBeNull()
    expect(proofApiErrorKey(undefined)).toBeNull()
  })
})

describe('proofUploadQuery', () => {
  it('manda só o que veio preenchido, codificado', () => {
    expect(proofUploadQuery('')).toBe('')
    expect(proofUploadQuery('pix 1&2.png')).toBe('?fileName=pix+1%262.png')
    expect(proofUploadQuery('a.pdf', { contract: '123', invoiceId: '9', amount: 99.9, paidAt: '2026-12-01' }))
      .toBe('?fileName=a.pdf&contract=123&invoiceId=9&amount=99.90&paidAt=2026-12-01')
  })
  it('ignora valor e data inválidos', () => {
    expect(proofUploadQuery('a.pdf', { amount: NaN, paidAt: '01/12/2026' })).toBe('?fileName=a.pdf')
    expect(proofUploadQuery('a.pdf', { amount: 0, contract: null })).toBe('?fileName=a.pdf')
  })
})

describe('sortProofs / safeProofMime', () => {
  it('põe o mais novo primeiro sem alterar a lista', () => {
    const list = [
      { id: 1, uploadedAt: '2026-01-01T10:00:00Z' },
      { id: 3, uploadedAt: '2026-03-01T10:00:00Z' },
      { id: 2, uploadedAt: '2026-03-01T10:00:00Z' }
    ]
    expect(sortProofs(list).map((p) => p.id)).toEqual([3, 2, 1])
    expect(list[0].id).toBe(1)
  })
  it('só deixa o navegador abrir tipos aceitos', () => {
    expect(safeProofMime('application/pdf')).toBe('application/pdf')
    expect(safeProofMime('text/html')).toBeNull()
    expect(safeProofMime(null)).toBeNull()
  })
})
