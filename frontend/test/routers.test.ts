import { describe, expect, it } from 'vitest'
import type { RouterClient } from '@/lib/api'
import { clientState, countClients, filterClients, PPP_NAME, sortClients } from '@/lib/routers'

const base: RouterClient = {
  id: '*1', name: 'm100.001', profile: 'profile1', service: 'pppoe', comment: null, disabled: false,
  online: false, uptime: null, address: null, activeId: null, lastCallerId: null, lastLoggedOut: null, lastDisconnectReason: null
}
const make = (patch: Partial<RouterClient>): RouterClient => ({ ...base, ...patch })

const clients = [
  make({ id: '*1', name: 'm100.001', disabled: true, lastLoggedOut: '2026-12-12 18:10:29', lastCallerId: '74:DA:88:A6:29:E3' }),
  make({ id: '*2', name: 'm100.002', online: true, address: '172.16.0.10', lastCallerId: 'D8:77:8B:A2:15:1C' }),
  make({ id: '*10', name: 'm100.010' }),
  make({ id: '*6', name: 'm100.006', lastLoggedOut: '2026-11-20 21:08:26', lastCallerId: 'D8:77:8B:A2:15:15', comment: 'Fulano' })
]

describe('clientState', () => {
  it('suspenso vale mesmo com sessão ativa', () => {
    expect(clientState(make({ disabled: true, online: true }))).toBe('suspended')
  })
  it('online, offline e nunca conectou', () => {
    expect(clientState(clients[1])).toBe('online')
    expect(clientState(clients[3])).toBe('offline')
    expect(clientState(clients[2])).toBe('never')
  })
})

describe('filterClients', () => {
  it('filtra pela situação; "offline" inclui quem nunca conectou', () => {
    expect(filterClients(clients, 'online', '').map((c) => c.name)).toEqual(['m100.002'])
    expect(filterClients(clients, 'suspended', '').map((c) => c.name)).toEqual(['m100.001'])
    expect(filterClients(clients, 'offline', '').map((c) => c.name)).toEqual(['m100.010', 'm100.006'])
    expect(filterClients(clients, 'all', '')).toHaveLength(4)
  })
  it('busca por login, comentário, plano e IP', () => {
    expect(filterClients(clients, 'all', '100.006').map((c) => c.name)).toEqual(['m100.006'])
    expect(filterClients(clients, 'all', 'fulano').map((c) => c.name)).toEqual(['m100.006'])
    expect(filterClients(clients, 'all', '172.16').map((c) => c.name)).toEqual(['m100.002'])
  })
  it('acha o MAC com ou sem separador, mas não por 2 letras soltas', () => {
    expect(filterClients(clients, 'all', 'd8778ba2151c').map((c) => c.name)).toEqual(['m100.002'])
    expect(filterClients(clients, 'all', 'D8:77:8B:A2:15:15').map((c) => c.name)).toEqual(['m100.006'])
    expect(filterClients(clients, 'all', 'a6')).toEqual([])
  })
  it('combina filtro e busca', () => {
    expect(filterClients(clients, 'offline', 'fulano').map((c) => c.name)).toEqual(['m100.006'])
    expect(filterClients(clients, 'online', 'fulano')).toEqual([])
  })
})

describe('countClients / sortClients', () => {
  it('conta cada situação uma vez', () => {
    expect(countClients(clients)).toEqual({ all: 4, online: 1, offline: 2, suspended: 1 })
  })
  it('ordena em ordem natural, sem mexer no original', () => {
    const copia = [...clients]
    expect(sortClients(clients).map((c) => c.name)).toEqual(['m100.001', 'm100.002', 'm100.006', 'm100.010'])
    expect(clients).toEqual(copia)
  })
})

describe('PPP_NAME', () => {
  it('aceita login de PPPoE e recusa espaço e aspas', () => {
    expect(PPP_NAME.test('m100.001')).toBe(true)
    expect(PPP_NAME.test('fulano@isp')).toBe(true)
    expect(PPP_NAME.test('a b')).toBe(false)
    expect(PPP_NAME.test('a"b')).toBe(false)
    expect(PPP_NAME.test('')).toBe(false)
  })
})
