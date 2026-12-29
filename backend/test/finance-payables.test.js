import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { hojeNoFuso } = await import('../src/utils/wa/waCobranca.js');
const { addMonths, monthRange } = await import('../src/services/finance/financeDates.js');
const { LIMITS } = await import('../src/services/finance/financeInput.js');

let panelUrl;
let token;
let tenantId;
const today = hojeNoFuso();
const month = monthRange(today);
const day = Number(today.slice(8, 10));

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'a-dona', password: 'senha-da-dona-1', email: 'a-dona@exemplo.test' }
  });
  token = setup.body.data.token;
  tenantId = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
});

after(async () => { await stopTestServers(); });

const api = (path, options = {}, bearer = token) => call(`${panelUrl}/api/finance${path}`, {
  ...options,
  headers: { ...authHeaders(bearer), ...(options.headers ?? {}) }
});

const base = (extra = {}) => ({
  supplier: 'Companhia de Energia',
  category: 'energy',
  description: 'Conta de luz do POP',
  amountCents: 45_000,
  dueDate: today,
  recurrence: 'none',
  ...extra
});

const criar = async (extra) => {
  const { status, body } = await api('/payables', { method: 'POST', body: base(extra) });
  assert.equal(status, 201, JSON.stringify(body));
  return body.data.rows;
};

const trilha = async (action, subjectId) => getDb()('audit_log')
  .where({ action, ...(subjectId === undefined ? {} : { subject_id: String(subjectId) }) });

const limpar = () => getDb()('finance_payables').del();

describe('POST /api/finance/payables', () => {
  it('cria uma conta simples e grava na trilha', async () => {
    const [row] = await criar({ paymentMethod: 'boleto', notes: ' medidor 7 ' });
    assert.deepEqual(row, {
      id: row.id,
      supplier: 'Companhia de Energia',
      category: 'energy',
      description: 'Conta de luz do POP',
      amountCents: 45_000,
      dueDate: today,
      paymentMethod: 'boleto',
      notes: 'medidor 7',
      status: 'due_today',
      paidAt: null,
      paidAmountCents: null,
      recurrence: 'none',
      installmentNo: null,
      installmentTotal: null,
      hasAttachment: false,
      attachmentName: null
    });
    assert.equal((await trilha('finance.payable_created', row.id)).length, 1);
  });

  it('parcelada em 3 gera três vencimentos mensais, 1 de 3 a 3 de 3', async () => {
    const rows = await criar({ dueDate: '2027-01-31', recurrence: 'installments', installments: 3 });
    assert.deepEqual(rows.map((r) => r.dueDate), ['2027-01-31', '2027-02-28', '2027-03-31']);
    assert.deepEqual(rows.map((r) => [r.installmentNo, r.installmentTotal]), [[1, 3], [2, 3], [3, 3]]);
    assert.ok(rows.every((r) => r.amountCents === 45_000));
    const salvas = await getDb()('finance_payables').whereIn('id', rows.map((r) => r.id));
    assert.equal(new Set(salvas.map((r) => r.series_id)).size, 1);
    assert.ok(salvas[0].series_id);
  });

  it('mensal guarda a série e o dia desejado, numa linha só', async () => {
    const rows = await criar({ dueDate: '2027-01-31', recurrence: 'monthly' });
    assert.equal(rows.length, 1);
    const salva = await getDb()('finance_payables').where({ id: rows[0].id }).first();
    assert.ok(salva.series_id);
    assert.equal(salva.series_day, 31);
  });

  it('com paid=true quita só a primeira, com hoje e o valor cheio', async () => {
    const rows = await criar({ recurrence: 'installments', installments: 2, paid: true });
    assert.equal(rows[0].status, 'settled');
    assert.equal(rows[0].paidAt, today);
    assert.equal(rows[0].paidAmountCents, 45_000);
    assert.equal(rows[1].paidAt, null);
  });

  it('recusa dado inválido com 400 e não grava nada', async () => {
    await limpar();
    const casos = [
      { supplier: '   ' },
      { supplier: 'x'.repeat(161) },
      { description: '' },
      { amountCents: 0 },
      { amountCents: 10.5 },
      { amountCents: '100' },
      { dueDate: '2027-02-30' },
      { category: 'inventada' },
      { paymentMethod: 'cheque' },
      { recurrence: 'weekly' },
      { recurrence: 'installments' },
      { recurrence: 'installments', installments: 1 },
      { recurrence: 'installments', installments: 61 },
      { recurrence: 'none', installments: 3 }
    ];
    for (const extra of casos) {
      const { status, body } = await api('/payables', { method: 'POST', body: base(extra) });
      assert.equal(status, 400, JSON.stringify(extra));
      assert.ok(body.message && !body.message.startsWith('finance.'), body.message);
    }
    assert.equal((await getDb()('finance_payables')).length, 0);
  });
});

