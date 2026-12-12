import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: Plan } = await import('../src/models/Plan.js');
const { default: Addon } = await import('../src/models/Addon.js');
const { default: PlanModule } = await import('../src/models/PlanModule.js');
const { default: AddonService } = await import('../src/services/addonService.js');
const { default: SubscriptionService } = await import('../src/services/subscriptionService.js');

/**
 * As correções da análise de erros de Configurações > Módulos:
 *
 * 1. A inclusão no plano é por MÓDULO: marcar o Telegram não libera o WhatsApp.
 * 2. Regra com pessoa que saiu da equipe volta a poder ser salva, e remover a
 *    pessoa limpa o que ela escondeu e as exceções dela.
 * 3. O "Exigido" também tranca SGP, Asaas, TeiaH e FocusChat na API.
 * 4. Quem só lê (técnico) recebe a lista sem dados de cobrança.
 */
let panelUrl;
let dona;
let tecnico;
let tenantId;
let planoZ;
const ids = {};

const como = (token) => authHeaders(token);
const lista = async (token = dona) => {
  const r = await call(`${panelUrl}/api/modules`, { headers: como(token) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
};
const modulo = async (code, token = dona) => (await lista(token)).modules.find((m) => m.code === code);
const acesso = (body) => call(`${panelUrl}/api/modules/access`, { method: 'PUT', headers: como(dona), body });

async function assinar(plan) {
  await Subscription.upsertForTenant(tenantId, {
    plan_id: plan.id, status: 'active', renews_at: new Date(Math.floor((Date.now() + 15 * 864e5) / 1000) * 1000),
    trial_ends_at: null, canceled_at: null, pending_plan_id: null, pending_plan_at: null, pending_plan_locked_at: null,
    upgraded_at: null, billing_exempt_at: null, proration_due_at: null, suspended_reason: null,
    billing_cycle: 'monthly', coupon_id: null, coupon_cycles_left: null, coupon_applied_at: null
  });
  await SubscriptionService.invalidate(tenantId);
}

async function criar(username, role) {
  const feito = await call(`${panelUrl}/api/users`, {
    method: 'POST', headers: como(dona),
    body: { username, password: `senha-${username}-1`, role, email: `${username}@exemplo.test` }
  });
  assert.equal(feito.status, 201, JSON.stringify(feito.body));
  ids[username] = feito.body.data.user.id;
  const login = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username, password: `senha-${username}-1` } });
  return login.body.data.token;
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'a-dona', password: 'senha-da-dona-1', email: 'a-dona@exemplo.test' }
  });
  dona = setup.body.data.token;
  tenantId = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
  tecnico = await criar('o-tecnico', 'tech');
  planoZ = await Plan.create({ code: 'z-fix', name: 'Z', price_cents: 100, currency: 'BRL', period_days: 30, trial_days: 0, active: true });
  await assinar(planoZ);
});

after(async () => {
  await stopTestServers();
});

describe('inclusão no plano por módulo', () => {
  it('marcar só o Telegram trava o WhatsApp e o Messenger, e a API acompanha', async () => {
    await Addon.create({
      code: 'wa-fix', name: 'WhatsApp', kind: 'feature', feature: 'whatsapp', price_cents: 100, currency: 'BRL',
      active: true, public: true, gated: true, trial_access: false, sort: 0
    });
    AddonService.invalidateCatalog();
    await PlanModule.replaceForPlan(planoZ.id, ['telegram']);
    AddonService.invalidateCatalog();

    assert.equal((await modulo('whatsapp')).locked, true);
    assert.equal((await modulo('messenger')).locked, true);
    assert.equal((await modulo('telegram')).locked, false);

    const messenger = await call(`${panelUrl}/api/messenger/pages`, { headers: como(dona) });
    assert.equal(messenger.status, 402);
    assert.equal(messenger.body.code, 'addon_required');
    const telegram = await call(`${panelUrl}/api/telegram-chat/conversations`, { headers: como(dona) });
    assert.notEqual(telegram.status, 402);

    // Marcar também o WhatsApp o destrava; o Messenger segue travado.
    await PlanModule.replaceForPlan(planoZ.id, ['telegram', 'whatsapp']);
    AddonService.invalidateCatalog();
    assert.equal((await modulo('whatsapp')).locked, false);
    assert.equal((await modulo('messenger')).locked, true);
    await getDb()('addons').where({ code: 'wa-fix' }).update({ gated: false });
    AddonService.invalidateCatalog();
  });
});

