import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';

const { tinsert } = await import('../src/config/database.js');
const { customerBaseReport } = await import('../src/services/reports/customerBaseReport.js');

let panelUrl; let token; let alfa; let beta;
const contato = (contract, name, status, plan, city) => ({
  contract, client_name: name, status_label: status, plan, login: `login-${contract}`,
  address_parts: city ? JSON.stringify({ city }) : null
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
    await tinsert('sgp_contacts', contato('100', 'Maria Souza', 'Ativo', '500 Mega', 'Marabá'));
    await tinsert('sgp_contacts', contato('101', 'João Lima', 'Suspenso', '300 Mega', 'Marabá'));
    await tinsert('sgp_contacts', contato('102', '=HYPERLINK("http://x")', 'Ativo', '500 Mega', null));
  });
  await runInTenant(beta, () => tinsert('sgp_contacts', contato('900', 'Cliente do Beta', 'Ativo', '100 Mega', 'Belém')));
});
after(async () => { await stopTestServers(); });

describe('customerBaseReport: cidade', () => {
  it('filtra por cidade e agrupa por cidade, com "—" para quem não tem', async () => {
    const todos = await runInTenant(alfa, () => customerBaseReport());
    assert.deepEqual(todos.summary.byCity, [{ city: 'Marabá', count: 2 }, { city: '—', count: 1 }]);
    const mar = await runInTenant(alfa, () => customerBaseReport({ city: 'Marabá' }));
    assert.deepEqual(mar.rows.map((r) => r.contract), ['101', '100']);
    assert.equal(mar.summary.total, 2);
    const mesmoPlano = await runInTenant(alfa, () => customerBaseReport({ city: 'Marabá', plan: '300 Mega' }));
    assert.deepEqual(mesmoPlano.rows.map((r) => r.contract), ['101']);
  });
});

describe('customerBaseReport', () => {
  it('cada provedor vê só os seus contratos', async () => {
    const a = await runInTenant(alfa, () => customerBaseReport());
    const b = await runInTenant(beta, () => customerBaseReport());
    assert.equal(a.summary.total, 3);
    assert.deepEqual(b.rows.map((r) => r.contract), ['900']);
  });

  it('conta por situação e por plano, e lê a cidade do endereço', async () => {
    const { summary, rows } = await runInTenant(alfa, () => customerBaseReport());
    assert.deepEqual(summary.byStatus, { Ativo: 2, Suspenso: 1 });
    assert.equal(summary.byPlan[0].plan, '500 Mega');
    assert.equal(summary.byPlan[0].count, 2);
    assert.equal(rows.find((r) => r.contract === '100').city, 'Marabá');
    assert.equal(rows.find((r) => r.contract === '102').city, '');
  });

  it('filtra por situação e por busca; curinga na busca não é curinga', async () => {
    const susp = await runInTenant(alfa, () => customerBaseReport({ status: 'Suspenso' }));
    assert.deepEqual(susp.rows.map((r) => r.name), ['João Lima']);
    const busca = await runInTenant(alfa, () => customerBaseReport({ q: 'mari' }));
    assert.deepEqual(busca.rows.map((r) => r.contract), ['100']);
    const coringa = await runInTenant(alfa, () => customerBaseReport({ q: '%' }));
    assert.equal(coringa.rows.length, 0);
  });

  it('provedor sem contratos: vazio, sem erro', async () => {
    await getDb()('tenants').insert({ slug: 'vazio', name: 'Vazio', status: 'active' });
    const id = (await getDb()('tenants').where({ slug: 'vazio' }).first()).id;
    const r = await runInTenant(id, () => customerBaseReport());
    assert.equal(r.summary.total, 0);
    assert.deepEqual(r.rows, []);
  });
});

describe('GET /api/reports/customers', () => {
  it('JSON com resumo e linhas', async () => {
    const { status, body } = await call(`${panelUrl}/api/reports/customers?status=Ativo`, { headers: authHeaders(token) });
    assert.equal(status, 200);
    assert.equal(body.data.summary.total, 2);
  });

  it('a planilha neutraliza nome-fórmula e não traz CPF nem telefone', async () => {
    const res = await fetch(`${panelUrl}/api/reports/customers?format=csv`, { headers: authHeaders(token) });
    assert.equal(res.status, 200);
    const texto = (await res.text()).replace(/^\uFEFF/, '');
    assert.ok(texto.startsWith('Contrato;Cliente;Situação;Plano;Cidade;Login'));
    assert.ok(texto.includes(`'=HYPERLINK`), 'nome que começa com = saiu como fórmula viva');
    assert.ok(!/documento|cpf|telefone/i.test(texto.split('\r\n')[0]));
  });
});
