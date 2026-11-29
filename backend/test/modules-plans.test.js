import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: Plan } = await import('../src/models/Plan.js');
const { default: Addon } = await import('../src/models/Addon.js');
const { default: TenantAddon } = await import('../src/models/TenantAddon.js');
const { default: PlanModule } = await import('../src/models/PlanModule.js');
const { default: AddonService } = await import('../src/services/addonService.js');
const { default: SubscriptionService } = await import('../src/services/subscriptionService.js');
const { attachLocale } = await import('../src/middleware/locale.js');
const { resolveTenant } = await import('../src/middleware/tenantResolver.js');
const { default: platformBillingRoutes } = await import('../src/routes/platformBilling.js');

/**
 * Módulos × planos × add-ons (Configurações > Módulos, fase 2).
 *
 * 1. Sem add-on `gated` no catálogo nada trava (o padrão de hoje).
 * 2. Com ele, o módulo fica TRAVADO (`source: locked`, 403/402 na rota) para
 *    quem não o tem.
 * 3. O plano que INCLUI o módulo destrava, sem add-on.
 * 4. O add-on vivo destrava (`source: addon`) e o dado de graça vira `free`.
 * 5. O console grava a matriz plano × módulo (sem id na URL) e audita.
 */
let panelUrl;
let consoleServer;
let consoleUrl;
let donoToken;
let alfa;
const planos = {};
let addonMapa;

const modulos = async () => (await call(`${panelUrl}/api/modules`, { headers: authHeaders(donoToken) })).body.data;
const doMapa = async () => (await modulos()).modules.find((m) => m.code === 'network-map');
const mapa = () => call(`${panelUrl}/api/mapping-data/nodes`, { headers: authHeaders(donoToken) });
const platform = (caminho, options = {}) => call(`${consoleUrl}/api/platform${caminho}`, {
  ...options, headers: { ...authHeaders(donoToken), ...(options.headers || {}) }
});

