import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { tinsert } = await import('../src/config/database.js');
const { receiptsReport, toCents, amountFromPayload, invoiceIdFromPayload } = await import('../src/services/reports/receiptsReport.js');
const { REPORT_RUNNERS } = await import('../src/services/reports/registry.js');
const respond = await import('../src/services/reports/respond.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const { scheduleId } = await import('../src/services/reportScheduleService.js');

const { auditReportViewed, resetReportViewThrottle, PII_REPORTS, VIEW_AUDIT_WINDOW_MS } = respond;
let panelUrl; let token; let alfa;
const TODAY = '2026-12-16';
const charge = (n, extra) => ({ asaas_id: `rv_${n}`, status: 'RECEIVED', billing_type: 'PIX', value_cents: 1000, due_date: '2026-12-10', deleted: false, payment_date: '2026-12-15', ...extra });
const ev = (n, extra) => ({
  dedupe_key: `rv-ev-${n}`, source: 'webhook', type: 'payment_confirmed', status: 'ignored', contract: null,
  occurred_at: new Date('2026-12-15T15:00:00Z'), received_at: new Date('2026-12-15T15:00:01Z'), payload: '{}', ...extra
});
const limpar = () => runInTenant(alfa, async () => {
  const { tdb } = await import('../src/config/database.js');
  await tdb('sgp_events').del();
  await tdb('asaas_charges').del();
});

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dona', password: 'senha-da-dona-1', email: 'dona@exemplo.test' }
  });
  token = setup.body.data.token;
  alfa = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
});
after(async () => { await stopTestServers(); });

describe('toCents e o valor do aviso (R3)', () => {
  it('milhar sem decimais, vírgula, ponto decimal', () => {
    assert.equal(toCents('1.234'), 123400);
    assert.equal(toCents('12.345.678'), 1234567800);
    assert.equal(toCents('1234.50'), 123450);
    assert.equal(toCents('1.234,56'), 123456);
    assert.equal(toCents('1234,5'), 123450);
    assert.equal(toCents('89.9'), 8990);
    assert.equal(toCents('0.50'), 50);
  });
  it('a chave de valor pago vence a nominal, em qualquer ordem e nível', () => {
    assert.equal(amountFromPayload(JSON.stringify({ valor: '100,00', valor_pago: '95,00' })), 9500);
    assert.equal(amountFromPayload(JSON.stringify({ amount: 100, dados: { valor_baixa: 80 } })), 8000);
    assert.equal(amountFromPayload(JSON.stringify({ value: 10, valorpago: 9 })), 900);
    assert.equal(amountFromPayload(JSON.stringify({ valor: '100,00' })), 10000);
    assert.equal(amountFromPayload('não é json'), null);
  });
  it('lê o identificador da fatura, e não o CPF', () => {
    assert.equal(invoiceIdFromPayload(JSON.stringify({ document: '123', fatura: { id_fatura: 77 } })), '77');
    assert.equal(invoiceIdFromPayload(JSON.stringify({ document: '123' })), null);
  });
});

