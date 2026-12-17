import { describe, expect, it } from 'vitest'

import en from '@/lib/i18n/locales/en'
import { roleHas } from '@/lib/permissions'
import { MENU_SCREENS, visibleMenuScreens } from '@/lib/screens'
import {
  REPORTS, coveragePercent, formatCents, groupReports, reportBySlug, reportDescriptionKey, reportLabelKey
} from '@/lib/reports'

describe('o catálogo de relatórios', () => {
  it('todo relatório tem título e descrição no dicionário', () => {
    for (const r of REPORTS) {
      expect(en[reportLabelKey(r.id)], r.id).toBeTruthy()
      expect(en[reportDescriptionKey(r.id)], `${r.id} (descrição)`).toBeTruthy()
    }
  })

  it('ids e slugs são únicos, e os onze relatórios abrem dentro de /reports', () => {
    expect(new Set(REPORTS.map((r) => r.id)).size).toBe(REPORTS.length)
    const slugs = REPORTS.flatMap((r) => (r.slug ? [r.slug] : []))
    expect(new Set(slugs).size).toBe(slugs.length)
    expect(slugs.sort()).toEqual(['churn', 'customers', 'delinquency', 'dunning', 'models', 'no-device', 'offline', 'outages', 'satisfaction', 'swaps', 'weak-signal'])
    for (const slug of slugs) expect(reportBySlug(slug)?.available).toBe(true)
  })

  it('"em breve" não tem link, e atalho aponta para tela que existe', () => {
    for (const r of REPORTS) {
      if (!r.available) expect(r.slug ?? r.href, r.id).toBeUndefined()
    }
    expect(reportBySlug('receipts')).toBeUndefined()
    // O que continua "em breve" por falta de dado confiável.
    expect(REPORTS.filter((r) => !r.available).map((r) => r.id).sort()).toEqual(['forecast', 'receipts'])
    expect(reportBySlug(undefined)).toBeUndefined()
  })

  it('agrupa nos quatro blocos, sem bloco vazio', () => {
    const groups = groupReports()
    expect(groups.map((g) => g.group)).toEqual(['customers', 'billing', 'equipment', 'service'])
    expect(groups.every((g) => g.items.length > 0)).toBe(true)
  })
})

describe('o item "Relatórios" no menu', () => {
  const ctx = (role: Parameters<typeof roleHas>[0]) => ({
    can: (p: Parameters<typeof roleHas>[1]) => roleHas(role, p),
    isSaas: true,
    isPlatformAdmin: false
  })

  it('está no bloco Controle, com reports.read', () => {
    const item = MENU_SCREENS.find((s) => s.href === '/reports')
    expect(item?.permission).toBe('reports.read')
    expect(item?.navGroup).toBe('control')
  })

  it('o administrador vê; o plantão e o leitor não', () => {
    const vê = (role: Parameters<typeof roleHas>[0]) => visibleMenuScreens(ctx(role)).some((s) => s.href === '/reports')
    expect(vê('admin')).toBe(true)
    expect(vê('owner')).toBe(true)
    expect(vê('tech')).toBe(false)
    expect(vê('viewer')).toBe(false)
  })
})

describe('os formatos', () => {
  it('centavos em reais; valor que a origem não guarda é "—"', () => {
    expect(formatCents(9990).replace(/\s/g, ' ')).toBe('R$ 99,90')
    expect(formatCents(0).replace(/\s/g, ' ')).toBe('R$ 0,00')
    expect(formatCents(null)).toBe('—')
    expect(formatCents(undefined)).toBe('—')
  })

  it('a cobertura do SGP, de 0 a 100, sem dividir por zero', () => {
    expect(coveragePercent(40, 100)).toBe(40)
    expect(coveragePercent(5, 0)).toBe(0)
    expect(coveragePercent(150, 100)).toBe(100)
  })
})
