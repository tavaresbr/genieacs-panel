import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, startTestServers, stopTestServers
} from './helpers/harness.js';

const { canUseModule, normalizeAccessRule, parseAccess, parseHidden } = await import('../src/config/modules.js');

/**
 * Módulos por pessoa: "Quem pode usar" (segurança) e "Meu menu" (preferência).
 *
 * 1. Sem regra, todos podem — o padrão de hoje.
 * 2. Com regra, quem não tem o perfil (ou está em `deny`) recebe 403
 *    `module_forbidden` NA API; o proprietário nunca é bloqueado.
 * 3. Esconder no "Meu menu" só afeta a lista que a pessoa recebe: a API
 *    continua respondendo.
 * 4. Módulo desligado vence qualquer liberação.
 */
let panelUrl;
let dona;
let admin;
let tecnico;
let visualizador;
const ids = {};

const como = (token) => authHeaders(token);
const mapa = (token) => call(`${panelUrl}/api/mapping-data/nodes`, { headers: como(token) });
const lista = async (token) => { const r = await call(`${panelUrl}/api/modules`, { headers: como(token) }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.data.modules; };
const mapaDe = async (token) => (await lista(token)).find((m) => m.code === 'network-map');
const acesso = (token, body) => call(`${panelUrl}/api/modules/access`, { method: 'PUT', headers: como(token), body });
const esconder = (token, hidden) => call(`${panelUrl}/api/modules/me`, { method: 'PUT', headers: como(token), body: { hidden } });

async function criar(username, role) {
  const feito = await call(`${panelUrl}/api/users`, {
    method: 'POST', headers: como(dona),
    body: { username, password: `senha-${username}-1`, role, email: `${username}@exemplo.test` }
  });
  assert.equal(feito.status, 201, JSON.stringify(feito.body));
  ids[username] = feito.body.data.user.id;
  const login = await call(`${panelUrl}/api/auth/login`, {
    method: 'POST', body: { username, password: `senha-${username}-1` }
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.body.data.token;
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'a-dona', password: 'senha-da-dona-1', email: 'a-dona@exemplo.test' }
  });
  dona = setup.body.data.token;
  admin = await criar('o-admin', 'admin');
  tecnico = await criar('o-tecnico', 'tech');
  visualizador = await criar('o-visual', 'viewer');
});

after(async () => {
  await stopTestServers();
});

// Volta ao padrão pela própria API, que também limpa o cache de quinze segundos.
beforeEach(async () => {
  await acesso(dona, { code: 'network-map', roles: ['admin', 'tech', 'viewer'] });
  await call(`${panelUrl}/api/modules`, {
    method: 'PUT', headers: como(dona), body: { code: 'network-map', enabled: true }
  });
  for (const token of [admin, tecnico, visualizador]) await esconder(token, []);
});

describe('a regra pura', () => {
  it('proprietário sempre passa; sem regra todos passam; deny e allow valem sobre o perfil', () => {
    const regra = normalizeAccessRule({ roles: ['admin'], allow: [7], deny: [3] });
    assert.equal(canUseModule(regra, { userId: 1, role: 'owner' }), true);
    assert.equal(canUseModule(null, { userId: 1, role: 'viewer' }), true);
    assert.equal(canUseModule(regra, { userId: 2, role: 'admin' }), true);
    assert.equal(canUseModule(regra, { userId: 2, role: 'tech' }), false);
    assert.equal(canUseModule(regra, { userId: 7, role: 'tech' }), true);
    assert.equal(canUseModule(regra, { userId: 3, role: 'admin' }), false);
  });

  it('a regra igual ao padrão some, e o texto guardado tolera lixo', () => {
    assert.equal(normalizeAccessRule({ roles: ['admin', 'tech', 'viewer'], allow: [], deny: [] }), null);
    assert.deepEqual(parseAccess('lixo'), {});
    assert.deepEqual(parseAccess('{"nao-existe":{"roles":[]},"network-map":{"roles":["admin"]}}'),
      { 'network-map': { roles: ['admin'], allow: [], deny: [] } });
    assert.deepEqual(parseHidden('["whatsapp","nao-existe"]'), ['whatsapp']);
  });
});

