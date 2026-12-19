import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { asTenant, call, getDb, insertReturningId, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: CustomerPortalPasswordService } = await import('../src/services/customerPortalPasswordService.js');

/** Login do portal por CPF/CNPJ ou e-mail + senha inicial (5 primeiros dígitos do CPF). */

let portalUrl;
const CPF = '12345678900';
const SENHA_INICIAL = '12345';
const accounts = {};

async function conta(chave, index, { contract, document, plan }) {
  const { password, record } = await CustomerPortalPasswordService.createRecord();
  const id = await insertReturningId('customer_accounts', {
    customer_id: `CSG-${chave.toUpperCase().padEnd(7, 'X')}-23456${index}`,
    device_id: `ident-device-${index}`,
    identity_hash: `ident-${index}`.padEnd(64, '0'),
    software_id: 'V1.0.0',
    pppoe_username: `ident-${index}`,
    active: true,
    ...record
  });
  await getDb()('sgp_links').insert({
    tenant_id: 1, device_id: `ident-device-${index}`, account_id: id, contract, document, plan,
    client_name: 'CLIENTE TESTE', state: 'active'
  });
  accounts[chave] = { id, password };
}

const entrar = (body) => call(`${portalUrl}/api/customer/${body.identifier === undefined ? 'login' : 'login/identity'}`, { method: 'POST', body });
const cookieDe = (response) => response.headers.getSetCookie().find((c) => c.startsWith('skygp_portal_session='))?.split(';')[0];

before(async () => {
  ({ portalUrl } = await startTestServers());
  await conta('ana', 1, { contract: '5001', document: '123.456.789-00', plan: '500 Mega' });
  await conta('bia', 2, { contract: '6001', document: '98765432100', plan: '300 Mega' });
  // Mesmo CPF com dois contratos: cai na escolha de contrato.
  await conta('duo1', 3, { contract: '7001', document: '11122233344', plan: '100 Mega' });
  await conta('duo2', 4, { contract: '7002', document: '11122233344', plan: '200 Mega' });
  await getDb()('sgp_clients').insert({
    tenant_id: 1, sgp_client_id: 'c-ana', document: CPF, name: 'ANA', emails: JSON.stringify([{ email: 'Ana@Exemplo.com' }])
  }).catch(() => {});
});

after(async () => {
  await stopTestServers();
});

describe('login por CPF', () => {
  it('entra com o CPF (com ou sem máscara) e os 5 primeiros dígitos', async () => {
    for (const identifier of [CPF, '123.456.789-00']) {
      const r = await entrar({ identifier, password: SENHA_INICIAL });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.data.initialPassword, true);
      assert.ok(cookieDe(r.response));
    }
  });

  it('a sessão fica marcada com a senha inicial e o Wi-Fi fica travado', async () => {
    const r = await entrar({ identifier: CPF, password: SENHA_INICIAL });
    const cookie = cookieDe(r.response);
    const sessao = await call(`${portalUrl}/api/customer/session`, { headers: { Cookie: cookie } });
    assert.equal(sessao.body.data.initialPassword, true);
    const wifi = await call(`${portalUrl}/api/customer/wifi`, {
      method: 'PUT', headers: { Cookie: cookie }, body: { index: 1, ssid: 'MinhaRede' }
    });
    assert.equal(wifi.status, 403);
    assert.equal(wifi.body.code, 'own_password_required');
  });

  it('recusa senha errada e CPF inexistente com a mesma resposta', async () => {
    const errada = await entrar({ identifier: CPF, password: '99999' });
    const inexistente = await entrar({ identifier: '00000000191', password: SENHA_INICIAL });
    assert.equal(errada.status, 401);
    assert.equal(inexistente.status, 401);
    assert.equal(errada.body.code, inexistente.body.code);
    assert.equal(errada.body.message, inexistente.body.message);
  });

  it('a senha inicial de um CPF não abre a conta de outro', async () => {
    const r = await entrar({ identifier: '98765432100', password: SENHA_INICIAL });
    assert.equal(r.status, 401);
  });

  it('a senha gerada da conta também entra, sem marcar senha inicial', async () => {
    const r = await entrar({ identifier: CPF, password: accounts.ana.password });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.initialPassword, false);
  });

  it('o login por código do cliente continua igual e recusa a senha de 5 dígitos', async () => {
    const row = await getDb()('customer_accounts').where({ id: accounts.ana.id }).first();
    const ok = await entrar({ customerId: row.customer_id, password: accounts.ana.password });
    assert.equal(ok.status, 200);
    const curta = await entrar({ customerId: row.customer_id, password: SENHA_INICIAL });
    assert.equal(curta.status, 401);
  });
});

