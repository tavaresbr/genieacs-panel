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
const { default: DeviceService } = await import('../src/services/deviceService.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaSendService } = await import('../src/services/waSendService.js');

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
  const customerId = `CSG-${chave.toUpperCase().padEnd(7, 'X')}-${'77777'.slice(0, 6 - String(n).length)}${n}`;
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
  await conta('sonda', 21, { contract: '8010', document: '12012012012' });
  await conta('hol', 22, { contract: '8011', document: '14014014014' });
  await conta('chg', 23, { contract: '8012', document: '13013013013' });
  await conta('lim', 24, { contract: '8013', document: '15015015015' });
  await conta('otp', 25, { contract: '8014', document: '16016016016' });
  await getDb()('sgp_clients').insert({
    tenant_id: 1, sgp_client_id: 'c-trv', document: '71271271271', name: 'TRAVA', emails: JSON.stringify([{ email: 'trava@exemplo.com' }])
  });
  await getDb()('sgp_clients').insert({
    tenant_id: 1, sgp_client_id: 'c-sonda', document: '12012012012', name: 'SONDA', emails: JSON.stringify([{ email: 'sonda@exemplo.com' }])
  });

  for (const name of ['getConfig', 'isReady', 'resolveDeviceContract', 'listInvoices', 'requestTrustUnlock']) original[name] = SgpService[name];
  original.getCustomerPortalOverview = DeviceService.getCustomerPortalOverview;
  SgpService.getConfig = async () => ({ portalBilling: true, portalUnlock: true });
  SgpService.isReady = () => true;
  SgpService.resolveDeviceContract = async (deviceId) => ({ link: { contract: deviceId === 'lock-device-1' ? '8001' : '8002', plan: '500 Mega', document: '31231231231', client_name: 'FULANO DA SILVA', login: 'pppoe-fulano', status: 'active', status_label: 'Ativo' } });
  SgpService.listInvoices = async () => ({ invoices: [{ ...FATURA }] });
  SgpService.requestTrustUnlock = async () => { unlockCalls += 1; return { message: 'ok' }; };
});

