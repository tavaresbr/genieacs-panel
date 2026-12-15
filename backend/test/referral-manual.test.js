import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

/**
 * O lançamento manual: o operador diz quem indicou um cliente que não veio
 * pelo link. Revenda gera vínculo com as taxas; cliente gera mensalidade devida.
 */

let panelUrl;
let token;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });
const manual = (contract, referrerContract) =>
  api('/referrals/manual', { method: 'POST', body: { contract, referrerContract } });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  const contato = (contract, name, extra = {}) => ({ tenant_id: 1, contract, client_name: name, state: 'active', ...extra });
  await getDb()('sgp_contacts').insert([
    contato('10', 'CLIENTE INDICADOR', { document: '11111111111' }),
    contato('20', 'ANTIGO UM', { contract_created_at: '2001-02-03', phone_e164: '5593991110001', document: '22222222222' }),
    contato('21', 'ANTIGO DOIS', { contract_created_at: '2001-02-03', document: '22222222222' }),
    contato('22', 'ANTIGO TRES', { contract_created_at: '2001-02-03' }),
    contato('23', 'ANTIGO QUATRO', { contract_created_at: '2001-02-03' }),
    contato('90', 'REVENDA MANUAL SA', { document: '33333333333' })
  ]);
  await getDb()('reseller_accounts').insert({
    tenant_id: 1, contract: '90', status: 'active', commission_bp: 1200, bonus_cents: 5000, window_months: 24
  });
});

after(async () => {
  await stopTestServers();
});

describe('indicação manual', () => {
  it('revenda: vincula o cliente antigo com as taxas da revenda, sem mensalidade grátis', async () => {
    const r = await manual('20', '90');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'won');
    assert.equal(r.body.data.contract, '20');
    assert.equal(r.body.data.rewardStatus, 'none');
    assert.ok(r.body.data.resellerId);
    const link = await getDb()('reseller_links').where({ client_contract: '20' }).first();
    assert.equal(link.commission_bp, 1200);
    assert.equal(link.bonus_cents, 5000);
    assert.equal(link.window_months, 24);
    const row = await getDb()('customer_referrals').where({ id: r.body.data.id }).first();
    assert.match(row.note, /^Lançada manualmente por operator/);
    assert.equal(row.confirmed_by, 'operator');
    assert.equal(row.phone_e164, '5593991110001');
  });

  it('cliente: a mensalidade grátis fica devida', async () => {
    const r = await manual('22', '10');
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.rewardStatus, 'due');
    assert.equal(r.body.data.resellerId, null);
    const row = await getDb()('customer_referrals').where({ id: r.body.data.id }).first();
    assert.equal(row.phone_e164, '');
  });

  it('já vinculado: 409 e nada fica pela metade', async () => {
    const antes = Number((await getDb()('customer_referrals').count({ n: '*' }).first()).n);
    const r = await manual('20', '10');
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'contract_already_linked');
    const depois = Number((await getDb()('customer_referrals').count({ n: '*' }).first()).n);
    assert.equal(depois, antes);
  });

  it('recusa a si mesmo, a mesma pessoa (CPF) e contratos que não existem', async () => {
    assert.equal((await manual('23', '23')).status, 400);
    const mesma = await manual('21', '20');
    assert.equal(mesma.status, 409, JSON.stringify(mesma.body));
    assert.equal(mesma.body.code, 'contract_same_person');
    assert.equal((await manual('9999', '10')).status, 404);
    assert.equal((await manual('23', '9999')).status, 404);
    assert.equal((await getDb()('customer_referrals').where({ contract: '21' })).length, 0);
    assert.equal((await getDb()('customer_referrals').where({ name: 'ANTIGO DOIS' })).length, 0, 'a linha criada é desfeita');
  });

  it('só texto: contratos em objeto ou lista não passam', async () => {
    const r = await api('/referrals/manual', { method: 'POST', body: { contract: { $ne: '' }, referrerContract: ['10'] } });
    assert.equal(r.status, 404, JSON.stringify(r.body));
  });

  it('exige a permissão de gestão e a trilha registra o lançamento', async () => {
    const semToken = await call(`${panelUrl}/api/whatsapp/referrals/manual`, {
      method: 'POST', body: { contract: '23', referrerContract: '10' }
    });
    assert.equal(semToken.status, 401);
    const trilha = await getDb()('audit_log').where({ action: 'whatsapp.referral_manual' });
    assert.ok(trilha.length >= 2);
  });
});

