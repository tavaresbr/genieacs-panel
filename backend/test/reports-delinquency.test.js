import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';

const { tinsert } = await import('../src/config/database.js');
const { delinquencyReport, rangeOf } = await import('../src/services/reports/delinquencyReport.js');

const HOJE = '2026-12-16';
let panelUrl; let token; let alfa; let beta;
const cobranca = (asaas_id, due_date, value_cents, status = 'OVERDUE', extra = {}) => ({
  asaas_id, customer_asaas_id: 'cus_1', document: '11122233344', status, due_date, value_cents, deleted: false, ...extra
});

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
    await tinsert('asaas_customers', { asaas_id: 'cus_1', name: 'Maria Souza', document: '11122233344' });
    await tinsert('asaas_charges', cobranca('pay_1', '2026-12-10', 9990));
    await tinsert('asaas_charges', cobranca('pay_2', '2026-11-02', 5000, 'PENDING'));
    await tinsert('asaas_charges', cobranca('pay_3', '2026-11-01', 7000, 'RECEIVED'));
    await tinsert('asaas_charges', cobranca('pay_4', '2026-11-01', 7000, 'OVERDUE', { deleted: true }));
    await tinsert('asaas_charges', cobranca('pay_5', '2026-12-20', 7000, 'PENDING'));
    await tinsert('sgp_contacts', { contract: '700', client_name: 'João Lima', status_label: 'Ativo', plan: '300', address_parts: JSON.stringify({ city: 'Imperatriz' }) });
    await tinsert('sgp_contacts', { contract: '701', client_name: 'Ana Dias', status_label: 'Ativo', plan: '500', document: '11122233344', address_parts: JSON.stringify({ city: 'Marabá' }) });
    await tinsert('sgp_billing_status', { contract: '700', oldest_due_date: '2026-11-20' });
    await tinsert('sgp_billing_status', { contract: '701', oldest_due_date: '2026-12-30' });
  });
  await runInTenant(beta, () => tinsert('asaas_charges', cobranca('pay_b', '2026-10-01', 123456)));
});
after(async () => { await stopTestServers(); });

describe('rangeOf', () => {
  it('as faixas padrão', () => {
    assert.deepEqual([1, 7, 8, 30, 31, 60, 61].map(rangeOf), ['1-7', '1-7', '8-30', '8-30', '31-60', '31-60', '60+']);
  });
});

describe('delinquencyReport: cidade e plano', () => {
  it('o SGP traz cidade e plano do contrato; o Asaas, pelo documento', async () => {
    const r = await runInTenant(alfa, () => delinquencyReport({ today: HOJE }));
    assert.deepEqual(r.rows.map((x) => [x.source, x.city, x.plan]),
      [['asaas', 'Marabá', '500'], ['sgp', 'Imperatriz', '300'], ['asaas', 'Marabá', '500']]);
    assert.deepEqual(r.summary.cities, ['Imperatriz', 'Marabá']);
    assert.deepEqual(r.summary.plans, ['300', '500']);
  });
  it('filtra por cidade e por plano, e os totais acompanham', async () => {
    const mar = await runInTenant(alfa, () => delinquencyReport({ today: HOJE, city: 'Marabá' }));
    assert.equal(mar.rows.length, 2);
    assert.equal(mar.summary.openCents, 14990);
    const imp = await runInTenant(alfa, () => delinquencyReport({ today: HOJE, city: 'Imperatriz', plan: '300' }));
    assert.deepEqual(imp.rows.map((x) => x.contract), ['700']);
    const nada = await runInTenant(alfa, () => delinquencyReport({ today: HOJE, city: 'Marabá', plan: '300' }));
    assert.equal(nada.rows.length, 0);
  });
});

describe('delinquencyReport', () => {
  it('Asaas vencido entra com valor; pago, apagado e a vencer ficam de fora', async () => {
    const r = await runInTenant(alfa, () => delinquencyReport({ today: HOJE }));
    const asaas = r.rows.filter((x) => x.source === 'asaas');
    assert.deepEqual(asaas.map((x) => [x.daysLate, x.cents, x.name]), [[44, 5000, 'Maria Souza'], [6, 9990, 'Maria Souza']]);
    assert.equal(r.summary.openCents, 14990);
  });

  it('SGP entra sem valor, com a cobertura dos contratos consultados', async () => {
    const r = await runInTenant(alfa, () => delinquencyReport({ today: HOJE }));
    const sgp = r.rows.filter((x) => x.source === 'sgp');
    assert.deepEqual(sgp.map((x) => [x.contract, x.daysLate, x.cents, x.name]), [['700', 26, null, 'João Lima']]);
    assert.deepEqual(r.coverage, { contracts: 2, checked: 2 });
    assert.equal(r.summary.openCents, 14990, 'o SGP não guarda valor: não pode somar');
  });

  it('por faixa, e o filtro de faixa', async () => {
    const r = await runInTenant(alfa, () => delinquencyReport({ today: HOJE }));
    assert.deepEqual(r.summary.byRange['1-7'], { count: 1, cents: 9990 });
    assert.deepEqual(r.summary.byRange['8-30'], { count: 1, cents: 0 });
    assert.deepEqual(r.summary.byRange['31-60'], { count: 1, cents: 5000 });
    const so = await runInTenant(alfa, () => delinquencyReport({ today: HOJE, range: '31-60' }));
    assert.equal(so.rows.length, 1);
  });

  it('o outro provedor não aparece', async () => {
    const b = await runInTenant(beta, () => delinquencyReport({ today: HOJE }));
    assert.deepEqual(b.rows.map((x) => x.cents), [123456]);
    assert.equal(b.sources.sgp, false);
  });

  it('sem Asaas e sem SGP: vazio e fontes falsas, sem erro', async () => {
    await getDb()('tenants').insert({ slug: 'vazio', name: 'Vazio', status: 'active' });
    const id = (await getDb()('tenants').where({ slug: 'vazio' }).first()).id;
    const r = await runInTenant(id, () => delinquencyReport({ today: HOJE }));
    assert.deepEqual(r.sources, { asaas: false, sgp: false });
    assert.deepEqual(r.rows, []);
    assert.equal(r.summary.avgDaysLate, 0);
  });
});