after(async () => {
  const { getCustomerPortalOverview, ...sgp } = original;
  Object.assign(SgpService, sgp);
  DeviceService.getCustomerPortalOverview = getCustomerPortalOverview;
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
    const { cookie } = await sessaoDireta('pro', { initial: true });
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
    const { cookie } = await sessaoDireta('pro', { initial: true });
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
    const { cookie } = await sessaoDireta('pro', { initial: true });
    const pago = await api('/billing/paid', cookie);
    assert.equal(pago.status, 200);
    assert.equal((await api('/session', cookie)).status, 200);
  });

  it('com a senha própria nada disso é bloqueado', async () => {
    // Nem a marca na conta restringe: a restrição vem do cookie.
    await getDb()('customer_accounts').where({ id: accounts.pro.id }).update({ initial_password_off: false, initial_password_used: true });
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
async function sessaoDireta(chave, { initial = false } = {}) {
  const { signPortalSession } = await import('../src/middleware/portalAuth.js');
  const row = await getDb()('customer_accounts').where({ id: accounts[chave].id }).first();
  return { cookie: `skygp_portal_session=${signPortalSession(row, { initial })}` };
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
  const errado = '00000';

  it('palpites por CPF/e-mail não travam o login por ID nem a reconfirmação dentro da sessão', async () => {
    for (let i = 0; i < 5; i += 1) assert.equal((await entrar({ identifier: '71271271271', password: errado })).status, 401);
    for (let i = 0; i < 5; i += 1) assert.equal((await entrar({ identifier: 'trava@exemplo.com', password: errado })).status, 401);
    // O teto por conta (somando os identificadores) já foi gasto: nem a senha certa por e-mail entra...
    const email = await entrar({ identifier: 'trava@exemplo.com', password: '71271' });
    assert.notEqual(email.status, 200);
    assert.equal(cookieDe(email.response), undefined);
    // ...mas o titular segue entrando por ID, e reconfirma a senha na sessão.
    const porId = await entrar({ customerId: accounts.trv.customerId, password: accounts.trv.password });
    assert.equal(porId.status, 200, JSON.stringify(porId.body));
    const revelar = await api('/wifi/1/password', cookieDe(porId.response), { method: 'POST', body: { password: accounts.trv.password } });
    assert.equal(revelar.status, 404, JSON.stringify(revelar.body));
    assert.equal(revelar.body.code, 'wifi_password_not_saved');
  });

  it('e-mail digitado responde igual com a conta travada ou não: sem oráculo de enumeração', async () => {
    const desconhecido = await entrar({ identifier: 'naoexiste@exemplo.com', password: errado });
    assert.equal(desconhecido.status, 401);
    for (let i = 0; i < 5; i += 1) assert.equal((await entrar({ identifier: '12012012012', password: errado })).status, 401);
    for (let i = 0; i < 5; i += 1) assert.equal((await entrar({ identifier: 'sonda@exemplo.com', password: errado })).status, 401);
    // A conta resolvida está travada; o e-mail digitado tem só 5 falhas próprias.
    const certa = await entrar({ identifier: 'sonda@exemplo.com', password: '12012' });
    assert.equal(certa.status, 401, 'a senha certa também é recusada, como senha errada');
    assert.equal(cookieDe(certa.response), undefined);
    assert.equal(certa.body.code, desconhecido.body.code);
    assert.equal(certa.body.message, desconhecido.body.message);
    // Cada sondagem soma falha no e-mail DIGITADO: 5 + 5 = 10, e só então o próprio sujeito trava (429).
    for (let i = 0; i < 4; i += 1) {
      const r = await entrar({ identifier: 'sonda@exemplo.com', password: errado });
      assert.equal(r.status, 401);
      assert.equal(r.body.code, desconhecido.body.code);
    }
    const propria = await entrar({ identifier: 'sonda@exemplo.com', password: errado });
    assert.equal(propria.status, 429);
    assert.equal(propria.body.code, 'account_locked');
    // O titular segue entrando por ID.
    assert.equal((await entrar({ customerId: accounts.sonda.customerId, password: accounts.sonda.password })).status, 200);
  });

  it('identificador desconhecido trava o próprio sujeito e responde como o conhecido', async () => {
    const respostas = [];
    for (let i = 0; i < 12; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- a ordem importa para a contagem
      respostas.push(await entrar({ identifier: '00000000191', password: '00000' }));
    }
    assert.equal(respostas[0].status, 401);
    assert.equal(respostas[11].status, 429);
    const errada = await entrar({ identifier: '31231231231', password: '99999' });
    const inexistente = await entrar({ identifier: '99999999999', password: '99999' });
    assert.equal(errada.status, inexistente.status);
    assert.equal(errada.body.code, inexistente.body.code);
    assert.equal(errada.body.message, inexistente.body.message);
  });
});

describe('a restrição da senha inicial é da sessão, não da conta', () => {
  const channelFor = PortalTwoFactorService.channelFor;
  after(() => { PortalTwoFactorService.channelFor = channelFor; });

  it('um terceiro entrar com o CPF não rebaixa a sessão do titular', async () => {
    const titular = await entrar({ customerId: accounts.hol.customerId, password: accounts.hol.password });
    assert.equal(titular.status, 200, JSON.stringify(titular.body));
    const cookieTitular = cookieDe(titular.response);
    const cookieTerceiro = await entrarInicial('hol');
    const marca = await getDb()('customer_accounts').where({ id: accounts.hol.id }).first();
    assert.equal(Boolean(marca.initial_password_used), true, 'a conta guarda que a senha inicial foi usada');

    assert.equal((await api('/session', cookieTitular)).body.data.initialPassword, false);
    assert.equal((await api('/session', cookieTerceiro)).body.data.initialPassword, true);
    const doTitular = await api('/billing', cookieTitular);
    assert.equal(doTitular.body.data.paymentLocked, false);
    assert.equal(doTitular.body.data.invoices[0].pix, FATURA.pix);
    const antes = unlockCalls;
    assert.equal((await api('/billing/trust-unlock', cookieTitular, { method: 'POST' })).status, 200);
    assert.equal(unlockCalls, antes + 1);
    const doTerceiro = await api('/billing', cookieTerceiro);
    assert.equal(doTerceiro.body.data.paymentLocked, true);
    assert.equal(doTerceiro.body.data.invoices[0].pix, undefined);
    assert.equal((await api('/billing/trust-unlock', cookieTerceiro, { method: 'POST' })).status, 403);
    // O titular que entra por CPF/e-mail com a senha dele também não é restrito.
    const porCpf = await entrar({ identifier: '14014014014', password: accounts.hol.password });
    assert.equal(porCpf.status, 200);
    assert.equal(porCpf.body.data.initialPassword, false);
    assert.equal((await api('/session', cookieDe(porCpf.response))).body.data.initialPassword, false);
  });

  it('criar a própria senha emite cookie sem a restrição, sem entrar de novo', async () => {
    PortalTwoFactorService.channelFor = async () => ({ phone: '5593999990000', wa: { id: 1 } });
    const cookie = await entrarInicial('chg');
    assert.equal((await api('/billing', cookie)).body.data.paymentLocked, true);
    await asTenant(() => CustomerAccount.setOtp(accounts.chg.id, {
      hash: crypto.createHash('sha256').update('654321').digest('hex'), expiresAt: new Date(Date.now() + 60_000), sentAt: new Date()
    }));
    const troca = await api('/password', cookie, {
      method: 'POST', body: { currentPassword: '13013', newPassword: 'minha7senha8nova', twoFactorCode: '654321' }
    });
    assert.equal(troca.status, 200, JSON.stringify(troca.body));
    const novo = cookieDe(troca.response);
    assert.ok(novo && novo !== cookie, 'a resposta traz um cookie novo');
    assert.equal((await api('/session', novo)).body.data.initialPassword, false);
    const billing = await api('/billing', novo);
    assert.equal(billing.body.data.paymentLocked, false);
    assert.equal(billing.body.data.invoices[0].pix, FATURA.pix);
  });
});

describe('o que a sessão restrita enxerga', () => {
  const overviewOriginal = () => original.getCustomerPortalOverview;
  const visao = {
    status: 'online', lastInform: null, lastBoot: null, registered: null,
    ont: { manufacturer: 'ZTE', model: 'F670', serialNumber: 'ZTEGSERIAL001', hardwareVersion: null, softwareVersion: null, uptimeSeconds: 10 },
    optical: { rxPower: -20, temperature: 40 }, connectedDevices: 1, wifi: [],
    clients: [{ name: 'iPhone da Maria', connection: 'wifi', active: true }], generatedAt: new Date().toISOString()
  };
  before(() => { DeviceService.getCustomerPortalOverview = async () => structuredClone(visao); });
  after(() => { DeviceService.getCustomerPortalOverview = overviewOriginal(); });

  it('/referral/mine é recusado à sessão restrita e segue aberto à normal', async () => {
    const restrita = await sessaoDireta('hol', { initial: true });
    const r = await api('/referral/mine', restrita.cookie);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.code, 'own_password_required');
    const normal = await sessaoDireta('hol');
    assert.notEqual((await api('/referral/mine', normal.cookie)).status, 403);
  });

  it('/billing restrito leva o contrato mínimo: sem nome, documento nem login PPPoE', async () => {
    const restrita = await sessaoDireta('hol', { initial: true });
    const r = await api('/billing', restrita.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(Object.keys(r.body.data.contract).sort(), ['contract', 'plan', 'status', 'statusLabel']);
    const texto = JSON.stringify(r.body);
    for (const dado of ['FULANO', 'pppoe-fulano', '31231231231']) assert.ok(!texto.includes(dado), dado);
    const normal = await sessaoDireta('hol');
    const completo = await api('/billing', normal.cookie);
    assert.equal(completo.body.data.contract.clientName, 'FULANO DA SILVA');
    assert.equal(completo.body.data.contract.login, 'pppoe-fulano');
  });

  it('/overview restrito sem a lista de aparelhos nem o número de série', async () => {
    const restrita = await sessaoDireta('hol', { initial: true });
    const r = await api('/overview', restrita.cookie);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal('clients' in r.body.data, false);
    assert.equal(r.body.data.ont.serialNumber, null);
    assert.ok(!JSON.stringify(r.body).includes('ZTEGSERIAL001'));
    const normal = await sessaoDireta('hol');
    const completo = await api('/overview', normal.cookie);
    assert.equal(completo.body.data.clients.length, 1);
    assert.equal(completo.body.data.ont.serialNumber, 'ZTEGSERIAL001');
  });

  it('/outage e /tickets restritos não trazem dado, e abrir chamado é recusado', async () => {
    const restrita = await sessaoDireta('hol', { initial: true });
    const queda = await api('/outage', restrita.cookie);
    assert.equal(queda.status, 200);
    assert.deepEqual(queda.body.data, { active: false, incident: null });
    const lista = await api('/tickets', restrita.cookie);
    assert.equal(lista.status, 200);
    assert.deepEqual(lista.body.data.tickets, []);
    const abre = await api('/tickets', restrita.cookie, { method: 'POST', body: { subject: 'slow' } });
    assert.equal(abre.status, 403);
    assert.equal(abre.body.code, 'own_password_required');
  });
});

describe('orçamentos e códigos da sessão restrita', () => {
  const channelFor = PortalTwoFactorService.channelFor;
  const ensure = WaConversation.ensure;
  const enqueue = WaSendService.enqueue;
  after(() => {
    PortalTwoFactorService.channelFor = channelFor;
    WaConversation.ensure = ensure;
    WaSendService.enqueue = enqueue;
  });

  it('a sessão restrita esgota o próprio balde, não o do titular', async () => {
    PortalTwoFactorService.channelFor = async () => null;
    const restrita = await sessaoDireta('lim', { initial: true });
    const titular = await sessaoDireta('lim');
    // O teto é 3 por 15 min, ×10 no teste.
    let ultima;
    for (let i = 0; i < 31; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- a ordem importa para a contagem
      ultima = await api('/2fa/send', restrita.cookie, { method: 'POST' });
    }
    assert.equal(ultima.status, 429, 'a restrita bateu no teto do balde dela');
    const doTitular = await api('/2fa/send', titular.cookie, { method: 'POST' });
    assert.equal(doTitular.status, 200, JSON.stringify(doTitular.body));
  });

  it('tentativas do código são gastas num UPDATE condicional: em paralelo, no máximo 5', async () => {
    const hash = crypto.createHash('sha256').update('111111').digest('hex');
    await asTenant(() => CustomerAccount.setOtp(accounts.otp.id, { hash, expiresAt: new Date(Date.now() + 60_000), sentAt: new Date() }));
    const conta = await getDb()('customer_accounts').where({ id: accounts.otp.id }).first();
    const resultados = await asTenant(() => Promise.all(
      Array.from({ length: 20 }, () => PortalTwoFactorService.verify(conta, '000000'))
    ));
    assert.ok(resultados.filter((r) => r === 'invalid').length <= 5, JSON.stringify(resultados));
    // Nem o código certo vale depois do teto.
    await asTenant(() => CustomerAccount.setOtp(accounts.otp.id, { hash, expiresAt: new Date(Date.now() + 60_000), sentAt: new Date() }));
    const certos = await asTenant(() => Promise.all(
      Array.from({ length: 6 }, () => PortalTwoFactorService.verify(conta, '111111'))
    ));
    assert.equal(certos.filter((r) => r === 'ok').length, 1, 'uso único também sob corrida');
  });

  it('a sessão restrita não sobrescreve código válido e tem teto de códigos por dia', async () => {
    PortalTwoFactorService.channelFor = async () => ({ phone: '5593999990000', wa: { id: 1 } });
    WaConversation.ensure = async () => ({ id: 1 });
    let enviados = 0;
    WaSendService.enqueue = async () => { enviados += 1; };
    await getDb()('app_state').where('key', 'like', 'portal_otp_ini:%').del();
    const hash = crypto.createHash('sha256').update('222222').digest('hex');
    const base = Date.now();
    const ler = () => getDb()('customer_accounts').where({ id: accounts.otp.id }).first();
    await asTenant(() => CustomerAccount.setOtp(accounts.otp.id, { hash, expiresAt: new Date(base + 120_000), sentAt: new Date(base - 120_000) }));
    // Código do titular ainda válido: a restrita não o troca (e nada vai ao WhatsApp).
    const barrado = await asTenant(async () => PortalTwoFactorService.send(await ler(), base, { restricted: true }));
    assert.equal(barrado.status, 'throttled');
    assert.equal((await ler()).otp_hash, hash);
    assert.equal(enviados, 0);
    // Vencido, vale pedir: cinco por janela de 24 h, a sexta é recusada.
    const status = [];
    for (let i = 1; i <= 6; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- a ordem importa para a contagem
      status.push((await asTenant(async () => PortalTwoFactorService.send(await ler(), base + i * 10 * 60_000, { restricted: true }))).status);
    }
    assert.deepEqual(status, ['sent', 'sent', 'sent', 'sent', 'sent', 'capped']);
    assert.equal(enviados, 5);
    // A sessão normal não sofre o teto.
    const normal = await asTenant(async () => PortalTwoFactorService.send(await ler(), base + 7 * 10 * 60_000));
    assert.equal(normal.status, 'sent');
    // Passada a janela, a restrita volta a poder pedir.
    const depois = await asTenant(async () => PortalTwoFactorService.send(await ler(), base + 25 * 3_600_000, { restricted: true }));
    assert.equal(depois.status, 'sent');
  });
});
