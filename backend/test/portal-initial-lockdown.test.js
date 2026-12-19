import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// O limitador por endereço do login por CPF usa um balde só por endereço (10 erros
// em 15 min): sobe o teto, só no teste, para ver a trava POR CONTA, que é o que se prova.
process.env.RATE_LIMIT_SCALE = '10';
const { asTenant, call, getDb, insertReturningId, startTestServers, stopTestServers } = await import('./helpers/harness.js');

const { default: CustomerPortalPasswordService } = await import('../src/services/customerPortalPasswordService.js');
const { default: PortalTwoFactorService } = await import('../src/services/portalTwoFactorService.js');
const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: CustomerAccount } = await import('../src/models/CustomerAccount.js');

/**
 * A sessão da senha inicial (CPF + 5 dígitos) só vê o básico: não troca a
 * senha sem um código do WhatsApp do cadastro, não recebe PIX/linha/link, não
 * faz desbloqueio, Messenger nem área de revenda; o passe de escolha de
 * contrato vale uma vez; a trava por conta soma os identificadores.
 */

let portalUrl;
const accounts = {};
const api = (path, cookie, options = {}) => call(`${portalUrl}/api/customer${path}`, {
  ...options,
  headers: { ...(cookie ? { Cookie: cookie } : {}), ...(options.headers || {}) }
});
const entrar = (body) => call(`${portalUrl}/api/customer/${body.identifier === undefined ? 'login' : 'login/identity'}`, { method: 'POST', body });
const cookieDe = (response) => response.headers.getSetCookie().find((c) => c.startsWith('skygp_portal_session='))?.split(';')[0];

async function conta(chave, n, { contract, document }) {
  const { password, record } = await CustomerPortalPasswordService.createRecord();
  const customerId = `CSG-${chave.toUpperCase().padEnd(7, 'X')}-77777${n}`;
  const id = await insertReturningId('customer_accounts', {
    customer_id: customerId,
    device_id: `lock-device-${n}`,
    identity_hash: `lock-${n}`.padEnd(64, '0'),
    software_id: 'V1.0.0',
    pppoe_username: `lock-${n}`,
    active: true,
    ...record
  });
  await getDb()('sgp_links').insert({
    tenant_id: 1, device_id: `lock-device-${n}`, account_id: id, contract, document, plan: '500 Mega', client_name: 'CLIENTE', state: 'active'
  });
  accounts[chave] = { id, password, customerId, document };
}

