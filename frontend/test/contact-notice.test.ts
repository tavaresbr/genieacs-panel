import { describe, expect, it } from 'vitest'
import {
  NOTICE_MAX_LENGTH, noticeApiErrorKey, noticeIsActive, noticePayload, readersText,
  shouldOpenNoticeModal, todayIso, validateNoticeForm
} from '../src/lib/contact-notice'

const form = { message: 'Viajando', showOnContact: true, showOnChat: false, expiresAt: '' }

describe('shouldOpenNoticeModal', () => {
  it('abre uma vez por escopo, mesmo com refetch', () => {
    expect(shouldOpenNoticeModal({ id: 1 }, '42', null)).toBe(true)
    expect(shouldOpenNoticeModal({ id: 1 }, '42', '42')).toBe(false)
  })
  it('reabre ao trocar de cliente/conversa', () => {
    expect(shouldOpenNoticeModal({ id: 2 }, '43', '42')).toBe(true)
  })
  it('não abre sem aviso', () => {
    expect(shouldOpenNoticeModal(null, '42', null)).toBe(false)
    expect(shouldOpenNoticeModal(undefined, '42', null)).toBe(false)
  })
})

describe('noticeIsActive', () => {
  it('vale até o fim do dia do vencimento', () => {
    expect(noticeIsActive({ expiresAt: '2027-01-15' }, '2027-01-15')).toBe(true)
    expect(noticeIsActive({ expiresAt: '2027-01-15' }, '2027-01-16')).toBe(false)
    expect(noticeIsActive({ expiresAt: null }, '2027-01-16')).toBe(true)
    expect(noticeIsActive(null, '2027-01-16')).toBe(false)
  })
})

describe('todayIso', () => {
  it('formata com zeros', () => { expect(todayIso(new Date(2026, 0, 5))).toBe('2026-01-05') })
})

describe('readersText', () => {
  it('junta sem repetir', () => {
    expect(readersText([{ by: 'tavares' }, { by: 'maria' }, { by: 'tavares' }])).toBe('tavares, maria')
    expect(readersText(undefined)).toBe('')
  })
})

describe('validateNoticeForm', () => {
  const today = '2026-12-28'
  it('aceita o formulário válido', () => { expect(validateNoticeForm(form, today)).toBeNull() })
  it('exige texto', () => { expect(validateNoticeForm({ ...form, message: '  ' }, today)).toBe('required') })
  it('limita o tamanho', () => {
    expect(validateNoticeForm({ ...form, message: 'a'.repeat(NOTICE_MAX_LENGTH + 1) }, today)).toBe('tooLong')
  })
  it('exige ao menos um lugar', () => {
    expect(validateNoticeForm({ ...form, showOnContact: false }, today)).toBe('noTarget')
  })
  it('recusa data passada, aceita hoje', () => {
    expect(validateNoticeForm({ ...form, expiresAt: '2026-12-27' }, today)).toBe('pastExpiry')
    expect(validateNoticeForm({ ...form, expiresAt: today }, today)).toBeNull()
  })
})

describe('noticeApiErrorKey / noticePayload', () => {
  it('traduz os códigos conhecidos', () => {
    expect(noticeApiErrorKey('notice_no_target')).toBe('contacts.notice.error.notice_no_target')
    expect(noticeApiErrorKey('outro')).toBeNull()
    expect(noticeApiErrorKey(undefined)).toBeNull()
  })
  it('monta o corpo do PUT', () => {
    expect(noticePayload({ ...form, message: ' oi ' })).toEqual({ message: 'oi', showOnContact: true, showOnChat: false, expiresAt: null })
  })
})
