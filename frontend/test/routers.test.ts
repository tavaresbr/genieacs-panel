import { describe, expect, it } from 'vitest'
import type { RouterAgentInfo, RouterClient } from '@/lib/api'
import { agentCommand, agentState, compareVersions, buildRouterScript, routerScriptProblem, clampInt, clientState, isAutoSuspended, parseExemptLogins, countClients, filterClients, generateRouterPassword, PPP_NAME, routerOsQuote, sortClients } from '@/lib/routers'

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

describe('script de preparo da RB', () => {
  const base = { username: 'tr69', password: 'Abc123xyz', useTls: true, port: 443 }

  it('cria grupo restrito, usuário e o serviço HTTPS com certificado', () => {
    const script = buildRouterScript(base)!
    expect(script).toContain('policy=read,write,ppp,rest-api')
    expect(script).toContain('/user add name="tr69" group=tr69 password="Abc123xyz"')
    expect(script).toContain('/certificate sign tr69-api')
    expect(script).toContain('/ip service set www-ssl certificate=tr69-api disabled=no port=443')
    // nada que abra a RB além do necessário
    expect(script).not.toMatch(/policy=[^\n]*(winbox|ssh|telnet|ftp|policy|password|sensitive|reboot)/)
  })

  it('sem HTTPS usa o serviço www e avisa que a senha trafega sem cifra', () => {
    const script = buildRouterScript({ ...base, useTls: false, port: 80 })!
    expect(script).toContain('/ip service set www disabled=no port=80')
    expect(script).not.toContain('certificate')
    expect(script).toContain('sem cifra')
  })

  it('restringe usuário e serviço ao IP do painel, quando informado', () => {
    const script = buildRouterScript({ ...base, allowFrom: '203.0.113.10' })!
    expect(script).toContain('address=203.0.113.10')
    // uma vez no usuário, uma vez no serviço
    expect(script.match(/address=203\.0\.113\.10/g)).toHaveLength(2)
  })

  it('é colável no Terminal do WinBox: um comando por linha, sem blocos e só ASCII', () => {
    for (const input of [base, { ...base, useTls: false, port: 80 }, { ...base, updateExisting: true, allowFrom: '203.0.113.10' }]) {
      const script = buildRouterScript(input)!
      expect(script).toMatch(/^[\x20-\x7e\n]+$/)
      expect(script).not.toMatch(/:if|do=\{|else=\{|:delay|:foreach/)
      for (const line of script.split('\n')) expect(line).toMatch(/^(#|\/)/)
    }
  })

  it('não altera um usuário que já existe, a menos que o operador peça', () => {
    const cria = buildRouterScript(base)!
    expect(cria).toContain('/user add name="tr69"')
    expect(cria).not.toContain('/user set')
    const troca = buildRouterScript({ ...base, updateExisting: true })!
    expect(troca).toContain('/user set [find name="tr69"] group=tr69 password="Abc123xyz"')
    expect(troca).not.toContain('/user add')
  })

  it('recusa o admin e as portas trocadas entre HTTP e HTTPS', () => {
    for (const username of ['admin', 'Admin', ' ADMIN ']) {
      expect(routerScriptProblem({ ...base, username })).toBe('adminUser')
    }
    expect(buildRouterScript({ ...base, username: 'admin' })).toBeNull()
    expect(buildRouterScript({ ...base, username: 'admin', updateExisting: true })).toBeNull()
    expect(routerScriptProblem({ ...base, port: 80 })).toBe('tlsOnHttpPort')
    expect(buildRouterScript({ ...base, port: 80 })).toBeNull()
    expect(routerScriptProblem({ ...base, useTls: false, port: 443 })).toBe('httpOnTlsPort')
    expect(buildRouterScript({ ...base, useTls: false, port: 443 })).toBeNull()
    expect(routerScriptProblem(base)).toBeNull()
    expect(routerScriptProblem({ ...base, useTls: false, port: 80 })).toBeNull()
    expect(routerScriptProblem({ ...base, port: 8443 })).toBeNull()
  })

  it('escapa o que tem sentido próprio no RouterOS', () => {
    expect(routerOsQuote('a"b$c?d\\e')).toBe('"a\\"b\\$c\\?d\\\\e"')
    const script = buildRouterScript({ ...base, password: 'a"; /system reset-configuration; "' })!
    expect(script).toContain('password="a\\"; /system reset-configuration; \\""')
  })

  it('não monta script com dado inválido', () => {
    expect(buildRouterScript({ ...base, username: 'a b' })).toBeNull()
    expect(buildRouterScript({ ...base, username: 'x"; /quit' })).toBeNull()
    expect(buildRouterScript({ ...base, password: '' })).toBeNull()
    expect(buildRouterScript({ ...base, port: 0 })).toBeNull()
    expect(buildRouterScript({ ...base, allowFrom: '1.1.1.1; /quit' })).toBeNull()
  })

  it('gera senha forte só com letras e números', () => {
    const a = generateRouterPassword()
    expect(a).toMatch(/^[A-Za-z0-9]{20}$/)
    expect(generateRouterPassword()).not.toBe(a)
  })
})

describe('suspensão automática', () => {
  it('isAutoSuspended só vale para cliente desativado e marcado', () => {
    expect(isAutoSuspended(make({ disabled: true, autoSuspended: true }))).toBe(true)
    expect(isAutoSuspended(make({ disabled: true }))).toBe(false)
    expect(isAutoSuspended(make({ disabled: false, autoSuspended: true }))).toBe(false)
    expect(clientState(make({ disabled: true, autoSuspended: true }))).toBe('suspended')
  })
  it('parseExemptLogins separa por linha, tira vazios e repetidos', () => {
    expect(parseExemptLogins(' a.1\n\nb.2 \na.1, c.3;d.4')).toEqual(['a.1', 'b.2', 'c.3', 'd.4'])
    expect(parseExemptLogins('')).toEqual([])
  })
  it('clampInt limita ao intervalo', () => {
    expect(clampInt('500', 1, 200)).toBe(200)
    expect(clampInt('0', 1, 90)).toBe(1)
    expect(clampInt('', 1, 90)).toBe(1)
    expect(clampInt('7.9', 1, 90)).toBe(7)
  })
})

describe('agentCommand', () => {
  const r = (host: string, port: number, transport?: 'direct' | 'agent') => ({ host, port, transport })
  it('lista só as RBs via agente, sem repetir, com IPv6 entre colchetes', () => {
    const cmd = agentCommand('https://painel.example.com/', [
      r('10.0.0.1', 443, 'agent'), r('203.0.113.5', 443, 'direct'), r('10.0.0.1', 443, 'agent'),
      r('fd00::1', 8729, 'agent'), r('[fd00::2]', 80, 'agent'), r('10.0.0.9', 443)
    ])
    expect(cmd).toBe('curl -fsSL https://painel.example.com/api/genieacs-agent/install.sh | sudo bash -s -- --routers 10.0.0.1:443,[fd00::1]:8729,[fd00::2]:80 --no-genieacs')
  })
})

describe('agentCommand sem RB via agente', () => {
  it('deixa um marcador para trocar, em vez de uma lista vazia', () => {
    expect(agentCommand('https://p.example.com', [{ host: '1.2.3.4', port: 443, transport: 'direct' }])).toContain('--routers IP_DA_RB:443 --no-genieacs')
  })
})

describe('agentState', () => {
  const info = (patch: Partial<RouterAgentInfo>): RouterAgentInfo => ({
    tokenHint: 'sgpa_ab…', tokenCreatedAt: null, connected: false, connectedAt: null, lastSeenAt: null, version: null, supportsRouters: false, ...patch
  })
  it('nunca conectou, desconectado, conectado e desatualizado', () => {
    expect(agentState(null)).toBe('never')
    expect(agentState(info({}))).toBe('never')
    expect(agentState(info({ lastSeenAt: '2026-12-01T10:00:00Z' }))).toBe('disconnected')
    expect(agentState(info({ connected: true, version: '1.2.0', supportsRouters: true }))).toBe('connected')
    expect(agentState(info({ connected: true, version: '1.1.9', supportsRouters: true }))).toBe('outdated')
    expect(agentState(info({ connected: true, version: '1.3.0', supportsRouters: false }))).toBe('outdated')
  })
  it('compara versões numericamente', () => {
    expect(compareVersions('1.10.0', '1.2.0')).toBeGreaterThan(0)
    expect(compareVersions('v1.2', '1.2.0')).toBe(0)
  })
})