/** Entra com os 5 primeiros dígitos do documento. */
async function entrarInicial(chave) {
  const r = await entrar({ identifier: accounts[chave].document, password: accounts[chave].document.slice(0, 5) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.initialPassword, true);
  return cookieDe(r.response);
}

const FATURA = {
  id: '900001', sgpId: '1', description: 'Mensalidade', amount: 99.9, dueDate: '2030-01-10', paidAt: null, status: 'Em aberto', paid: false,
  pix: '00020126PIXSECRETO', digitableLine: '23793.38128 60000.000003 00000.000400 1 99990000009990', barcode: '23791999900000099903812860000000000000000400', link: 'https://boleto.exemplo.test/abc'
};
const original = {};
let unlockCalls = 0;

before(async () => {
  ({ portalUrl } = await startTestServers());
  await conta('ini', 1, { contract: '8001', document: '31231231231' });
  await conta('pro', 2, { contract: '8002', document: '41241241241' });
  // O contrato 2 do mesmo titular, para o passe de escolha.
  await conta('duo1', 3, { contract: '8003', document: '51251251251' });
  await conta('duo2', 4, { contract: '8004', document: '51251251251' });
  await conta('duo3', 5, { contract: '8005', document: '61261261261' });
  await conta('duo4', 6, { contract: '8006', document: '61261261261' });
  await conta('duo5', 8, { contract: '8008', document: '81281281281' });
  await conta('duo6', 9, { contract: '8009', document: '81281281281' });
  await conta('trv', 7, { contract: '8007', document: '71271271271' });
  await getDb()('sgp_clients').insert({
    tenant_id: 1, sgp_client_id: 'c-trv', document: '71271271271', name: 'TRAVA', emails: JSON.stringify([{ email: 'trava@exemplo.com' }])
  });

  for (const name of ['getConfig', 'isReady', 'resolveDeviceContract', 'listInvoices', 'requestTrustUnlock']) original[name] = SgpService[name];
  SgpService.getConfig = async () => ({ portalBilling: true, portalUnlock: true });
  SgpService.isReady = () => true;
  SgpService.resolveDeviceContract = async (deviceId) => ({ link: { contract: deviceId === 'lock-device-1' ? '8001' : '8002', plan: '500 Mega', document: '31231231231' } });
  SgpService.listInvoices = async () => ({ invoices: [{ ...FATURA }] });
  SgpService.requestTrustUnlock = async () => { unlockCalls += 1; return { message: 'ok' }; };
});

after(async () => {
  Object.assign(SgpService, original);
  await stopTestServers();
});

describe('sessão da senha inicial: criar a própria senha exige código', () => {
  const channelFor = PortalTwoFactorService.channelFor;
  const arm = (id, code) => asTenant(() => CustomerAccount.setOtp(id, {
    hash: crypto.createHash('sha256').update(code).digest('hex'), expiresAt: new Date(Date.now() + 60_000), sentAt: new Date()
  }));
  const trocar = (cookie, body = {}) => api('/password', cookie, {
    method: 'POST', body: { currentPassword: '31231', newPassword: 'minha7senha8nova', ...body }
  });
  after(() => { PortalTwoFactorService.channelFor = channelFor; });

  it('sem WhatsApp no cadastro recusa com mensagem clara e não troca a senha', async () => {
    PortalTwoFactorService.channelFor = async () => null;
    const cookie = await entrarInicial('ini');
    const r = await trocar(cookie);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.code, 'initial_no_channel');
    assert.ok(r.body.message && r.body.message.length > 20);
    const envio = await api('/2fa/send', cookie, { method: 'POST' });
    assert.equal(envio.status, 403);
    assert.equal(envio.body.code, 'initial_no_channel');
    const row = await getDb()('customer_accounts').where({ id: accounts.ini.id }).first();
    assert.equal(Boolean(row.initial_password_off), false);
  });

  it('com canal, pede o código mesmo com o 2FA do provedor desligado e só troca com o código certo', async () => {
    PortalTwoFactorService.channelFor = async () => ({ phone: '5593999990000', wa: { id: 1 } });
    const cookie = await entrarInicial('ini');
    const semCodigo = await trocar(cookie);
    assert.equal(semCodigo.status, 403);
    assert.equal(semCodigo.body.code, 'two_factor_required');
    await arm(accounts.ini.id, '123456');
    const errado = await trocar(cookie, { twoFactorCode: '000000' });
    assert.equal(errado.status, 403);
    assert.equal(errado.body.code, 'two_factor_invalid');
    const certo = await trocar(cookie, { twoFactorCode: '123456' });
    assert.equal(certo.status, 200, JSON.stringify(certo.body));
    const row = await getDb()('customer_accounts').where({ id: accounts.ini.id }).first();
    assert.equal(Boolean(row.initial_password_off), true);
    // A senha inicial deixou de valer.
    assert.equal((await entrar({ identifier: '31231231231', password: '31231' })).status, 401);
  });

  it('a senha própria (sem senha inicial em uso) troca a senha como antes, sem código', async () => {
    PortalTwoFactorService.channelFor = async () => null;
    const r = await entrar({ customerId: accounts.pro.customerId, password: accounts.pro.password });
    const cookie = cookieDe(r.response);
    const troca = await api('/password', cookie, {
      method: 'POST', body: { currentPassword: accounts.pro.password, newPassword: 'outra7senha8nova' }
    });
    assert.equal(troca.status, 200, JSON.stringify(troca.body));
  });
});

