import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: SgpService } = await import('../src/services/sgpService.js');
const { insertReturningId } = await import('../src/config/database.js');
const { default: ResellerCommissionService } = await import('../src/services/resellerCommissionService.js');

/**
 * Modalidade 1: confirmar o indicado (vira cliente, com contrato) e conceder a
 * mensalidade grátis; e, quando quem indicou é revenda ativa, o vínculo.
 */

let panelUrl;
let token;
const api = (rota, options = {}) => call(`${panelUrl}/api/whatsapp${rota}`, { headers: authHeaders(token), ...options });

let seq = 0;
async function indicar(referrerContract, extra = {}) {
  seq += 1;
  const id = await insertReturningId('customer_referrals', {
    tenant_id: 1,
    referrer_contract: referrerContract,
    name: `Indicado ${seq}`,
    phone_e164: `55939911${String(10000 + seq).slice(1)}`,
    status: 'new',
    created_at: new Date(),
    updated_at: new Date(),
    ...extra
  });
  return id;
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  const contato = (contract, name, createdAt = null) => ({
    tenant_id: 1, contract, client_name: name, state: 'active', contract_created_at: createdAt
  });
  await getDb()('sgp_contacts').insert([
    contato('100', 'CLIENTE INDICADOR'),
    contato('200', 'NOVO CLIENTE UM', '2999-01-01'),
    contato('201', 'NOVO CLIENTE DOIS', '2999-01-01'),
    contato('202', 'NOVO CLIENTE TRES'),
    contato('203', 'NOVO CLIENTE QUATRO', '2999-01-01'),
    contato('204', 'NOVO CLIENTE CINCO'),
    contato('205', 'NOVO CLIENTE SEIS'),
    contato('206', 'NOVO CLIENTE SETE'),
    contato('300', 'CLIENTE ANTIGO', '2001-02-03'),
    contato('900', 'REVENDA SA')
  ]);
});

after(async () => {
  await stopTestServers();
});

describe('buscar contrato', () => {
  it('acha por nome ou contrato, no máximo 20', async () => {
    const r = await api('/referrals/contracts?q=NOVO');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.contracts.map((c) => c.contract).sort(), ['200', '201', '202', '203', '204', '205', '206']);
    assert.equal(r.body.data.contracts[0].name.startsWith('NOVO'), true);
    const porContrato = await api('/referrals/contracts?q=900');
    assert.deepEqual(porContrato.body.data.contracts, [{ contract: '900', name: 'REVENDA SA' }]);
  });
});

describe('confirmar e conceder', () => {
  it('confirma com um contrato válido: ganhou, recompensa devida; conceder fecha', async () => {
    const id = await indicar('100');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '200' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'won');
    assert.equal(r.body.data.contract, '200');
    assert.equal(r.body.data.rewardStatus, 'due');
    assert.ok(r.body.data.confirmedAt);
    assert.equal(r.body.data.resellerId, null);
    const row = await getDb()('customer_referrals').where({ id }).first();
    assert.equal(row.confirmed_by, 'operator');

    const g = await api(`/referrals/${id}/grant`, { method: 'POST' });
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.equal(g.body.data.status, 'rewarded');
    assert.equal(g.body.data.rewardStatus, 'granted');
    assert.ok(g.body.data.grantedAt);

    const outraVez = await api(`/referrals/${id}/grant`, { method: 'POST' });
    assert.equal(outraVez.status, 409);
  });

  it('conceder sem confirmar é 409', async () => {
    const id = await indicar('100');
    const g = await api(`/referrals/${id}/grant`, { method: 'POST' });
    assert.equal(g.status, 409, JSON.stringify(g.body));
  });

  it('o contrato do próprio indicador é 400 contract_is_referrer', async () => {
    const id = await indicar('100');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '100' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'contract_is_referrer');
  });

  it('contrato criado antes da indicação é 409 contract_already_client', async () => {
    const id = await indicar('100');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '300' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'contract_already_client');
    assert.equal((await getDb()('customer_referrals').where({ id }).first()).status, 'new');
  });

  it('contrato que não existe é 404; sem data de criação não é recusado', async () => {
    const id = await indicar('100');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '404404' } });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, 'contract_not_found');
    const ok = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '202' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  it('o segundo confirm do mesmo indicado é 409 already_confirmed', async () => {
    const id = await indicar('100');
    assert.equal((await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '201' } })).status, 200);
    const again = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '203' } });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'already_confirmed');
  });

  it('outro indicado com um contrato já confirmado é 409 contract_already_linked', async () => {
    const outro = await indicar('100');
    const r = await api(`/referrals/${outro}/confirm`, { method: 'POST', body: { contract: '201' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'contract_already_linked');
  });
});

