import type { RouterAgentInfo, RouterClient, RouterInfo, RouterInput, RouterTransport, RouterTunnelSecret } from '@/lib/api'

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
    '/user group add name=tr69 policy=read,write,api,rest-api',
      // O grupo ja existia (script antigo, com menos permissao): o `add` falha e o `set` o corrige.
      '/user group set [find name=tr69] policy=read,write,api,rest-api',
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

export interface TunnelScriptInput {
  tunnel: RouterTunnelSecret
  username: string
  /** Sem senha (RB já preparada, só as chaves mudaram), saem só as linhas do túnel e do firewall. */
  password?: string
}

/** Chave WireGuard: 32 bytes em base64 (43 caracteres e um `=`). */
const WG_KEY = /^[A-Za-z0-9+/]{43}=$/
/** Nome de máquina ou IPv4, sem nada que o RouterOS leia como outro comando. */
const TUNNEL_ENDPOINT = /^[A-Za-z0-9.-]{1,253}$/
/** Senha que cabe numa linha do script: ASCII visível, sem quebra de linha. */
const SCRIPT_PASSWORD = /^[\x20-\x7e]{1,256}$/

/** IPv4 literal (`10.99.0.2`), cada parte de 0 a 255 e sem zero à esquerda. */
export function isIPv4(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 4 && parts.every((part) => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255)
}

export type TunnelFormProblem = 'adminUser' | 'userInvalid' | 'passwordInvalid'

/**
 * O que impede salvar uma RB pelo túnel. O script do túnel só é montado DEPOIS
 * de salvar (é quando a chave chega), então o que ele recusaria tem de barrar
 * antes: senão a RB fica gravada e o operador sem script para colar.
 *
 * - `admin` é o acesso do próprio operador à RB (ver `routerScriptProblem`);
 * - o usuário vai para dentro do script, então só o que `ROUTER_USER` aceita;
 * - a senha vai numa linha do script: acento ou quebra de linha não passam no
 *   Terminal do WinBox.
 */
export function tunnelFormProblem(input: { username: string; password: string }): TunnelFormProblem | null {
  const username = input.username.trim()
  if (username.toLowerCase() === 'admin') return 'adminUser'
  if (username && !ROUTER_USER.test(username)) return 'userInvalid'
  if (input.password && !SCRIPT_PASSWORD.test(input.password)) return 'passwordInvalid'
  return null
}

/**
 * O script que liga uma RB ao túnel WireGuard do painel: a interface com a
 * chave dela, o servidor como único par, o endereço do túnel, a regra que
 * deixa o painel chegar na API e — quando há senha — o usuário restrito e o
 * serviço HTTP, os dois presos ao endereço do servidor dentro do túnel.
 *
 * Mesmo formato de `buildRouterScript`: um comando por linha, sem blocos e só
 * ASCII, para colar no Terminal do WinBox.
 *
 * Tudo o que vem da API é conferido antes de entrar: o script roda com
 * privilégio na RB, e uma resposta torta não pode virar outro comando. Devolve
 * `null` se qualquer dado não bater.
 */
export function buildTunnelScript(input: TunnelScriptInput): string | null {
  const { tunnel, username } = input
  const password = input.password ?? ''
  if (!tunnel || typeof tunnel !== 'object') return null
  const { address, serverAddress, serverPublicKey, endpoint, port, privateKey } = tunnel
  for (const text of [address, serverAddress, serverPublicKey, endpoint, privateKey, username]) {
    if (typeof text !== 'string') return null
  }
  if (!WG_KEY.test(privateKey) || !WG_KEY.test(serverPublicKey)) return null
  if (!isIPv4(address) || !isIPv4(serverAddress)) return null
  if (!TUNNEL_ENDPOINT.test(endpoint)) return null
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  if (!ROUTER_USER.test(username) || routerScriptProblem({ username, useTls: false, port: 80 })) return null
  if (password && !SCRIPT_PASSWORD.test(password)) return null

  // As tres linhas de `remove` saem SEMPRE: uma RB que ja teve o tunel (script
  // colado de novo, RB apagada e cadastrada outra vez) guarda a interface com a
  // chave antiga, o `add` da "already have interface" e o tunel nunca fecha.
  // Visto numa RB real. Sem nada para remover, o `[find ...]` nao acha e nao da erro.
  const lines = [
    '# TR69 Controle: liga esta RB (RouterOS 7) ao painel pelo tunel',
    '# Cole no Terminal do WinBox. Pode colar de novo: ele refaz o tunel do zero.',
    '/ip address remove [find interface=wg-tr69]',
    '/interface wireguard remove [find name=wg-tr69]',
    '/ip firewall filter remove [find comment="tr69-painel"]',
    `/interface wireguard add name=wg-tr69 private-key=${routerOsQuote(privateKey)}`,
    `/interface wireguard peers add interface=wg-tr69 public-key=${routerOsQuote(serverPublicKey)} endpoint-address=${endpoint} endpoint-port=${port} allowed-address=${serverAddress}/32 persistent-keepalive=25s`,
    `/ip address add address=${address}/32 network=${serverAddress} interface=wg-tr69`,
    '# Se a RB nao tem regras de firewall, a linha abaixo da erro e pode ser ignorada.',
    `/ip firewall filter add chain=input action=accept in-interface=wg-tr69 src-address=${serverAddress} protocol=tcp dst-port=80 comment="tr69-painel" place-before=0`
  ]
  if (password) {
    lines.push(
      '# "already exists" nas duas linhas abaixo e normal quando o grupo ou o usuario ja existem.',
      '/user group add name=tr69 policy=read,write,api,rest-api',
      // O grupo ja existia (script antigo, com menos permissao): o `add` falha e o `set` o corrige.
      '/user group set [find name=tr69] policy=read,write,api,rest-api',
      `/user add name=${routerOsQuote(username)} group=tr69 password=${routerOsQuote(password)} address=${serverAddress}/32`,
      // O usuario ja existia: o `add` falhou e a senha antiga ficaria; o `set` poe a que o painel gravou.
      `/user set [find name=${routerOsQuote(username)}] group=tr69 password=${routerOsQuote(password)} address=${serverAddress}/32`,
      `/ip service set www disabled=no port=80 address=${serverAddress}/32`
    )
  }
  return lines.join('\n')
}

export interface RouterFormValues {
  name: string
  transport: RouterTransport
  host: string
  /** Como está no campo: só dígitos, ou vazio (o servidor escolhe a porta padrão). */
  port: string
  useTls: boolean
  verifyTls: boolean
  username: string
  password: string
}

/**
 * O corpo que o formulário manda. Pelo túnel NÃO vão endereço, porta nem
 * HTTPS: quem define é o servidor, e mandar os do formulário (que ficaram
 * escondidos) gravaria um endereço que a pessoa nem viu.
 */
export function routerFormInput(form: RouterFormValues): RouterInput {
  const base = { name: form.name.trim(), username: form.username.trim(), ...(form.password ? { password: form.password } : {}) }
  if (form.transport === 'wireguard') return { ...base, transport: 'wireguard' }
  return {
    ...base,
    transport: form.transport,
    host: form.host.trim(),
    ...(form.port ? { port: Number(form.port) } : {}),
    useTls: form.useTls,
    verifyTls: form.verifyTls
  }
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
