import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import bcrypt from 'bcryptjs';

const {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { shapeSecret, RouterOsClient, ROUTEROS_ID } = await import('../src/services/routerosClient.js');
const { clearRouterCaches, parseRouterInput } = await import('../src/services/routerService.js');

/**
 * Os roteadores MikroTik: cadastro, leitura dos clientes PPPoE e o corte.
 *
 * Uma RB de mentira em `127.0.0.1` fala a API REST do RouterOS 7 (`/rest/...`),
 * com autenticação básica, e registra cada pedido. O que se prova:
 *
 * 1. a senha dos clientes PPPoE nunca é pedida à RB nem chega ao navegador;
 * 2. a senha da RB fica cifrada no banco e não volta em resposta nenhuma;
 * 3. suspender derruba a sessão ativa (senão o corte não vale até reconectar);
 * 4. o id da RB que vem do navegador não vira caminho livre na chamada à RB;
 * 5. cada papel faz o que pode: o plantão suspende, só quem configura cadastra.
 */
const RB_USER = 'painel-tr69';
const RB_PASS = 'senha-da-rb-1';

let rb;
let rbPort;
let pedidos = [];
let secrets;
let active;
let panelUrl;
let donoToken;
let techToken;
let viewerToken;
let tenantId;

function resetRb() {
  pedidos = [];
  secrets = [
    { '.id': '*1', name: 'm100.001', password: 'segredo-1', service: 'pppoe', profile: 'profile1', disabled: 'false', comment: '' },
    { '.id': '*2', name: 'm100.002', password: 'segredo-2', service: 'pppoe', profile: 'profile1', disabled: 'true', 'last-logged-out': '2026-12-12 18:10:29', 'last-caller-id': '74:DA:88:A6:29:E3', 'last-disconnect-reason': 'hung up' },
    { '.id': '*3', name: 'm100.003', password: 'segredo-3', service: 'pppoe', profile: 'profile1', disabled: 'false' }
  ];
  active = [
    { '.id': '*A1', name: 'm100.001', service: 'pppoe', 'caller-id': 'D8:77:8B:A2:15:1C', address: '172.16.0.10', uptime: '3d4h' },
    { '.id': '*A3', name: 'm100.003', service: 'pppoe', 'caller-id': '48:51:CF:BB:6A:95', address: '172.16.0.11', uptime: '9h' }
  ];
}

function subirRb() {
  return new Promise((resolve) => {
    rb = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://rb');
      let corpo = '';
      req.on('data', (c) => { corpo += c; });
      req.on('end', () => {
        const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
        const esperado = `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}`;
        pedidos.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: corpo ? JSON.parse(corpo) : null });
        if (req.headers.authorization !== esperado) return json(401, { error: 401, message: 'Unauthorized' });
        const proplist = url.searchParams.get('.proplist');
        const so = (row) => (proplist ? Object.fromEntries(proplist.split(',').filter((k) => k in row).map((k) => [k, row[k]])) : row);
        const p = url.pathname;
        if (p === '/rest/system/resource') return json(200, { version: '7.16 (stable)', 'board-name': 'RB4011', uptime: '5d' });
        if (p === '/rest/ppp/profile') return json(200, [{ '.id': '*0', name: 'default' }, { '.id': '*1', name: 'profile1' }]);
        if (p === '/rest/ppp/secret' && req.method === 'GET') return json(200, secrets.map(so));
        if (p === '/rest/ppp/active' && req.method === 'GET') return json(200, active.map(so));
        if (p === '/rest/ppp/secret' && req.method === 'PUT') {
          const novo = { '.id': `*${secrets.length + 10}`, disabled: 'false', ...JSON.parse(corpo) };
          secrets.push(novo);
          return json(200, novo);
        }
        const m = p.match(/^\/rest\/ppp\/(secret|active)\/(\*[0-9A-Fa-f]+)$/);
        if (m) {
          const lista = m[1] === 'secret' ? secrets : active;
          const i = lista.findIndex((r) => r['.id'] === m[2]);
          if (i < 0) return json(404, { error: 404, message: 'Not Found', detail: 'no such item' });
          if (req.method === 'PATCH') { Object.assign(lista[i], JSON.parse(corpo)); return json(200, lista[i]); }
          if (req.method === 'DELETE') { lista.splice(i, 1); res.writeHead(204); return res.end(); }
        }
        return json(404, { error: 404, message: 'Not Found', detail: 'no such command' });
      });
    });
    rb.listen(0, '127.0.0.1', () => { rbPort = rb.address().port; resolve(); });
  });
}

