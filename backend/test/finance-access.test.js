import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');

let panelUrl;
let token;
let tenantId;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'a-dona', password: 'senha-da-dona-1', email: 'a-dona@exemplo.test' }
  });
  token = setup.body.data.token;
  tenantId = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
});

after(async () => { await stopTestServers(); });

async function tokenDe(username, role) {
  const bcrypt = (await import('bcryptjs')).default;
  const userId = await runInTenant(tenantId, () => User.create({
    username, password: bcrypt.hashSync('senha-de-teste-1', 10), role
  }));
  await runInTenant(tenantId, () => TenantUser.create({ tenantId, userId, role }));
  const { body } = await call(`${panelUrl}/api/auth/login`, {
    method: 'POST', body: { username, password: 'senha-de-teste-1' }
  });
  return body.data.token;
}

describe('GET /api/finance', () => {
  it('devolve categorias e formas de pagamento para quem tem finance.manage', async () => {
    const { status, body } = await call(`${panelUrl}/api/finance`, { headers: authHeaders(token) });
    assert.equal(status, 200);
    assert.equal(body.success, true);
    assert.deepEqual(body.data.categories, [
      'link', 'poles', 'energy', 'rent', 'payroll', 'taxes', 'equipment', 'vehicles', 'services', 'other'
    ]);
    assert.deepEqual(body.data.paymentMethods, ['boleto', 'pix', 'transfer', 'card', 'cash', 'auto_debit']);
  });

  it('recusa o plantão e o leitor (403)', async () => {
    for (const role of ['tech', 'viewer']) {
      const t = await tokenDe(`quem-${role}`, role);
      const { status, body } = await call(`${panelUrl}/api/finance`, { headers: authHeaders(t) });
      assert.equal(status, 403, role);
      assert.equal(body.code, 'missing_permission');
    }
  });

  it('exige sessão (401)', async () => {
    const { status } = await call(`${panelUrl}/api/finance`);
    assert.equal(status, 401);
  });
});