describe('buscar indicadores e quem indicou', () => {
  it('a busca traz as revendas primeiro, marcadas', async () => {
    const r = await api('/referrals/referrers?q=9');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const lista = r.body.data.referrers;
    assert.equal(lista[0].contract, '90');
    assert.equal(lista[0].reseller, true);
    const cliente = await api('/referrals/referrers?q=INDICADOR');
    assert.deepEqual(cliente.body.data.referrers, [{ contract: '10', name: 'CLIENTE INDICADOR', reseller: false }]);
  });

  it('by-contract devolve o indicador, o tipo e a marca de lançamento manual', async () => {
    const r = await api('/referrals/by-contract?contracts=20,22,23,xx');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const por = Object.fromEntries(r.body.data.referredBy.map((x) => [x.contract, x]));
    assert.equal(por['20'].referrerType, 'reseller');
    assert.equal(por['20'].referrerContract, '90');
    assert.equal(por['20'].manual, true);
    assert.equal(por['22'].referrerType, 'client');
    assert.equal(por['22'].rewardStatus, 'due');
    assert.equal(por['23'], undefined);
    assert.equal(r.body.data.referredBy.length, 2);
  });
});

describe('indicação confirmada não volta atrás, nem a nota forja o selo manual', () => {
  const patch = (id, body) => api(`/referrals/${id}`, { method: 'PATCH', body });

  it('PATCH de status numa indicação confirmada: 409 referral_locked e nada muda', async () => {
    const row = await getDb()('customer_referrals').where({ contract: '22' }).first();
    assert.ok(row?.confirmed_at);
    const r = await patch(row.id, { status: 'lost' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'referral_locked');
    const depois = await getDb()('customer_referrals').where({ id: row.id }).first();
    assert.equal(depois.status, row.status);
    assert.equal(depois.reward_status, row.reward_status);
    // Repetir o MESMO estado ou mexer só na nota continua valendo.
    assert.equal((await patch(row.id, { status: row.status })).status, 200);
  });

  it('a nota de uma indicação comum não pode imitar o selo de lançamento manual', async () => {
    const [id] = await getDb()('customer_referrals').insert({
      tenant_id: 1, referrer_contract: '10', referrer_name: 'CLIENTE INDICADOR', name: 'Indicado Comum', phone_e164: '5593991117777',
      status: 'new', created_at: new Date(), updated_at: new Date()
    }).returning('id').then((rows) => rows.map((r) => (typeof r === 'object' ? r.id : r)));
    const r = await patch(id, { note: 'Lançada manualmente por alguém' });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'invalid_note');
    assert.equal((await patch(id, { note: 'Ligar amanhã' })).status, 200);
  });

  it('o lançamento manual apaga só o que não confirmou: confirmada nunca é apagada', async () => {
    const { default: CustomerReferral } = await import('../src/models/CustomerReferral.js');
    const { asTenant } = await import('./helpers/harness.js');
    const row = await getDb()('customer_referrals').where({ contract: '22' }).first();
    assert.equal(await asTenant(() => CustomerReferral.deleteById(row.id)), 0);
    assert.ok(await getDb()('customer_referrals').where({ id: row.id }).first());
  });
});

describe('endereços do link de indicação deixam rastro', () => {
  it('base-url e link geral gravam auditoria, e o endereço longo é recusado', async () => {
    const put = (rota, body) => api(rota, { method: 'PUT', body });
    assert.equal((await put('/referrals/base-url', { baseUrl: 'https://portal.exemplo.test' })).status, 200);
    assert.equal((await put('/referrals/general-link', { generalLink: 'https://exemplo.test/indique' })).status, 200);
    const trilha = await getDb()('audit_log').where({ action: 'whatsapp.referral_link_config' });
    assert.ok(trilha.length >= 2);
    const longo = `https://exemplo.test/${'a'.repeat(250)}`;
    assert.equal((await put('/referrals/base-url', { baseUrl: longo })).status, 400);
  });
});