describe('receiptsReport: janela, corte, cobertura e duplicados', () => {
  it('avisa o corte, ordena, e limita a leitura à janela dos dois lados', async () => {
    await limpar();
    await runInTenant(alfa, async () => {
      for (let i = 1; i <= 5; i += 1) await tinsert('asaas_charges', charge(i, { payment_date: i <= 3 ? '2026-12-15' : '2026-12-14' }));
      // Depois do fim da janela: nunca entra, nem gasta o corte.
      await tinsert('sgp_events', ev(90, { contract: 'z', occurred_at: new Date('2027-03-01T10:00:00Z'), received_at: new Date('2027-03-01T10:00:00Z') }));
      for (let i = 1; i <= 3; i += 1) await tinsert('sgp_events', ev(i, { contract: `c${i}`, payload: JSON.stringify({ valor: i }) }));
    });
    const cheio = await runInTenant(alfa, () => receiptsReport({ days: 30, today: TODAY }));
    assert.equal(cheio.summary.truncated, false);
    assert.equal(cheio.summary.count, 5);
    assert.equal(cheio.summary.sgp.count, 3);
    const cortado = await runInTenant(alfa, () => receiptsReport({ days: 30, today: TODAY, max: 3 }));
    assert.equal(cortado.summary.truncated, true);
    assert.equal(cortado.summary.count, 3);
    // Ordem fixa: as mais antigas por data de pagamento entram primeiro, sempre as mesmas.
    const outra = await runInTenant(alfa, () => receiptsReport({ days: 30, today: TODAY, max: 3 }));
    assert.deepEqual(outra.rows, cortado.rows);
    assert.equal(cortado.rows.find((r) => r.date === '2026-12-14').count, 2);
    // Exatamente no teto não é corte.
    const justo = await runInTenant(alfa, () => receiptsReport({ days: 30, today: TODAY, max: 5 }));
    assert.equal(justo.summary.truncated, false);
    // O período anterior não lê o aviso do período atual: o teto é só dele.
    const anterior = await runInTenant(alfa, () => receiptsReport({ days: 7, today: '2026-12-08', max: 1 }));
    assert.equal(anterior.summary.truncated, false);
    assert.equal(anterior.summary.sgp.count, 0);
  });

  it('sem contrato, o mesmo pagamento por duas vias conta uma vez pela fatura; sem valor nem fatura, nunca se funde', async () => {
    await limpar();
    await runInTenant(alfa, async () => {
      await tinsert('sgp_events', ev(1, { payload: JSON.stringify({ fatura: 501, valor: 50 }) }));
      await tinsert('sgp_events', ev(2, { source: 'reconcile', payload: JSON.stringify({ id_fatura: '501', valor_pago: 50 }) }));
      await tinsert('sgp_events', ev(3, { payload: '{}' }));
      await tinsert('sgp_events', ev(4, { payload: '{}' }));
      await tinsert('sgp_events', ev(5, { contract: 'k', payload: JSON.stringify({ valor: 10 }) }));
      await tinsert('sgp_events', ev(6, { contract: 'k', payload: JSON.stringify({ valor: 10 }) }));
      await tinsert('sgp_events', ev(7, { contract: 'k', payload: '{}' }));
      await tinsert('sgp_events', ev(8, { contract: 'k', payload: '{}' }));
    });
    const r = await runInTenant(alfa, () => receiptsReport({ days: 30, today: TODAY }));
    // 501 (1) + dois sem nada (2) + k/10 (1) + dois k sem valor (2)
    assert.equal(r.summary.sgp.count, 6);
    assert.equal(r.summary.sgp.totalCents, 5000 + 1000);
  });

  it('marca a cobertura do SGP e a janela que começa antes dela', async () => {
    await limpar();
    await runInTenant(alfa, async () => {
      await tinsert('sgp_events', ev(1, { occurred_at: new Date('2026-11-20T15:00:00Z'), received_at: new Date('2026-11-20T15:00:00Z') }));
    });
    const curta = await runInTenant(alfa, () => receiptsReport({ days: 7, today: TODAY }));
    assert.equal(curta.summary.sgp.coveredSince, '2026-11-20');
    assert.equal(curta.summary.sgp.partial, false);
    const longa = await runInTenant(alfa, () => receiptsReport({ days: 90, today: TODAY }));
    assert.equal(longa.summary.sgp.partial, true);
    const anterior = await runInTenant(alfa, () => receiptsReport({ days: 30, today: '2026-11-25' }));
    assert.equal(anterior.summary.sgp.partial, true);
    await limpar();
    const vazio = await runInTenant(alfa, () => receiptsReport({ days: 90, today: TODAY }));
    assert.equal(vazio.summary.sgp.coveredSince, null);
    assert.equal(vazio.summary.sgp.partial, false);
  });

  it('passou do teto real: a tela avisa (truncated) e a planilha é recusada (413)', async () => {
    await limpar();
    // O relatório conta "hoje" no fuso do provedor (São Paulo), não em UTC: entre 00h e
    // 03h UTC a data UTC já é a de amanhã e as cobranças saíam da janela.
    const { hojeNoFuso } = await import('../src/utils/wa/waCobranca.js');
    const hoje = hojeNoFuso(new Date());
    const { tbatchInsert } = await import('../src/config/database.js');
    const rows = Array.from({ length: 50_001 }, (_, i) => charge(i + 1, { payment_date: hoje, value_cents: 100 }));
    await runInTenant(alfa, () => tbatchInsert('asaas_charges', rows, 500));
    const tela = await call(`${panelUrl}/api/reports/receipts?days=7`, { headers: authHeaders(token) });
    assert.equal(tela.status, 200);
    assert.equal(tela.body.data.summary.truncated, true);
    assert.equal(tela.body.data.summary.count, 50_000);
    const csv = await call(`${panelUrl}/api/reports/receipts?days=7&format=csv`, { headers: authHeaders(token) });
    assert.equal(csv.status, 413);
    assert.equal(csv.body.code, 'export_too_large');
    await limpar();
  });
});

describe('planilha sem período anterior (R5)', () => {
  it('format=csv não pede compare ao relatório', async () => {
    const original = REPORT_RUNNERS.models.run;
    const vistos = [];
    REPORT_RUNNERS.models.run = async (q) => { vistos.push({ ...q }); return { summary: {}, rows: [] }; };
    try {
      await call(`${panelUrl}/api/reports/models?compare=1&format=csv`, { headers: authHeaders(token) });
      await call(`${panelUrl}/api/reports/models?compare=1`, { headers: authHeaders(token) });
    } finally { REPORT_RUNNERS.models.run = original; }
    assert.equal(vistos[0].compare, '0');
    assert.equal(vistos[1].compare, '1');
  });
});

