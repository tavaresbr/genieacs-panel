import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

/** A revenda troca a própria senha do portal (sessão de revenda, sem ONT). */
let panelUrl;
let portalUrl;
let token;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });
const portal = (rota, options = {}) => call(`${portalUrl}/api/customer${rota}`, options);
const cookieOf = (r) => r.response.headers.getSetCookie().find((e) => e.startsWith('skygp_portal_session=')).split(';')[0];
const entrar = (document, password) => portal('/reseller/login', { method: 'POST', body: { document, password } });
const trocar = (cookie, currentPassword, newPassword) => portal('/reseller/password', {
  method: 'POST', headers: { cookie }, body: { currentPassword, newPassword }
});

let senha;
let cookie;

before(async () => {
  ({ panelUrl, portalUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  await getDb()('sgp_contacts').insert([
    { tenant_id: 1, contract: '920', client_name: 'REVENDA SENHA', state: 'active', document: '12345678909' }
  ]);
  const criada = await api('/resellers', { method: 'POST', body: { contract: '920' } });
  assert.equal(criada.status, 201, JSON.stringify(criada.body));
  senha = criada.body.data.login.password;
  const login = await entrar('12345678909', senha);
  assert.equal(login.status, 200, JSON.stringify(login.body));
  cookie = cookieOf(login);
});

after(async () => {
  await stopTestServers();
});

describe('POST /api/customer/reseller/password', () => {
  it('sem sessão dá 401', async () => {
    const r = await portal('/reseller/password', { method: 'POST', body: { currentPassword: senha, newPassword: 'NovaSenhaForte77' } });
    assert.equal(r.status, 401);
  });

  it('recusa senha atual errada, nova fraca e nova igual à atual', async () => {
    const errada = await trocar(cookie, 'ERRADA12345', 'NovaSenhaForte77');
    assert.equal(errada.status, 401, JSON.stringify(errada.body));
    const curta = await trocar(cookie, senha, 'CURTA1');
    assert.equal(curta.status, 400);
    assert.equal(curta.body.code, 'invalid_new_password');
    const fraca = await trocar(cookie, senha, '12345678909');
    assert.equal(fraca.status, 400, JSON.stringify(fraca.body));
    const igual = await trocar(cookie, senha, senha);
    assert.equal(igual.status, 400, JSON.stringify(igual.body));
    assert.equal(igual.body.code, 'same_password');
  });

  it('troca: a senha antiga deixa de entrar, a nova entra, a sessão antiga cai e a do aparelho segue', async () => {
    const ok = await trocar(cookie, senha, 'NovaSenhaForte77');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const novoCookie = cookieOf(ok);
    assert.equal((await entrar('12345678909', senha)).status, 401);
    assert.equal((await entrar('12345678909', 'NOVASENHAFORTE77')).status, 200);
    assert.equal((await portal('/reseller', { headers: { cookie } })).status, 401);
    assert.equal((await portal('/reseller', { headers: { cookie: novoCookie } })).status, 200);
    const row = await getDb()('reseller_accounts').where({ contract: '920' }).first();
    assert.ok(!JSON.stringify(row).includes('NOVASENHAFORTE77'));
    const logs = await getDb()('audit_log').where({ action: 'portal_reseller.credential_changed' });
    assert.equal(logs.length, 1);
    assert.ok(!JSON.stringify(logs[0]).includes('NOVASENHA'));
  });

  it('sessão de assinante (não revenda) leva 403', async () => {
    await getDb()('sgp_links').insert({
      tenant_id: 1, device_id: 'D-ASS', login: 'assinante.senha', contract: '921', client_name: 'ASSINANTE SENHA'
    });
    const { default: CustomerAccount } = await import('../src/models/CustomerAccount.js');
    const { signPortalSession } = await import('../src/middleware/portalAuth.js');
    const conta = await asTenant(() => CustomerAccount.create({
      customer_id: 'SKYASS01', device_id: 'D-ASS', password_hash: 'x', identity_hash: 'ass-1', software_id: 'SW-ASS', pppoe_username: 'assinante.senha'
    }));
    const assinante = `skygp_portal_session=${signPortalSession(conta)}`;
    const r = await trocar(assinante, 'QUALQUER123', 'NovaSenhaForte77');
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.code, 'reseller_only');
  });

  it('cadastro sem CPF/CNPJ: a trilha identifica a revenda pelo id, nunca "null"', async () => {
    const login = await entrar('12345678909', 'NOVASENHAFORTE77');
    const c = cookieOf(login);
    await getDb()('sgp_contacts').where({ contract: '920' }).update({ document: null });
    try {
      const ok = await trocar(c, 'NOVASENHAFORTE77', 'TerceiraSenha99X');
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const { id } = await getDb()('reseller_accounts').where({ contract: '920' }).first();
      const log = await getDb()('audit_log').where({ action: 'portal_reseller.credential_changed' }).orderBy('id', 'desc').first();
      assert.equal(log.actor_username, `reseller:#${id}`);
      // Volta a senha para o teste seguinte.
      const volta = await trocar(cookieOf(ok), 'TerceiraSenha99X', 'NovaSenhaForte77');
      assert.equal(volta.status, 200, JSON.stringify(volta.body));
    } finally {
      await getDb()('sgp_contacts').where({ contract: '920' }).update({ document: '12345678909' });
    }
  });

  it('trava a conta depois de várias senhas atuais erradas', async () => {
    const login = await entrar('12345678909', 'NOVASENHAFORTE77');
    const c = cookieOf(login);
    let ultimo;
    for (let i = 0; i < 12; i += 1) ultimo = await trocar(c, 'ERRADA12345', 'OutraSenhaForte88');
    assert.equal(ultimo.status, 429, JSON.stringify(ultimo.body));
  });
});
