import { describe, expect, it } from 'vitest'
import { monthsLeftLabel, resellerStateLabelKey } from '@/lib/referrals'
import { portalTabs, resolvePortalTab } from '@/lib/portal-tabs'

describe('resellerStateLabelKey', () => {
  it('cada situação tem a sua chave', () => {
    expect(resellerStateLabelKey('late')).toBe('portal.reseller.state.late')
    expect(resellerStateLabelKey('ended')).toBe('portal.reseller.state.ended')
    expect(resellerStateLabelKey('ok')).toBe('portal.reseller.state.ok')
    expect(resellerStateLabelKey('none')).toBe('portal.reseller.state.none')
    const keys = new Set(['ok', 'late', 'none', 'ended'].map(resellerStateLabelKey))
    expect(keys.size).toBe(4)
  })
  it('situação desconhecida cai na neutra', () => {
    expect(resellerStateLabelKey('x')).toBe('portal.reseller.state.none')
  })
})

describe('monthsLeftLabel', () => {
  it('singular, plural e encerrado', () => {
    expect(monthsLeftLabel(1)).toBe('portal.reseller.monthsLeftOne')
    expect(monthsLeftLabel(21)).toBe('portal.reseller.monthsLeftMany')
    expect(monthsLeftLabel(0)).toBe('portal.reseller.monthsDone')
    expect(monthsLeftLabel(-2)).toBe('portal.reseller.monthsDone')
  })
})

describe('abas do portal com revenda', () => {
  const base = { billing: true, contact: true, devices: true }
  it('reseller só com isReseller verdadeiro', () => {
    expect(portalTabs({ ...base, isReseller: true })).toContain('reseller')
    expect(portalTabs({ ...base, isReseller: false })).not.toContain('reseller')
    expect(portalTabs(base)).not.toContain('reseller')
  })
  it('aba desconhecida volta ao início', () => {
    expect(resolvePortalTab('reseller', portalTabs(base))).toBe('home')
    expect(resolvePortalTab('reseller', portalTabs({ ...base, isReseller: true }))).toBe('reseller')
  })
})