describe('GET /api/finance/payables', () => {
  before(async () => {
    await limpar();
    await criar({ supplier: 'Atrasada SA', dueDate: addMonths(today, -3, day), amountCents: 100 });
    await criar({ supplier: 'Hoje SA', amountCents: 200, category: 'link' });
    await criar({ supplier: 'Futura SA', dueDate: addMonths(today, 3, day), amountCents: 400, description: 'Poste 100% novo' });
    await criar({ supplier: 'Paga SA', amountCents: 800, paid: true });
  });

  const lista = async (query = '') => {
    const { status, body } = await api(`/payables${query}`);
    assert.equal(status, 200, JSON.stringify(body));
    return body.data;
  };
  const nomes = (data) => data.rows.map((r) => r.supplier);

  it('ordena por vencimento e devolve resumo e fornecedores', async () => {
    const data = await lista();
    assert.deepEqual(nomes(data), ['Atrasada SA', 'Hoje SA', 'Paga SA', 'Futura SA']);
    assert.equal(data.total, 4);
    assert.equal(data.page, 1);
    assert.equal(data.pageSize, 25);
    assert.deepEqual(data.suppliers, ['Atrasada SA', 'Futura SA', 'Hoje SA', 'Paga SA']);
    assert.deepEqual(data.summary, {
      open: { cents: 700, count: 3 },
      dueToday: { cents: 200, count: 1 },
      overdue: { cents: 100, count: 1 },
      settledMonth: { cents: 800, count: 1 }
    });
  });

  it('open fica no período; overdue ignora o período; o resumo ignora os filtros', async () => {
    const periodo = `from=${month.from}&to=${month.to}`;
    assert.deepEqual(nomes(await lista(`?status=open&${periodo}`)), ['Hoje SA']);
    const vencidas = await lista(`?status=overdue&${periodo}&category=energy`);
    assert.deepEqual(nomes(vencidas), ['Atrasada SA']);
    assert.equal(vencidas.summary.overdue.count, 1);
    assert.equal(vencidas.summary.open.count, 3);
    assert.deepEqual(nomes(await lista(`?status=paid&${periodo}`)), ['Paga SA']);
  });

  it('filtra por categoria e busca no fornecedor e na descrição, sem curinga', async () => {
    assert.deepEqual(nomes(await lista('?category=link')), ['Hoje SA']);
    assert.deepEqual(nomes(await lista('?q=atrasada')), ['Atrasada SA']);
    assert.deepEqual(nomes(await lista('?q=100%25')), ['Futura SA']);
    assert.deepEqual(nomes(await lista('?q=_')), []);
  });

  it('settledFrom/settledTo filtram pelo dia do pagamento, e não pelo vencimento', async () => {
    const [antiga] = await criar({ supplier: 'Antiga paga SA', dueDate: addMonths(today, -1, day), amountCents: 50, paid: true });
    const mes = `settledFrom=${month.from}&settledTo=${month.to}`;
    // A do mês passado, paga neste, entra; a que vence neste mês e não foi paga, não.
    assert.deepEqual(nomes(await lista(`?status=paid&${mes}`)), ['Antiga paga SA', 'Paga SA']);
    assert.deepEqual(nomes(await lista(`?${mes}`)), ['Antiga paga SA', 'Paga SA']);
    assert.deepEqual(nomes(await lista(`?status=overdue&${mes}`)), []);
    assert.deepEqual(nomes(await lista('?settledTo=2000-01-01')), []);
    const csv = await fetch(`${panelUrl}/api/finance/payables?format=csv&${mes}`, { headers: authHeaders(token) });
    const texto = await csv.text();
    assert.match(texto, /Antiga paga SA/);
    assert.doesNotMatch(texto, /Hoje SA/);
    await getDb()('finance_payables').where({ id: antiga.id }).del();
    await getDb()('audit_log').where({ action: 'finance.exported' }).del();
  });

  it('pagina de 25 em 25, a partir de 1', async () => {
    await criar({ supplier: 'Lote SA', dueDate: '2040-01-10', recurrence: 'installments', installments: 26 });
    const data = await lista('?q=lote&page=2');
    assert.equal(data.total, 26);
    assert.equal(data.page, 2);
    assert.equal(data.rows.length, 1);
  });

  it('recusa filtro inválido com 400', async () => {
    for (const query of ['status=tudo', 'from=2027-02-30', 'to=ontem', 'category=nada', 'settledFrom=2027-02-30', 'settledTo=ontem']) {
      const { status } = await api(`/payables?${query}`);
      assert.equal(status, 400, query);
    }
  });

  it('exporta CSV com fórmula neutralizada e grava FINANCE_EXPORTED', async () => {
    await limpar();
    await criar({ supplier: '=cmd', amountCents: 123_456, dueDate: '2027-01-05' });
    const res = await fetch(`${panelUrl}/api/finance/payables?format=csv`, { headers: authHeaders(token) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /contas-a-pagar-\d{4}-\d{2}-\d{2}\.csv/);
    const linhas = (await res.text()).replace('﻿', '').trim().split('\r\n');
    assert.equal(linhas[0], 'Vencimento;Fornecedor;Descrição;Categoria;Valor (R$);Situação;Pago em;Valor pago (R$)');
    assert.equal(linhas[1], "05/01/2027;'=cmd;Conta de luz do POP;Energia;1234,56;Em aberto;;");
    const [linha] = await trilha('finance.exported');
    assert.equal(linha.subject_id, 'payables');
    assert.equal(JSON.parse(linha.detail).count, 1);
    assert.equal((await trilha('reports.exported')).length, 0);
  });
});

describe('teto de linhas da planilha', () => {
  it('passando do teto recusa com 422 em vez de mandar o arquivo cortado; no teto, exporta', async () => {
    await limpar();
    await getDb()('audit_log').where({ action: 'finance.exported' }).del();
    await criar({ recurrence: 'installments', installments: 3 });
    const teto = LIMITS.rows;
    LIMITS.rows = 2;
    try {
      const { status, body } = await api('/payables?format=csv');
      assert.equal(status, 422, JSON.stringify(body));
      assert.equal(body.code, 'tooManyRows');
      assert.ok(body.message && !body.message.startsWith('finance.'), body.message);
      assert.equal((await trilha('finance.exported')).length, 0);
      LIMITS.rows = 3;
      const res = await fetch(`${panelUrl}/api/finance/payables?format=csv`, { headers: authHeaders(token) });
      assert.equal(res.status, 200);
      assert.equal((await res.text()).trim().split('\r\n').length, 4);
    } finally {
      LIMITS.rows = teto;
      await limpar();
      await getDb()('audit_log').where({ action: 'finance.exported' }).del();
    }
  });
});

describe('trilha da conta criada sozinha', () => {
  const detalhe = async (action, id) => JSON.parse((await trilha(action, id))[0].detail);

  it('a baixa de uma mensal registra o id da conta seguinte; a avulsa não', async () => {
    const [mensal] = await criar({ recurrence: 'monthly' });
    const paga = await api(`/payables/${mensal.id}/pay`, { method: 'POST', body: {} });
    assert.equal((await detalhe('finance.payable_paid', mensal.id)).nextId, paga.body.data.next.id);
    const [avulsa] = await criar();
    await api(`/payables/${avulsa.id}/pay`, { method: 'POST', body: {} });
    assert.ok(!('nextId' in await detalhe('finance.payable_paid', avulsa.id)));
    await limpar();
  });

  it('excluir a mais recente de uma mensal registra o id da que nasceu no lugar', async () => {
    const [mensal] = await criar({ supplier: 'Some SA', recurrence: 'monthly' });
    await api(`/payables/${mensal.id}`, { method: 'DELETE' });
    const [nova] = await getDb()('finance_payables').where({ supplier: 'Some SA' });
    assert.equal((await detalhe('finance.payable_deleted', mensal.id)).nextId, nova.id);
    await limpar();
  });

  it('mensal lançada como já paga cria a do mês seguinte na hora, devolve em next e registra', async () => {
    const { status, body } = await api('/payables', { method: 'POST', body: base({ recurrence: 'monthly', paid: true }) });
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.data.rows.length, 1);
    assert.equal(body.data.rows[0].status, 'settled');
    assert.equal(body.data.next.dueDate, addMonths(today, 1, day));
    assert.equal(body.data.next.paidAt, null);
    assert.equal((await getDb()('finance_payables')).length, 2);
    assert.equal((await detalhe('finance.payable_created', body.data.rows[0].id)).nextId, body.data.next.id);
    await limpar();
  });

  it('avulsa, parcelada paga e mensal em aberto devolvem next nulo', async () => {
    for (const extra of [
      { paid: true }, { recurrence: 'installments', installments: 2, paid: true }, { recurrence: 'monthly' }
    ]) {
      const { body } = await api('/payables', { method: 'POST', body: base(extra) });
      assert.equal(body.data.next, null, JSON.stringify(extra));
    }
    await limpar();
  });
});

