import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { tinsert } = await import('../src/config/database.js');
const { receiptsReport } = await import('../src/services/reports/receiptsReport.js');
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
    assert.deepEqual(r.rows, [{ date: '2026-12-15', count: 2, totalCents: 20000 }]);
    const longa = await runInTenant(alfa, () => receiptsReport({ days: 120, today: TODAY }));
    assert.equal(longa.summary.count, 3);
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
