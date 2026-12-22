import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { call, defaultTenantId, getDb, runInTenant, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { default: CustomerPortalPasswordService } = await import('../src/services/customerPortalPasswordService.js');

/**
 * GET /api/customer/outage: há queda em massa ligada à ONT da sessão? Só área,
 * começo e previsão saem daqui.
 */
const { tinsertReturningId } = await import('../src/config/database.js');

let portalUrl;
let tenantId;
const sessions = {};
const semear = (tabela, linha) => runInTenant(tenantId, () => tinsertReturningId(tabela, linha));

async function entrar(db, chave, n) {
  const created = await CustomerPortalPasswordService.createRecord();
  const customerId = `CSG-OUT${chave.toUpperCase().padEnd(4, 'X').slice(0, 4)}-${String(n).repeat(6)}`;
  await db('customer_accounts').insert({
    tenant_id: tenantId, customer_id: customerId, device_id: `out-dev-${chave}`, identity_hash: String(n).padEnd(64, '0'),
    software_id: 'V1', pppoe_username: `out${n}@isp`, active: true, ...created.record
  });
  await db('sgp_links').insert({ tenant_id: tenantId, device_id: `out-dev-${chave}`, contract: `O-${n}`, client_name: 'Sessão', state: 'active' });
  const login = await call(`${portalUrl}/api/customer/login`, { method: 'POST', body: { customerId, password: created.password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  sessions[chave] = login.response.headers.getSetCookie().find((e) => e.startsWith('skygp_portal_session=')).split(';')[0];
}

const outage = (chave) => call(`${portalUrl}/api/customer/outage`, { headers: chave ? { Cookie: sessions[chave] } : {} });

before(async () => {
  ({ portalUrl } = await startTestServers());
  tenantId = await defaultTenantId();
  await entrar(getDb(), 'afetada', 1);
  await entrar(getDb(), 'livre', 2);
});

after(async () => {
  await stopTestServers();
});

describe('aviso de falha no portal', () => {
  it('sem sessão é 401', async () => {
    assert.equal((await outage(null)).status, 401);
  });

  it('sem queda: active=false e incident=null', async () => {
    const r = await outage('afetada');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data, { active: false, incident: null });
  });

  it('com queda aberta na ONT da sessão: só área, começo e previsão', async () => {
    // Segundos exatos: o MySQL guarda o horário sem milissegundos.
    const inicio = new Date(Math.floor((Date.now() - 3600_000) / 1000) * 1000);
    const id = await semear('outage_incidents', {
      node_id: 'ODP-9', node_name: 'ODP Centro', status: 'open', started_at: inicio, eta_text: 'hoje às 18h', notice_body: 'texto interno'
    });
    await semear('outage_incident_devices', {
      incident_id: id, device_id: 'out-dev-afetada', contract: 'O-1', client_name: 'Fulano', phone_e164: '5593981140001'
    });
    const r = await outage('afetada');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { active: true, incident: { area: 'ODP Centro', startedAt: inicio.toISOString(), eta: 'hoje às 18h' } });
    const texto = JSON.stringify(r.body);
    for (const segredo of ['texto interno', 'Fulano', '5593981140001', 'ODP-9']) assert.equal(texto.includes(segredo), false, segredo);
  });

  it('quem não está no incidente não vê a queda, e previsão ausente vem null', async () => {
    const livre = await outage('livre');
    assert.deepEqual(livre.body.data, { active: false, incident: null });
    await getDb()('outage_incidents').where({ node_id: 'ODP-9' }).update({ eta_text: null });
    const afetada = await outage('afetada');
    assert.equal(afetada.body.data.incident.eta, null);
  });

  it('queda encerrada deixa de aparecer', async () => {
    await getDb()('outage_incidents').where({ node_id: 'ODP-9' }).update({ status: 'resolved', resolved_at: new Date() });
    assert.deepEqual((await outage('afetada')).body.data, { active: false, incident: null });
  });
});