async function assinar(tenantId, plan) {
  await Subscription.upsertForTenant(tenantId, {
    plan_id: plan.id,
    status: 'active',
    renews_at: new Date(Math.floor((Date.now() + 15 * 86_400_000) / 1000) * 1000),
    trial_ends_at: null,
    canceled_at: null,
    pending_plan_id: null,
    pending_plan_at: null,
    pending_plan_locked_at: null,
    upgraded_at: null,
    billing_exempt_at: null,
    proration_due_at: null,
    suspended_reason: null,
    billing_cycle: 'monthly',
    coupon_id: null,
    coupon_cycles_left: null,
    coupon_applied_at: null
  });
  await SubscriptionService.invalidate(tenantId);
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const app = express();
  app.use(express.json());
  app.use(attachLocale);
  app.use('/api', resolveTenant);
  app.use('/api/platform', platformBillingRoutes);
  consoleUrl = await new Promise((resolve) => {
    consoleServer = app.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${consoleServer.address().port}`));
  });

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona-modulos', password: 'senha-da-dona-1', email: 'dona@modulos.test' }
  });
  donoToken = setup.body.data.token;
  await getDb()('platform_admins').insert({ user_id: setup.body.data.user.id });
  alfa = (await getDb()('tenants').orderBy('id', 'asc').first()).id;

  const criar = (row) => Plan.create({ currency: 'BRL', period_days: 30, trial_days: 0, active: true, ...row });
  planos.basico = await criar({ code: 'mod-basico', name: 'Básico', price_cents: 10000 });
  planos.pro = await criar({ code: 'mod-pro', name: 'Pro', price_cents: 20000 });
  addonMapa = await Addon.create({
    code: 'mapa', name: 'Mapa de rede', kind: 'feature', feature: 'network-map', price_cents: 2500,
    currency: 'BRL', active: true, public: true, gated: false, trial_access: false, sort: 0
  });
});

after(async () => {
  await new Promise((r) => consoleServer.close(r));
  await stopTestServers();
});

beforeEach(async () => {
  const db = getDb();
  await db('tenant_addons').where({ tenant_id: alfa }).del();
  await db('plan_modules').del();
  await db('addons').update({ gated: false });
  AddonService.invalidateCatalog();
  await assinar(alfa, planos.basico);
});

const exigir = async () => {
  await getDb()('addons').where({ id: addonMapa.id }).update({ gated: true });
  AddonService.invalidateCatalog();
};

describe('módulos e planos', () => {
  it('sem add-on gated nada trava', async () => {
    const m = await doMapa();
    assert.equal(m.locked, false);
    assert.equal(m.source, 'included');
    assert.equal(m.enabled, true);
    assert.notEqual((await mapa()).status, 402);
  });

  it('com o add-on gated, quem não o tem fica travado', async () => {
    await exigir();
    const m = await doMapa();
    assert.equal(m.locked, true);
    assert.equal(m.source, 'locked');
    assert.equal(m.enabled, false);
    assert.equal(m.addon.code, 'mapa');
    assert.equal(m.addon.cycleCents, 2500);
    assert.equal((await mapa()).status, 402);

    const ligar = await call(`${panelUrl}/api/modules`, {
      method: 'PUT', headers: authHeaders(donoToken), body: { code: 'network-map', enabled: true }
    });
    assert.equal(ligar.status, 409);
    assert.equal(ligar.body.code, 'module_locked');
  });

  it('o plano que inclui o módulo destrava sem add-on', async () => {
    await exigir();
    await PlanModule.replaceForPlan(planos.basico.id, ['network-map']);
    AddonService.invalidateCatalog();
    const m = await doMapa();
    assert.equal(m.locked, false);
    assert.equal(m.source, 'included');
    assert.notEqual((await mapa()).status, 402);

    // Outro plano, que não o inclui, continua travado.
    await assinar(alfa, planos.pro);
    assert.equal((await doMapa()).locked, true);
  });

  it('o add-on vivo destrava, e o dado de graça aparece como free', async () => {
    await exigir();
    await runInTenant(alfa, () => TenantAddon.insertActive({ addonId: addonMapa.id }));
    AddonService.invalidateCatalog();
    const pago = await doMapa();
    assert.equal(pago.locked, false);
    assert.equal(pago.source, 'addon');
    assert.equal((await modulos()).addonsCents, 2500);

    await getDb()('tenant_addons').where({ tenant_id: alfa }).update({ free: true });
    AddonService.invalidateCatalog();
    assert.equal((await doMapa()).source, 'free');
  });
});

describe('a matriz do console', () => {
  it('grava e lê a matriz plano × módulo, e audita', async () => {
    const put = await platform('/plan-modules', {
      method: 'PUT', body: { planId: planos.pro.id, modules: ['network-map', 'whatsapp', 'nao-existe'] }
    });
    assert.equal(put.status, 200);
    assert.deepEqual([...put.body.data.modules].sort(), ['network-map', 'whatsapp']);

    const get = await platform('/plan-modules');
    assert.equal(get.status, 200);
    const pro = get.body.data.plans.find((p) => p.id === planos.pro.id);
    assert.deepEqual([...pro.modules].sort(), ['network-map', 'whatsapp']);
    assert.equal(get.body.data.modules.find((m) => m.code === 'network-map').addon.code, 'mapa');

    const auditoria = await getDb()('platform_audit').where({ action: 'plan.modules_changed' });
    assert.equal(auditoria.length, 1);
  });

  it('recusa corpo inválido e plano que não existe', async () => {
    assert.equal((await platform('/plan-modules', { method: 'PUT', body: { modules: [] } })).status, 400);
    assert.equal((await platform('/plan-modules', { method: 'PUT', body: { planId: 999999, modules: [] } })).status, 404);
  });

  it('só o console alcança (sessão de provedor não)', async () => {
    const semSessao = await call(`${consoleUrl}/api/platform/plan-modules`);
    assert.equal(semSessao.status, 401);
  });
});
