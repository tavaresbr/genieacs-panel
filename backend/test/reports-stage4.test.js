import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { tinsert } = await import('../src/config/database.js');
const { receiptsReport, receiptsCsvRow, toCents } = await import('../src/services/reports/receiptsReport.js');
const { forecastReport, forecastCsvRow } = await import('../src/services/reports/forecastReport.js');

let panelUrl; let token; let alfa; let beta;
const TODAY = '2026-12-16';
const charge = (n, extra) => ({ asaas_id: `pay_${n}`, status: 'PENDING', billing_type: 'PIX', value_cents: 10000, due_date: '2026-12-20', deleted: false, ...extra });

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  const db = getDb();
  alfa = (await db('tenants').orderBy('id', 'asc').first()).id;
  await db('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
  beta = (await db('tenants').where({ slug: 'beta' }).first()).id;
  await runInTenant(alfa, async () => {
    await tinsert('asaas_charges', charge(1, { status: 'RECEIVED', payment_date: '2026-12-15', value_cents: 15000 }));
    await tinsert('asaas_charges', charge(2, { status: 'CONFIRMED', payment_date: '2026-12-15', billing_type: 'BOLETO', value_cents: 5000 }));
    await tinsert('asaas_charges', charge(3, { status: 'RECEIVED', payment_date: '2026-10-01' }));
    await tinsert('asaas_charges', charge(4, { status: 'RECEIVED', payment_date: '2026-12-14', deleted: true }));
    await tinsert('asaas_charges', charge(5, { status: 'OVERDUE', due_date: '2026-12-01', value_cents: 7000 }));
    await tinsert('asaas_charges', charge(6, { due_date: '2026-12-20', value_cents: 10000 }));
    await tinsert('asaas_charges', charge(7, { due_date: '2027-02-10', value_cents: 20000 }));
    await tinsert('asaas_charges', charge(8, { status: 'REFUNDED', payment_date: '2026-12-10' }));
  });
  const ev = (n, extra) => ({ dedupe_key: `ev-${n}`, source: 'webhook', type: 'payment_confirmed', status: 'ignored', contract: `c${n}`, occurred_at: new Date('2026-12-15T15:00:00Z'), received_at: new Date('2026-12-15T15:00:01Z'), payload: JSON.stringify({ valor: '89,90' }), ...extra });
  await runInTenant(alfa, async () => {
    await tinsert('sgp_events', ev(1));
    await tinsert('sgp_events', ev(2, { contract: 'c1', dedupe_key: 'ev-2' })); // mesmo contrato, dia e valor: o mesmo pagamento
    await tinsert('sgp_events', ev(3, { occurred_at: new Date('2026-12-14T15:00:00Z'), payload: JSON.stringify({ dados: { valor_pago: 120.5 } }) }));
    await tinsert('sgp_events', ev(4, { occurred_at: new Date('2026-12-13T15:00:00Z'), payload: '{}' }));
    await tinsert('sgp_events', ev(5, { occurred_at: new Date('2026-09-01T15:00:00Z'), received_at: new Date('2026-09-01T15:00:00Z') }));
    await tinsert('sgp_events', ev(6, { type: 'blocked' }));
  });
  await runInTenant(beta, () => tinsert('sgp_events', ev(7)));
  await runInTenant(beta, () => tinsert('asaas_charges', charge(9, { status: 'RECEIVED', payment_date: '2026-12-15' })));
});
after(async () => { await stopTestServers(); });

describe('receiptsReport', () => {
  it('soma só o pago na janela, por dia e por forma, sem removidas nem estornadas nem de outro provedor', async () => {
    const r = await runInTenant(alfa, () => receiptsReport({ days: 30, today: TODAY }));
    assert.equal(r.summary.count, 2);
    assert.equal(r.summary.totalCents, 20000);
    assert.equal(r.summary.avgCents, 10000);
    assert.equal(r.summary.firstPayment, '2026-10-01');
    assert.deepEqual(r.summary.byType, [{ type: 'PIX', cents: 15000 }, { type: 'BOLETO', cents: 5000 }]);
    assert.deepEqual(r.summary.sgp, { count: 3, withAmount: 2, totalCents: 8990 + 12050, coveredSince: '2026-09-17', partial: false });
    assert.equal(r.summary.truncated, false);
    assert.deepEqual(r.rows.map((x) => [x.date, x.count, x.totalCents, x.sgpCount, x.sgpTotalCents]), [
      ['2026-12-15', 2, 20000, 1, 8990], ['2026-12-14', 0, 0, 1, 12050], ['2026-12-13', 0, 0, 1, 0]
    ]);
    assert.equal(receiptsCsvRow(r.rows[0]).sgpTotalText, '89,90');
    const longa = await runInTenant(alfa, () => receiptsReport({ days: 120, today: TODAY }));
    assert.equal(longa.summary.count, 3);
  });
});

