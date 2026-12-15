import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: Reseller } = await import('../src/models/Reseller.js');
const { default: ResellerLoginService } = await import('../src/services/resellerLoginService.js');

/**
 * O login da revenda: a busca parte do documento (não carrega todas as revendas
 * do provedor) e o limite por endereço não zera quando o documento muda.
 */
let panelUrl;
let portalUrl;
let token;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });
const entrar = (document, password) => call(`${portalUrl}/api/customer/reseller/login`, { method: 'POST', body: { document, password } });

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  const contato = (contract, name, document, extra = {}) => ({ tenant_id: 1, contract, client_name: name, state: 'active', document, ...extra });
  await getDb()('sgp_contacts').insert([
    contato('800', 'REVENDA UM', '123.456.789-09'),
    contato('801', 'REVENDA DOIS', '11222333000181'),
    contato(null, 'REVENDA EDITADA', '98765432100', { client_ref: 'cli-802' }),
    contato('803', 'FORA', '52998224725')
  ]);
  // (ficha sem contrato: é a que o operador edita no painel)
  // O operador trocou o documento da 802 na ficha do painel.
  await getDb()('sgp_clients').insert({
    tenant_id: 1, sgp_client_id: 'cli-802', name: 'REVENDA EDITADA',
    overrides: JSON.stringify({ document: { value: '390.533.447-05' } })
  });
});

after(async () => {
  await stopTestServers();
});

describe('ResellerLoginService.findByDocument', () => {
  it('acha pelo documento (com a edição do painel) sem listar todas as revendas', async () => {
    const senhas = {};
    const ficha = await getDb()('sgp_contacts').where({ client_ref: 'cli-802' }).first();
    for (const contract of ['800', '801', `c:${ficha.id}`]) {
      // eslint-disable-next-line no-await-in-loop
      const r = await api('/resellers', { method: 'POST', body: { contract } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      senhas[contract] = r.body.data.login.password;
    }
    const listar = Reseller.list;
    let listagens = 0;
    Reseller.list = async (...args) => { listagens += 1; return listar.apply(Reseller, args); };
    try {
      const um = await asTenant(() => ResellerLoginService.findByDocument('12345678909'));
      assert.equal(um?.contract, '800');
      const editada = await asTenant(() => ResellerLoginService.findByDocument('39053344705'));
      assert.equal(editada?.contract, `c:${ficha.id}`);
      // O documento antigo da ficha editada não vale mais.
      assert.equal(await asTenant(() => ResellerLoginService.findByDocument('98765432100')), null);
      assert.equal(await asTenant(() => ResellerLoginService.findByDocument('52998224725')), null);
      assert.equal(await asTenant(() => ResellerLoginService.findByDocument('00000000000')), null);
    } finally {
      Reseller.list = listar;
    }
    assert.equal(listagens, 0, 'a tentativa de login não carrega todas as revendas');
    assert.equal((await entrar('39053344705', senhas[`c:${ficha.id}`])).status, 200);
    assert.equal((await entrar('98765432100', senhas[`c:${ficha.id}`])).status, 401);
  });
});

describe('o limite por endereço do login da revenda', () => {
  it('trocar o documento a cada tentativa não renova o balde', async () => {
    let barrado = null;
    for (let i = 0; i < 60 && !barrado; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const r = await entrar(`1000000${String(i).padStart(4, '0')}`.slice(0, 11), 'ERRADA2345');
      if (r.status === 429) barrado = i;
    }
    assert.ok(barrado !== null, 'o endereço é barrado');
    assert.ok(barrado >= 30, `não cedo demais (barrado na ${barrado})`);
  });
});
