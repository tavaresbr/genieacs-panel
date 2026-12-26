import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import bcrypt from 'bcryptjs';

/**
 * RB MikroTik pelo túnel WireGuard do painel (transporte `wireguard`).
 *
 * O túnel de verdade não existe nesta máquina: o instalador (root) é que monta
 * a interface. O que se prova é a parte do PAINEL — o contrato de arquivos com
 * o instalador (`server.json` lido, `panel/peers` escrito, `status` lido), a
 * reserva global do endereço, que a chave privada da RB aparece numa resposta
 * só e não é guardada, e que o transporte só fala com o endereço reservado.
 * Onde o caminho de rede importa, o egresso (`GenieAcsEgress.fetch`) é trocado
 * por um que responde como um RouterOS 7 no endereço do túnel.
 */

const {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { default: RouterService, clearRouterCaches, parseRouterInput, publicRouter } = await import('../src/services/routerService.js');
const {
  tunnelServer, generateTunnelKeys, allocateTunnelAddress, writeTunnelPeers, tunnelStatus, wireguardTransport
} = await import('../src/services/routerTunnel.js');
const { default: GenieAcsEgress, refreshDeploymentSharing, resetDeploymentSharing } = await import('../src/services/genieacsEgress.js');
const { default: migrations } = await import('../src/config/migrations.js');
const { runUnscoped } = await import('../src/config/tenantContext.js');

const RB_USER = 'painel-tr69';
const RB_PASS = 'senha-da-rb-1';
const CHAVE = /^[A-Za-z0-9+/]{43}=$/;

const WG_DIR = path.join(process.env.DATA_DIR, 'wireguard');
const SERVER_JSON = path.join(WG_DIR, 'server.json');
const STATUS = path.join(WG_DIR, 'status');
const PEERS = path.join(WG_DIR, 'panel', 'peers');

// Uma chave pública qualquer no formato certo: a do servidor nunca é usada para cifrar aqui.
const CHAVE_DO_SERVIDOR = crypto.randomBytes(32).toString('base64');
const servidor = (extra = {}) => ({
  version: 1, interface: 'wg-tr69', publicKey: CHAVE_DO_SERVIDOR, endpoint: 'painel.exemplo.net',
  port: 51820, subnet: '10.213.0.0/16', serverAddress: '10.213.0.1', ...extra
});

function escreverServidor(conteudo = servidor()) {
  // Como o instalador deixa: `wireguard/` e, dentro, `panel/` (do painel).
  fs.mkdirSync(path.join(WG_DIR, 'panel'), { recursive: true });
  fs.writeFileSync(SERVER_JSON, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));
}
const apagarServidor = () => fs.rmSync(SERVER_JSON, { force: true });
const lerPeers = () => fs.readFileSync(PEERS, 'utf8');
/** As linhas de peer do arquivo, sem o comentário: `[chave, ip]`. */
const peers = () => lerPeers().split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' '));

/** A chave pública que o WireGuard deriva de uma privada crua (32 bytes em base64). */
function publicaDe(privada) {
  const der = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(privada, 'base64')]);
  const chave = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  return Buffer.from(crypto.createPublicKey(chave).export({ format: 'jwk' }).x, 'base64url').toString('base64');
}

let panelUrl;
let alfa;
let beta;
let donoToken;
let viewerToken;
let rb;
let rbPort;
const fetchOriginal = GenieAcsEgress.fetch;
let pedidosAoTunel = [];

const api = (path_, options = {}, token = donoToken) => call(`${panelUrl}/api/routers${path_}`, {
  ...options, headers: { ...authHeaders(token), ...(options.headers || {}) }
});

const corpoTunel = (extra = {}) => ({ name: 'RB-Tunel', transport: 'wireguard', username: RB_USER, password: RB_PASS, ...extra });

/**
 * Troca o egresso: o que vai para um endereço `10.213.x.x` é atendido por
 * `atender` (o padrão responde como um RouterOS 7); o resto segue de verdade.
 */
function simularTunel(atender = null) {
  GenieAcsEgress.fetch = async function fetchSimulado(url, options = {}) {
    const alvo = new URL(String(url));
    if (!alvo.hostname.startsWith('10.213.')) return fetchOriginal.call(this, url, options);
    pedidosAoTunel.push({ host: alvo.hostname, port: alvo.port, path: alvo.pathname, options });
    if (atender) return atender(alvo, options);
    const esperado = `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}`;
    if (options.headers?.Authorization !== esperado) return { status: 401, ok: false, text: async () => '{"error":401}' };
    return { status: 200, ok: true, text: async () => JSON.stringify({ version: '7.16 (stable)', 'board-name': 'RB4011', uptime: '5d' }) };
  };
}

