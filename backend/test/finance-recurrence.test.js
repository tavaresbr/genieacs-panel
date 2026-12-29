import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} from './helpers/harness.js';

const { default: PayablesService } = await import('../src/services/finance/payablesService.js');
const { default: SchedulerService } = await import('../src/services/schedulerService.js');
const { isSqlite } = await import('../src/config/database.js');

let panelUrl;
let token;
let tenantId;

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

beforeEach(async () => { await getDb()('finance_payables').del(); });

const api = (path, options = {}) => call(`${panelUrl}/api/finance${path}`, {
  ...options,
  headers: authHeaders(token)
});

const base = (extra = {}) => ({
  supplier: 'Provedor de Link',
  category: 'link',
  description: 'Link dedicado',
  amountCents: 120_000,
  dueDate: '2027-01-31',
  recurrence: 'monthly',
  ...extra
});

const criar = async (extra) => {
  const { status, body } = await api('/payables', { method: 'POST', body: base(extra) });
  assert.equal(status, 201, JSON.stringify(body));
  return body.data.rows;
};

const rodar = (today) => runInTenant(tenantId, () => PayablesService.rollMonthly(today));
const linhas = () => getDb()('finance_payables').orderBy('due_date', 'asc').orderBy('id', 'asc');
const vencimentos = async () => (await linhas()).map((r) => r.due_date);