describe('GET /api/reports/delinquency', () => {
  it('JSON e planilha (valor com vírgula, vazio para o SGP)', async () => {
    const json = await call(`${panelUrl}/api/reports/delinquency`, { headers: authHeaders(token) });
    assert.equal(json.status, 200);
    assert.ok(json.body.data.rows.length >= 3);
    const res = await fetch(`${panelUrl}/api/reports/delinquency?format=csv`, { headers: authHeaders(token) });
    const [cab, ...linhas] = (await res.text()).replace(/^\uFEFF/, '').trim().split('\r\n');
    assert.ok(cab.startsWith('Origem;Cliente;Documento;Contrato;Vencimento;Dias de atraso;Valor (R$);Cidade;Plano'));
    assert.ok(linhas.some((l) => l.includes(';99,90;')), linhas.join('|'));
    assert.ok(linhas.some((l) => l.startsWith('sgp;') && l.includes(';;Imperatriz;300')), linhas.join('|'));
  });
});

describe('delinquencyReport: cidade corrigida no cadastro do cliente', () => {
  it('vale sobre a do contrato, nas linhas do SGP e nas do Asaas', async () => {
    await runInTenant(alfa, async () => {
      await tinsert('sgp_clients', {
        sgp_client_id: 'cli-cc', name: 'Cora Cruz', document: '55566677788', source: 'sgp',
        address: JSON.stringify({ city: 'Santarem' }), overrides: JSON.stringify({ address: { city: 'Itaituba' } })
      });
      await tinsert('sgp_contacts', {
        contract: '702', client_name: 'Cora Cruz', status_label: 'Ativo', plan: '200', document: '55566677788',
        client_ref: 'cli-cc', address_parts: JSON.stringify({ city: 'Santarem' })
      });
      await tinsert('sgp_billing_status', { contract: '702', oldest_due_date: '2026-11-10' });
      await tinsert('asaas_charges', cobranca('pay_cc', '2026-11-12', 3000, 'OVERDUE', { document: '55566677788' }));
    });
    const r = await runInTenant(alfa, () => delinquencyReport({ today: HOJE, city: 'Itaituba' }));
    assert.deepEqual(r.rows.map((x) => [x.source, x.city]).sort(), [['asaas', 'Itaituba'], ['sgp', 'Itaituba']]);
    const velha = await runInTenant(alfa, () => delinquencyReport({ today: HOJE, city: 'Santarem' }));
    assert.equal(velha.rows.length, 0);
  });
});

describe('delinquencyReport: grafias da mesma cidade', () => {
  it('SANTAREM e Santarém contam como uma cidade, e o filtro antigo continua valendo', async () => {
    const db = getDb();
    await db('tenants').insert({ slug: 'gama', name: 'Provedor Gama', status: 'active' });
    const gama = (await db('tenants').where({ slug: 'gama' }).first()).id;
    await runInTenant(gama, async () => {
      await tinsert('sgp_contacts', { contract: '810', client_name: 'Rui', plan: '900', address_parts: JSON.stringify({ city: 'SANTAREM', state: 'PA' }) });
      await tinsert('sgp_contacts', { contract: '811', client_name: 'Eva', plan: '900', address_parts: JSON.stringify({ city: 'Santarém', state: 'pa' }) });
      await tinsert('sgp_billing_status', { contract: '810', oldest_due_date: '2026-12-01' });
      await tinsert('sgp_billing_status', { contract: '811', oldest_due_date: '2026-12-02' });
    });
    const r = await runInTenant(gama, () => delinquencyReport({ today: HOJE }));
    assert.deepEqual(r.summary.cities, ['Santarém']);
    const old = await runInTenant(gama, () => delinquencyReport({ today: HOJE, city: 'SANTAREM' }));
    assert.equal(old.rows.length, 2);
  });
});
