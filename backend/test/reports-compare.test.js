import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';

const { tinsert } = await import('../src/config/database.js');
const { receiptsReport } = await import('../src/services/reports/receiptsReport.js');
const { outagesReport } = await import('../src/services/reports/outagesReport.js');
const { satisfactionReport } = await import('../src/services/reports/satisfactionReport.js');
const { monthsBack, shiftDay, wantsCompare } = await import('../src/services/reports/compare.js');

let panelUrl; let token; let alfa;
before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, { method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' } });
  token = setup.body.data.token;
  alfa = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
  await runInTenant(alfa, async () => {
    const c = (n, d, v) => ({ asaas_id: `p${n}`, status: 'RECEIVED', billing_type: 'PIX', value_cents: v, due_date: d, payment_date: d, deleted: false });
    await tinsert('asaas_charges', c(1, '2026-12-10', 10000)); // janela atual (7 dias até 12-16)
    await tinsert('asaas_charges', c(2, '2026-12-05', 4000)); // janela anterior (12-03..12-09)
    await tinsert('asaas_charges', c(3, '2026-11-01', 9999)); // fora das duas
  });
});
after(async () => { await stopTestServers(); });

describe('janelas', () => {
  it('o período anterior é o mesmo tamanho, colado antes', async () => {
    const hoje = '2026-12-16';
    const atual = await runInTenant(alfa, () => receiptsReport({ days: 7, today: hoje }));
    const anterior = await runInTenant(alfa, () => receiptsReport({ days: 7, today: shiftDay(hoje, -7) }));
    assert.deepEqual(atual.summary.period, { from: shiftDay(hoje, -6), to: hoje });
    assert.equal(atual.summary.totalCents, 10000);
    assert.equal(anterior.summary.totalCents, 4000);
  });
  it('quedas e satisfação respeitam o limite de cima', async () => {
    const agora = new Date('2026-12-16T12:00:00Z');
    await runInTenant(alfa, async () => {
      await tinsert('outage_incidents', { node_id: 'n1', node_name: 'N1', status: 'resolved', started_at: new Date('2026-12-15T10:00:00Z'), resolved_at: new Date('2026-12-15T11:00:00Z') });
      await tinsert('outage_incidents', { node_id: 'n2', node_name: 'N2', status: 'resolved', started_at: new Date('2026-12-08T10:00:00Z'), resolved_at: new Date('2026-12-08T11:00:00Z') });
    });
    const atual = await runInTenant(alfa, () => outagesReport({ days: 7, now: agora }));
    const anterior = await runInTenant(alfa, () => outagesReport({ days: 7, now: new Date(agora.getTime() - 7 * 86_400_000) }));
    assert.equal(atual.summary.total, 1);
    assert.equal(anterior.summary.total, 1);
    const vazio = await runInTenant(alfa, () => satisfactionReport({ days: 7, now: agora }));
    assert.equal(vazio.summary.asked, 0);
  });
  it('quedas: o total e o gráfico olham os mesmos dias de calendário do provedor', async () => {
    const agora = new Date('2026-05-16T12:00:00Z'); // 09:00 em São Paulo
    await runInTenant(alfa, async () => {
      const queda = (n, quando) => tinsert('outage_incidents', { node_id: n, node_name: n, status: 'resolved', started_at: new Date(quando), resolved_at: new Date(quando) });
      await queda('vespera', '2026-05-15T20:00:00Z'); // menos de 24 h atrás, mas ontem
      await queda('madrugada', '2026-05-16T02:30:00Z'); // ainda dia 15 no fuso do provedor
      await queda('hoje', '2026-05-16T04:00:00Z');
    });
    const r = await runInTenant(alfa, () => outagesReport({ days: 1, now: agora }));
    assert.equal(r.summary.total, 1);
    assert.deepEqual(r.rows.map((x) => x.node), ['hoje']);
    assert.deepEqual(r.summary.daily, [{ date: '2026-05-16', count: 1 }]);
  });
  it('meses e dias deslocam certo', () => {
    assert.equal(monthsBack('2026-12-16', 12), '2025-12-01');
    assert.equal(monthsBack('2026-02-10', 3), '2025-11-01');
    assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
    assert.equal(wantsCompare({ compare: '1' }), true);
    assert.equal(wantsCompare({}), false);
  });
});

describe('a rota', () => {
  it('só traz previous com compare=1, e a planilha ignora', async () => {
    const get = (q) => call(`${panelUrl}/api/reports/receipts${q}`, { headers: authHeaders(token) });
    assert.equal((await get('?days=30')).body.data.previous, undefined);
    const com = await get('?days=30&compare=1');
    assert.equal(com.status, 200);
    assert.ok(com.body.data.previous && typeof com.body.data.previous.totalCents === 'number');
    for (const slug of ['churn', 'outages', 'dunning', 'satisfaction']) {
      const r = await call(`${panelUrl}/api/reports/${slug}?compare=1`, { headers: authHeaders(token) });
      assert.equal(r.status, 200, slug);
      assert.ok(r.body.data.previous, slug);
    }
    const csv = await fetch(`${panelUrl}/api/reports/receipts?compare=1&format=csv`, { headers: authHeaders(token) });
    assert.equal(csv.status, 200);
  });
});