describe('rollMonthly', () => {
  it('31/01 paga gera 28/02 uma vez só; vencida a de 28/02, volta ao 31/03', async () => {
    await criar({ paymentMethod: 'pix', notes: 'contrato 9' });
    // Paga sem a seguinte ter nascido junto, e antes de vencer: é a rotina que a cria.
    await getDb()('finance_payables').update({ paid_at: '2027-01-15', paid_amount_cents: 120_000 });
    assert.equal(await rodar('2027-01-15'), 1);
    assert.equal(await rodar('2027-01-15'), 0);
    assert.deepEqual(await vencimentos(), ['2027-01-31', '2027-02-28']);

    const [primeira, segunda] = await linhas();
    for (const coluna of ['supplier', 'category', 'description', 'payment_method', 'notes',
      'recurrence', 'series_id', 'series_day']) {
      assert.equal(segunda[coluna], primeira[coluna], coluna);
    }
    assert.equal(Number(segunda.amount_cents), 120_000);
    assert.equal(segunda.paid_at, null);
    assert.equal(segunda.paid_amount_cents, null);
    assert.equal(segunda.attachment_path, null);

    assert.equal(await rodar('2027-02-28'), 0, 'vence hoje ainda não é vencida');
    assert.equal(await rodar('2027-03-01'), 1);
    assert.deepEqual(await vencimentos(), ['2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('uma série que falha não impede as demais, e o erro diz qual', async (t) => {
    await criar({ supplier: 'Primeira', dueDate: '2027-01-10' });
    await criar({ supplier: 'Segunda' });
    const [quebrada] = await linhas();
    // `transaction` é só-leitura no knex, mas configurável: a primeira chamada falha.
    const db = getDb();
    const original = Object.getOwnPropertyDescriptor(db, 'transaction');
    let chamadas = 0;
    Object.defineProperty(db, 'transaction', {
      ...original,
      value: (...args) => {
        chamadas += 1;
        return chamadas === 1 ? Promise.reject(new Error('disco cheio')) : original.value.apply(db, args);
      }
    });
    const erro = t.mock.method(console, 'error', () => {});
    try {
      assert.equal(await rodar('2027-06-15'), 1);
    } finally {
      Object.defineProperty(db, 'transaction', original);
    }
    assert.equal(erro.mock.callCount(), 1);
    assert.ok(erro.mock.calls[0].arguments.join(' ').includes(quebrada.series_id));
    assert.deepEqual((await linhas()).map((r) => r.supplier), ['Primeira', 'Segunda', 'Segunda']);
  });

  it('atrasada de meses cria uma por chamada', async () => {
    await criar();
    assert.equal(await rodar('2027-06-15'), 1);
    assert.deepEqual(await vencimentos(), ['2027-01-31', '2027-02-28']);
  });

  it('duas chamadas ao mesmo tempo não criam em dobro', async () => {
    await criar();
    const criadas = await Promise.all([rodar('2027-02-01'), rodar('2027-02-01')]);
    assert.equal(criadas[0] + criadas[1], 1);
    assert.equal((await linhas()).length, 2);
  });

  it('série encerrada, conta avulsa e parcelada não geram nada', async () => {
    await criar({ paid: true });
    await getDb()('finance_payables').update({ series_ended: true });
    await criar({ recurrence: 'none' });
    await criar({ recurrence: 'installments', installments: 2 });
    assert.equal(await rodar('2030-01-01'), 0);
  });

  it('o agendador roda uma vez por dia por provedor', async () => {
    await criar({ dueDate: '2026-01-31' });
    await runInTenant(tenantId, () => SchedulerService.runJobs());
    await runInTenant(tenantId, () => SchedulerService.runJobs());
    assert.deepEqual(await vencimentos(), ['2026-01-31', '2026-02-28']);
  });
});

describe('POST /pay de uma mensal', () => {
  it('cria a seguinte na hora e a devolve em data.next; repetir a baixa não duplica', async () => {
    const [row] = await criar();
    const paga = await api(`/payables/${row.id}/pay`, { method: 'POST', body: {} });
    assert.equal(paga.status, 200, JSON.stringify(paga.body));
    assert.equal(paga.body.data.next.dueDate, '2027-02-28');
    assert.equal(paga.body.data.next.paidAt, null);
    assert.equal((await linhas()).length, 2);

    await api(`/payables/${row.id}/unpay`, { method: 'POST' });
    const denovo = await api(`/payables/${row.id}/pay`, { method: 'POST', body: {} });
    assert.equal(denovo.body.data.next, null);
    assert.equal((await linhas()).length, 2);
  });

  it('conta que não se repete devolve next nulo', async () => {
    const [row] = await criar({ recurrence: 'none' });
    const { body } = await api(`/payables/${row.id}/pay`, { method: 'POST', body: {} });
    assert.equal(body.data.next, null);
    assert.equal((await linhas()).length, 1);
  });
});

describe('excluir de uma série mensal', () => {
  it('scope=one na mais recente cria antes a do mês seguinte, e a apagada não volta', async () => {
    const [row] = await criar();
    const { status, body } = await api(`/payables/${row.id}`, { method: 'DELETE' });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.deleted, 1);
    assert.deepEqual(await vencimentos(), ['2027-02-28']);
    assert.equal(await rodar('2027-02-01'), 0);
    assert.equal(await rodar('2027-03-01'), 1);
    assert.deepEqual(await vencimentos(), ['2027-02-28', '2027-03-31']);
  });

  it('scope=one numa antiga, ou em série encerrada, não cria nada', async () => {
    const [primeira] = await criar({ paid: true });
    await rodar('2027-02-01');
    await api(`/payables/${primeira.id}`, { method: 'DELETE' });
    assert.deepEqual(await vencimentos(), ['2027-02-28']);

    await getDb()('finance_payables').update({ series_ended: true });
    const [ultima] = await linhas();
    await api(`/payables/${ultima.id}`, { method: 'DELETE' });
    assert.deepEqual(await vencimentos(), []);
  });

  it('scope=following apaga e encerra numa transação só', { skip: !isSqlite() }, async () => {
    await criar({ paid: true });
    await rodar('2027-02-01');
    const [, segunda] = await linhas();
    await getDb().raw(`CREATE TRIGGER fin_presa BEFORE UPDATE OF series_ended ON finance_payables
      BEGIN SELECT RAISE(ABORT, 'presa'); END`);
    try {
      const { status } = await api(`/payables/${segunda.id}?scope=following`, { method: 'DELETE' });
      assert.equal(status, 500);
      assert.equal((await linhas()).length, 2);
    } finally {
      await getDb().raw('DROP TRIGGER fin_presa');
    }
  });
});

describe('notas', () => {
  it('recusa o que não é texto, ao criar e ao editar', async () => {
    for (const notes of [7, true, ['a'], { a: 1 }]) {
      const { status, body } = await api('/payables', { method: 'POST', body: base({ notes }) });
      assert.equal(status, 400, JSON.stringify(notes));
      assert.ok(body.message && !body.message.startsWith('finance.'), body.message);
    }
    assert.equal((await linhas()).length, 0);
    const [row] = await criar({ notes: null });
    assert.equal(row.notes, null);
    assert.equal((await api(`/payables/${row.id}`, { method: 'PATCH', body: { notes: 1 } })).status, 400);
  });
});