describe('editar, pagar, desfazer e excluir', () => {
  it('PATCH muda só o que veio e grava na trilha', async () => {
    const [row] = await criar({ paymentMethod: 'pix', notes: 'a' });
    const { status, body } = await api(`/payables/${row.id}`, {
      method: 'PATCH', body: { amountCents: 500, notes: '' }
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.row.amountCents, 500);
    assert.equal(body.data.row.notes, null);
    assert.equal(body.data.row.paymentMethod, 'pix');
    assert.equal(body.data.row.supplier, row.supplier);
    assert.equal((await trilha('finance.payable_updated', row.id)).length, 1);
    const ruim = await api(`/payables/${row.id}`, { method: 'PATCH', body: { dueDate: 'amanhã' } });
    assert.equal(ruim.status, 400);
  });

  it('PATCH do vencimento de uma mensal leva o dia desejado junto', async () => {
    const [row] = await criar({ dueDate: '2027-01-31', recurrence: 'monthly' });
    await api(`/payables/${row.id}`, { method: 'PATCH', body: { dueDate: '2027-01-10' } });
    const salva = await getDb()('finance_payables').where({ id: row.id }).first();
    assert.equal(salva.series_day, 10);
  });

  it('PATCH de uma conta paga é permitido', async () => {
    const [row] = await criar({ paid: true });
    const { status, body } = await api(`/payables/${row.id}`, { method: 'PATCH', body: { description: 'Luz' } });
    assert.equal(status, 200);
    assert.equal(body.data.row.status, 'settled');
  });

  it('paga com outro valor, recusa pagar duas vezes e desfaz', async () => {
    const [row] = await criar();
    const paga = await api(`/payables/${row.id}/pay`, { method: 'POST', body: { paidAmountCents: 44_000 } });
    assert.equal(paga.status, 200, JSON.stringify(paga.body));
    assert.equal(paga.body.data.row.status, 'settled');
    assert.equal(paga.body.data.row.paidAt, today);
    assert.equal(paga.body.data.row.paidAmountCents, 44_000);
    assert.equal((await api(`/payables/${row.id}/pay`, { method: 'POST', body: {} })).status, 409);

    const reaberta = await api(`/payables/${row.id}/unpay`, { method: 'POST' });
    assert.equal(reaberta.status, 200);
    assert.equal(reaberta.body.data.row.status, 'due_today');
    assert.equal(reaberta.body.data.row.paidAt, null);
    assert.equal(reaberta.body.data.row.paidAmountCents, null);
    assert.equal((await api(`/payables/${row.id}/unpay`, { method: 'POST' })).status, 409);

    assert.equal((await trilha('finance.payable_paid', row.id)).length, 1);
    assert.equal((await trilha('finance.payable_unpaid', row.id)).length, 1);
  });

  it('pagamento sem informar valor usa o da conta; data futura ou inválida dá 400', async () => {
    const [row] = await criar();
    for (const body of [{ paidAt: addMonths(today, 1, day) }, { paidAt: '2027-02-30' }, { paidAmountCents: -1 }]) {
      assert.equal((await api(`/payables/${row.id}/pay`, { method: 'POST', body })).status, 400);
    }
    const { body } = await api(`/payables/${row.id}/pay`, { method: 'POST', body: { paidAt: '2026-01-02' } });
    assert.equal(body.data.row.paidAt, '2026-01-02');
    assert.equal(body.data.row.paidAmountCents, 45_000);
  });

  it('scope=one apaga só a linha', async () => {
    const rows = await criar({ recurrence: 'installments', installments: 3 });
    const { status, body } = await api(`/payables/${rows[1].id}`, { method: 'DELETE' });
    assert.equal(status, 200);
    assert.equal(body.data.deleted, 1);
    const restantes = await getDb()('finance_payables').whereIn('id', rows.map((r) => r.id)).orderBy('id');
    assert.deepEqual(restantes.map((r) => r.id), [rows[0].id, rows[2].id]);
    assert.ok(restantes.every((r) => !r.series_ended));
    assert.equal((await trilha('finance.payable_deleted', rows[1].id)).length, 1);
  });

  it('scope=following apaga as não pagas dali em diante, poupa a paga e encerra a série', async () => {
    const rows = await criar({ recurrence: 'installments', installments: 4 });
    await api(`/payables/${rows[2].id}/pay`, { method: 'POST', body: {} });
    const { status, body } = await api(`/payables/${rows[1].id}?scope=following`, { method: 'DELETE' });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.deleted, 2);
    const restantes = await getDb()('finance_payables').whereIn('id', rows.map((r) => r.id)).orderBy('id');
    assert.deepEqual(restantes.map((r) => r.id), [rows[0].id, rows[2].id]);
    assert.ok(restantes.every((r) => Boolean(r.series_ended)));
  });

  it('id que não existe ou não é número dá 404; scope desconhecido, 400', async () => {
    for (const id of ['999999', 'abc', '1e3']) {
      assert.equal((await api(`/payables/${id}`, { method: 'PATCH', body: {} })).status, 404, id);
    }
    const [row] = await criar();
    assert.equal((await api(`/payables/${row.id}?scope=all`, { method: 'DELETE' })).status, 400);
  });
});

