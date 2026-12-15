import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: Reseller } = await import('../src/models/Reseller.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');

/** Revendas: tornar revenda, padrões, ajustes, acerto (pay) e encerramento. */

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
    contato('800', 'REVENDA UM'), contato('801', 'REVENDA DOIS'), contato('802', 'REVENDA TRES'),
    contato('803', 'REVENDA QUATRO'), contato('804', 'REVENDA CINCO'), contato('805', 'REVENDA SEIS'),
    contato('806', 'REVENDA SETE'), contato('820', 'REVENDA A'), contato('821', 'REVENDA B'), contato('822', 'REVENDA C'), contato('810', 'CLIENTE X')
  ]);
});

after(async () => {
  await stopTestServers();
});

describe('padrões e tornar revenda', () => {
  it('sem padrões salvos, os de fábrica; PUT valida e salva', async () => {
    const r = await api('/resellers');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.defaults, { bonusCents: 5000, commissionBp: 500, windowMonths: 24, reminderTemplateId: null });
    assert.deepEqual(r.body.data.resellers, []);

    for (const body of [
      { bonusCents: -1, commissionBp: 500, windowMonths: 24 },
      { bonusCents: 1.5, commissionBp: 500, windowMonths: 24 },
      { bonusCents: 100, commissionBp: 10001, windowMonths: 24 },
      { bonusCents: 100, commissionBp: 500, windowMonths: 0 },
      { bonusCents: 100, commissionBp: 500, windowMonths: 61 },
      { bonusCents: '10', commissionBp: 500, windowMonths: 24 },
      // A coluna é inteira de 32 bits: acima do teto o banco daria 500.
      { bonusCents: Number.MAX_SAFE_INTEGER, commissionBp: 500, windowMonths: 24 },
      { bonusCents: 2 ** 31, commissionBp: 500, windowMonths: 24 },
      { bonusCents: 100_000_001, commissionBp: 500, windowMonths: 24 },
      { commissionBp: 500, windowMonths: 24 }
    ]) {
      const bad = await api('/resellers/defaults', { method: 'PUT', body });
      assert.equal(bad.status, 400, JSON.stringify(body));
    }
    const ok = await api('/resellers/defaults', {
      method: 'PUT', body: { bonusCents: 3000, commissionBp: 700, windowMonths: 12 }
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.data.defaults, { bonusCents: 3000, commissionBp: 700, windowMonths: 12, reminderTemplateId: null });
    const again = await api('/resellers');
    assert.deepEqual(again.body.data.defaults, { bonusCents: 3000, commissionBp: 700, windowMonths: 12, reminderTemplateId: null });
  });

  it('tornar revenda copia os padrões atuais; duas vezes dá 409; contrato inexistente 404', async () => {
    const r = await post('/resellers', { contract: '800' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.contract, '800');
    assert.equal(r.body.data.name, 'REVENDA UM');
    assert.equal(r.body.data.status, 'active');
    assert.equal(r.body.data.bonusCents, 3000);
    assert.equal(r.body.data.commissionBp, 700);
    assert.equal(r.body.data.windowMonths, 12);

    const dup = await post('/resellers', { contract: '800' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'already_reseller');

    const nope = await post('/resellers', { contract: '99999' });
    assert.equal(nope.status, 404);
    assert.equal(nope.body.code, 'contract_not_found');

    const vazio = await post('/resellers', {});
    assert.equal(vazio.status, 400);

    await api('/resellers/defaults', { method: 'PUT', body: { bonusCents: 1000, commissionBp: 100, windowMonths: 6 } });
    const outra = await post('/resellers', { contract: '801' });
    assert.equal(outra.status, 201);
    assert.equal(outra.body.data.bonusCents, 1000);
    assert.equal(outra.body.data.commissionBp, 100);
    assert.equal(outra.body.data.windowMonths, 6);
    // a primeira não mudou
    const lista = await api('/resellers');
    assert.equal(lista.body.data.resellers.find((x) => x.contract === '800').commissionBp, 700);
    assert.equal(lista.body.data.totals.resellers, 2);
  });
});

describe('ajustes, suspensão e encerramento', () => {
  it('PATCH de taxa não altera vínculo existente e valida; suspender e reativar libera retidos', async () => {
    const r = (await post('/resellers', { contract: '802' })).body.data;
    const link = await asTenant(() => Reseller.createLink({
      reseller_id: r.id, client_contract: '810', started_at: new Date(), ends_at: new Date('2036-01-01'),
      commission_bp: 100, bonus_cents: 1000, window_months: 6
    }));
    const p = await api(`/resellers/${r.id}`, { method: 'PATCH', body: { commissionBp: 900, bonusCents: 7777 } });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.data.commissionBp, 900);
    assert.equal(p.body.data.bonusCents, 7777);
    const l = await getDb()('reseller_links').where({ id: link.id }).first();
    assert.equal(l.commission_bp, 100);
    assert.equal(l.bonus_cents, 1000);

    for (const body of [{ commissionBp: 10001 }, { bonusCents: -5 }, { bonusCents: 2 ** 31 }, { bonusCents: Number.MAX_SAFE_INTEGER }, { windowMonths: 61 }, { status: 'foo' }]) {
      const bad = await api(`/resellers/${r.id}`, { method: 'PATCH', body });
      assert.equal(bad.status, 400, JSON.stringify(body));
    }

    await lancar(r.id, link.id, [['commission', 'held', 500]]);
    const s = await api(`/resellers/${r.id}`, { method: 'PATCH', body: { status: 'suspended' } });
    assert.equal(s.body.data.status, 'suspended');
    const held = await getDb()('reseller_ledger').where({ reseller_id: r.id, status: 'held' });
    assert.equal(held.length, 1);
    const a = await api(`/resellers/${r.id}`, { method: 'PATCH', body: { status: 'active' } });
    assert.equal(a.body.data.status, 'active');
    const accrued = await getDb()('reseller_ledger').where({ reseller_id: r.id, status: 'accrued' });
    assert.equal(accrued.length, 1);
  });

  it('DELETE encerra (reversível); id inexistente 404; auditoria gravada', async () => {
    const r = (await post('/resellers', { contract: '803' })).body.data;
    const d = await api(`/resellers/${r.id}`, { method: 'DELETE' });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.data.status, 'ended');
    const back = await api(`/resellers/${r.id}`, { method: 'PATCH', body: { status: 'active' } });
    assert.equal(back.body.data.status, 'active');
    assert.equal((await api('/resellers/999999', { method: 'DELETE' })).status, 404);
    assert.equal((await api('/resellers/999999', { method: 'PATCH', body: { status: 'active' } })).status, 404);
    assert.equal((await post('/resellers/999999/pay', { expectedCents: 0 })).status, 404);
    const logs = await getDb()('audit_log').where({ action: AuditLog.ACTIONS.WHATSAPP_RESELLER_ENDED });
    assert.ok(logs.length >= 1);
  });
});

