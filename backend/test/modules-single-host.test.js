import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * A porta dos módulos num deploy hospedado de HOST ÚNICO.
 *
 * Sem `TENANT_BASE_DOMAIN` o host não nomeia provedor, e o resolvedor abre o
 * contexto do PRIMEIRO da tabela para toda requisição. `requireModule` lia o
 * estado do módulo e as regras de "quem pode usar" nesse contexto, ANTES de
 * autenticar, e reusava o valor depois: o interruptor do primeiro provedor valia
 * para todos, e o interruptor e as regras dos outros não valiam para ninguém.
 * O que se defende: o estado vem do provedor DA SESSÃO.
 */
process.env.EDITION = 'saas';
delete process.env.TENANT_BASE_DOMAIN;
delete process.env.PORTAL_BASE_DOMAIN;

const {
  authHeaders, call, getDb, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { runInTenant } = await import('../src/config/tenantContext.js');
const { default: ModuleService } = await import('../src/services/moduleService.js');
const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { authLimiter } = await import('../src/middleware/rateLimit.js');
const bcrypt = (await import('bcryptjs')).default;

let panelUrl;
let primeiro;
let segundo;
let tokenDoSegundo;
let tokenTecnicoDoSegundo;

const mapa = (token) => call(`${panelUrl}/api/mapping-data/nodes`, { headers: authHeaders(token) });
const noPrimeiro = (fn) => runInTenant(primeiro, fn);
const noSegundo = (fn) => runInTenant(segundo, fn);

async function criarNoSegundo(username, role) {
  const id = await noSegundo(() => User.create({
    username,
    email: `${username}@exemplo.test`,
    password: bcrypt.hashSync(`senha-${username}-1`, 10),
    role
  }));
  await noSegundo(() => TenantUser.create({ tenantId: segundo, userId: id, role }));
  await User.markEmailVerified(id, `${username}@exemplo.test`);
  const login = await call(`${panelUrl}/api/auth/login`, {
    method: 'POST', body: { username, password: `senha-${username}-1`, tenantId: segundo }
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.body.data.token;
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const db = getDb();
  primeiro = (await db('tenants').orderBy('id', 'asc').first()).id;
  await db('tenants').insert({ slug: 'segundo', name: 'Provedor Segundo', status: 'active' });
  segundo = (await db('tenants').where({ slug: 'segundo' }).first()).id;
  // Sem assinatura a porta da cobrança responde 402 antes da dos módulos: o
  // segundo provedor ganha a mesma assinatura do primeiro, para a prova medir
  // os módulos e não a cobrança.
  const { id: _id, ...assinatura } = await db('subscriptions').where({ tenant_id: primeiro }).first();
  await db('subscriptions').insert({ ...assinatura, tenant_id: segundo });
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  tokenDoSegundo = await criarNoSegundo('adm-segundo', 'admin');
  tokenTecnicoDoSegundo = await criarNoSegundo('tec-segundo', 'tech');
});

after(async () => {
  await stopTestServers();
});

async function voltarAoPadrao() {
  await authLimiter.resetKey('default|127.0.0.1');
  await authLimiter.resetKey('segundo|127.0.0.1');
  for (const escopo of [noPrimeiro, noSegundo]) {
    await escopo(() => ModuleService.setEnabled('network-map', true));
    await escopo(() => ModuleService.setAccess('network-map', { roles: ['admin', 'tech', 'viewer'] }));
  }
}

describe('módulos em host único com vários provedores', () => {
  it('desligar no PRIMEIRO provedor não desliga para quem é de outro', async () => {
    await voltarAoPadrao();
    await noPrimeiro(() => ModuleService.setEnabled('network-map', false));
    const r = await mapa(tokenDoSegundo);
    assert.notEqual(r.status, 403, JSON.stringify(r.body));
    await voltarAoPadrao();
  });

  it('desligar no SEGUNDO provedor vale para o segundo', async () => {
    await voltarAoPadrao();
    await noSegundo(() => ModuleService.setEnabled('network-map', false));
    const r = await mapa(tokenDoSegundo);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.code, 'module_disabled');
    await voltarAoPadrao();
  });

  it('a regra de "quem pode usar" do segundo provedor vale para o segundo', async () => {
    await voltarAoPadrao();
    await noSegundo(() => ModuleService.setAccess('network-map', { roles: ['admin'] }));
    const barrado = await mapa(tokenTecnicoDoSegundo);
    assert.equal(barrado.status, 403, JSON.stringify(barrado.body));
    assert.equal(barrado.body.code, 'module_forbidden');
    const liberado = await mapa(tokenDoSegundo);
    assert.notEqual(liberado.status, 403, JSON.stringify(liberado.body));
    await voltarAoPadrao();
  });

  it('quem não tem sessão continua ouvindo 401, com o módulo ligado ou não', async () => {
    await voltarAoPadrao();
    await noSegundo(() => ModuleService.setEnabled('network-map', false));
    await noPrimeiro(() => ModuleService.setEnabled('network-map', false));
    const anonimo = await call(`${panelUrl}/api/mapping-data/nodes`);
    assert.equal(anonimo.status, 401, JSON.stringify(anonimo.body));
    await voltarAoPadrao();
    const anonimoLigado = await call(`${panelUrl}/api/mapping-data/nodes`);
    assert.equal(anonimoLigado.status, 401, JSON.stringify(anonimoLigado.body));
  });
});