describe('isolamento e guarda', () => {
  it('outro provedor recebe 404 no id e não vê nada na lista', async () => {
    await limpar();
    const [row] = await criar({ supplier: 'Só do A' });
    const bcrypt = (await import('bcryptjs')).default;
    await getDb()('tenants').insert({ slug: 'vizinho', name: 'Vizinho', status: 'active' });
    const outro = (await getDb()('tenants').where({ slug: 'vizinho' }).first()).id;
    const userId = await runInTenant(outro, () => User.create({
      username: 'dono-vizinho', password: bcrypt.hashSync('senha-de-teste-1', 10), role: 'admin'
    }));
    await runInTenant(outro, () => TenantUser.create({ tenantId: outro, userId, role: 'admin' }));
    const login = await call(`${panelUrl}/api/auth/login`, {
      method: 'POST', body: { username: 'dono-vizinho', password: 'senha-de-teste-1' }
    });
    const vizinho = login.body.data.token;

    for (const [method, path] of [
      ['PATCH', `/payables/${row.id}`], ['POST', `/payables/${row.id}/pay`],
      ['POST', `/payables/${row.id}/unpay`], ['DELETE', `/payables/${row.id}`]
    ]) {
      const { status } = await api(path, { method, body: method === 'DELETE' ? undefined : {} }, vizinho);
      assert.equal(status, 404, `${method} ${path}`);
    }
    const { body } = await api('/payables', {}, vizinho);
    assert.equal(body.data.total, 0);
    assert.deepEqual(body.data.suppliers, []);
    assert.equal(body.data.summary.open.count, 0);
  });

  it('exige sessão', async () => {
    assert.equal((await call(`${panelUrl}/api/finance/payables`)).status, 401);
  });
});