describe('acerto', () => {
  it('paga só accrued (clawback abate), não toca held; lista soma devido e pago', async () => {
    const r = (await post('/resellers', { contract: '804' })).body.data;
    const link = await asTenant(() => Reseller.createLink({
      reseller_id: r.id, client_contract: '811', started_at: new Date(), ends_at: new Date('2036-01-01'),
      commission_bp: 100, bonus_cents: 0, window_months: 6
    }));
    await lancar(r.id, link.id, [
      ['commission', 'accrued', 1000], ['bonus', 'accrued', 5000], ['clawback', 'accrued', -400],
      ['commission', 'held', 700], ['clawback', 'held', -300], ['commission', 'reversed', 900]
    ]);
    const antes = (await api('/resellers')).body.data.resellers.find((x) => x.id === r.id);
    assert.equal(antes.dueCents, 5600);
    assert.equal(antes.paidCents, 0);
    assert.equal(antes.linkCount, 1);

    const p = await post(`/resellers/${r.id}/pay`, { expectedCents: 5600 });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.data.paidCents, 5600);
    const rows = await getDb()('reseller_ledger').where({ reseller_id: r.id }).orderBy('id');
    assert.deepEqual(rows.map((x) => x.status), ['paid', 'paid', 'paid', 'held', 'held', 'reversed']);
    assert.equal(rows[0].paid_by, 'operator');
    assert.ok(rows[0].paid_at);

    const depois = (await api('/resellers')).body.data.resellers.find((x) => x.id === r.id);
    assert.equal(depois.dueCents, 0);
    assert.equal(depois.paidCents, 5600);
    const again = await post(`/resellers/${r.id}/pay`, { expectedCents: 0 });
    assert.equal(again.body.data.paidCents, 0);
  });

  it('saldo líquido negativo: 409 negative_balance e nada é pago', async () => {
    const r = (await post('/resellers', { contract: '805' })).body.data;
    const link = await asTenant(() => Reseller.createLink({
      reseller_id: r.id, client_contract: '812', started_at: new Date(), ends_at: new Date('2036-01-01'),
      commission_bp: 100, bonus_cents: 0, window_months: 6
    }));
    await lancar(r.id, link.id, [['commission', 'accrued', 200], ['clawback', 'accrued', -900]]);
    const p = await post(`/resellers/${r.id}/pay`, { expectedCents: -700 });
    assert.equal(p.status, 409);
    assert.equal(p.body.code, 'negative_balance');
    const rows = await getDb()('reseller_ledger').where({ reseller_id: r.id });
    assert.ok(rows.every((x) => x.status === 'accrued'));
  });
});

