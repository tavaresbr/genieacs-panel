import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { RouterInfo, RouterTunnelSecret } from '@/lib/api'
import { loadDictionary, translate } from '@/lib/i18n'
import type { TranslationKey, TranslationVars } from '@/lib/i18n/dictionary'
import { RouterFormDialog, type RouterFormPreset } from '@/pages/routers'

// Chave de teste montada em tempo de execução (32 bytes fixos em base64): não é
// segredo, e um literal aqui faz o gitleaks acusar uma "chave de API".
const CHAVE_DA_RB = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256)))

/**
 * O formulário de roteador com o túnel do painel escolhido.
 *
 * Ambiente `node`, sem DOM: a tela é desenhada como HTML estático a partir de
 * um estado de partida (`preset`), no lugar do clique no rádio e da resposta
 * do servidor. O que se confere é o que cada situação MOSTRA; as regras
 * (script, corpo enviado, o que barra salvar) têm teste em `routers.test.ts`.
 */
vi.mock('@/contexts/language-context', () => ({
  useTranslation: () => ({
    t: (key: TranslationKey, vars?: TranslationVars) => translate('pt-BR', key, vars),
    formatDateTime: (value: string) => `em ${value}`
  })
}))
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ can: () => true }) }))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ success: () => {}, error: () => {} }) }))

beforeAll(async () => { await loadDictionary('pt-BR') })

const desenhar = (preset: RouterFormPreset, router: RouterInfo | null = null) => renderToStaticMarkup(
  createElement(RouterFormDialog, { router, preset, onClose: () => {}, onSaved: () => {} })
)

/** O botão de salvar, do `<button` ao `>`: é onde mora o `disabled`. */
const botaoSalvar = (html: string) => html.match(/<button[^>]*data-testid="router-save"[^>]*>/)?.[0] ?? ''

const disponivel = { available: true, endpoint: 'painel.exemplo.com.br', port: 51820 }

const tunnel: RouterTunnelSecret = {
  address: '10.99.0.2',
  serverAddress: '10.99.0.1',
  serverPublicKey: 'hSDwCYkwp1R0i33ctD73Wg2/Og0mOBr066SpjqqbTmo=',
  endpoint: 'painel.exemplo.com.br',
  port: 51820,
  privateKey: CHAVE_DA_RB
}

const rbDoTunel: RouterInfo = {
  id: 7, name: 'RB Centro', transport: 'wireguard', host: '10.99.0.2', port: 80, useTls: false, verifyTls: false,
  username: 'painel', hasPassword: true, version: '7.16', lastOkAt: null, lastError: null,
  tunnel: { address: '10.99.0.2', lastHandshakeAt: null }
}

describe('escolher o túnel no formulário', () => {
  it('direto mostra endereço, porta, HTTPS e o script de preparo antigo', () => {
    const html = desenhar({})
    expect(html).toContain('id="router-host"')
    expect(html).toContain('id="router-port"')
    expect(html).toContain('Usar HTTPS')
    expect(html).toContain('data-testid="router-script"')
    expect(html).not.toContain('data-testid="router-tunnel"')
    // as três formas de acesso estão no rádio
    expect(html).toContain('Pelo túnel do painel')
  })

  it('pelo túnel some endereço, porta, HTTPS e o script antigo; usuário, senha e "Gerar senha forte" ficam', () => {
    const html = desenhar({ transport: 'wireguard', tunnelInfo: disponivel })
    expect(html).not.toContain('id="router-host"')
    expect(html).not.toContain('id="router-port"')
    expect(html).not.toContain('Usar HTTPS')
    expect(html).not.toContain('Conferir o certificado')
    expect(html).not.toContain('data-testid="router-script"')
    expect(html).toContain('id="router-user"')
    expect(html).toContain('id="router-pass"')
    expect(html).toContain('Gerar senha forte')
    expect(html).toContain('Não precisa de servidor nem de agente na sua rede.')
  })

  it('com o túnel instalado, diz para onde a RB vai discar', () => {
    const html = desenhar({ transport: 'wireguard', tunnelInfo: disponivel })
    expect(html).toContain('A RB vai se conectar a painel.exemplo.com.br, porta UDP 51820.')
    expect(html).not.toContain('data-testid="router-tunnel-unavailable"')
  })

  it('sem o túnel no servidor: avisa e não deixa salvar', () => {
    const html = desenhar({ transport: 'wireguard', tunnelInfo: { available: false, endpoint: null, port: null }, username: 'painel', password: 'Abc123xyz' }, { ...rbDoTunel, transport: 'direct', tunnel: null })
    expect(html).toContain('data-testid="router-tunnel-unavailable"')
    expect(html).toContain('O túnel ainda não foi instalado no servidor do painel.')
    expect(botaoSalvar(html)).toContain('disabled')
  })

  it('com o túnel instalado e tudo preenchido, salvar fica liberado', () => {
    const html = desenhar({ transport: 'wireguard', tunnelInfo: disponivel, username: 'painel', password: 'Abc123xyz' }, { ...rbDoTunel, transport: 'direct', tunnel: null })
    expect(botaoSalvar(html)).not.toBe('')
    expect(botaoSalvar(html)).not.toContain('disabled')
  })

  it('enquanto o servidor não respondeu sobre o túnel, salvar fica travado', () => {
    const html = desenhar({ transport: 'wireguard', username: 'painel', password: 'Abc123xyz' }, { ...rbDoTunel, transport: 'direct', tunnel: null })
    expect(html).toContain('Verificando o túnel do painel')
    expect(botaoSalvar(html)).toContain('disabled')
  })

  it('usuário admin: o mesmo aviso do script antigo, e não salva', () => {
    const html = desenhar({ transport: 'wireguard', tunnelInfo: disponivel, username: 'admin', password: 'Abc123xyz' }, { ...rbDoTunel, transport: 'direct', tunnel: null })
    expect(html).toContain('data-testid="router-tunnel-problem"')
    expect(html).toContain('O usuário admin é o seu acesso à RB')
    expect(botaoSalvar(html)).toContain('disabled')
  })
})