describe('sessão da senha inicial: só o básico', () => {
  it('a fatura vem sem PIX, linha, código de barras, link nem id do SGP, e sem desbloqueio', async () => {
    await getDb()('customer_accounts').where({ id: accounts.pro.id }).update({ initial_password_off: false, initial_password_used: true });
    const { cookie } = await sessaoDireta('pro');
    const r = await api('/billing', cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.paymentLocked, true);
    assert.equal(r.body.data.trustUnlockAvailable, false);
    assert.equal(r.body.data.invoices.length, 1);
    const [fatura] = r.body.data.invoices;
    assert.equal(fatura.amount, 99.9);
    assert.equal(fatura.dueDate, '2030-01-10');
    const texto = JSON.stringify(r.body);
    for (const segredo of ['PIXSECRETO', '23793.38128', '23791999900000', 'boleto.exemplo.test']) assert.ok(!texto.includes(segredo), segredo);
    for (const campo of ['pix', 'digitableLine', 'barcode', 'link', 'sgpId']) assert.equal(campo in fatura, false, campo);
  });

  it('desbloqueio, Messenger e revenda respondem 403 own_password_required', async () => {
    const { cookie } = await sessaoDireta('pro');
    const antes = unlockCalls;
    const checks = [
      api('/billing/trust-unlock', cookie, { method: 'POST' }),
      api('/messenger-link', cookie, { method: 'POST' }),
      api('/reseller', cookie),
      api('/reseller/remind', cookie, { method: 'POST', body: { linkId: 1 } })
    ];
    for (const r of await Promise.all(checks)) {
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.code, 'own_password_required');
    }
    assert.equal(unlockCalls, antes, 'o desbloqueio não pode chegar ao SGP');
  });

  it('o histórico pago (sem códigos) e a visão geral seguem abertos', async () => {
    const { cookie } = await sessaoDireta('pro');
    const pago = await api('/billing/paid', cookie);
    assert.equal(pago.status, 200);
    assert.equal((await api('/session', cookie)).status, 200);
  });

  it('com a senha própria nada disso é bloqueado', async () => {
    await getDb()('customer_accounts').where({ id: accounts.pro.id }).update({ initial_password_off: true, initial_password_used: false });
    const { cookie } = await sessaoDireta('pro');
    const billing = await api('/billing', cookie);
    assert.equal(billing.status, 200, JSON.stringify(billing.body));
    assert.equal(billing.body.data.paymentLocked, false);
    assert.equal(billing.body.data.trustUnlockAvailable, true);
    assert.equal(billing.body.data.invoices[0].pix, FATURA.pix);
    assert.equal(billing.body.data.invoices[0].link, FATURA.link);
    const antes = unlockCalls;
    assert.equal((await api('/billing/trust-unlock', cookie, { method: 'POST' })).status, 200);
    assert.equal(unlockCalls, antes + 1);
    assert.notEqual((await api('/messenger-link', cookie, { method: 'POST' })).body.code, 'own_password_required');
    assert.notEqual((await api('/reseller', cookie)).status, 403);
  });
});

/** Cookie de sessão de uma conta, assinado como o login assina (a conta fica como está no banco). */
async function sessaoDireta(chave) {
  const { signPortalSession } = await import('../src/middleware/portalAuth.js');
  const row = await getDb()('customer_accounts').where({ id: accounts[chave].id }).first();
  return { cookie: `skygp_portal_session=${signPortalSession(row)}` };
}

