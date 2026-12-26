import type { RouterAgentInfo, RouterClient, RouterInfo } from '@/lib/api'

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

/** Suspenso pela suspensão automática: o chip mostra "inadimplência" em vez de só "Suspenso". */
export const isAutoSuspended = (client: RouterClient): boolean => client.disabled && client.autoSuspended === true

/** Lê o texto do campo de logins isentos: um por linha (ou separado por vírgula/;), sem repetir. */
export function parseExemptLogins(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split(/[\n,;]+/)) {
    const login = raw.trim()
    if (login && !out.includes(login)) out.push(login)
  }
  return out
}

/** Mantém o número dentro de [min, max]; vazio ou inválido volta ao mínimo. */
export function clampInt(value: string | number, min: number, max: number): number {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, n))
}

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
  /** O usuário já existe na RB e o operador QUER trocar grupo e senha dele. Sem isto, o script só cria. */
  updateExisting?: boolean
}

export type RouterScriptProblem = 'adminUser' | 'tlsOnHttpPort' | 'httpOnTlsPort'

/**
 * O que impede o script de ser gerado mesmo com os dados preenchidos — casos
 * em que a RB aceitaria o script e ficaria pior do que estava:
 *
 * - `admin` é o acesso do próprio operador; pô-lo no grupo restrito e trocar a
 *   senha tranca o dono para fora do WinBox;
 * - HTTPS na porta 80 (ou HTTP na 443) disputa a porta com o outro serviço web.
 */
export function routerScriptProblem(input: Pick<RouterScriptInput, 'username' | 'useTls' | 'port'>): RouterScriptProblem | null {
  if (input.username.trim().toLowerCase() === 'admin') return 'adminUser'
  if (input.useTls && input.port === 80) return 'tlsOnHttpPort'
  if (!input.useTls && input.port === 443) return 'httpOnTlsPort'
  return null
}

/**
 * O script (.rsc) que prepara uma RB para o painel: um grupo só com leitura,
 * escrita, PPP e REST (sem WinBox, SSH nem alterar usuários), o usuário do
 * painel nele, e o serviço da API REST ligado.
 *
 * O formato é o que o Terminal do WinBox aguenta ao COLAR: um comando por
 * linha, sem blocos `:if ... do={ }` e só ASCII. Blocos e acentos travaram o
 * console de uma RB real ("Console does not respond") e os acentos chegaram
 * comidos. Por isso não há `:if` de "já existe": rodar de novo faz a RB
 * responder "already exists" na linha repetida e seguir, sem mudar nada.
 *
 * Um usuário que já existe NÃO é alterado, a menos que `updateExisting` peça.
 *
 * Devolve `null` enquanto faltar dado válido ou houver um `routerScriptProblem`,
 * em vez de montar um script que a RB recusaria ou, pior, aceitaria com outro sentido.
 */
export function buildRouterScript(input: RouterScriptInput): string | null {
  const { username, password, useTls, port } = input
  const allowFrom = (input.allowFrom ?? '').trim()
  if (!ROUTER_USER.test(username) || !password || password.length > 256) return null
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  if (allowFrom && !/^[0-9a-fA-F.:/]{3,64}$/.test(allowFrom)) return null
  if (routerScriptProblem({ username, useTls, port })) return null

  const user = routerOsQuote(username)
  const address = allowFrom ? ` address=${allowFrom}` : ''
  const lines = [
    '# TR69 Controle: prepara esta RB (RouterOS 7) para o painel',
    '# Cole no Terminal do WinBox. "already exists" ao rodar de novo e normal.',
    '/user group add name=tr69 policy=read,write,ppp,rest-api',
    input.updateExisting
      ? `/user set [find name=${user}] group=tr69 password=${routerOsQuote(password)}${address}`
      : `/user add name=${user} group=tr69 password=${routerOsQuote(password)}${address}`
  ]
  if (useTls) {
    lines.push(
      '/certificate add name=tr69-api common-name=tr69-api days-valid=3650 key-usage=tls-server',
      '/certificate sign tr69-api',
      `/ip service set www-ssl certificate=tr69-api disabled=no port=${port}${address}`
    )
  } else {
    lines.push(
      '# HTTP: a senha trafega sem cifra, use so em rede interna ou tunel',
      `/ip service set www disabled=no port=${port}${address}`
    )
  }
  return lines.join('\n')
}

/** Versão mínima do agente que sabe falar com as RBs. */
export const AGENT_MIN_VERSION = '1.2.0'

export type AgentState = 'connected' | 'disconnected' | 'never' | 'outdated'

/** Compara `1.10.0` com `1.2.0` número a número; sufixos (`-rc1`) são ignorados. Devolve <0, 0 ou >0. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.trim().replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pa = parts(a)
  const pb = parts(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Situação do agente: `outdated` é conectado mas sem suporte a RBs (ou versão
 * abaixo da mínima); `never` é o que nunca conectou.
 */
export function agentState(info: RouterAgentInfo | null | undefined): AgentState {
  if (!info) return 'never'
  if (info.connected) {
    if (!info.supportsRouters) return 'outdated'
    if (info.version && compareVersions(info.version, AGENT_MIN_VERSION) < 0) return 'outdated'
    return 'connected'
  }
  return info.connectedAt || info.lastSeenAt ? 'disconnected' : 'never'
}

/** `host:porta` para a lista `--routers` do agente; IPv6 vai entre colchetes. */
export function agentTarget(router: Pick<RouterInfo, 'host' | 'port'>): string {
  const host = router.host.trim().replace(/^\[|\]$/g, '')
  return host.includes(':') ? `[${host}]:${router.port}` : `${host}:${router.port}`
}

/** O comando de instalação do agente (sem RB via agente, deixa `IP_DA_RB:443` para trocar), com a origem do painel e as RBs cadastradas via agente (sem repetir). */
export function agentCommand(origin: string, routers: Pick<RouterInfo, 'host' | 'port' | 'transport'>[]): string {
  const targets: string[] = []
  for (const router of routers) {
    if (router.transport !== 'agent') continue
    const target = agentTarget(router)
    if (!targets.includes(target)) targets.push(target)
  }
  const base = origin.replace(/\/+$/, '')
  return `curl -fsSL ${base}/api/genieacs-agent/install.sh | sudo bash -s -- --routers ${targets.length > 0 ? targets.join(',') : 'IP_DA_RB:443'} --no-genieacs`
}