describe('quem pode usar com pessoa que saiu da equipe', () => {
  it('a regra volta a poder ser salva, e remover a pessoa limpa tudo', async () => {
    await criar('o-saiu', 'tech');
    const saiu = ids['o-saiu'];
    assert.equal((await acesso({ code: 'network-map', roles: ['admin'], deny: [saiu] })).status, 200);
    // Esconde um módulo no próprio menu antes de sair.
    const token = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: 'o-saiu', password: 'senha-o-saiu-1' } });
    await call(`${panelUrl}/api/modules/me`, { method: 'PUT', headers: como(token.body.data.token), body: { hidden: ['telegram'] } });
    assert.ok(await getDb()('settings').where({ key: `modules.hidden.${saiu}` }).first());

    // Pessoa que NUNCA esteve na regra e não é da equipe continua recusada.
    assert.equal((await acesso({ code: 'network-map', roles: ['admin'], allow: [999999] })).status, 400);

    const removido = await call(`${panelUrl}/api/users/${saiu}`, { method: 'DELETE', headers: como(dona) });
    assert.equal(removido.status, 200, JSON.stringify(removido.body));
    assert.equal(await getDb()('settings').where({ key: `modules.hidden.${saiu}` }).first(), undefined);
    const mapa = await modulo('network-map');
    assert.deepEqual(mapa.access?.deny ?? [], []);
  });

  it('com a pessoa já fora da regra por outro caminho, reenviar a regra antiga não falha', async () => {
    await criar('o-outro', 'tech');
    const outro = ids['o-outro'];
    await acesso({ code: 'network-map', roles: ['admin'], allow: [outro] });
    // Sai pela tabela, sem passar pela limpeza (como um dado antigo).
    await getDb()('tenant_users').where({ user_id: outro }).del();
    const reenvio = await acesso({ code: 'network-map', roles: ['admin', 'tech'], allow: [outro] });
    assert.equal(reenvio.status, 200, JSON.stringify(reenvio.body));
    assert.deepEqual((await modulo('network-map')).access?.allow ?? [], []);
  });
});

describe('o Exigido tranca os módulos de integração', () => {
  it('um add-on gated para o SGP recusa a API (menos o webhook de fora)', async () => {
    await PlanModule.replaceForPlan(planoZ.id, []);
    await Addon.create({
      code: 'sgp-fix', name: 'SGP', kind: 'feature', feature: 'sgp', price_cents: 100, currency: 'BRL',
      active: true, public: true, gated: true, trial_access: false, sort: 1
    });
    AddonService.invalidateCatalog();
    assert.equal((await modulo('sgp')).locked, true);
    const fechada = await call(`${panelUrl}/api/sgp/events`, { headers: como(dona) });
    assert.equal(fechada.status, 402);
    assert.equal(fechada.body.code, 'addon_required');
    const webhook = await call(`${panelUrl}/api/sgp/events/webhook`, { method: 'POST', body: {} });
    assert.notEqual(webhook.body?.code, 'addon_required');

    // Incluir o módulo no plano destrava.
    await PlanModule.replaceForPlan(planoZ.id, ['sgp']);
    AddonService.invalidateCatalog();
    assert.equal((await modulo('sgp')).locked, false);
    assert.notEqual((await call(`${panelUrl}/api/sgp/events`, { headers: como(dona) })).status, 402);
  });
});

describe('a lista para quem só lê', () => {
  it('o técnico recebe a lista sem plano, preço nem add-on', async () => {
    const dados = await lista(tecnico);
    assert.equal(dados.plan, null);
    assert.equal(dados.addonsCents, 0);
    assert.ok(dados.modules.every((m) => m.addon === null));
    assert.ok(dados.modules.length >= 5);
    const daDona = await lista(dona);
    assert.ok(daDona.plan);
  });
});
