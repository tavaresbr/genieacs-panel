import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

/** "Indicações em andamento" do painel da revenda: só as dela, ainda sem cliente, sem dados sensíveis. */

let panelUrl;
let token;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });

const indicacao = (referrer, name, status, extra = {}) => ({
  tenant_id: 1, referrer_contract: referrer, name, phone_e164: '5511999990000', status, note: 'nota interna',
  created_at: new Date(), updated_at: new Date(), ...extra
});

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await getDb()('sgp_contacts').insert([
    { tenant_id: 1, contract: '910', client_name: 'REVENDA PENDENTE', state: 'active', document: '00000000910' }
  ]);
});

after(async () => {
  await stopTestServers();
});

describe('indicações em andamento da revenda', () => {
  it('lista só as novas e em contato da própria revenda, só com primeiro nome e situação', async () => {
    const criada = await api('/resellers', { method: 'POST', body: { contract: '910' } });
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    await getDb()('customer_referrals').insert([
      indicacao('910', 'MARIA APARECIDA SOUZA', 'new'),
      indicacao('910', 'JOSE LIMA', 'contacted'),
      indicacao('910', 'JA CLIENTE', 'won', { confirmed_at: new Date(), contract: '555' }),
      indicacao('910', 'PERDIDO', 'lost'),
      indicacao('777', 'DE OUTRO', 'new'),
      indicacao('910', 'CONFIRMADA MAS NOVA', 'new', { confirmed_at: new Date() })
    ]);
    await getDb()('customer_referrals').insert(
      Array.from({ length: 52 }, (_, i) => indicacao('910', `EXTRA ${i}`, 'new'))
    );
    const r = await api(`/resellers/${criada.body.data.id}/portal-preview`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { pending, summary } = r.body.data.panel;
    assert.equal(summary.pendingCount, 54);
    assert.equal(pending.length, 50);
    assert.ok(!pending.some((p) => p.name.startsWith('Confirmada')));
    assert.ok(!pending.some((p) => p.name.startsWith('Perdido') || p.name.startsWith('Ja')));
    const texto = JSON.stringify(pending);
    for (const proibido of ['5511999990000', 'nota interna', 'MARIA APARECIDA', '555', 'De outro']) {
      assert.ok(!texto.includes(proibido), proibido);
    }
  });
});