describe('o script do túnel, depois de salvar', () => {
  const issued = { routerId: 7, tunnel, replaceExisting: false }

  it('mostra o painel do script com a chave, o aviso e o que fazer', () => {
    const html = desenhar({ transport: 'wireguard', tunnelInfo: disponivel, issued, username: 'painel', password: 'Abc123xyz' })
    expect(html).toContain('data-testid="router-tunnel-script"')
    expect(html).toContain('<pre')
    expect(html).toContain(`private-key=&quot;${CHAVE_DA_RB}&quot;`)
    expect(html).toContain('/user add name=&quot;painel&quot; group=tr69 password=&quot;Abc123xyz&quot;')
    expect(html).toContain('Ele aparece só agora')
    expect(html).toContain('não envie para ninguém')
    expect(html).toContain('Terminal do WinBox')
    expect(html).toContain('Testar conexão')
    expect(html).toContain('Concluir')
    // o formulário saiu da frente: não há mais o que salvar
    expect(html).not.toContain('data-testid="router-form"')
  })

  it('"Gerar novo script" sem senha digitada: remove o túnel antigo e não mexe no usuário', () => {
    const html = desenhar({ issued: { ...issued, replaceExisting: true } }, rbDoTunel)
    expect(html).toContain('/interface wireguard remove [find name=wg-tr69]')
    expect(html).not.toContain('/user add')
    expect(html).toContain('As duas primeiras linhas removem o túnel antigo')
  })

  it('resposta torta do servidor não vira script: a tela diz o que fazer', () => {
    const html = desenhar({ issued: { ...issued, tunnel: { ...tunnel, endpoint: 'x;/system reboot' } }, username: 'painel', password: 'Abc123xyz' })
    expect(html).toContain('data-testid="router-tunnel-script-invalid"')
    expect(html).not.toContain('<pre')
    expect(html).not.toContain('/system reboot')
  })
})

describe('editar uma RB que já está no túnel', () => {
  it('sem contato ainda: mostra o endereço, avisa e oferece "Gerar novo script"', () => {
    const html = desenhar({ tunnelInfo: disponivel }, rbDoTunel)
    expect(html).toContain('data-testid="router-tunnel-status"')
    expect(html).toContain('Endereço da RB no túnel: 10.99.0.2')
    expect(html).toContain('A RB ainda não se conectou ao túnel')
    expect(html).toContain('data-testid="router-tunnel-rekey"')
    expect(html).toContain('Gerar novo script')
  })

  it('com contato: mostra quando foi o último', () => {
    const html = desenhar({ tunnelInfo: disponivel }, { ...rbDoTunel, tunnel: { address: '10.99.0.2', lastHandshakeAt: '2026-12-26T12:00:00.000Z' } })
    expect(html).toContain('Último contato: em 2026-12-26T12:00:00.000Z')
  })
})
