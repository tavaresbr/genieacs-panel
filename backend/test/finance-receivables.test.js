import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';
import { listRoutes } from './helpers/routeInventory.js';

const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { default: AsaasCharge } = await import('../src/models/AsaasCharge.js');
const { default: AsaasCustomer } = await import('../src/models/AsaasCustomer.js');
const { default: AsaasProviderService } = await import('../src/services/asaasProviderService.js');
const { default: AsaasImportService } = await import('../src/services/asaasImportService.js');
const { default: AsaasProviderCustomerService } = await import('../src/services/asaasProviderCustomerService.js');
const { default: ModuleService } = await import('../src/services/moduleService.js');
const { permissionsOf } = await import('../src/config/permissions.js');
const { tinsert } = await import('../src/config/database.js');
const { hojeNoFuso } = await import('../src/utils/wa/waCobranca.js');
const { addMonths, monthRange } = await import('../src/services/finance/financeDates.js');
const { LIMITS } = await import('../src/services/finance/financeInput.js');

const DOC = '52998224725';
const SEM_CONTATO = '11144477735';
const today = hojeNoFuso();
const month = monthRange(today);
const day = Number(today.slice(8, 10));
const periodo = `from=${month.from}&to=${month.to}`;

let panelUrl;
let token;
let contatoKey;
let manualId;

before(async () => {
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'a-dona', password: 'senha-da-dona-1', email: 'a-dona@exemplo.test' }
  });
  token = setup.body.data.token;
});

after(async () => { await stopTestServers(); });

const api = (path, options = {}, bearer = token) => call(`${panelUrl}/api/finance${path}`, {
  ...options,
  headers: { ...authHeaders(bearer), ...(options.headers ?? {}) }
});

const lista = async (query = '', bearer = token) => {
  const { status, body } = await api(`/receivables${query}`, {}, bearer);
  assert.equal(status, 200, JSON.stringify(body));
  return body.data;
};

const base = (extra = {}) => ({
  customerName: 'Condomínio Sol',
  description: 'Instalação de fibra',
  amountCents: 30_000,
  dueDate: today,
  ...extra
});

const criar = async (extra) => {
  const { status, body } = await api('/receivables', { method: 'POST', body: base(extra) });
  assert.equal(status, 201, JSON.stringify(body));
  return body.data.row;
};

const trilha = (action) => getDb()('audit_log').where({ action });

const cobranca = (id, extra = {}, document = DOC) => asTenant(() => AsaasCharge.upsertFromAsaas({
  id, customerId: document === DOC ? 'cus_com' : 'cus_sem', status: 'PENDING', valueCents: 9_990,
  dueDate: today, description: `Mensalidade ${id}`, invoiceUrl: `https://asaas.test/i/${id}`, ...extra
}, { document, seenAt: new Date('2026-01-10T12:00:00Z') }));

/** O SQL que o pedido disparou. */
const consultas = async (fn) => {
  const vistas = [];
  const ouvir = (query) => vistas.push(query);
  getDb().on('query', ouvir);
  try { await fn(); } finally { getDb().off('query', ouvir); }
  return vistas;
};

/** Roda `fn` com o papel `admin` sem uma capacidade (o Set é o da própria matriz). */
const semCapacidade = async (capacidade, fn) => {
  const set = permissionsOf('admin');
  const owner = permissionsOf('owner');
  set.delete(capacidade);
  owner.delete(capacidade);
  try { return await fn(); } finally { set.add(capacidade); owner.add(capacidade); }
};

describe('sem Asaas configurado', () => {
  it('responde 200 só com os manuais e asaas.configured=false', async () => {
    await cobranca('pay_antes');
    const row = await criar({ document: '529.982.247-25' });
    manualId = Number(row.id.split(':')[1]);
    assert.deepEqual(row, {
      id: `manual:${manualId}`,
      source: 'manual',
      dueDate: today,
      customerName: 'Condomínio Sol',
      document: DOC,
      contract: null,
      description: 'Instalação de fibra',
      notes: null,
      amountCents: 30_000,
      status: 'due_today',
      settledAt: null,
      settledAmountCents: null,
      invoiceUrl: null,
      canSettle: true
    });
    const data = await lista();
    assert.deepEqual(data.rows, [row]);
    assert.equal(data.total, 1);
    assert.equal(data.pageSize, 25);
    assert.deepEqual(data.asaas, {
      configured: false, lastReadAt: null, webhookEnabled: false, canRefresh: false, canSettle: false
    });
    assert.equal(data.summary.open.count, 1);
    assert.equal((await trilha('finance.receivable_created')).length, 1);
    await getDb()('asaas_charges').del();
  });
});