describe('acerto com valor conferido', () => {
  it('sem expectedCents inteiro: 400 e nada é pago', async () => {
    const r = (await post('/resellers', { contract: '820' })).body.data;
    const link = await asTenant(() => Reseller.createLink({
      reseller_id: r.id, client_contract: '813', started_at: new Date(), ends_at: new Date('2036-01-01'),
      commission_bp: 100, bonus_cents: 0, window_months: 6
    }));
    await lancar(r.id, link.id, [['commission', 'accrued', 1000]]);
    for (const body of [undefined, {}, { expectedCents: '1000' }, { expectedCents: 10.5 }]) {
      // eslint-disable-next-line no-await-in-loop
      const p = await post(`/resellers/${r.id}/pay`, body);
      assert.equal(p.status, 400, JSON.stringify(body));
      assert.equal(p.body.code, 'expected_required');
    }
    const rows = await getDb()('reseller_ledger').where({ reseller_id: r.id });
    assert.ok(rows.every((x) => x.status === 'accrued'));
  });

  it('o devido mudou depois que o operador viu o valor: 409 amount_changed com o valor atual e nada muda', async () => {
    const r = (await post('/resellers', { contract: '821' })).body.data;
    const link = await asTenant(() => Reseller.createLink({
      reseller_id: r.id, client_contract: '814', started_at: new Date(), ends_at: new Date('2036-01-01'),
      commission_bp: 100, bonus_cents: 0, window_months: 6
    }));
    await lancar(r.id, link.id, [['commission', 'accrued', 1000]]);
    const visto = (await api('/resellers')).body.data.resellers.find((x) => x.id === r.id).dueCents;
    assert.equal(visto, 1000);
    // Uma comissão nova entra (ou um estorno sai) entre a leitura e o clique.
    await getDb()('reseller_ledger').insert({
      tenant_id: 1, reseller_id: r.id, link_id: link.id, kind: 'commission', invoice_key: 'nova',
      amount_cents: 250, status: 'accrued', created_at: new Date()
    });
    const p = await post(`/resellers/${r.id}/pay`, { expectedCents: visto });
    assert.equal(p.status, 409, JSON.stringify(p.body));
    assert.equal(p.body.code, 'amount_changed');
    assert.equal(p.body.dueCents, 1250);
    const rows = await getDb()('reseller_ledger').where({ reseller_id: r.id });
    assert.ok(rows.every((x) => x.status === 'accrued' && !x.paid_at));
    // Com o valor novo, paga.
    const ok = await post(`/resellers/${r.id}/pay`, { expectedCents: 1250 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.paidCents, 1250);
  });

  it('dois acertos simultâneos com o mesmo valor: um paga, o outro não paga nada', async () => {
    const r = (await post('/resellers', { contract: '822' })).body.data;
    const link = await asTenant(() => Reseller.createLink({
      reseller_id: r.id, client_contract: '815', started_at: new Date(), ends_at: new Date('2036-01-01'),
      commission_bp: 100, bonus_cents: 0, window_months: 6
    }));
    await lancar(r.id, link.id, [['commission', 'accrued', 700], ['bonus', 'accrued', 300]]);
    const [a, b] = await Promise.all([
      post(`/resellers/${r.id}/pay`, { expectedCents: 1000 }),
      post(`/resellers/${r.id}/pay`, { expectedCents: 1000 })
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409].sort());
    const paid = [a, b].find((x) => x.status === 200);
    assert.equal(paid.body.data.paidCents, 1000);
    const rows = await getDb()('reseller_ledger').where({ reseller_id: r.id });
    assert.ok(rows.every((x) => x.status === 'paid'));
  });
});

describe('permissão', () => {
  it('quem não tem gestão recebe 403 nas escritas; leitura permitida ao visitante só se tiver leitura', async () => {
    const h = { headers: authHeaders(viewerToken) };
    const w = await call(`${panelUrl}/api/whatsapp/resellers`, { ...h, method: 'POST', body: { contract: '806' } });
    assert.equal(w.status, 403);
    const d = await call(`${panelUrl}/api/whatsapp/resellers/defaults`, {
      ...h, method: 'PUT', body: { bonusCents: 1, commissionBp: 1, windowMonths: 1 }
    });
    assert.equal(d.status, 403);
    const p = await call(`${panelUrl}/api/whatsapp/resellers/1/pay`, { ...h, method: 'POST' });
    assert.equal(p.status, 403);
    assert.equal((await call(`${panelUrl}/api/whatsapp/resellers`, h)).status, 403);
  });
});
