import { describe, expect, it } from 'vitest'
import {
  applyReminderSent,
  daysUntilRemind,
  nextRemindLabel,
  remindErrorKey,
  reminderTemplateFromSelect,
  reminderTemplatePayload,
  reminderTemplateSelectValue,
  type PortalReseller,
} from '@/lib/referrals'

const NOW = Date.parse('2026-12-07T12:00:00Z')
const inDays = (n: number) => new Date(NOW + n * 86_400_000).toISOString()

describe('remindErrorKey', () => {
  it('maps each server code to its own message', () => {
    for (const code of ['no_template', 'not_late', 'too_soon', 'dunning_recent', 'outside_hours', 'cannot_send', 'sgp_unavailable', 'link_not_found']) {
      expect(remindErrorKey(code)).toBe(`portal.reseller.remindError.${code}`)
    }
  })
  it('falls back to the generic message', () => {
    expect(remindErrorKey('whatever')).toBe('portal.reseller.remindError.generic')
    expect(remindErrorKey(undefined)).toBe('portal.reseller.remindError.generic')
  })
})

describe('nextRemindLabel', () => {
  it('rounds up to whole days, minimum one', () => {
    expect(daysUntilRemind(inDays(6.2), NOW)).toBe(7)
    expect(daysUntilRemind(inDays(0.01), NOW)).toBe(1)
  })
  it('uses the singular for one day and the plural otherwise', () => {
    expect(nextRemindLabel(inDays(1), NOW)).toEqual({ key: 'portal.reseller.nextRemindOne', vars: { days: 1 } })
    expect(nextRemindLabel(inDays(7), NOW)).toEqual({ key: 'portal.reseller.nextRemindMany', vars: { days: 7 } })
  })
  it('is null without a valid future date', () => {
    expect(nextRemindLabel(null, NOW)).toBeNull()
    expect(nextRemindLabel('x', NOW)).toBeNull()
    expect(nextRemindLabel(inDays(-1), NOW)).toBeNull()
  })
})

describe('applyReminderSent', () => {
  const base = (): PortalReseller => ({
    isReseller: true,
    summary: { linkCount: 2, lateCount: 2, dueCents: 0, paidCents: 0 },
    links: [
      { id: 1, displayName: 'A', state: 'late', daysLate: 3, openAmount: 10, dueDate: null, monthsLeft: null, canRemind: true, nextRemindAt: null },
      { id: 2, displayName: 'B', state: 'late', daysLate: 3, openAmount: 10, dueDate: null, monthsLeft: null, canRemind: true, nextRemindAt: null },
    ],
  })
  it('turns the button off only on the chosen link', () => {
    const next = applyReminderSent(base(), 1, inDays(7))
    expect(next?.links[0]).toMatchObject({ canRemind: false, nextRemindAt: inDays(7) })
    expect(next?.links[1].canRemind).toBe(true)
  })
  it('keeps null', () => {
    expect(applyReminderSent(null, 1, null)).toBeNull()
  })
})

describe('reminder template select', () => {
  it('converts ids to the select value and back', () => {
    expect(reminderTemplateSelectValue(12)).toBe('12')
    expect(reminderTemplateSelectValue(null)).toBe('')
    expect(reminderTemplateSelectValue(undefined)).toBe('')
    expect(reminderTemplateFromSelect('12')).toBe(12)
    expect(reminderTemplateFromSelect('')).toBeNull()
    expect(reminderTemplateFromSelect('abc')).toBeNull()
  })
})

describe('reminderTemplatePayload', () => {
  it('omits the id when untouched (even a stale one)', () => {
    expect(reminderTemplatePayload({ selected: '9', initial: '9', templates: 'loaded' })).toEqual({})
  })
  it('sends the new id or null when changed', () => {
    expect(reminderTemplatePayload({ selected: '4', initial: '9', templates: 'loaded' })).toEqual({ reminderTemplateId: 4 })
    expect(reminderTemplatePayload({ selected: '', initial: '9', templates: 'loaded' })).toEqual({ reminderTemplateId: null })
  })
  it('omits it while loading or when the template list failed to load', () => {
    expect(reminderTemplatePayload({ selected: '', initial: '9', templates: 'failed' })).toEqual({})
    expect(reminderTemplatePayload({ selected: '', initial: '9', templates: 'loading' })).toEqual({})
  })
})