describe('passe de escolha de contrato', () => {
  const abrir = async (documento) => {
    const r = await entrar({ identifier: documento, password: documento.slice(0, 5) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.kind, 'choose');
    return r.body.data;
  };
  const escolher = (pick, accountId) => call(`${portalUrl}/api/customer/login/choose`, { method: 'POST', body: { pick, accountId } });

  it('vale uma vez só', async () => {
    const { pick, options } = await abrir('51251251251');
    const primeira = await escolher(pick, options[0].id);
    assert.equal(primeira.status, 200, JSON.stringify(primeira.body));
    const segunda = await escolher(pick, options[0].id);
    assert.equal(segunda.status, 401);
    // Nem para a outra conta que o mesmo passe listava.
    assert.equal((await escolher(pick, options[1].id)).status, 401);
    const marcas = await getDb()('app_state').where('key', 'like', 'portal_pick_used:%');
    assert.ok(marcas.length >= 1);
    assert.ok(marcas.every((m) => m.tenant_id === 1));
  });

  it('é recusado depois que a senha da conta foi redefinida', async () => {
    const { pick, options } = await abrir('61261261261');
    await asTenant(() => CustomerPortalPasswordService.reset(options[0].id));
    const r = await escolher(pick, options[0].id);
    assert.equal(r.status, 401);
    assert.equal(cookieDe(r.response), undefined);
  });

  it('é recusado depois que o titular saiu (sessão encerrada)', async () => {
    const { pick, options } = await abrir('81281281281');
    await asTenant(() => CustomerAccount.bumpSession(options[1].id));
    assert.equal((await escolher(pick, options[1].id)).status, 401);
  });

  it('limpa as marcas vencidas', async () => {
    const velha = `portal_pick_used:${crypto.randomUUID()}`;
    await getDb()('app_state').insert({ tenant_id: 1, key: velha, value: 'x', updated_at: new Date(Date.now() - 3_600_000) });
    const { pick, options } = await abrir('51251251251');
    assert.equal((await escolher(pick, options[0].id)).status, 200);
    assert.equal((await getDb()('app_state').where({ key: velha })).length, 0);
  });
});

describe('trava por conta no login por CPF/e-mail', () => {
  it('ID, CPF e e-mail da mesma conta dividem o mesmo orçamento', async () => {
    const errado = '00000';
    for (let i = 0; i < 5; i += 1) assert.equal((await entrar({ identifier: '71271271271', password: errado })).status, 401);
    for (let i = 0; i < 5; i += 1) assert.equal((await entrar({ identifier: 'trava@exemplo.com', password: errado })).status, 401);
    // Cada sujeito digitado só gastou 5 de 10, mas a conta já gastou 10.
    const cpf = await entrar({ identifier: '71271271271', password: errado });
    assert.equal(cpf.status, 429, JSON.stringify(cpf.body));
    assert.equal(cpf.body.code, 'account_locked');
    const email = await entrar({ identifier: 'trava@exemplo.com', password: '71271' });
    assert.equal(email.status, 429, 'a senha certa também fica travada');
    const porId = await entrar({ customerId: accounts.trv.customerId, password: accounts.trv.password });
    assert.equal(porId.status, 429);
  });

  it('identificador desconhecido responde como o conhecido, também depois da trava', async () => {
    const respostas = [];
    for (let i = 0; i < 12; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- a ordem importa para a contagem
      const r = await entrar({ identifier: '00000000191', password: '00000' });
      respostas.push(r);
    }
    assert.equal(respostas[0].status, 401);
    assert.equal(respostas[11].status, 429);
    const conhecida = await entrar({ identifier: '71271271271', password: '00000' });
    assert.equal(conhecida.status, respostas[11].status);
    assert.equal(conhecida.body.code, respostas[11].body.code);
    assert.equal(conhecida.body.message, respostas[11].body.message);
    // E fora da trava: conhecido e desconhecido têm o mesmo corpo de recusa.
    const errada = await entrar({ identifier: '31231231231', password: '99999' });
    const inexistente = await entrar({ identifier: '99999999999', password: '99999' });
    assert.equal(errada.status, inexistente.status);
    assert.equal(errada.body.code, inexistente.body.code);
    assert.equal(errada.body.message, inexistente.body.message);
  });
});
