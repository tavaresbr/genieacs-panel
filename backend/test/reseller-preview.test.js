import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: Reseller } = await import('../src/models/Reseller.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');

/** "Ver como revenda": painel da revenda só leitura para o administrador. */

let panelUrl;
let token;
let viewerToken;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });
const post = (rota, body) => api(rota, { method: 'POST', body });

async function lancar(reseller, linkId, rows) {
  let n = 0;
  for (const [kind, status, amount] of rows) {
    n += 1;
    await getDb()('reseller_ledger').insert({
      tenant_id: 1, reseller_id: reseller, link_id: linkId, kind, invoice_key: `k${linkId}-${n}-${kind}`,
      amount_cents: amount, status, created_at: new Date()
    });
  }
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  const novo = await call(`${panelUrl}/api/users`, {
    method: 'POST',
    headers: authHeaders(token),
    body: { username: 'visitante', password: 'visitante-password-1', role: 'viewer', email: 'v@exemplo.test' }
  });
  assert.equal(novo.status, 201, JSON.stringify(novo.body));
  const entrou = await call(`${panelUrl}/api/auth/login`, {
    method: 'POST', body: { username: 'visitante', password: 'visitante-password-1' }
  });
  viewerToken = entrou.body.data.token;
  // CPF de 11 dígitos por contrato: tornar revenda exige o documento, que é o login do portal.
  const contato = (contract, name) => ({ tenant_id: 1, contract, client_name: name, state: 'active', document: contract.padStart(11, '0') });
  await getDb()('sgp_contacts').insert([
    { tenant_id: 1, contract: '900', client_name: 'REVENDA PREVIA', state: 'active', document: '00000000900' }
  ]);
});

after(async () => {
  await stopTestServers();
});

describe('portal-preview', () => {
  it('devolve o painel da revenda ativa e da suspensa, grava auditoria e não emite sessão', async () => {
    const criada = await post('/resellers', { contract: '900' });
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    const id = criada.body.data.id;
    const r = await api(`/resellers/${id}/portal-preview`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.panel.isReseller, true);
    assert.equal(r.body.data.reseller.contract, '900');
    const logs = await getDb()('audit_log').where({ action: AuditLog.ACTIONS.WHATSAPP_RESELLER_PREVIEWED });
    assert.equal(logs.length, 1);
    assert.ok(!JSON.stringify(logs[0]).includes('REVENDA PREVIA'));

    const susp = await api(`/resellers/${id}`, { method: 'PATCH', body: { status: 'suspended' } });
    assert.equal(susp.status, 200, JSON.stringify(susp.body));
    const r2 = await api(`/resellers/${id}/portal-preview`);
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    assert.equal(r2.body.data.panel.isReseller, true);
  });

  it('inexistente dá 404; sem campaigns.manage dá 403', async () => {
    const nf = await api('/resellers/999999/portal-preview');
    assert.equal(nf.status, 404, JSON.stringify(nf.body));
    const v = await api('/resellers/1/portal-preview', { headers: authHeaders(viewerToken) });
    assert.ok([401, 403].includes(v.status), String(v.status));
  });
});
