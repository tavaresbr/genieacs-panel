import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { call, defaultTenantId, getDb, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { default: CustomerPortalPasswordService } = await import('../src/services/customerPortalPasswordService.js');
const { default: CustomerReferralService } = await import('../src/services/customerReferralService.js');
const { runInTenant } = await import('./helpers/harness.js');

/**
 * GET /api/customer/referral/mine: o link de indicação do assinante da sessão e
 * quem ele indicou. Telefone, contrato e nota do operador nunca saem daqui.
 */
let portalUrl;
let tenantId;
const sessions = {};

async function entrar(db, customerId, deviceId, contract, n) {
  const created = await CustomerPortalPasswordService.createRecord();
  await db('customer_accounts').insert({
    tenant_id: tenantId, customer_id: customerId, device_id: deviceId, identity_hash: String(n).padEnd(64, '0'),
    software_id: 'V1', pppoe_username: `u${n}@isp`, active: true, ...created.record
  });
  await db('sgp_links').insert({ tenant_id: tenantId, device_id: deviceId, contract, client_name: 'Sessão', state: 'active' });
  const login = await call(`${portalUrl}/api/customer/login`, { method: 'POST', body: { customerId, password: created.password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.response.headers.getSetCookie().find((e) => e.startsWith('skygp_portal_session=')).split(';')[0];
}

const mine = (cookie) => call(`${portalUrl}/api/customer/referral/mine`, { headers: cookie ? { Cookie: cookie } : {} });

before(async () => {
  ({ portalUrl } = await startTestServers());
  const db = getDb();
  tenantId = await defaultTenantId();
  sessions.ana = await entrar(db, 'CSG-REFANA1-111111', 'dev-ana', 'A-1', 1);
  sessions.bia = await entrar(db, 'CSG-REFBIA1-222222', 'dev-bia', 'B-1', 2);
  const indicacao = (referrer, name, phone, status, note) => ({
    tenant_id: tenantId, referrer_contract: referrer, name, phone_e164: phone, status, note, created_at: new Date(), updated_at: new Date()
  });
  await db('customer_referrals').insert([
    indicacao('A-1', 'JOÃO PEREIRA DA SILVA', '+5511911110001', 'new', 'nota interna do operador'),
    indicacao('A-1', 'maria souza', '+5511911110002', 'won', null),
    indicacao('A-1', 'Carlos Lima', '+5511911110003', 'rewarded', null),
    indicacao('B-1', 'Pessoa Da Outra', '+5511911110009', 'new', null)
  ]);
  await runInTenant(tenantId, () => CustomerReferralService.setBaseUrl('https://portal.exemplo.test'));
});

after(async () => {
  await stopTestServers();
});

describe('indicações do assinante no portal', () => {
  it('sem sessão é 401', async () => {
    assert.equal((await mine(null)).status, 401);
  });

  it('devolve o link do próprio contrato e só as indicações dele', async () => {
    const r = await mine(sessions.ana);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.enabled, true);
    const esperado = await runInTenant(tenantId, async () =>
      CustomerReferralService.buildLink(await CustomerReferralService.baseUrl(), 'A-1'));
    assert.equal(d.link, esperado);
    assert.deepEqual(d.referrals.map((x) => x.firstName).sort(), ['Carlos', 'João', 'Maria']);
    assert.deepEqual(d.counts, { total: 3, won: 2, rewarded: 1 });
  });

  it('o indicado aparece só pelo primeiro nome e pela situação', async () => {
    const r = await mine(sessions.ana);
    const texto = JSON.stringify(r.body);
    for (const segredo of ['+5511911110001', '11911110001', 'nota interna', 'Pereira', 'Silva', 'Souza', 'B-1', 'Outra']) {
      assert.equal(texto.includes(segredo), false, segredo);
    }
    for (const item of r.body.data.referrals) {
      assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'firstName', 'id', 'status']);
    }
  });

  it('cada assinante vê só as dele', async () => {
    const r = await mine(sessions.bia);
    assert.deepEqual(r.body.data.referrals.map((x) => x.firstName), ['Pessoa']);
    assert.equal(r.body.data.counts.total, 1);
  });

  it('sem endereço do portal, a aba fica desligada e sem link', async () => {
    await runInTenant(tenantId, () => CustomerReferralService.setBaseUrl(''));
    const r = await mine(sessions.ana);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { enabled: false, link: null, counts: { total: 0, won: 0, rewarded: 0 }, referrals: [] });
  });
});