describe('a lista junta Asaas e manuais', () => {
  before(async () => {
    const contato = await call(`${panelUrl}/api/contacts`, {
      method: 'POST', headers: authHeaders(token),
      body: { name: 'Maria Souza', document: DOC, personType: 'PF', whatsappPhone: '(93) 98111-0000' }
    });
    contatoKey = contato.body.data.key;
    await asTenant(async () => {
      await AsaasProviderService.saveConfig({
        enabled: true, environment: 'sandbox', apiKey: '$aact_hmlg_financeiro', allowWriteCharges: true
      });
      await AsaasCustomer.upsertFromAsaas({ id: 'cus_com', name: 'Maria do Asaas', document: DOC }, { seenAt: new Date() });
      await AsaasCustomer.upsertFromAsaas({ id: 'cus_sem', name: '=cmd', document: SEM_CONTATO }, { seenAt: new Date() });
      await tinsert('billing_charges', {
        period_end: today, amount_cents: 77_700, currency: 'BRL', provider: 'asaas', status: 'pending',
        gateway_charge_id: 'pay_plataforma'
      });
    });
    await cobranca('pay_futura', { dueDate: addMonths(today, 2, day) });
    await cobranca('pay_vencida', { status: 'OVERDUE', dueDate: addMonths(today, -3, day), valueCents: 5_000 }, SEM_CONTATO);
    await cobranca('pay_recebida', { status: 'RECEIVED', paymentDate: today, valueCents: 8_000 });
    await cobranca('pay_estornada', { status: 'REFUNDED' });
    await cobranca('pay_apagada', { deleted: true });
  });

  it('ordena por vencimento, sem estornada, apagada nem cobrança da plataforma', async () => {
    const data = await lista();
    assert.deepEqual(data.rows.map((r) => r.id), [
      'asaas:pay_vencida', 'asaas:pay_recebida', `manual:${manualId}`, 'asaas:pay_futura'
    ]);
    assert.equal(data.total, 4);
    assert.deepEqual(data.summary, {
      open: { cents: 44_990, count: 3 },
      dueToday: { cents: 30_000, count: 1 },
      overdue: { cents: 5_000, count: 1 },
      settledMonth: { cents: 8_000, count: 1 }
    });
    assert.deepEqual(data.asaas, {
      configured: true, lastReadAt: '2026-01-10T12:00:00.000Z', webhookEnabled: false,
      canRefresh: true, canSettle: true
    });
  });

  it('a linha do Asaas traz nome, contrato do contato e fatura', async () => {
    const [contato] = await getDb()('sgp_contacts').where({ document: DOC });
    await getDb()('sgp_contacts').where({ id: contato.id }).update({ contract: '5005' });
    try {
      const data = await lista('?source=asaas&status=received');
      assert.deepEqual(data.rows, [{
        id: 'asaas:pay_recebida',
        source: 'asaas',
        dueDate: today,
        customerName: 'Maria do Asaas',
        document: DOC,
        contract: '5005',
        description: 'Mensalidade pay_recebida',
        notes: null,
        amountCents: 8_000,
        status: 'settled',
        settledAt: today,
        settledAmountCents: 8_000,
        invoiceUrl: 'https://asaas.test/i/pay_recebida',
        canSettle: false
      }]);
    } finally {
      await getDb()('sgp_contacts').where({ id: contato.id }).update({ contract: contato.contract });
    }
  });

  it('o atraso antigo não some com o período do mês', async () => {
    const data = await lista(`?status=overdue&${periodo}`);
    assert.deepEqual(data.rows.map((r) => r.id), ['asaas:pay_vencida']);
    assert.equal(data.summary.overdue.count, 1);
    assert.deepEqual((await lista(`?status=open&${periodo}`)).rows.map((r) => r.id), [`manual:${manualId}`]);
  });

  it('filtra por origem e busca nome, documento e descrição', async () => {
    assert.deepEqual((await lista('?source=manual')).rows.map((r) => r.source), ['manual']);
    assert.equal((await lista('?source=asaas')).total, 3);
    assert.equal((await lista('?q=maria%20do')).total, 2);
    assert.equal((await lista('?q=111.444')).total, 1);
    assert.equal((await lista('?q=pay_futura')).total, 1);
    assert.equal((await lista('?q=fibra%202')).total, 0);
    for (const query of ['status=paid', 'source=sgp', 'from=2027-02-30']) {
      assert.equal((await api(`/receivables?${query}`)).status, 400, query);
    }
  });

  it('canSettle exige contato, allowWriteCharges e asaas.act', async () => {
    const pode = async () => {
      const data = await lista('?status=all');
      return Object.fromEntries(data.rows.map((r) => [r.id, r.canSettle]));
    };
    assert.equal((await pode())['asaas:pay_futura'], true);
    assert.equal((await pode())['asaas:pay_vencida'], false);
    await semCapacidade('asaas.act', async () => {
      assert.equal((await pode())['asaas:pay_futura'], false);
      assert.equal((await lista()).asaas.canSettle, false);
    });
    await asTenant(() => AsaasProviderService.saveConfig({ allowWriteCharges: false }));
    try {
      assert.equal((await pode())['asaas:pay_futura'], false);
      assert.equal((await lista()).asaas.canSettle, false);
    } finally {
      await asTenant(() => AsaasProviderService.saveConfig({ allowWriteCharges: true }));
    }
  });

  it('sem contacts.edit não se baixa no Asaas, mesmo com asaas.act (como na ficha do cliente)', async () => {
    const original = AsaasProviderCustomerService.settleCharge;
    let chamadas = 0;
    AsaasProviderCustomerService.settleCharge = async () => { chamadas += 1; return { charge: { id: 'pay_futura' } }; };
    try {
      await semCapacidade('contacts.edit', async () => {
        const data = await lista();
        assert.equal(data.asaas.canSettle, false);
        assert.equal(data.rows.find((r) => r.id === 'asaas:pay_futura').canSettle, false);
        const res = await api('/receivables/asaas/pay_futura/receive', { method: 'POST', body: {} });
        assert.equal(res.status, 403, JSON.stringify(res.body));
      });
      assert.equal(chamadas, 0);
    } finally {
      AsaasProviderCustomerService.settleCharge = original;
    }
  });

  it('com mais linhas que o teto, a lista avisa com truncated e a planilha recusa', async () => {
    assert.equal((await lista()).truncated, false);
    await getDb()('audit_log').where({ action: 'finance.exported' }).del();
    const teto = LIMITS.rows;
    try {
      // Três cobranças do Asaas e um lançamento manual: o corte pega a origem e a junção.
      LIMITS.rows = 2;
      const cortada = await lista();
      assert.equal(cortada.truncated, true);
      assert.equal(cortada.total, 2);
      assert.deepEqual(cortada.rows.map((r) => r.id), ['asaas:pay_vencida', 'asaas:pay_recebida']);
      const { status, body } = await api('/receivables?format=csv');
      assert.equal(status, 422, JSON.stringify(body));
      assert.equal(body.code, 'tooManyRows');
      // Só a junção passa do teto (3 do Asaas + 1 manual).
      LIMITS.rows = 3;
      assert.equal((await lista()).truncated, true);
      assert.equal((await api('/receivables?format=csv')).status, 422);
      assert.equal((await trilha('finance.exported')).length, 0);
      LIMITS.rows = 4;
      assert.equal((await lista()).truncated, false);
    } finally {
      LIMITS.rows = teto;
    }
  });

  it('a leitura do Asaas não conta a base a cada lista', async () => {
    const vistas = await consultas(() => lista());
    assert.deepEqual(vistas.map((q) => q.sql).filter((sql) => /count\(/i.test(sql)), []);
  });

  it('sem busca, só busca o nome dos clientes da página', async () => {
    const extras = Array.from({ length: 30 }, (_, i) => `pay_pag_${String(i).padStart(2, '0')}`);
    for (const [i, id] of extras.entries()) {
      await asTenant(() => AsaasCustomer.upsertFromAsaas({ id: `cus_pag_${i}`, name: `Cliente ${i}` }, { seenAt: new Date() }));
      await cobranca(id, { customerId: `cus_pag_${i}`, dueDate: addMonths(today, 3, day) });
    }
    try {
      let data;
      const vistas = await consultas(async () => { data = await lista('?source=asaas&page=2'); });
      assert.equal(data.total, 33);
      assert.equal(data.rows.length, 8);
      assert.ok(data.rows.every((r) => r.customerName), JSON.stringify(data.rows));
      const nomes = vistas.filter((q) => /asaas_customers/.test(q.sql));
      const pedidos = nomes.flatMap((q) => q.bindings.filter((b) => String(b).startsWith('cus_')));
      assert.equal(pedidos.length, 8);
      // Com busca, o nome de todas entra na comparação.
      assert.equal((await lista('?q=cliente%2029')).total, 1);
      const csv = await fetch(`${panelUrl}/api/finance/receivables?format=csv&source=asaas`, { headers: authHeaders(token) });
      assert.match(await csv.text(), /Cliente 29/);
    } finally {
      await getDb()('asaas_charges').whereIn('asaas_id', extras).del();
      await getDb()('asaas_customers').where('asaas_id', 'like', 'cus_pag_%').del();
      await getDb()('audit_log').where({ action: 'finance.exported' }).del();
    }
  });

  it('exporta CSV com fórmula neutralizada', async () => {
    const res = await fetch(`${panelUrl}/api/finance/receivables?format=csv&status=overdue`, { headers: authHeaders(token) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /contas-a-receber-\d{4}-\d{2}-\d{2}\.csv/);
    const linhas = (await res.text()).replace('﻿', '').trim().split('\r\n');
    assert.equal(linhas[0], 'Vencimento;Cliente;Documento;Descrição;Origem;Valor (R$);Situação;Recebido em;Valor recebido (R$)');
    const br = addMonths(today, -3, day).split('-').reverse().join('/');
    assert.equal(linhas[1], `${br};'=cmd;${SEM_CONTATO};Mensalidade pay_vencida;Asaas;50,00;Vencida;;`);
    const [linha] = await trilha('finance.exported');
    assert.equal(linha.subject_id, 'receivables');
  });

  it('settledFrom/settledTo filtram pelo dia do recebimento, nas duas origens', async () => {
    const antiga = await criar({ customerName: 'Antiga', dueDate: addMonths(today, -1, day) });
    const numero = antiga.id.split(':')[1];
    await api(`/receivables/${numero}/receive`, { method: 'POST', body: {} });
    await cobranca('pay_atrasada_paga', { status: 'RECEIVED', dueDate: addMonths(today, -2, day), paymentDate: today });
    // Vence neste mês, mas o dinheiro entrou antes: fora.
    await cobranca('pay_paga_antes', { status: 'RECEIVED', paymentDate: addMonths(today, -2, day) });
    try {
      const mes = `settledFrom=${month.from}&settledTo=${month.to}`;
      const esperado = ['asaas:pay_atrasada_paga', antiga.id, 'asaas:pay_recebida'];
      assert.deepEqual((await lista(`?status=received&${mes}`)).rows.map((r) => r.id), esperado);
      assert.deepEqual((await lista(`?${mes}`)).rows.map((r) => r.id), esperado);
      assert.deepEqual((await lista(`?status=open&${mes}`)).rows, []);
      const csv = await fetch(`${panelUrl}/api/finance/receivables?format=csv&${mes}`, { headers: authHeaders(token) });
      const texto = await csv.text();
      assert.match(texto, /Antiga/);
      assert.doesNotMatch(texto, /pay_futura|pay_paga_antes/);
      for (const query of ['settledFrom=2027-02-30', 'settledTo=ontem']) {
        assert.equal((await api(`/receivables?${query}`)).status, 400, query);
      }
    } finally {
      await getDb()('finance_receivables').where({ id: Number(numero) }).del();
      await getDb()('asaas_charges').whereIn('asaas_id', ['pay_atrasada_paga', 'pay_paga_antes']).del();
      // A trilha que este teste gravou não entra na contagem dos seguintes.
      await getDb()('audit_log').where({ subject_id: numero }).orWhere({ action: 'finance.exported' }).del();
    }
  });
});

describe('baixa de cobrança do Asaas', () => {
  const receber = (id, body = {}) => api(`/receivables/asaas/${id}/receive`, { method: 'POST', body });

  it('cobrança sem contato dá 409; desconhecida ou apagada, 404', async () => {
    const res = await receber('pay_vencida');
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.code, 'chargeWithoutContact');
    assert.ok(!res.body.message.startsWith('finance.'));
    assert.equal((await receber('pay_nao_existe')).status, 404);
    assert.equal((await receber('pay_apagada')).status, 404);
  });

  it('resolve a chave do contato e usa a baixa que já existe, com a mesma trilha', async () => {
    const original = AsaasProviderCustomerService.settleCharge;
    const chamadas = [];
    AsaasProviderCustomerService.settleCharge = async (...args) => {
      chamadas.push(args);
      return { charge: { id: args[1] } };
    };
    try {
      const res = await receber('pay_futura', { paymentDate: today });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual(chamadas, [[contatoKey, 'pay_futura', { paymentDate: today }]]);
    } finally {
      AsaasProviderCustomerService.settleCharge = original;
    }
    const [linha] = await trilha('contact.updated').orderBy('id', 'desc');
    assert.equal(linha.subject_id, contatoKey);
    assert.deepEqual(JSON.parse(linha.detail), { asaas: true, asaasChargeId: 'pay_futura', settled: true });
  });

  it('sem asaas.act dá 403', async () => {
    await semCapacidade('asaas.act', async () => {
      assert.equal((await receber('pay_futura')).status, 403);
    });
  });
});

describe('atualizar do Asaas', () => {
  const refresh = () => api('/receivables/asaas/refresh', { method: 'POST' });

  it('dispara a importação que já existe, com o limitador dela', async () => {
    const original = AsaasImportService.start;
    let chamadas = 0;
    AsaasImportService.start = async () => { chamadas += 1; };
    try {
      const res = await refresh();
      assert.equal(res.status, 202, JSON.stringify(res.body));
      assert.equal(chamadas, 1);
    } finally {
      AsaasImportService.start = original;
    }
    const rota = listRoutes().find((r) => r.path === '/api/finance/receivables/asaas/refresh');
    assert.ok(rota.handlers.join(' ').includes('asaasAdminLimiter'));
  });

  it('registra a atualização na trilha só quando a leitura começa de fato', async () => {
    await getDb()('audit_log').where({ action: 'finance.asaas_refresh' }).del();
    const original = AsaasImportService.start;
    try {
      AsaasImportService.start = async () => { throw new Error('já está lendo'); };
      assert.notEqual((await refresh()).status, 202);
      assert.equal((await trilha('finance.asaas_refresh')).length, 0);
      AsaasImportService.start = async () => {};
      assert.equal((await refresh()).status, 202);
      const linhas = await trilha('finance.asaas_refresh');
      assert.equal(linhas.length, 1);
      assert.equal(linhas[0].subject_type, 'finance');
      assert.equal(linhas[0].subject_id, 'asaas');
      // Nada de cliente na trilha.
      assert.deepEqual(JSON.parse(linhas[0].detail ?? '{}') ?? {}, {});
    } finally {
      AsaasImportService.start = original;
    }
  });

  it('sem asaas.config dá 403 e asaas.canRefresh=false', async () => {
    await semCapacidade('asaas.config', async () => {
      assert.equal((await refresh()).status, 403);
      assert.equal((await lista()).asaas.canRefresh, false);
    });
  });
});

describe('módulo Asaas desligado', () => {
  before(() => asTenant(() => ModuleService.setEnabled('asaas', false, { force: true })));
  after(() => asTenant(() => ModuleService.setEnabled('asaas', true, { force: true })));

  it('a lista se comporta como sem Asaas e as rotas do Asaas recusam', async () => {
    const data = await lista();
    assert.deepEqual(data.rows.map((r) => r.source), ['manual']);
    assert.equal(data.asaas.configured, false);
    for (const path of ['/receivables/asaas/refresh', '/receivables/asaas/pay_futura/receive']) {
      const res = await api(path, { method: 'POST', body: {} });
      assert.equal(res.status, 403, path);
      assert.equal(res.body.code, 'module_disabled', path);
    }
  });
});

describe('lançamentos manuais', () => {
  it('recusa dado inválido com 400 e não grava nada', async () => {
    const antes = (await getDb()('finance_receivables')).length;
    for (const extra of [
      { customerName: ' ' }, { customerName: 'x'.repeat(161) }, { description: '' }, { amountCents: 0 },
      { amountCents: '10' }, { dueDate: '2027-02-30' }, { document: '123' }, { document: 'abc' }, { document: 5 }
    ]) {
      const { status, body } = await api('/receivables', { method: 'POST', body: base(extra) });
      assert.equal(status, 400, JSON.stringify(extra));
      assert.ok(body.message && !body.message.startsWith('finance.'), body.message);
    }
    assert.equal((await getDb()('finance_receivables')).length, antes);
  });

  it('PATCH muda só o que veio e guarda o documento só com dígitos', async () => {
    const row = await criar({ notes: 'a' });
    const n = row.id.split(':')[1];
    const { status, body } = await api(`/receivables/${n}`, {
      method: 'PATCH', body: { document: '11.222.333/0001-81', notes: '' }
    });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.data.row.document, '11222333000181');
    assert.equal(body.data.row.notes, null);
    assert.equal(body.data.row.customerName, 'Condomínio Sol');
    assert.equal((await getDb()('finance_receivables').where({ id: n }).first()).document, '11222333000181');
    assert.equal((await trilha('finance.receivable_updated')).length, 1);
  });

  it('recebe, recusa receber duas vezes, desfaz e exclui', async () => {
    const n = (await criar()).id.split(':')[1];
    const post = (action, body) => api(`/receivables/${n}/${action}`, { method: 'POST', body });
    assert.equal((await post('unreceive')).status, 409);
    assert.equal((await post('receive', { receivedAt: addMonths(today, 1, day) })).status, 400);
    const recebida = await post('receive', { receivedAmountCents: 29_000 });
    assert.equal(recebida.status, 200, JSON.stringify(recebida.body));
    assert.equal(recebida.body.data.row.status, 'settled');
    assert.equal(recebida.body.data.row.settledAt, today);
    assert.equal(recebida.body.data.row.settledAmountCents, 29_000);
    assert.equal(recebida.body.data.row.canSettle, false);
    assert.equal((await post('receive', {})).status, 409);
    const reaberta = await post('unreceive');
    assert.equal(reaberta.body.data.row.status, 'due_today');
    assert.equal(reaberta.body.data.row.settledAmountCents, null);
    const apagada = await api(`/receivables/${n}`, { method: 'DELETE' });
    assert.equal(apagada.body.data.deleted, 1);
    assert.equal((await api(`/receivables/${n}`, { method: 'DELETE' })).status, 404);
    for (const action of ['received', 'unreceived', 'deleted']) {
      assert.equal((await trilha(`finance.receivable_${action}`)).length, 1, action);
    }
  });
});

describe('isolamento', () => {
  it('o provedor B não vê nem altera nada do A', async () => {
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
    await runInTenant(outro, () => AsaasProviderService.saveConfig({
      enabled: true, environment: 'sandbox', apiKey: '$aact_hmlg_vizinho', allowWriteCharges: true
    }));

    const data = await lista('', vizinho);
    assert.equal(data.total, 0);
    assert.equal(data.summary.open.count, 0);
    assert.equal(data.asaas.lastReadAt, null);
    for (const [method, path] of [
      ['PATCH', `/receivables/${manualId}`], ['DELETE', `/receivables/${manualId}`],
      ['POST', `/receivables/${manualId}/receive`], ['POST', `/receivables/${manualId}/unreceive`],
      ['POST', '/receivables/asaas/pay_futura/receive']
    ]) {
      const { status } = await api(path, { method, body: method === 'DELETE' ? undefined : {} }, vizinho);
      assert.equal(status, 404, `${method} ${path}`);
    }
  });
});