const foraDoAr = () => { throw Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' }); };

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dono-rb-tunel', password: 'senha-do-dono-1', email: 'dono-tunel@rb.test' }
  });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  donoToken = setup.body.data.token;
  const db = getDb();
  alfa = (await db('tenants').orderBy('id', 'asc').first()).id;

  const userId = await runInTenant(alfa, () => User.create({ username: 'op-viewer-tunel', password: bcrypt.hashSync('senha-do-viewer-1', 10), role: 'viewer' }));
  await runInTenant(alfa, () => TenantUser.create({ tenantId: alfa, userId, role: 'viewer' }));
  const login = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: 'op-viewer-tunel', password: 'senha-do-viewer-1' } });
  viewerToken = login.body.data.token;

  // Uma RB "direta" de verdade em 127.0.0.1, para a troca de transporte.
  await new Promise((resolve) => {
    rb = http.createServer((req, res) => {
      const esperado = `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}`;
      const ok = req.headers.authorization === esperado;
      res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(ok ? { version: '7.15 (stable)', 'board-name': 'hEX', uptime: '1d' } : { error: 401 }));
    });
    rb.listen(0, '127.0.0.1', () => { rbPort = rb.address().port; resolve(); });
  });

  // O segundo provedor entra depois de o primeiro pedido já ter passado: a
  // guarda de egresso continua larga (instalação de um provedor só) até a
  // suíte "instalação compartilhada" chamar `refreshDeploymentSharing()`.
  await db('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
  beta = (await db('tenants').where({ slug: 'beta' }).first()).id;
  escreverServidor();
});

afterEach(async () => {
  GenieAcsEgress.fetch = fetchOriginal;
  pedidosAoTunel = [];
  await runUnscoped('limpando as RBs entre os testes do túnel', () => getDb()('routers').del());
  clearRouterCaches();
  fs.rmSync(STATUS, { force: true });
  escreverServidor();
  await writeTunnelPeers();
});

after(async () => {
  GenieAcsEgress.fetch = fetchOriginal;
  resetDeploymentSharing();
  await new Promise((resolve) => rb.close(resolve));
  await stopTestServers();
});

describe('as chaves da RB', () => {
  it('32 bytes em base64, e a pública é a derivada da privada', () => {
    const a = generateTunnelKeys();
    const b = generateTunnelKeys();
    for (const par of [a, b]) {
      assert.match(par.privateKey, CHAVE);
      assert.match(par.publicKey, CHAVE);
      assert.equal(Buffer.from(par.privateKey, 'base64').length, 32);
      assert.equal(Buffer.from(par.publicKey, 'base64').length, 32);
      assert.equal(publicaDe(par.privateKey), par.publicKey);
    }
    assert.notEqual(a.privateKey, b.privateKey);
    assert.notEqual(a.publicKey, a.privateKey);
  });
});

describe('server.json: o que o instalador publicou', () => {
  it('válido: devolve as peças do servidor', () => {
    assert.deepEqual({ ...tunnelServer() }, servidor());
    escreverServidor(servidor({ endpoint: '203.0.113.9', subnet: '10.213.4.0/28', serverAddress: '10.213.4.1' }));
    assert.equal(tunnelServer().endpoint, '203.0.113.9');
  });

  it('ausente ou inválido é túnel indisponível (null), sem lançar', () => {
    apagarServidor();
    assert.equal(tunnelServer(), null);
    const tortos = [
      'isto não é json',
      '[]',
      servidor({ version: 2 }),
      servidor({ publicKey: 'chave-torta' }),
      servidor({ publicKey: `${CHAVE_DO_SERVIDOR.slice(0, 43)}` }),
      servidor({ subnet: '10.0.0.0/8', serverAddress: '10.0.0.1' }),
      servidor({ subnet: '10.213.0.0/29' }),
      servidor({ subnet: '10.213.0.7/16' }),
      servidor({ subnet: '10.213.0.0' }),
      servidor({ serverAddress: '10.214.0.1' }),
      servidor({ serverAddress: '10.213.0.0' }),
      servidor({ serverAddress: '10.213.255.255' }),
      servidor({ port: 0 }),
      servidor({ port: 70000 }),
      servidor({ port: '51820' }),
      servidor({ endpoint: 'painel exemplo.net' }),
      servidor({ endpoint: 'http://painel.exemplo.net' }),
      servidor({ endpoint: '999.1.1.1' }),
      servidor({ endpoint: '' }),
      servidor({ interface: 'wg tr69; rm -rf /' })
    ];
    for (const torto of tortos) {
      escreverServidor(torto);
      assert.equal(tunnelServer(), null, JSON.stringify(torto));
    }
  });

  it('GET /tunnel: disponível com endpoint e porta; indisponível sem arquivo ou com arquivo inválido', async () => {
    const com = await api('/tunnel');
    assert.equal(com.status, 200, JSON.stringify(com.body));
    assert.deepEqual(com.body.data, { available: true, endpoint: 'painel.exemplo.net', port: 51820 });

    apagarServidor();
    assert.deepEqual((await api('/tunnel')).body.data, { available: false, endpoint: null, port: null });

    escreverServidor(servidor({ publicKey: 'chave-torta' }));
    assert.deepEqual((await api('/tunnel')).body.data, { available: false, endpoint: null, port: null });
    escreverServidor(servidor({ subnet: '10.0.0.0/8', serverAddress: '10.0.0.1' }));
    assert.deepEqual((await api('/tunnel')).body.data, { available: false, endpoint: null, port: null });
  });

  it('o túnel é de quem configura: o viewer não lê nem troca chave', async () => {
    assert.equal((await api('/tunnel', {}, viewerToken)).status, 403);
    const criada = await api('', { method: 'POST', body: corpoTunel() });
    const id = criada.body.data.router.id;
    assert.equal((await api(`/${id}/tunnel/rekey`, { method: 'POST' }, viewerToken)).status, 403);
  });

  it('sem server.json criar dá 409 router_tunnel_unavailable e nada é gravado', async () => {
    apagarServidor();
    const r = await api('', { method: 'POST', body: corpoTunel() });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'router_tunnel_unavailable');
    assert.equal((await getDb()('routers').where({ tenant_id: alfa })).length, 0);

    escreverServidor(servidor({ subnet: '10.0.0.0/8', serverAddress: '10.0.0.1' }));
    assert.equal((await api('', { method: 'POST', body: corpoTunel() })).body.code, 'router_tunnel_unavailable');
  });
});

