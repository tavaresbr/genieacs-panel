import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { portalTabs } from '@/lib/portal-tabs'
import { TICKET_ERROR_KEYS, ticketErrorKey } from '@/lib/portal-tickets'
import en from '@/lib/i18n/locales/en'
import ptBR from '@/lib/i18n/locales/pt-BR'

const ler = (caminho: string) => readFileSync(new URL(`../src/${caminho}`, import.meta.url), 'utf8')

describe('aba Chamados do portal', () => {
  it('só aparece quando o servidor diz que os chamados estão ligados, entre faturas e revenda', () => {
    expect(portalTabs({ billing: true, contact: true })).not.toContain('tickets')
    expect(portalTabs({ billing: true, contact: true, devices: true, isReseller: true, referral: true, tickets: true }))
      .toEqual(['home', 'wifi', 'devices', 'billing', 'tickets', 'reseller', 'referral', 'help'])
  })

  it('a barra de baixo tem ícone para a aba', () => {
    expect(ler('components/portal-tab-bar.tsx')).toMatch(/tickets: 'ticket'/)
    expect(ler('components/ui/icon.tsx')).toMatch(/ticket: TicketIcon/)
  })

  it('o portal não tem ToastProvider de revenda: os componentes novos não usam useToast', () => {
    for (const arquivo of ['components/portal-tickets-tab.tsx', 'components/portal-outage-card.tsx']) {
      expect(ler(arquivo), arquivo).not.toMatch(/useToast/)
    }
  })

  it('o portal carrega /outage e /tickets, e falha de rede não mostra nada', () => {
    const portal = ler('pages/customer-portal.tsx')
    expect(portal).toMatch(/portalRequest<PortalOutage>\('\/outage'\)/)
    expect(portal).toMatch(/portalRequest<PortalTickets>\('\/tickets'\)/)
    expect(portal).toMatch(/setOutage\(null\)/)
    expect(portal).toMatch(/setTickets\(null\)/)
  })

  it('o assistente manda só os campos do contrato, nunca o contrato nem o estado da ONT', () => {
    const aba = ler('components/portal-tickets-tab.tsx')
    expect(aba).toMatch(/'\/tickets'/)
    expect(aba).toMatch(/preferredTime: time/)
    const corpo = aba.slice(aba.indexOf('JSON.stringify'), aba.indexOf('}),', aba.indexOf('JSON.stringify')))
    expect(corpo).not.toMatch(/contract|ont/i)
  })

  it('cada erro do servidor tem frase em pt-BR e em inglês', () => {
    for (const code of Object.keys(TICKET_ERROR_KEYS)) {
      const key = ticketErrorKey(code)
      expect(en[key], key).toBeTruthy()
      expect(ptBR[key], key).toBeTruthy()
    }
    expect(ticketErrorKey('desconhecido')).toBe('portal.tickets.error.generic')
    expect(ticketErrorKey('constructor')).toBe('portal.tickets.error.generic')
  })
})

describe('fila de chamados do portal no painel', () => {
  it('fica numa aba do WhatsApp, lê whatsapp.read e age só com whatsapp.send', () => {
    expect(ler('pages/whatsapp.tsx')).toMatch(/\['portalTickets', 'whatsapp\.portalTickets\.tab', 'whatsapp\.read'\]/)
    const painel = ler('components/whatsapp/portal-tickets-panel.tsx')
    expect(painel).toMatch(/can\('whatsapp\.send'\)/)
    expect(painel).toMatch(/confirmDialog/)
    expect(painel).toMatch(/openContactConversation/)
    expect(painel).toMatch(/openCount/)
  })

  it('o toggle portalTickets está em Configurações', () => {
    const configuracoes = ler('pages/settings.tsx')
    expect(configuracoes).toMatch(/portalTickets: 'true'/)
    expect(configuracoes).toMatch(/settings\.portal\.ticketsHint/)
  })
})
