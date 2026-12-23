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

/** Login que o script aceita criar na RB: sem aspas, espaço nem símbolo que mude o sentido no RouterOS. */
export const ROUTER_USER = /^[A-Za-z0-9._-]{1,32}$/

/** Senha forte para a conta do painel na RB (sem símbolos, para não depender de escape). */
export function generateRouterPassword(length = 20): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('')
}

/** Escapa um texto para dentro de aspas do RouterOS: `\`, `"`, `$` e `?` têm sentido próprio ali. */
export function routerOsQuote(value: string): string {
  return `"${value.replace(/[\\"$?]/g, (char) => `\\${char}`)}"`
}

export interface RouterScriptInput {
  username: string
  password: string
  useTls: boolean
  port: number
  /** IP do painel: restringe o login e o serviço a ele. Vazio, não restringe. */
  allowFrom?: string
}

/**
 * O script (.rsc) que prepara uma RB para o painel: um grupo só com leitura,
 * escrita, PPP e REST (sem WinBox, SSH nem alterar usuários), o usuário do
 * painel nele, e o serviço da API REST ligado. Roda de novo sem duplicar nada.
 *
 * Devolve `null` enquanto faltar dado válido, em vez de montar um script que a
 * RB recusaria ou, pior, aceitaria com outro sentido.
 */
export function buildRouterScript(input: RouterScriptInput): string | null {
  const { username, password, useTls, port } = input
  const allowFrom = (input.allowFrom ?? '').trim()
  if (!ROUTER_USER.test(username) || !password || password.length > 256) return null
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  if (allowFrom && !/^[0-9a-fA-F.:/]{3,64}$/.test(allowFrom)) return null

  const user = routerOsQuote(username)
  const address = allowFrom ? ` address=${allowFrom}` : ''
  const lines = [
    '# TR69 Controle: prepara esta RB (RouterOS 7) para o painel',
    '# Cole no Terminal do WinBox. Pode rodar mais de uma vez.',
    '',
    '# 1) grupo só com o que o painel precisa (sem WinBox, SSH, nem alterar usuários)',
    ':if ([:len [/user group find name=tr69]] = 0) do={ /user group add name=tr69 policy=read,write,ppp,rest-api }',
    '',
    '# 2) usuário do painel',
    `:if ([:len [/user find name=${user}]] = 0) do={ /user add name=${user} group=tr69 password=${routerOsQuote(password)}${address} } else={ /user set [find name=${user}] group=tr69 password=${routerOsQuote(password)}${address} }`,
    ''
  ]
  if (useTls) {
    lines.push(
      '# 3) certificado e API REST por HTTPS',
      ':if ([:len [/certificate find name=tr69-api]] = 0) do={ /certificate add name=tr69-api common-name=tr69-api days-valid=3650 key-usage=tls-server; /certificate sign tr69-api; :delay 5s }',
      `/ip service set www-ssl certificate=tr69-api disabled=no port=${port}${address}`
    )
  } else {
    lines.push(
      '# 3) API REST por HTTP (a senha trafega sem cifra: use só em rede interna)',
      `/ip service set www disabled=no port=${port}${address}`
    )
  }
  return lines.join('\n')
}
