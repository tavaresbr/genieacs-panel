import { describe, expect, it } from 'vitest'

import { MENU_SCREENS, NAV_GROUP_ORDER, groupMenuScreens, visibleMenuScreens } from '@/lib/screens'

describe('groupMenuScreens', () => {
  it('coloca cada tela do menu em exatamente um grupo, sem perder nem repetir nenhuma', () => {
    const grupos = groupMenuScreens(MENU_SCREENS)
    const hrefs = grupos.flatMap((g) => g.items.map((i) => i.href))
    expect([...hrefs].sort()).toEqual(MENU_SCREENS.map((i) => i.href).sort())
    expect(new Set(hrefs).size).toBe(hrefs.length)
  })

  it('segue a ordem Operar, Atender, Financeiro, Controlar, Ajustes', () => {
    expect(NAV_GROUP_ORDER).toEqual(['operate', 'attend', 'finance', 'control', 'settings'])
    const todos = groupMenuScreens(MENU_SCREENS).map((g) => g.group)
    expect(todos).toEqual(NAV_GROUP_ORDER)
  })

  it('mantém a ordem relativa do menu dentro de cada grupo', () => {
    const operar = groupMenuScreens(MENU_SCREENS).find((g) => g.group === 'operate')!
    expect(operar.items.map((i) => i.href)).toEqual(['/dashboard', '/devices', '/routers', '/network-map'])
    const atender = groupMenuScreens(MENU_SCREENS).find((g) => g.group === 'attend')!
    expect(atender.items.map((i) => i.href)).toEqual(['/whatsapp', '/messenger', '/telegram-chat', '/contacts'])
    const financeiro = groupMenuScreens(MENU_SCREENS).find((g) => g.group === 'finance')!
    expect(financeiro.items.map((i) => i.href)).toEqual(['/finance/receivables', '/finance/payables'])
  })

  it('não cria grupo vazio: quem só lê aparelhos não vê "Atender" nem "Controlar"', () => {
    const so = visibleMenuScreens({ can: (p) => p === 'devices.list', isSaas: true, isPlatformAdmin: false })
    const grupos = groupMenuScreens(so).map((g) => g.group)
    expect(grupos).toEqual(['operate'])
  })

  it('lista vazia não gera grupo nenhum', () => {
    expect(groupMenuScreens([])).toEqual([])
  })
})