describe('trilha de leitura (R7)', () => {
  const reqDe = (query = {}, userId = 1) => ({ tenantId: 1, user: { userId, username: 'u' }, ip: '1.1.1.1', query });
  const t0 = 1_000_000;
  async function comGravacao(resultados, corpo) {
    const original = AuditLog.fromRequest;
    const chamadas = [];
    AuditLog.fromRequest = async (req, entrada) => { chamadas.push(entrada); return resultados.length ? resultados.shift() : true; };
    try { await corpo(chamadas); } finally { AuditLog.fromRequest = original; }
  }

  it('swaps entra na lista de relatórios com dado pessoal', () => {
    assert.ok(PII_REPORTS.includes('swaps'));
  });

  it('a gravação que falha não gasta a janela', async () => {
    resetReportViewThrottle();
    await comGravacao([false, true], async (chamadas) => {
      const req = reqDe();
      assert.equal(await auditReportViewed(req, { slug: 'customers', report: 'r', count: 1 }, t0), false);
      assert.equal(await auditReportViewed(req, { slug: 'customers', report: 'r', count: 1 }, t0 + 1000), true);
      assert.equal(await auditReportViewed(req, { slug: 'customers', report: 'r', count: 1 }, t0 + 2000), false);
      assert.equal(chamadas.length, 2);
    });
  });

  it('grava os filtros, aparados, e deixa passar só busca diferente dentro da janela', async () => {
    resetReportViewThrottle();
    await comGravacao([], async (chamadas) => {
      const longa = 'x'.repeat(500);
      assert.equal(await auditReportViewed(reqDe({ q: 'maria', city: 'Lins' }), { slug: 'delinquency', report: 'r', count: 3 }, t0), true);
      assert.deepEqual(chamadas[0].detail.filters, { q: 'maria', city: 'Lins' });
      assert.equal(await auditReportViewed(reqDe({ q: 'maria', city: 'Bauru' }), { slug: 'delinquency', report: 'r', count: 3 }, t0 + 1000), false);
      assert.equal(await auditReportViewed(reqDe({ city: 'Bauru' }), { slug: 'delinquency', report: 'r', count: 3 }, t0 + 2000), false);
      assert.equal(await auditReportViewed(reqDe({ q: longa }), { slug: 'delinquency', report: 'r', count: 0 }, t0 + 3000), true);
      assert.equal(chamadas[1].detail.filters.q.length, 80);
      assert.equal(await auditReportViewed(reqDe({ q: longa }), { slug: 'delinquency', report: 'r', count: 0 }, t0 + 4000), false);
      assert.equal(await auditReportViewed(reqDe({}), { slug: 'delinquency', report: 'r', count: 3 }, t0 + VIEW_AUDIT_WINDOW_MS + 5000), true);
      assert.equal(chamadas.length, 3);
    });
  });
});

describe('agendamentos e erros (R8)', () => {
  const api = (path, opts = {}) => call(`${panelUrl}/api/reports${path}`, { headers: authHeaders(token), ...opts });

  it('PATCH exige enabled booleano', async () => {
    for (const body of [{}, { enabled: 'true' }, { enabled: 1 }, { enabled: null }]) {
      const r = await api('/schedules/1', { method: 'PATCH', body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.code, 'invalid_enabled');
    }
    assert.equal((await api('/schedules/1', { method: 'PATCH' })).status, 400);
  });

  it('id que não é inteiro é 404, sem chegar ao banco', async () => {
    for (const id of ['abc', '1.5', '-1', '0', '99999999999999999999', 'NaN']) {
      assert.equal((await api(`/schedules/${id}`, { method: 'PATCH', body: { enabled: true } })).status, 404, id);
      assert.equal((await api(`/schedules/${id}`, { method: 'DELETE' })).status, 404, id);
      assert.equal((await api(`/schedules/${id}/send`, { method: 'POST' })).status, 404, id);
    }
    assert.equal(scheduleId('12'), 12);
    assert.throws(() => scheduleId('x'), (e) => e.status === 404);
  });

  it('o 500 devolve mensagem genérica, sem o texto do erro', async () => {
    const original = REPORT_RUNNERS.models.run;
    const silencio = console.error;
    REPORT_RUNNERS.models.run = async () => { throw new Error('senha-do-banco=hunter2 SELECT * FROM x'); };
    console.error = () => {};
    let r;
    try { r = await api('/models'); } finally { REPORT_RUNNERS.models.run = original; console.error = silencio; }
    assert.equal(r.status, 500);
    assert.ok(!JSON.stringify(r.body).includes('hunter2'));
    assert.ok(!JSON.stringify(r.body).includes('SELECT'));
  });
});