describe('indicador revenda', () => {
  it('cria o vínculo com as taxas da revenda e janela de 24 meses; sem mensalidade grátis', async () => {
    await getDb()('reseller_accounts').insert({
      tenant_id: 1, contract: '900', status: 'active', commission_bp: 1500, bonus_cents: 5000, window_months: 24
    });
    const id = await indicar('900');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '203' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'won');
    assert.equal(r.body.data.rewardStatus, 'none');
    assert.ok(r.body.data.resellerId);

    const link = await getDb()('reseller_links').where({ client_contract: '203' }).first();
    assert.equal(link.referral_id, id);
    assert.equal(link.commission_bp, 1500);
    assert.equal(link.bonus_cents, 5000);
    assert.equal(link.window_months, 24);
    const inicio = new Date(link.started_at);
    const fim = new Date(link.ends_at);
    assert.equal(fim.getUTCFullYear() * 12 + fim.getUTCMonth(), inicio.getUTCFullYear() * 12 + inicio.getUTCMonth() + 24);

    const g = await api(`/referrals/${id}/grant`, { method: 'POST' });
    assert.equal(g.status, 409, 'cliente de revenda não ganha a mensalidade grátis');
  });

  it('contrato já vinculado a uma revenda é 409 e não deixa indicação pela metade', async () => {
    const id = await indicar('900');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '203' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'contract_already_linked');
    const row = await getDb()('customer_referrals').where({ id }).first();
    assert.equal(row.status, 'new');
    assert.equal(row.confirmed_at, null);
  });
});

describe('a corrida pelo mesmo contrato', () => {
  it('duas indicações diferentes: a segunda é 409 e fica sem confirmar, sem recompensa', async () => {
    const a = await indicar('100');
    const b = await indicar('100');
    assert.equal((await api(`/referrals/${a}/confirm`, { method: 'POST', body: { contract: '204' } })).status, 200);
    const r = await api(`/referrals/${b}/confirm`, { method: 'POST', body: { contract: '204' } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'contract_already_linked');
    const row = await getDb()('customer_referrals').where({ id: b }).first();
    assert.equal(row.status, 'new');
    assert.equal(row.confirmed_at, null);
    assert.equal(row.reward_status, 'none');
  });

  it('as duas ao mesmo tempo: exatamente uma passa', async () => {
    const a = await indicar('100');
    const b = await indicar('100');
    const [x, y] = await Promise.all([a, b].map((id) => api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '205' } })));
    assert.deepEqual([x.status, y.status].sort(), [200, 409], JSON.stringify([x.body, y.body]));
    const due = await getDb()('customer_referrals').where({ contract: '205', reward_status: 'due' });
    assert.equal(due.length, 1);
  });
});

describe('o dia da indicação é o de Brasília', () => {
  it('indicada às 23h30 de Brasília (já dia seguinte em UTC), contrato criado nesse mesmo dia local é aceito', async () => {
    await getDb()('sgp_contacts').insert({
      tenant_id: 1, contract: '208', client_name: 'NOVO NOITE', state: 'active', contract_created_at: '2026-12-06'
    });
    const id = await indicar('100', { created_at: new Date('2026-12-07T02:30:00Z') });
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '208' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const antes = await indicar('100', { created_at: new Date('2026-12-07T02:30:00Z') });
    await getDb()('sgp_contacts').insert({
      tenant_id: 1, contract: '209', client_name: 'ANTIGO NOITE', state: 'active', contract_created_at: '2026-12-05'
    });
    const velho = await api(`/referrals/${antes}/confirm`, { method: 'POST', body: { contract: '209' } });
    assert.equal(velho.status, 409);
    assert.equal(velho.body.code, 'contract_already_client');
  });
});

describe('indicador com o mesmo CPF/CNPJ', () => {
  before(async () => {
    const c = (contract, name, document) => ({ tenant_id: 1, contract, client_name: name, state: 'active', document });
    await getDb()('sgp_contacts').insert([
      c('700', 'FULANO TITULAR', '123.456.789-09'),
      c('701', 'FULANO OUTRO CONTRATO', '12345678909'),
      c('702', 'CICLANO', '987.654.321-00'),
      c('703', 'SEM DOCUMENTO', null),
      c('704', 'INDICADOR SEM DOC', null),
      c('705', 'NOVO SEM DOC', null)
    ]);
  });

  it('outro contrato da mesma pessoa (documento igual, com ou sem máscara) é 409 e nada muda', async () => {
    const id = await indicar('700');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '701' } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'contract_same_person');
    const row = await getDb()('customer_referrals').where({ id }).first();
    assert.equal(row.status, 'new');
    assert.equal(row.confirmed_at, null);
    assert.equal((await getDb()('reseller_links').where({ client_contract: '701' })).length, 0);
  });

  it('documento diferente, ou vazio de um dos lados, confirma normalmente', async () => {
    const a = await indicar('700');
    assert.equal((await api(`/referrals/${a}/confirm`, { method: 'POST', body: { contract: '702' } })).status, 200);
    const b = await indicar('700');
    assert.equal((await api(`/referrals/${b}/confirm`, { method: 'POST', body: { contract: '703' } })).status, 200);
    const c = await indicar('704');
    assert.equal((await api(`/referrals/${c}/confirm`, { method: 'POST', body: { contract: '705' } })).status, 200);
  });
});