describe('toCents', () => {
  it('lê valor em texto brasileiro, em texto simples e em número', () => {
    assert.equal(toCents('1.234,56'), 123456);
    assert.equal(toCents('89.90'), 8990);
    assert.equal(toCents(12.5), 1250);
    assert.equal(toCents('R$ 10,00'), 1000);
    assert.equal(toCents('abc'), null);
    assert.equal(toCents(-3), null);
  });
});

describe('forecastReport', () => {
  it('em aberto por mês de vencimento, com o vencido à parte', async () => {
    const r = await runInTenant(alfa, () => forecastReport({ today: TODAY }));
    assert.equal(r.summary.count, 3);
    assert.equal(r.summary.totalCents, 37000);
    assert.equal(r.summary.overdueCents, 7000);
    assert.equal(r.summary.next30Cents, 10000);
    assert.deepEqual(r.rows.map((x) => [x.month, x.count, x.totalCents]),
      [['overdue', 1, 7000], ['2026-12', 1, 10000], ['2027-02', 1, 20000]]);
    assert.equal(forecastCsvRow(r.rows[0]).month, 'Vencido');
    assert.equal(forecastCsvRow(r.rows[0]).totalText, '70,00');
  });

  it('conta os contratos do SGP com fatura em aberto, sem valor, no mês da mais antiga', async () => {
    const db = getDb();
    await db('sgp_billing_status').insert([
      { tenant_id: alfa, contract: 'F1', oldest_due_date: '2026-12-01' },
      { tenant_id: alfa, contract: 'F2', oldest_due_date: '2026-12-20' },
      { tenant_id: alfa, contract: 'F3', oldest_due_date: '2027-03-05' },
      { tenant_id: alfa, contract: 'F4', oldest_due_date: null }
    ]);
    try {
      const r = await runInTenant(alfa, () => forecastReport({ today: TODAY }));
      assert.equal(r.summary.sgp.contracts, 3);
      assert.equal(r.summary.sgp.checked, 4);
      const por = Object.fromEntries(r.rows.map((x) => [x.month, x.sgpContracts]));
      assert.equal(por.overdue, 1);
      assert.equal(por['2026-12'], 1);
      assert.equal(por['2027-03'], 1);
      assert.equal(r.summary.totalCents, 37000, 'o SGP não mexe no valor');
      assert.equal(forecastCsvRow(r.rows[0]).sgpContracts, 1);
    } finally {
      await db('sgp_billing_status').whereIn('contract', ['F1', 'F2', 'F3', 'F4']).delete();
    }
  });
});

describe('as rotas', () => {
  it('respondem JSON e planilha, e o catálogo fica com 13', async () => {
    for (const [p, cab] of [['receipts?days=365', 'Data;Pagamentos;Total'], ['forecast', 'Vencimento;Cobranças']]) {
      const { status, body } = await call(`${panelUrl}/api/reports/${p}`, { headers: authHeaders(token) });
      assert.equal(status, 200);
      assert.ok(body.data.summary && Array.isArray(body.data.rows));
      const sep = p.includes('?') ? '&' : '?';
      const t = (await (await fetch(`${panelUrl}/api/reports/${p}${sep}format=csv`, { headers: authHeaders(token) })).text()).replace(/^\uFEFF/, '');
      assert.ok(t.startsWith(cab), t.slice(0, 40));
    }
    const { body } = await call(`${panelUrl}/api/reports`, { headers: authHeaders(token) });
    assert.equal(body.data.filter((r) => r.available).length, 13);
  });
});