describe('cadastro pelo túnel', () => {
  it('parseRouterInput: wireguard não exige host e ignora o que vier', () => {
    const semHost = parseRouterInput({ name: 'a', username: 'u', password: 'p', transport: 'wireguard' });
    assert.deepEqual(semHost, { name: 'a', host: '', port: 80, useTls: false, verifyTls: false, username: 'u', transport: 'wireguard', password: 'p' });
    const comHost = parseRouterInput({ name: 'a', host: '10.213.0.9', port: 8443, useTls: true, verifyTls: true, username: 'u', password: 'p', transport: 'wireguard' });
    assert.equal(comHost.host, '');
    assert.equal(comHost.port, 80);
    assert.equal(comHost.useTls, false);
    assert.equal(comHost.verifyTls, false);
    // Usuário e senha continuam obrigatórios na criação; host continua obrigatório nos outros.
    assert.throws(() => parseRouterInput({ name: 'a', username: 'u', transport: 'wireguard' }), (e) => e.code === 'router_invalid_input');
    assert.throws(() => parseRouterInput({ name: 'a', password: 'p', transport: 'wireguard' }), (e) => e.code === 'router_invalid_input');
    assert.throws(() => parseRouterInput({ name: 'a', username: 'u', password: 'p' }), (e) => e.code === 'router_invalid_input');
  });

  it('criar devolve as peças com a chave privada, grava só a pública e não testa a conexão', async () => {
    simularTunel();
    // O host do corpo é ignorado: o destino é o endereço que o painel reservou.
    const r = await api('', { method: 'POST', body: corpoTunel({ host: '10.213.0.77', port: 8080, useTls: true }) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const { router, tunnel } = r.body.data;
    assert.equal(pedidosAoTunel.length, 0, 'a criação não testa: o túnel ainda não subiu');

    assert.equal(tunnel.address, '10.213.0.2');
    assert.equal(tunnel.serverAddress, '10.213.0.1');
    assert.equal(tunnel.serverPublicKey, CHAVE_DO_SERVIDOR);
    assert.equal(tunnel.endpoint, 'painel.exemplo.net');
    assert.equal(tunnel.port, 51820);
    assert.match(tunnel.privateKey, CHAVE);

    assert.equal(router.transport, 'wireguard');
    assert.equal(router.host, '10.213.0.2');
    assert.equal(router.port, 80);
    assert.equal(router.useTls, false);
    assert.equal(router.verifyTls, false);
    assert.equal(router.version, null);
    assert.equal(router.lastOkAt, null);
    assert.deepEqual(router.tunnel, { address: '10.213.0.2', lastHandshakeAt: null });
    assert.ok(!JSON.stringify(router).includes(tunnel.privateKey));

    const linha = await getDb()('routers').where({ id: router.id }).first();
    assert.equal(linha.tunnel_address, '10.213.0.2');
    assert.equal(linha.tunnel_public_key, publicaDe(tunnel.privateKey));
    assert.equal(linha.last_ok_at, null);
    assert.ok(!JSON.stringify(linha).includes(tunnel.privateKey), 'a chave privada da RB não é guardada');
    assert.ok(!linha.password.includes(RB_PASS), 'a senha da RB fica cifrada');

    // Nenhuma leitura devolve a chave privada, e a auditoria também não a tem.
    for (const leitura of [await api(`/${router.id}`), await api('')]) {
      assert.equal(leitura.status, 200);
      const texto = JSON.stringify(leitura.body);
      assert.ok(!texto.includes(tunnel.privateKey));
      assert.ok(!texto.includes('privateKey'));
    }
    assert.deepEqual((await api(`/${router.id}`)).body.data.router.tunnel, { address: '10.213.0.2', lastHandshakeAt: null });
    const trilha = await getDb()('audit_log').where({ action: 'router.added' });
    assert.ok(trilha.length > 0);
    assert.ok(!JSON.stringify(trilha).includes(tunnel.privateKey));
    assert.ok(!JSON.stringify(trilha).includes(linha.tunnel_public_key));
  });

  it('o arquivo de peers ganha a linha da RB e a perde ao remover', async () => {
    const r = await api('', { method: 'POST', body: corpoTunel() });
    const { router, tunnel } = r.body.data;
    const publica = publicaDe(tunnel.privateKey);
    assert.equal(lerPeers(), `# TR69 Controle: peers do tunel (gerado pelo painel)\n${publica} 10.213.0.2\n`);
    // Nada de temporário esquecido ao lado do arquivo.
    assert.deepEqual(fs.readdirSync(path.dirname(PEERS)), ['peers']);

    const removida = await api(`/${router.id}`, { method: 'DELETE' });
    assert.equal(removida.status, 200, JSON.stringify(removida.body));
    assert.equal(lerPeers(), '# TR69 Controle: peers do tunel (gerado pelo painel)\n');
  });

  it('os peers saem ordenados por IP (numérico) e só RB do túnel com chave válida entra', async () => {
    const senha = JSON.stringify({ v: 1 });
    const base = { port: 80, use_tls: false, verify_tls: false, username: 'u', password: senha };
    const k = () => crypto.randomBytes(32).toString('base64');
    const [k10, k9, k2] = [k(), k(), k()];
    await getDb()('routers').insert([
      { ...base, tenant_id: alfa, name: 'dez', host: '10.213.0.10', transport: 'wireguard', tunnel_address: '10.213.0.10', tunnel_public_key: k10 },
      { ...base, tenant_id: beta, name: 'nove', host: '10.213.0.9', transport: 'wireguard', tunnel_address: '10.213.0.9', tunnel_public_key: k9 },
      { ...base, tenant_id: beta, name: 'dois', host: '10.213.0.2', transport: 'wireguard', tunnel_address: '10.213.0.2', tunnel_public_key: k2 },
      { ...base, tenant_id: alfa, name: 'chave-torta', host: '10.213.0.3', transport: 'wireguard', tunnel_address: '10.213.0.3', tunnel_public_key: 'torta\n10.0.0.1' },
      { ...base, tenant_id: alfa, name: 'fora-da-rede', host: '10.99.0.3', transport: 'wireguard', tunnel_address: '10.99.0.3', tunnel_public_key: k() },
      { ...base, tenant_id: alfa, name: 'direta', host: '198.51.100.7', transport: 'direct' }
    ]);
    assert.equal(await writeTunnelPeers(), true);
    assert.deepEqual(peers(), [[k2, '10.213.0.2'], [k9, '10.213.0.9'], [k10, '10.213.0.10']]);
  });

  it('não conseguir escrever os peers avisa e não derruba o pedido', async () => {
    // `panel/` sem permissão de escrita: o temporário não pode ser criado.
    const pasta = path.join(WG_DIR, 'panel');
    fs.rmSync(PEERS, { force: true });
    fs.chmodSync(pasta, 0o500);
    const avisos = [];
    const original = console.warn;
    console.warn = (...args) => { avisos.push(args.join(' ')); };
    try {
      // Root (o caso do CI em contêiner) escreve mesmo sem a permissão: aí não há o que provar.
      if (process.getuid?.() !== 0) assert.equal(await writeTunnelPeers(), false);
      const r = await api('', { method: 'POST', body: corpoTunel() });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    } finally {
      console.warn = original;
      fs.chmodSync(pasta, 0o750);
    }
    if (process.getuid?.() !== 0) assert.ok(avisos.some((a) => /tunnel peers/.test(a)), avisos.join('\n'));
  });

  it('sem a pasta do instalador o painel não cria nada em `wireguard/`', async () => {
    // O instalador recusa um `wireguard/` que não seja de root: o painel não pode criá-lo antes.
    const guardado = `${WG_DIR}.guardado`;
    fs.renameSync(WG_DIR, guardado);
    try {
      assert.equal(await writeTunnelPeers(), true);
      assert.equal(fs.existsSync(WG_DIR), false);
    } finally {
      fs.renameSync(guardado, WG_DIR);
    }
  });

  it('rekey troca a chave pública no arquivo, mantém o endereço e só vale para RB do túnel', async () => {
    const criada = await api('', { method: 'POST', body: corpoTunel() });
    const { router, tunnel: antes } = criada.body.data;
    const r = await api(`/${router.id}/tunnel/rekey`, { method: 'POST' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { tunnel: depois } = r.body.data;
    assert.equal(depois.address, antes.address);
    assert.equal(depois.serverPublicKey, CHAVE_DO_SERVIDOR);
    assert.match(depois.privateKey, CHAVE);
    assert.notEqual(depois.privateKey, antes.privateKey);
    assert.deepEqual(r.body.data.router.tunnel, { address: '10.213.0.2', lastHandshakeAt: null });
    assert.deepEqual(peers(), [[publicaDe(depois.privateKey), '10.213.0.2']]);
    assert.ok(!lerPeers().includes(publicaDe(antes.privateKey)));

    // Auditado como atualização, sem chave nenhuma no detalhe.
    const trilha = JSON.stringify(await getDb()('audit_log').where({ action: 'router.updated' }));
    assert.ok(trilha.includes('tunnelRekeyed'));
    for (const chave of [depois.privateKey, antes.privateKey, publicaDe(depois.privateKey)]) assert.ok(!trilha.includes(chave));
    assert.ok(!JSON.stringify((await api(`/${router.id}`)).body).includes(depois.privateKey));

    const direta = await api('', { method: 'POST', body: { name: 'Direta', host: '127.0.0.1', port: rbPort, useTls: false, username: RB_USER, password: RB_PASS } });
    assert.equal(direta.status, 201, JSON.stringify(direta.body));
    assert.equal(direta.body.data.tunnel, undefined, 'RB direta não devolve peças');
    assert.equal(direta.body.data.router.tunnel, null);
    const recusa = await api(`/${direta.body.data.router.id}/tunnel/rekey`, { method: 'POST' });
    assert.equal(recusa.status, 400);
    assert.equal(recusa.body.code, 'router_invalid_input');

    apagarServidor();
    const semTunel = await api(`/${router.id}/tunnel/rekey`, { method: 'POST' });
    assert.equal(semTunel.status, 409);
    assert.equal(semTunel.body.code, 'router_tunnel_unavailable');
  });

  it('o status do instalador vira lastHandshakeAt na lista e na leitura', async () => {
    simularTunel();
    const um = (await api('', { method: 'POST', body: corpoTunel({ name: 'Um' }) })).body.data;
    const dois = (await api('', { method: 'POST', body: corpoTunel({ name: 'Dois' }) })).body.data;
    assert.equal((await api(`/${um.router.id}`)).body.data.router.tunnel.lastHandshakeAt, null, 'sem arquivo: sem informação');

    fs.writeFileSync(STATUS, `${publicaDe(um.tunnel.privateKey)}\t1767225600\n${publicaDe(dois.tunnel.privateKey)}\t0\nlinha torta\n`);
    assert.equal(tunnelStatus().size, 2);
    assert.equal((await api(`/${um.router.id}`)).body.data.router.tunnel.lastHandshakeAt, '2026-01-01T00:00:00.000Z');
    assert.equal((await api(`/${dois.router.id}`)).body.data.router.tunnel.lastHandshakeAt, null, '0 = nunca');
    const lista = (await api('')).body.data.routers;
    assert.equal(lista.find((x) => x.id === um.router.id).tunnel.lastHandshakeAt, '2026-01-01T00:00:00.000Z');
    assert.equal(lista.find((x) => x.id === dois.router.id).tunnel.lastHandshakeAt, null);
    // Sem o mapa, a função síncrona não inventa: sai nulo.
    const linha = await getDb()('routers').where({ id: um.router.id }).first();
    assert.equal(publicRouter(linha).tunnel.lastHandshakeAt, null);
  });
});

describe('a reserva do endereço', () => {
  it('pula a rede, o servidor e os usados; o menor livre volta a ser dado', async () => {
    const primeira = (await api('', { method: 'POST', body: corpoTunel({ name: 'A' }) })).body.data;
    const segunda = (await api('', { method: 'POST', body: corpoTunel({ name: 'B' }) })).body.data;
    const terceira = (await api('', { method: 'POST', body: corpoTunel({ name: 'C' }) })).body.data;
    assert.deepEqual([primeira, segunda, terceira].map((x) => x.tunnel.address), ['10.213.0.2', '10.213.0.3', '10.213.0.4']);
    await api(`/${segunda.router.id}`, { method: 'DELETE' });
    assert.equal(await allocateTunnelAddress(tunnelServer()), '10.213.0.3');

    // O servidor fora do `.1`: o `.1` é de RB, e o endereço dele é pulado.
    escreverServidor(servidor({ serverAddress: '10.213.0.3' }));
    assert.equal(await allocateTunnelAddress(tunnelServer()), '10.213.0.1');
    escreverServidor(servidor({ subnet: '10.213.8.0/24', serverAddress: '10.213.8.1' }));
    assert.equal(await allocateTunnelAddress(tunnelServer()), '10.213.8.2');
  });

  it('é global: dois provedores nunca recebem o mesmo endereço, e um não vê a RB do outro', async () => {
    const doAlfa = (await api('', { method: 'POST', body: corpoTunel() })).body.data;
    const doBeta = await runInTenant(beta, () => RouterService.create(corpoTunel()));
    assert.equal(doAlfa.tunnel.address, '10.213.0.2');
    assert.equal(doBeta.tunnel.address, '10.213.0.3');
    assert.equal(doBeta.router.host, '10.213.0.3');
    // O arquivo é da instalação inteira: as RBs dos dois provedores.
    assert.deepEqual(peers().map(([, ip]) => ip), ['10.213.0.2', '10.213.0.3']);

    const listaBeta = await runInTenant(beta, () => getDb()('routers').where({ tenant_id: beta }));
    assert.equal(listaBeta.length, 1);
    const visiveis = (await api('')).body.data.routers;
    assert.deepEqual(visiveis.map((x) => x.id), [doAlfa.router.id]);
    await assert.rejects(runInTenant(beta, () => RouterService.get(doAlfa.router.id)), (e) => e.code === 'router_not_found');
    await assert.rejects(runInTenant(beta, () => RouterService.rekeyTunnel(doAlfa.router.id)), (e) => e.code === 'router_not_found');
    assert.equal((await api(`/${doBeta.router.id}`)).status, 404);
    assert.equal((await api(`/${doBeta.router.id}/tunnel/rekey`, { method: 'POST' })).status, 404);
  });

  it('criações simultâneas não repetem endereço (o índice único decide e a reserva é refeita)', async () => {
    const respostas = await Promise.all(['A', 'B', 'C', 'D'].map((name) => api('', { method: 'POST', body: corpoTunel({ name }) })));
    for (const r of respostas) assert.equal(r.status, 201, JSON.stringify(r.body));
    const enderecos = respostas.map((r) => r.body.data.tunnel.address).sort();
    assert.deepEqual(enderecos, ['10.213.0.2', '10.213.0.3', '10.213.0.4', '10.213.0.5']);
    assert.equal(peers().length, 4);
  });

  it('nome repetido continua sendo 409 router_name_taken, e não consome endereço', async () => {
    await api('', { method: 'POST', body: corpoTunel() });
    const repetida = await api('', { method: 'POST', body: corpoTunel() });
    assert.equal(repetida.status, 409);
    assert.equal(repetida.body.code, 'router_name_taken');
    assert.equal(await allocateTunnelAddress(tunnelServer()), '10.213.0.3');
  });

  it('sub-rede cheia: 409 router_tunnel_full', async () => {
    // /28 tem 14 endereços de máquina; um é do servidor, sobram 13 para RB.
    escreverServidor(servidor({ subnet: '10.213.7.0/28', serverAddress: '10.213.7.1' }));
    const dadas = [];
    for (let i = 0; i < 13; i += 1) {
      const dono = i % 2 ? beta : alfa;
      const criada = await runInTenant(dono, () => RouterService.create(corpoTunel({ name: `RB-${i}` })));
      dadas.push(criada.tunnel.address);
    }
    assert.deepEqual(dadas, Array.from({ length: 13 }, (_, i) => `10.213.7.${i + 2}`));
    const cheia = await api('', { method: 'POST', body: corpoTunel({ name: 'Sobrou' }) });
    assert.equal(cheia.status, 409, JSON.stringify(cheia.body));
    assert.equal(cheia.body.code, 'router_tunnel_full');
    await assert.rejects(allocateTunnelAddress(tunnelServer()), (e) => e.code === 'router_tunnel_full' && e.translationKey === 'routers.tunnelFull');
  });
});

describe('o transporte wireguard', () => {
  const pedido = (host, extra = {}) => ({
    url: new URL(`http://${host}:80/rest/system/resource`), method: 'GET', headers: { Accept: 'application/json' }, verifyTls: false, ...extra
  });

  it('só fala com o endereço reservado, e libera a faixa privada só para ele', async () => {
    simularTunel();
    const transporte = wireguardTransport('10.213.0.2');
    assert.equal(transporte.name, 'wireguard');
    const resposta = await transporte.send(pedido('10.213.0.2', { headers: { Authorization: `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}` } }));
    assert.equal(resposta.status, 200);
    assert.equal(pedidosAoTunel.length, 1);
    assert.equal(pedidosAoTunel[0].options.allowPrivateAddresses, true);
    assert.equal(pedidosAoTunel[0].options.redirect, 'manual');
    assert.equal(pedidosAoTunel[0].options.rejectUnauthorized, false);
  });

  it('recusa host diferente do reservado, fora da sub-rede, o servidor e a rede — sem tocar na rede', async () => {
    simularTunel();
    const recusado = (e) => e.code === 'router_address_blocked' && e.translationKey === 'routers.blockedAddress' && e.status === 422;
    // Outro endereço do túnel (a RB de outro provedor), um nome e um IP de fora.
    for (const host of ['10.213.0.3', '10.213.0.20', 'rb.exemplo.net', '127.0.0.1', '10.213.0.1', '169.254.169.254']) {
      await assert.rejects(wireguardTransport('10.213.0.2').send(pedido(host)), recusado, host);
    }
    // O endereço "reservado" não é de RB neste túnel: nem que a URL bata com ele.
    for (const reservado of ['10.214.0.2', '192.168.0.10', '127.0.0.1', '10.213.0.1', '10.213.0.0', '10.213.255.255', '10.213.0.02', 'rb.exemplo.net', '', null, undefined]) {
      await assert.rejects(wireguardTransport(reservado).send(pedido(reservado || '10.213.0.2')), recusado, String(reservado));
    }
    assert.equal(pedidosAoTunel.length, 0);
  });

  it('sem server.json: router_tunnel_unavailable', async () => {
    simularTunel();
    apagarServidor();
    await assert.rejects(wireguardTransport('10.213.0.2').send(pedido('10.213.0.2')), (e) => e.code === 'router_tunnel_unavailable' && e.status === 409);
    assert.equal(pedidosAoTunel.length, 0);
  });

  it('o teste da RB salva vai ao endereço dela pelo túnel; cadastro não salvo não tem como testar', async () => {
    simularTunel();
    const { router } = (await api('', { method: 'POST', body: corpoTunel() })).body.data;
    const teste = await api(`/${router.id}/test`, { method: 'POST', body: {} });
    assert.equal(teste.status, 200, JSON.stringify(teste.body));
    assert.equal(teste.body.data.version, '7.16 (stable)');
    assert.deepEqual(pedidosAoTunel.map((p) => [p.host, p.port, p.path]), [['10.213.0.2', '', '/rest/system/resource']]);
    assert.equal((await api(`/${router.id}`)).body.data.router.version, '7.16 (stable)');

    // O formulário da edição (ainda não salvo): o host que ele mandar não muda o destino.
    pedidosAoTunel = [];
    const form = await api(`/${router.id}/test`, { method: 'POST', body: corpoTunel({ host: '10.213.0.9', password: undefined }) });
    assert.equal(form.status, 200, JSON.stringify(form.body));
    assert.deepEqual(pedidosAoTunel.map((p) => p.host), ['10.213.0.2']);

    pedidosAoTunel = [];
    const semSalvar = await api('/test', { method: 'POST', body: corpoTunel({ host: '10.213.0.2' }) });
    assert.equal(semSalvar.status, 400);
    assert.equal(semSalvar.body.code, 'router_invalid_input');
    assert.equal(pedidosAoTunel.length, 0);
  });

  it('túnel ainda fora do ar: o teste da RB salva responde router_unreachable', async () => {
    simularTunel(foraDoAr);
    const { router } = (await api('', { method: 'POST', body: corpoTunel() })).body.data;
    const teste = await api(`/${router.id}/test`, { method: 'POST', body: {} });
    assert.equal(teste.status, 502);
    assert.equal(teste.body.code, 'router_unreachable');
  });
});

describe('edição e troca de transporte', () => {
  const corpoDireto = (extra = {}) => ({ name: 'RB-Tunel', host: '127.0.0.1', port: rbPort, useTls: false, username: RB_USER, password: RB_PASS, transport: 'direct', ...extra });

  it('wireguard → wireguard: endereço e chave ficam; túnel fora do ar não impede corrigir o cadastro', async () => {
    simularTunel(foraDoAr);
    const criada = (await api('', { method: 'POST', body: corpoTunel() })).body.data;
    const antes = await getDb()('routers').where({ id: criada.router.id }).first();

    const r = await api(`/${criada.router.id}`, { method: 'PUT', body: { name: 'RB-Renomeada', transport: 'wireguard', username: RB_USER } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.tunnel, undefined, 'nada novo no túnel: sem peças');
    assert.equal(r.body.data.router.name, 'RB-Renomeada');
    assert.deepEqual(r.body.data.router.tunnel, { address: '10.213.0.2', lastHandshakeAt: null });
    const depois = await getDb()('routers').where({ id: criada.router.id }).first();
    assert.equal(depois.tunnel_address, antes.tunnel_address);
    assert.equal(depois.tunnel_public_key, antes.tunnel_public_key);
    assert.equal(depois.host, '10.213.0.2');
    assert.equal(depois.password, antes.password, 'sem senha nova, a guardada fica');

    // Trocar o usuário é destino novo: exige a senha de novo.
    const semSenha = await api(`/${criada.router.id}`, { method: 'PUT', body: { name: 'RB-Renomeada', transport: 'wireguard', username: 'outro' } });
    assert.equal(semSenha.status, 400);
    assert.equal(semSenha.body.code, 'router_invalid_input');
  });

  it('wireguard → wireguard com a RB respondendo: testa pelo túnel e recusa senha errada', async () => {
    simularTunel();
    const criada = (await api('', { method: 'POST', body: corpoTunel() })).body.data;
    const ok = await api(`/${criada.router.id}`, { method: 'PUT', body: { name: 'RB-Tunel', transport: 'wireguard', username: RB_USER } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.router.version, '7.16 (stable)');
    assert.ok(pedidosAoTunel.every((p) => p.host === '10.213.0.2'));

    const errada = await api(`/${criada.router.id}`, { method: 'PUT', body: { name: 'RB-Tunel', transport: 'wireguard', username: RB_USER, password: 'senha-errada' } });
    assert.equal(errada.status, 502);
    assert.equal(errada.body.code, 'router_auth');
  });

  it('wireguard → direct zera as colunas do túnel e tira a RB dos peers; exige a senha de novo', async () => {
    const criada = (await api('', { method: 'POST', body: corpoTunel() })).body.data;
    assert.equal(peers().length, 1);

    const semSenha = await api(`/${criada.router.id}`, { method: 'PUT', body: corpoDireto({ password: undefined }) });
    assert.equal(semSenha.status, 400);
    assert.equal(peers().length, 1);

    const r = await api(`/${criada.router.id}`, { method: 'PUT', body: corpoDireto() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.tunnel, undefined);
    assert.equal(r.body.data.router.transport, 'direct');
    assert.equal(r.body.data.router.tunnel, null);
    assert.equal(r.body.data.router.host, '127.0.0.1');
    const linha = await getDb()('routers').where({ id: criada.router.id }).first();
    assert.equal(linha.tunnel_address, null);
    assert.equal(linha.tunnel_public_key, null);
    assert.deepEqual(peers(), []);
    // O endereço volta a ficar livre para a próxima RB.
    assert.equal(await allocateTunnelAddress(tunnelServer()), '10.213.0.2');
  });

  it('direct → wireguard reserva endereço e chaves e devolve as peças; sem senha ou sem túnel, não', async () => {
    simularTunel();
    const direta = (await api('', { method: 'POST', body: corpoDireto() })).body.data;
    const paraTunel = { name: 'RB-Tunel', transport: 'wireguard', username: RB_USER };

    const semSenha = await api(`/${direta.router.id}`, { method: 'PUT', body: paraTunel });
    assert.equal(semSenha.status, 400);
    apagarServidor();
    const semTunel = await api(`/${direta.router.id}`, { method: 'PUT', body: { ...paraTunel, password: RB_PASS } });
    assert.equal(semTunel.status, 409);
    assert.equal(semTunel.body.code, 'router_tunnel_unavailable');
    assert.equal((await getDb()('routers').where({ id: direta.router.id }).first()).transport, 'direct');
    escreverServidor();

    const r = await api(`/${direta.router.id}`, { method: 'PUT', body: { ...paraTunel, password: RB_PASS } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { router, tunnel } = r.body.data;
    assert.equal(pedidosAoTunel.length, 0, 'endereço novo: nada a testar ainda');
    assert.equal(tunnel.address, '10.213.0.2');
    assert.match(tunnel.privateKey, CHAVE);
    assert.equal(router.host, '10.213.0.2');
    assert.equal(router.port, 80);
    assert.equal(router.useTls, false);
    assert.equal(router.version, null);
    assert.equal(router.lastOkAt, null);
    assert.deepEqual(peers(), [[publicaDe(tunnel.privateKey), '10.213.0.2']]);
    const trilha = JSON.stringify(await getDb()('audit_log').where({ action: 'router.updated' }));
    assert.ok(!trilha.includes(tunnel.privateKey));
  });
});

describe('migração 0179', () => {
  it('é a que vem depois da 0178, idempotente, e repõe o índice único', async () => {
    const ids = migrations.map((m) => m.id);
    const m = migrations.find((x) => x.id === '0179_routers_tunnel');
    assert.ok(m);
    assert.equal(ids[ids.indexOf(m.id) - 1], '0178_routers_transport');
    assert.ok(migrations.slice(migrations.indexOf(m) + 1).every((x) => x.id > m.id), 'as seguintes têm id maior');
    const db = getDb();
    const rodar = (fn) => runUnscoped('teste da migração 0179', fn);
    assert.equal(await rodar(() => m.isApplied(db)), true);
    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);
    assert.equal(await db.schema.hasColumn('routers', 'tunnel_address'), true);
    assert.equal(await db.schema.hasColumn('routers', 'tunnel_public_key'), true);

    await rodar(() => db.schema.alterTable('routers', (t) => { t.dropUnique(['tunnel_address'], 'routers_tunnel_address_uq'); }));
    assert.equal(await rodar(() => m.isApplied(db)), false);
    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);
  });

  it('o índice é global: NULL repetido passa, o mesmo endereço em dois provedores não', async () => {
    const base = { port: 80, use_tls: false, verify_tls: false, username: 'u', password: '{}' };
    const db = getDb();
    await db('routers').insert([
      { ...base, tenant_id: alfa, name: 'sem-tunel-1', host: '198.51.100.1', transport: 'direct' },
      { ...base, tenant_id: alfa, name: 'sem-tunel-2', host: '198.51.100.2', transport: 'direct' },
      { ...base, tenant_id: beta, name: 'sem-tunel-1', host: '198.51.100.3', transport: 'direct' },
      { ...base, tenant_id: alfa, name: 'com-tunel', host: '10.213.0.2', transport: 'wireguard', tunnel_address: '10.213.0.2', tunnel_public_key: 'k' }
    ]);
    await assert.rejects(
      db('routers').insert({ ...base, tenant_id: beta, name: 'mesmo-ip', host: '10.213.0.2', transport: 'wireguard', tunnel_address: '10.213.0.2', tunnel_public_key: 'k2' }),
      (e) => e.constraint === 'routers_tunnel_address_uq' || /routers_tunnel_address_uq/.test(e.sqlMessage ?? '')
        || /UNIQUE constraint failed: routers\.tunnel_address\s*$/.test(e.message)
    );
  });
});

describe('instalação compartilhada: um provedor não alcança a RB de outro pelo túnel', () => {
  it('o beta não cadastra RB direta no endereço de túnel do alfa, e o modo túnel do GenieACS também não chega lá', async () => {
    const doAlfa = (await api('', { method: 'POST', body: corpoTunel() })).body.data;
    assert.equal(doAlfa.tunnel.address, '10.213.0.2');
    // Dois provedores na tabela: a guarda de egresso fecha (e não reabre neste processo).
    assert.equal(await refreshDeploymentSharing(), true);

    let chamadas = 0;
    GenieAcsEgress.fetch = async function contando(url, options) { chamadas += 1; return fetchOriginal.call(this, url, options); };
    const intruso = { name: 'RB-do-vizinho', host: '10.213.0.2', port: 80, useTls: false, username: RB_USER, password: RB_PASS };
    const bloqueado = (e) => e.code === 'router_address_blocked' && e.status === 422;
    await assert.rejects(runInTenant(beta, () => RouterService.create(intruso)), bloqueado);
    await assert.rejects(runInTenant(beta, () => RouterService.probe(parseRouterInput(intruso))), bloqueado);
    assert.ok(chamadas >= 2, 'a recusa veio da guarda de egresso, não de um atalho');
    assert.equal((await getDb()('routers').where({ tenant_id: beta })).length, 0);

    // Nem dizendo `wireguard` com o host do vizinho: o host do corpo é ignorado
    // e o beta recebe um endereço DELE.
    GenieAcsEgress.fetch = fetchOriginal;
    simularTunel();
    const doBeta = await runInTenant(beta, () => RouterService.create(corpoTunel({ name: 'RB-Beta', host: '10.213.0.2' })));
    assert.equal(doBeta.tunnel.address, '10.213.0.3');
    await runInTenant(beta, () => RouterService.testStored(doBeta.router.id));
    await runInTenant(beta, () => RouterService.testStored(doBeta.router.id, corpoTunel({ name: 'RB-Beta', host: '10.213.0.2' })));
    assert.deepEqual([...new Set(pedidosAoTunel.map((p) => p.host))], ['10.213.0.3']);
    // Mudar a RB do beta para `direct` apontando para a do alfa: recusado (pela
    // guarda de verdade, sem o egresso simulado), e ela continua no túnel dela.
    GenieAcsEgress.fetch = fetchOriginal;
    await assert.rejects(runInTenant(beta, () => RouterService.update(doBeta.router.id, { ...intruso, name: 'RB-Beta', transport: 'direct' })), bloqueado);
    assert.equal((await getDb()('routers').where({ id: doBeta.router.id }).first()).tunnel_address, '10.213.0.3');
    GenieAcsEgress.fetch = fetchOriginal;

    // O modo túnel do GenieACS libera rede privada de cliente — menos a do túnel das RBs.
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    await assert.rejects(
      GenieAcsEgress.resolveTarget('http://10.213.0.2/', { allowPrivateRanges: true }),
      (e) => e.code === 'GENIEACS_EGRESS_REFUSED' && /router tunnel network/.test(e.message)
    );
    await assert.rejects(GenieAcsEgress.resolveTarget('http://10.213.0.2/'), (e) => e.code === 'GENIEACS_EGRESS_REFUSED');
    const vizinha = await GenieAcsEgress.resolveTarget('http://10.214.0.2/', { allowPrivateRanges: true });
    assert.equal(vizinha.addresses[0].address, '10.214.0.2');
  });
});