describe('PATCH /referrals/:id não confirma por fora', () => {
  it('status won/rewarded pelo PATCH é 409 use_confirm_flow; as outras transições seguem', async () => {
    const id = await indicar('100');
    for (const status of ['won', 'rewarded']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await api(`/referrals/${id}`, { method: 'PATCH', body: { status } });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.code, 'use_confirm_flow');
    }
    const row = await getDb()('customer_referrals').where({ id }).first();
    assert.equal(row.status, 'new');
    assert.equal(row.reward_status, 'none');
    for (const status of ['contacted', 'lost', 'new']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await api(`/referrals/${id}`, { method: 'PATCH', body: { status, note: 'obs' } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.data.status, status);
    }
  });

  it('uma indicação já ganha pode seguir ganha (nota) sem erro', async () => {
    const id = await indicar('100');
    await getDb()('customer_referrals').where({ id }).update({ status: 'won' });
    const r = await api(`/referrals/${id}`, { method: 'PATCH', body: { status: 'won', note: 'ok' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
});

describe('indicador com a revenda suspensa', () => {
  const listInvoicesReal = SgpService.listInvoices;
  const faturas = new Map();
  before(() => {
    SgpService.listInvoices = async ({ contract }) => ({ invoices: faturas.get(contract) ?? [], message: null });
  });
  after(() => { SgpService.listInvoices = listInvoicesReal; });

  it('o vínculo nasce, a mensalidade grátis não; bônus e comissão nascem retidos e a reativação os libera', async () => {
    await getDb()('reseller_accounts').insert({
      tenant_id: 1, contract: '901', status: 'suspended', commission_bp: 1000, bonus_cents: 100, window_months: 12
    });
    const { id: resellerId } = await getDb()('reseller_accounts').where({ contract: '901' }).first();
    const id = await indicar('901');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '206' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.rewardStatus, 'none');
    assert.equal(Number(r.body.data.resellerId), Number(resellerId));
    const link = await getDb()('reseller_links').where({ client_contract: '206' }).first();
    assert.equal(link.commission_bp, 1000);
    assert.equal((await api(`/referrals/${id}/grant`, { method: 'POST' })).status, 409, 'sem mensalidade grátis');

    faturas.set('206', [{
      id: 'D1', sgpId: '5001', description: 'Mensalidade 12/2026', amount: 100,
      dueDate: '2026-12-10', paidAt: new Date(Date.now() + 1000).toISOString(), paid: true
    }]);
    await asTenant(() => ResellerCommissionService.reconcileContract('206'));
    const retidos = await getDb()('reseller_ledger').where({ link_id: link.id }).orderBy('id');
    assert.deepEqual(retidos.map((x) => [x.kind, x.status, x.amount_cents]), [['commission', 'held', 1000], ['bonus', 'held', 100]]);

    const ativa = await api(`/resellers/${resellerId}`, { method: 'PATCH', body: { status: 'active' } });
    assert.equal(ativa.status, 200, JSON.stringify(ativa.body));
    const livres = await getDb()('reseller_ledger').where({ link_id: link.id }).orderBy('id');
    assert.deepEqual(livres.map((x) => x.status), ['accrued', 'accrued']);
  });

  it('revenda encerrada não vincula: a recompensa fica devida', async () => {
    await getDb()('reseller_accounts').insert({ tenant_id: 1, contract: '902', status: 'ended', commission_bp: 1000, bonus_cents: 100, window_months: 12 });
    await getDb()('sgp_contacts').insert({ tenant_id: 1, contract: '207', client_name: 'NOVO CLIENTE OITO', state: 'active' });
    const id = await indicar('902');
    const r = await api(`/referrals/${id}/confirm`, { method: 'POST', body: { contract: '207' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.rewardStatus, 'due');
    assert.equal(r.body.data.resellerId, null);
    assert.equal((await getDb()('reseller_links').where({ client_contract: '207' })).length, 0);
  });
});
