import type { RouterClient } from '@/lib/api'

/**
 * As regras puras da tela de Roteadores: em que situação está um cliente PPPoE
 * e como a lista se filtra. Sem rede e sem React, para ter teste.
 */

export type ClientFilter = 'all' | 'online' | 'offline' | 'suspended'

/**
 * `suspended` é o secret desativado (mesmo que ainda haja sessão, ela cai no
 * corte); `online` é a sessão ativa; `never` é o secret que nunca conectou;
 * o resto é `offline`.
 */
export type ClientState = 'suspended' | 'online' | 'offline' | 'never'

export function clientState(client: RouterClient): ClientState {
  if (client.disabled) return 'suspended'
  if (client.online) return 'online'
  if (!client.lastLoggedOut && !client.lastCallerId) return 'never'
  return 'offline'
}

const norm = (value: string | null | undefined) => (value ?? '').toLowerCase()

/** MAC sem separador, para achar `d8778ba2151c` e `D8:77:8B:A2:15:1C` com a mesma busca. */
const compact = (value: string) => value.toLowerCase().replace(/[^0-9a-z]/g, '')

export function filterClients(clients: RouterClient[], filter: ClientFilter, query: string): RouterClient[] {
  const q = norm(query).trim()
  const qCompact = compact(q)
  return clients.filter((client) => {
    const state = clientState(client)
    if (filter === 'online' && state !== 'online') return false
    if (filter === 'suspended' && state !== 'suspended') return false
    if (filter === 'offline' && state !== 'offline' && state !== 'never') return false
    if (!q) return true
    return norm(client.name).includes(q)
      || norm(client.comment).includes(q)
      || norm(client.profile).includes(q)
      || (qCompact.length >= 4 && compact(client.lastCallerId ?? '').includes(qCompact))
      || norm(client.address).includes(q)
  })
}

export function countClients(clients: RouterClient[]) {
  const counts = { all: clients.length, online: 0, offline: 0, suspended: 0 }
  for (const client of clients) {
    const state = clientState(client)
    if (state === 'online') counts.online += 1
    else if (state === 'suspended') counts.suspended += 1
    else counts.offline += 1
  }
  return counts
}

/** Ordem natural pelo login: `m100.2` antes de `m100.10`. */
export function sortClients(clients: RouterClient[]): RouterClient[] {
  return [...clients].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

/** O RouterOS devolve `2026-12-12 18:10:29`, sem fuso: a tela mostra como veio, sem inventar um. */
export function lastSeenLabel(client: RouterClient): string | null {
  if (client.online) return null
  return client.lastLoggedOut
}

/** O mesmo que o backend aceita num login PPPoE. */
export const PPP_NAME = /^[A-Za-z0-9._@:+-]{1,64}$/