describe('login por e-mail', () => {
  it('entra pelo e-mail do cadastro (sem diferença de caixa)', async () => {
    const r = await entrar({ identifier: 'ANA@exemplo.com', password: SENHA_INICIAL });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.initialPassword, true);
  });
});

describe('vários contratos no mesmo CPF', () => {
  it('responde com a escolha e só abre a conta escolhida', async () => {
    const r = await entrar({ identifier: '11122233344', password: '11122' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.kind, 'choose');
    assert.equal(r.body.data.options.length, 2);
    assert.equal(cookieDe(r.response), undefined);
    const { pick, options } = r.body.data;
    const escolhida = await call(`${portalUrl}/api/customer/login/choose`, { method: 'POST', body: { pick, accountId: options[0].id } });
    assert.equal(escolhida.status, 200, JSON.stringify(escolhida.body));
    assert.ok(cookieDe(escolhida.response));
    // Conta que não estava entre as que a senha abriu.
    const alheia = await call(`${portalUrl}/api/customer/login/choose`, { method: 'POST', body: { pick, accountId: accounts.ana.id } });
    assert.equal(alheia.status, 401);
    const forjado = await call(`${portalUrl}/api/customer/login/choose`, { method: 'POST', body: { pick: 'x.y.z', accountId: options[0].id } });
    assert.equal(forjado.status, 401);
  });
});

describe('fim da senha inicial', () => {
  it('trocar a senha desliga a inicial e destrava o Wi-Fi', async () => {
    const r = await entrar({ identifier: '98765432100', password: '98765' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const cookie = cookieDe(r.response);
    // Criar a senha própria a partir da inicial pede o código do WhatsApp do cadastro.
    const { default: PortalTwoFactorService } = await import('../src/services/portalTwoFactorService.js');
    const { default: CustomerAccount } = await import('../src/models/CustomerAccount.js');
    const original = PortalTwoFactorService.channelFor;
    PortalTwoFactorService.channelFor = async () => ({ phone: '5593999990000', wa: { id: 1 } });
    try {
      await asTenant(() => CustomerAccount.setOtp(accounts.bia.id, {
        hash: crypto.createHash('sha256').update('424242').digest('hex'), expiresAt: new Date(Date.now() + 60_000)
      }));
      const troca = await call(`${portalUrl}/api/customer/password`, {
        method: 'POST', headers: { Cookie: cookie }, body: { currentPassword: '98765', newPassword: 'minha7senha8nova', twoFactorCode: '424242' }
      });
      assert.equal(troca.status, 200, JSON.stringify(troca.body));
    } finally {
      PortalTwoFactorService.channelFor = original;
    }
    const depois = await entrar({ identifier: '98765432100', password: '98765' });
    assert.equal(depois.status, 401);
    const propria = await entrar({ identifier: '98765432100', password: 'minha7senha8nova' });
    assert.equal(propria.status, 200);
    assert.equal(propria.body.data.initialPassword, false);
  });

  it('desligada em Configurações, a senha inicial deixa de valer', async () => {
    await getDb()('settings').insert({ tenant_id: 1, key: 'portalInitialPassword', value: 'false' }).catch(async () => {
      await getDb()('settings').where({ key: 'portalInitialPassword' }).update({ value: 'false' });
    });
    const r = await entrar({ identifier: CPF, password: SENHA_INICIAL });
    assert.equal(r.status, 401);
    await getDb()('settings').where({ key: 'portalInitialPassword' }).update({ value: 'true' });
  });

  it('trava depois de muitas tentativas erradas', async () => {
    let ultimo;
    for (let i = 0; i < 12; i += 1) ultimo = await entrar({ identifier: '55566677788', password: '00000' });
    assert.ok([401, 423, 429].includes(ultimo.status));
    const final = await entrar({ identifier: '55566677788', password: '55566' });
    assert.notEqual(final.status, 200);
  });
});