const corpoRb = (extra = {}) => ({
  name: 'RB-Central', host: '127.0.0.1', port: rbPort, useTls: false, username: RB_USER, password: RB_PASS, ...extra
});

before(async () => {
  resetRb();
  await subirRb();
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dono-rb', password: 'senha-do-dono-rb-1', email: 'dono@rb.test' }
  });
  assert.equal(setup.status, 201);
  donoToken = setup.body.data.token;
  tenantId = (await getDb()('tenants').orderBy('id', 'asc').first()).id;

  const criar = async (nome, papel) => {
    const senha = `senha-do-${nome}-1`;
    const userId = await runInTenant(tenantId, () => User.create({ username: `op-${nome}`, password: bcrypt.hashSync(senha, 10), role: papel }));
    await runInTenant(tenantId, () => TenantUser.create({ tenantId, userId, role: papel }));
    const login = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: `op-${nome}`, password: senha } });
    assert.ok(login.body?.data?.token, `o ${nome} precisa de um token`);
    return login.body.data.token;
  };
  techToken = await criar('tech-rb', 'tech');
  viewerToken = await criar('viewer-rb', 'viewer');
});

after(async () => {
  await new Promise((resolve) => rb.close(resolve));
  await stopTestServers();
});

const api = (token, path, options = {}) => call(`${panelUrl}/api/routers${path}`, { ...options, headers: authHeaders(token) });

describe('cliente da RB (sem rede)', () => {
  it('shapeSecret cruza o secret com a sessão ativa e não carrega senha', () => {
    const ativos = new Map([['m100.001', { '.id': '*A1', name: 'm100.001', 'caller-id': 'AA', address: '1.1.1.1', uptime: '1h' }]]);
    const online = shapeSecret({ '.id': '*1', name: 'm100.001', password: 'x', disabled: 'false', profile: 'p' }, ativos);
    assert.equal(online.online, true);
    assert.equal(online.disabled, false);
    assert.equal(online.address, '1.1.1.1');
    assert.equal(JSON.stringify(online).includes('"password"'), false);
    const suspenso = shapeSecret({ '.id': '*2', name: 'm100.002', disabled: 'true', 'last-caller-id': 'BB' }, ativos);
    assert.equal(suspenso.online, false);
    assert.equal(suspenso.disabled, true);
    assert.equal(suspenso.lastCallerId, 'BB');
  });

  it('o id da RB só aceita `*` e hexadecimal', () => {
    for (const bom of ['*1', '*1A', '*FFFF']) assert.ok(ROUTEROS_ID.test(bom), bom);
    for (const ruim of ['1', '*', '*1/../x', '*1?x=1', '*G', '', '*1 2']) assert.equal(ROUTEROS_ID.test(ruim), false, ruim);
  });

  it('parseRouterInput recusa endereço com esquema, caminho ou porta embutida', () => {
    const base = { name: 'x', username: 'u', password: 'p' };
    for (const host of ['http://10.0.0.1', '10.0.0.1/rest', '10.0.0.1:443', 'a b', '', 'exemplo.com/x']) {
      assert.throws(() => parseRouterInput({ ...base, host }), /routers\.invalidInput/, host);
    }
    assert.equal(parseRouterInput({ ...base, host: '10.0.0.1' }).port, 443);
    assert.equal(parseRouterInput({ ...base, host: 'rb.exemplo.com.br', useTls: false }).port, 80);
    assert.throws(() => parseRouterInput({ ...base, host: '10.0.0.1', port: 70000 }), /routers\.invalidInput/);
    assert.throws(() => parseRouterInput({ ...base, host: '10.0.0.1', password: '' }), /routers\.invalidInput/);
    assert.ok(parseRouterInput({ ...base, host: '10.0.0.1', password: '' }, { partial: true }));
  });

  it('o cliente recusa o id mal formado antes de chamar a RB', async () => {
    const cliente = new RouterOsClient({ host: '127.0.0.1', port: 1, useTls: false, username: 'u', password: 'p' });
    await assert.rejects(() => cliente.setSecretDisabled('*1/../../system/reboot', true), /routers\.invalidClient/);
  });

  it('a recusa da guarda de endereço vira uma frase que diz o que fazer, não o código cru', async () => {
    const recusa = (message) => ({ name: 'falso', send: async () => { throw Object.assign(new Error(message), { code: 'GENIEACS_EGRESS_REFUSED' }); } });
    const base = { host: '10.99.0.2', port: 80, useTls: false, username: 'u', password: 'p' };

    const privado = new RouterOsClient({ ...base, transport: recusa('GenieACS host 10.99.0.2 resolves to 10.99.0.2, which is private and cannot be reached from here') });
    await assert.rejects(() => privado.identity(), (e) => {
      assert.equal(e.translationKey, 'routers.blockedAddress');
      assert.equal(e.code, 'router_address_blocked');
      assert.equal(e.status, 422);
      return true;
    });

    const porta = new RouterOsClient({ ...base, port: 8728, transport: recusa('GenieACS port 8728 is not allowed; use one of 80, 443, 7557, 8080') });
    await assert.rejects(() => porta.identity(), (e) => {
      assert.equal(e.translationKey, 'routers.blockedPort');
      assert.equal(e.code, 'router_port_blocked');
      assert.deepEqual(e.translationVars, { port: '8728' });
      return true;
    });

    // Qualquer outra falha de rede continua como "não foi possível alcançar".
    const fora = new RouterOsClient({ ...base, transport: { name: 'falso', send: async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); } } });
    await assert.rejects(() => fora.identity(), (e) => e.code === 'router_unreachable');
  });
});