describe('quem pode usar', () => {
  it('sem regra, todos usam e a lista diz allowed para todos', async () => {
    for (const token of [dona, admin, tecnico, visualizador]) {
      assert.notEqual((await mapa(token)).status, 403);
      assert.equal((await mapaDe(token)).allowed, true);
    }
  });

  it('bloquear o técnico e o visualizador: 403 na API, e o administrador segue passando', async () => {
    const salvo = await acesso(dona, { code: 'network-map', roles: ['admin'] });
    assert.equal(salvo.status, 200);

    const fechada = await mapa(tecnico);
    assert.equal(fechada.status, 403);
    assert.equal(fechada.body.code, 'module_forbidden');
    assert.equal((await mapa(visualizador)).status, 403);
    assert.notEqual((await mapa(admin)).status, 403);
    assert.notEqual((await mapa(dona)).status, 403);

    assert.equal((await mapaDe(tecnico)).allowed, false);
    assert.equal((await mapaDe(admin)).allowed, true);
    // Um anônimo continua ouvindo o 401: a regra não vaza.
    assert.equal((await call(`${panelUrl}/api/mapping-data/nodes`)).status, 401);
  });

  it('exceção por pessoa: liberar o técnico e bloquear o administrador', async () => {
    const salvo = await acesso(dona, {
      code: 'network-map', roles: ['admin'], allow: [ids['o-tecnico']], deny: [ids['o-admin']]
    });
    assert.equal(salvo.status, 200);
    assert.notEqual((await mapa(tecnico)).status, 403);
    assert.equal((await mapa(admin)).status, 403);
    assert.notEqual((await mapa(dona)).status, 403);
  });

  it('só quem gerencia a equipe vê a regra e a altera', async () => {
    assert.equal((await acesso(tecnico, { code: 'network-map', roles: [] })).status, 403);
    await acesso(dona, { code: 'network-map', roles: ['admin'] });
    const doTecnico = await mapaDe(tecnico);
    assert.equal('access' in doTecnico, false);
    const daDona = await mapaDe(dona);
    assert.deepEqual(daDona.access.roles, ['admin']);
  });

  it('recusa perfil inválido, pessoa de fora e a mesma pessoa liberada e bloqueada', async () => {
    assert.equal((await acesso(dona, { code: 'network-map', roles: ['chefe'] })).status, 400);
    assert.equal((await acesso(dona, { code: 'network-map', roles: ['admin'], allow: [999999] })).status, 400);
    const conflito = await acesso(dona, {
      code: 'network-map', roles: ['admin'], allow: [ids['o-tecnico']], deny: [ids['o-tecnico']]
    });
    assert.equal(conflito.status, 400);
    assert.equal((await acesso(dona, { code: 'nao-existe', roles: ['admin'] })).status, 404);
  });

  it('módulo desligado vence a liberação, e a ação fica na trilha', async () => {
    await acesso(dona, { code: 'network-map', roles: ['admin', 'tech'] });
    assert.notEqual((await mapa(tecnico)).status, 403);
    await call(`${panelUrl}/api/modules`, {
      method: 'PUT', headers: como(dona), body: { code: 'network-map', enabled: false }
    });
    const fechada = await mapa(tecnico);
    assert.equal(fechada.status, 403);
    assert.equal(fechada.body.code, 'module_disabled');
    const trilha = await getDb()('audit_log').where({ action: 'module.access_changed' });
    assert.ok(trilha.length >= 1);
  });
});

describe('Meu menu', () => {
  it('esconder muda só a lista da pessoa: a API continua respondendo e os outros não mudam', async () => {
    const salvo = await esconder(tecnico, ['network-map', 'nao-existe']);
    assert.equal(salvo.status, 200);
    assert.equal((await mapaDe(tecnico)).hidden, true);
    assert.equal((await mapaDe(admin)).hidden, false);
    assert.notEqual((await mapa(tecnico)).status, 403);

    assert.equal((await esconder(tecnico, [])).status, 200);
    assert.equal((await mapaDe(tecnico)).hidden, false);
  });

  it('exige uma lista', async () => {
    assert.equal((await esconder(tecnico, 'whatsapp')).status, 400);
  });
});
