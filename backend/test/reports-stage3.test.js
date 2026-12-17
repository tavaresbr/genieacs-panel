import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { tinsert } = await import('../src/config/database.js');
const { dunningReport, stepLabel } = await import('../src/services/reports/dunningReport.js');
const { satisfactionReport } = await import('../src/services/reports/satisfactionReport.js');

const NOW = Date.parse('2026-12-16T12:00:00Z');
const dia = (n) => new Date(NOW - n * 86_400_000);
let panelUrl; let token; let alfa; let beta; let userId;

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
  userId = (await db('users').where({ username: 'dona' }).first()).id;

  const envio = (n, extra) => ({
    kind: 'step', step_offset: -3, contract: String(n), invoice_key: `T${n}`, status: 'queued',
    amount: 100, created_at: dia(5), ...extra
  });
  await runInTenant(alfa, async () => {
    await tinsert('wa_dunning_sends', envio(1, { paid_at: dia(4) }));
    await tinsert('wa_dunning_sends', envio(2));
    await tinsert('wa_dunning_sends', envio(3, { step_offset: 0, paid_at: dia(3) }));
    await tinsert('wa_dunning_sends', envio(4, { status: 'skipped', reason: 'no_phone' }));
    await tinsert('wa_dunning_sends', envio(5, { kind: 'thanks', step_offset: 0 }));
    await tinsert('wa_dunning_sends', envio(6, { created_at: dia(400) }));

    const sat = (conv, score, extra = {}) => ({
      conversation_id: conv, agent_user_id: userId, status: score ? 'answered' : 'pending',
      score, asked_at: dia(2), ...extra
    });
    await tinsert('wa_satisfaction', sat(1, 5, { comment: 'ótimo' }));
    await tinsert('wa_satisfaction', sat(2, 3));
    await tinsert('wa_satisfaction', sat(3, null));
    await tinsert('wa_satisfaction', sat(4, 1, { asked_at: dia(300) }));
  });
  await runInTenant(beta, () => tinsert('wa_dunning_sends', envio(9, { paid_at: dia(1) })));
});
after(async () => { await stopTestServers(); });

describe('dunningReport', () => {
  it('conta enviados, pagos depois e pulados por etapa, e ignora o fora da janela e o outro provedor', async () => {
    const r = await runInTenant(alfa, () => dunningReport({ days: 90, now: new Date(NOW) }));
    assert.equal(r.summary.sent, 3);
    assert.equal(r.summary.paid, 2);
    assert.equal(r.summary.paidCents, 20000);
    assert.equal(r.summary.skipped, 1);
    assert.equal(r.summary.ratePct, 66.7);
    assert.deepEqual(r.rows.map((x) => [x.kind, x.offset, x.sent, x.paid]),
      [['step', -3, 2, 1], ['step', 0, 1, 1], ['thanks', 0, 1, 0]]);
    assert.equal(r.rows[2].ratePct, null);
  });
  it('rotula as etapas', () => {
    assert.equal(stepLabel('step', -3), '3 dia(s) antes');
    assert.equal(stepLabel('step', 0), 'No vencimento');
    assert.equal(stepLabel('step', 2), '2 dia(s) depois');
  });
});

describe('satisfactionReport', () => {
  it('nota média só das respondidas, taxa de resposta e nota por atendente', async () => {
    const r = await runInTenant(alfa, () => satisfactionReport({ days: 90, now: new Date(NOW) }));
    assert.equal(r.summary.asked, 3);
    assert.equal(r.summary.answered, 2);
    assert.equal(r.summary.responsePct, 67);
    assert.equal(r.summary.avg, 4);
    assert.deepEqual(r.summary.distribution.map((d) => d.count), [0, 0, 1, 0, 1]);
    assert.deepEqual(r.rows, [{ agent: 'dona', answered: 2, avg: 4, comments: 1 }]);
  });
});

describe('as rotas', () => {
  it('respondem JSON e planilha', async () => {
    for (const [p, cab] of [['dunning', 'Etapa;Enviados'], ['satisfaction', 'Atendente;Respostas']]) {
      const { status, body } = await call(`${panelUrl}/api/reports/${p}`, { headers: authHeaders(token) });
      assert.equal(status, 200);
      assert.ok(body.data.summary && Array.isArray(body.data.rows));
      const t = (await (await fetch(`${panelUrl}/api/reports/${p}?format=csv`, { headers: authHeaders(token) })).text()).replace(/^\uFEFF/, '');
      assert.ok(t.startsWith(cab), t.slice(0, 40));
    }
    const { body } = await call(`${panelUrl}/api/reports`, { headers: authHeaders(token) });
    assert.equal(body.data.filter((r) => r.available).length, 11);
  });
});