describe('roteadores pela API', () => {
  let routerId;

  it('cadastra a RB, testa a conexão e não devolve a senha', async () => {
    const r = await api(donoToken, '', { method: 'POST', body: corpoRb() });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    routerId = r.body.data.router.id;
    assert.equal(r.body.data.router.version, '7.16 (stable)');
    assert.equal(r.body.data.router.hasPassword, true);
    assert.equal(JSON.stringify(r.body).includes(RB_PASS), false, 'a senha da RB não pode voltar');
    const linha = await getDb()('routers').where({ id: routerId }).first();
    assert.equal(String(linha.password).includes(RB_PASS), false, 'a senha da RB fica cifrada no banco');
  });

  it('não cadastra uma RB que recusa a senha (e não guarda nada)', async () => {
    const antes = Number((await getDb()('routers').count({ n: '*' }).first()).n);
    const r = await api(donoToken, '', { method: 'POST', body: corpoRb({ name: 'RB-Errada', password: 'outra' }) });
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'router_auth');
    assert.equal(Number((await getDb()('routers').count({ n: '*' }).first()).n), antes);
  });

  it('não cadastra duas RBs com o mesmo nome', async () => {
    const r = await api(donoToken, '', { method: 'POST', body: corpoRb() });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'router_name_taken');
  });

  it('lista com o resumo de clientes, online e suspensos', async () => {
    clearRouterCaches();
    const r = await api(techToken, '');
    assert.equal(r.status, 200);
    const item = r.body.data.routers.find((x) => x.id === routerId);
    assert.deepEqual({ ...item.summary }, { status: 'online', total: 3, online: 2, suspended: 1 });
    assert.equal(JSON.stringify(r.body).includes(RB_PASS), false);
  });

  it('lista os clientes sem pedir a senha deles à RB e sem entregá-la', async () => {
    pedidos = [];
    const r = await api(techToken, `/${routerId}/clients`);
    assert.equal(r.status, 200);
    const { clients, profiles } = r.body.data;
    assert.deepEqual(profiles, ['default', 'profile1']);
    const c1 = clients.find((c) => c.name === 'm100.001');
    assert.equal(c1.online, true);
    assert.equal(c1.address, '172.16.0.10');
    assert.equal(clients.find((c) => c.name === 'm100.002').disabled, true);
    assert.equal(JSON.stringify(r.body).includes('segredo-'), false, 'a senha dos clientes não pode chegar ao navegador');
    const leituras = pedidos.filter((p) => p.path === '/rest/ppp/secret');
    assert.ok(leituras.length > 0);
    for (const p of leituras) assert.equal(String(p.query['.proplist']).split(',').includes('password'), false, 'a RB nem é perguntada pela senha');
  });

  it('suspender desativa o secret E derruba a sessão ativa', async () => {
    pedidos = [];
    const r = await api(techToken, `/${routerId}/clients/*1/disabled`, { method: 'POST', body: { disabled: true, reason: 'atraso' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.kicked, 1);
    assert.equal(secrets.find((s) => s['.id'] === '*1').disabled, 'true');
    assert.equal(active.some((a) => a.name === 'm100.001'), false, 'a sessão caiu');
    assert.ok(pedidos.some((p) => p.method === 'DELETE' && p.path === '/rest/ppp/active/*A1'));
    const trilha = await getDb()('audit_log').where({ action: 'router.client_disabled' }).first();
    assert.ok(trilha, 'fica no registro de ações');
    assert.equal(JSON.parse(trilha.detail).client, 'm100.001');
    assert.equal(JSON.parse(trilha.detail).reason, 'atraso');
  });

  it('ativar religa o secret', async () => {
    const r = await api(techToken, `/${routerId}/clients/*2/disabled`, { method: 'POST', body: { disabled: false } });
    assert.equal(r.status, 200);
    assert.equal(secrets.find((s) => s['.id'] === '*2').disabled, 'false');
  });

  it('`disabled` tem que ser booleano', async () => {
    const r = await api(techToken, `/${routerId}/clients/*1/disabled`, { method: 'POST', body: { disabled: 'true' } });
    assert.equal(r.status, 400);
  });

  it('um cliente que não existe na RB é 404 e não vira chamada à RB', async () => {
    pedidos = [];
    const r = await api(techToken, `/${routerId}/clients/*99/disabled`, { method: 'POST', body: { disabled: true } });
    assert.equal(r.status, 404);
    assert.equal(pedidos.some((p) => p.method === 'PATCH'), false);
  });

  it('um id com caminho dentro não chega à RB', async () => {
    pedidos = [];
    const r = await api(techToken, `/${routerId}/clients/${encodeURIComponent('*1/../../system/reboot')}/disabled`, { method: 'POST', body: { disabled: true } });
    assert.ok([400, 404].includes(r.status), String(r.status));
    assert.equal(pedidos.some((p) => p.method === 'PATCH' || p.path.includes('reboot')), false);
  });

  it('em lote: cada cliente volta com o próprio resultado', async () => {
    const r = await api(techToken, `/${routerId}/clients/bulk`, { method: 'POST', body: { action: 'disable', ids: ['*3', '*99'] } });
    assert.equal(r.status, 200);
    const [a, b] = r.body.data.results;
    assert.equal(a.ok, true);
    assert.equal(b.ok, false);
    assert.equal(secrets.find((s) => s['.id'] === '*3').disabled, 'true');
    assert.equal((await api(techToken, `/${routerId}/clients/bulk`, { method: 'POST', body: { action: 'reboot', ids: ['*3'] } })).status, 400);
    assert.equal((await api(techToken, `/${routerId}/clients/bulk`, { method: 'POST', body: { action: 'disable', ids: [] } })).status, 400);
  });

  it('cria cliente PPPoE; login repetido é 409', async () => {
    const r = await api(donoToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'm100.050', password: 'abc123', profile: 'profile1' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.ok(secrets.some((s) => s.name === 'm100.050' && s.service === 'pppoe'));
    const igual = await api(donoToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'm100.050', password: 'abc123' } });
    assert.equal(igual.status, 409);
    const feio = await api(donoToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'a b', password: 'abc123' } });
    assert.equal(feio.status, 400);
  });

  it('edita e apaga o comentário de um cliente; cliente que não existe é 404', async () => {
    const r = await api(donoToken, `/${routerId}/clients/*1/comment`, { method: 'PUT', body: { comment: ' João, casa azul ' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(secrets.find((s) => s['.id'] === '*1').comment, 'João, casa azul');
    const lista = await api(techToken, `/${routerId}/clients`);
    assert.equal(lista.body.data.clients.find((c) => c.id === '*1').comment, 'João, casa azul');
    const vazio = await api(donoToken, `/${routerId}/clients/*1/comment`, { method: 'PUT', body: { comment: '' } });
    assert.equal(vazio.status, 200);
    assert.equal(secrets.find((s) => s['.id'] === '*1').comment, '');
    assert.equal((await api(donoToken, `/${routerId}/clients/*1/comment`, { method: 'PUT', body: { comment: 'x'.repeat(121) } })).status, 400);
    assert.equal((await api(donoToken, `/${routerId}/clients/*1/comment`, { method: 'PUT', body: { comment: 7 } })).status, 400);
    assert.equal((await api(donoToken, `/${routerId}/clients/*99/comment`, { method: 'PUT', body: { comment: 'x' } })).status, 404);
  });

  it('quem nunca conectou não ganha a data zero da RB como "última conexão"', async () => {
    const nunca = { '.id': '*A1', name: 'nunca.conectou', service: 'pppoe', profile: 'default', disabled: 'false', 'last-logged-out': '1970-01-01 00:00:00' };
    const antigo = { '.id': '*A2', name: 'nunca.antigo', service: 'pppoe', profile: 'default', disabled: 'false', 'last-logged-out': 'jan/01/1970 00:00:00' };
    secrets.push(nunca, antigo);
    try {
      const lista = (await api(techToken, `/${routerId}/clients`)).body.data.clients;
      assert.equal(lista.find((c) => c.name === 'nunca.conectou').lastLoggedOut, null);
      assert.equal(lista.find((c) => c.name === 'nunca.antigo').lastLoggedOut, null);
      assert.equal(lista.find((c) => c.id === '*2').lastLoggedOut, '2026-12-12 18:10:29');
    } finally {
      secrets.splice(secrets.indexOf(nunca), 1);
      secrets.splice(secrets.indexOf(antigo), 1);
    }
  });

  it('o comentário do cliente novo vai para a RB; sem comentário, o campo nem é enviado', async () => {
    const com = await api(donoToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'm100.051', password: 'abc123', comment: '  Maria da Silva, Rua 2  ' } });
    assert.equal(com.status, 201, JSON.stringify(com.body));
    assert.equal(secrets.find((s) => s.name === 'm100.051').comment, 'Maria da Silva, Rua 2');
    const sem = await api(donoToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'm100.052', password: 'abc123' } });
    assert.equal(sem.status, 201);
    assert.ok(!('comment' in secrets.find((s) => s.name === 'm100.052')));
    const longo = await api(donoToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'm100.053', password: 'abc123', comment: 'x'.repeat(121) } });
    assert.equal(longo.status, 400);
    const controle = await api(donoToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'm100.053', password: 'abc123', comment: 'a\nb' } });
    assert.equal(controle.status, 400);
    assert.ok(!secrets.some((s) => s.name === 'm100.053'));
  });

  it('cada papel faz o que pode', async () => {
    // viewer: nem a lista (traz login e MAC de cliente), muito menos o corte
    assert.equal((await api(viewerToken, '')).status, 403);
    assert.equal((await api(viewerToken, `/${routerId}/clients`)).status, 403);
    const corte = await api(viewerToken, `/${routerId}/clients/*1/disabled`, { method: 'POST', body: { disabled: true } });
    assert.equal(corte.status, 403);
    assert.equal(corte.body.code, 'missing_permission');
    // tech: corta, mas não cadastra nem apaga
    assert.equal((await api(techToken, '', { method: 'POST', body: corpoRb({ name: 'Outra' }) })).status, 403);
    assert.equal((await api(techToken, `/${routerId}`, { method: 'DELETE' })).status, 403);
    assert.equal((await api(techToken, `/${routerId}/clients/*3`, { method: 'DELETE' })).status, 403);
    // criar credencial e trocar plano (velocidade) também são de quem configura
    assert.equal((await api(techToken, `/${routerId}/clients`, { method: 'POST', body: { name: 'm100.060', password: 'x' } })).status, 403);
    assert.equal((await api(techToken, `/${routerId}/clients/*3/profile`, { method: 'PUT', body: { profile: 'default' } })).status, 403);
    assert.equal((await api(techToken, `/${routerId}/clients/*3/comment`, { method: 'PUT', body: { comment: 'x' } })).status, 403);
  });

  it('trocar o endereço da RB exige redigitar a senha; renomear não mexe em TLS nem porta', async () => {
    const outroHost = await api(donoToken, `/${routerId}`, { method: 'PUT', body: { ...corpoRb(), password: undefined, host: 'localhost' } });
    assert.equal(outroHost.status, 400, JSON.stringify(outroHost.body));
    const outroUsuario = await api(donoToken, `/${routerId}`, { method: 'PUT', body: { ...corpoRb(), password: undefined, username: 'outro' } });
    assert.equal(outroUsuario.status, 400);
    const tipoErrado = await api(donoToken, `/${routerId}`, { method: 'PUT', body: { ...corpoRb(), useTls: 'false' } });
    assert.equal(tipoErrado.status, 400);
    // o TESTE de conexão segue a mesma regra: a senha guardada não vai a outro destino
    const testeOutroHost = await api(donoToken, `/${routerId}/test`, { method: 'POST', body: { ...corpoRb(), password: undefined, host: 'localhost' } });
    assert.equal(testeOutroHost.status, 400, JSON.stringify(testeOutroHost.body));
    const testeOutroUsuario = await api(donoToken, `/${routerId}/test`, { method: 'POST', body: { ...corpoRb(), password: undefined, username: 'outro' } });
    assert.equal(testeOutroUsuario.status, 400);
    const testeMesmoDestino = await api(donoToken, `/${routerId}/test`, { method: 'POST', body: { ...corpoRb(), password: undefined } });
    assert.equal(testeMesmoDestino.status, 200, JSON.stringify(testeMesmoDestino.body));
    // sem tocar no destino: só renomear, sem senha, vale e mantém porta e TLS
    const renomear = await api(donoToken, `/${routerId}`, { method: 'PUT', body: { name: 'RB-Central', host: '127.0.0.1', username: RB_USER } });
    assert.equal(renomear.status, 200, JSON.stringify(renomear.body));
    assert.equal(renomear.body.data.router.port, rbPort);
    assert.equal(renomear.body.data.router.useTls, false);
  });

  it('porta nula vale como padrão e o teste do cadastro salvo usa o formulário', async () => {
    const r = await api(donoToken, '/test', { method: 'POST', body: corpoRb({ port: null }) });
    assert.notEqual(r.body.code, 'router_invalid_input');
    const salvo = await api(donoToken, `/${routerId}/test`, { method: 'POST', body: { name: 'x', host: '127.0.0.1', port: 1, useTls: false, username: RB_USER } });
    assert.notEqual(salvo.status, 200, 'testou o endereço antigo em vez do formulário');
  });

  it('apagar o cliente derruba a sessão e remove o secret (só quem configura)', async () => {
    const r = await api(donoToken, `/${routerId}/clients/*3`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.equal(secrets.some((s) => s['.id'] === '*3'), false);
    assert.equal(active.some((a) => a.name === 'm100.003'), false);
  });

  it('RB fora do ar: a lista mostra offline e não quebra', async () => {
    const { default: Router } = await import('../src/models/Router.js');
    await runInTenant(tenantId, () => Router.update(routerId, { port: 1 }));
    clearRouterCaches();
    const r = await api(techToken, '');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.routers.find((x) => x.id === routerId).summary.status, 'offline');
    const c = await api(techToken, `/${routerId}/clients`);
    assert.equal(c.status, 502);
    assert.equal(c.body.code, 'router_unreachable');
    await runInTenant(tenantId, () => Router.update(routerId, { port: rbPort }));
  });

  it('remove a RB', async () => {
    const r = await api(donoToken, `/${routerId}`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.equal((await api(donoToken, `/${routerId}`)).status, 404);
  });
});
