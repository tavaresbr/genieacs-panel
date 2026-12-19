import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { call, defaultTenantId, getDb, startTestServers, stopTestServers } = await import('./helpers/harness.js');
const { default: CustomerPortalPasswordService } = await import('../src/services/customerPortalPasswordService.js');
const { default: SgpService } = await import('../src/services/sgpService.js');

/**
 * GET /api/customer/reseller: o painel da revenda no portal do assinante. O
 * contrato vem da ONT da sessão; a resposta nunca leva dado do cliente vinculado
 * além do nome curto e da situação financeira.
 */
let portalUrl;
let tenantId;
const sessions = {};
const DAY = 86_400_000;
// O dia de hoje é o de Brasília (UTC−3), como no servidor; em UTC, entre 21h e meia-noite o teste errava por um dia.
const ymd = (offsetDays) => new Date(Date.now() - 3 * 3_600_000 + offsetDays * DAY).toISOString().slice(0, 10);

async function entrar(db, customerId, deviceId, contract, n) {
  const created = await CustomerPortalPasswordService.createRecord();
  await db('customer_accounts').insert({
    tenant_id: tenantId, customer_id: customerId, device_id: deviceId, identity_hash: String(n).padEnd(64, '0'),
    software_id: 'V1', pppoe_username: `u${n}@isp`, active: true, ...created.record
  });
  await db('sgp_links').insert({ tenant_id: tenantId, device_id: deviceId, contract, client_name: 'Sessão', state: 'active' });
  const login = await call(`${portalUrl}/api/customer/login`, { method: 'POST', body: { customerId, password: created.password } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.response.headers.getSetCookie().find((e) => e.startsWith('skygp_portal_session=')).split(';')[0];
}

const reseller = (cookie) => call(`${portalUrl}/api/customer/reseller`, { headers: cookie ? { Cookie: cookie } : {} });

let invoiceCalls = [];
const listReal = SgpService.listInvoices;
let stub = async () => ({ invoices: [] });

before(async () => {
  ({ portalUrl } = await startTestServers());
  const db = getDb();
  tenantId = await defaultTenantId();
  sessions.plain = await entrar(db, 'CSG-RESPLN1-111111', 'dev-plain', 'P-1', 1);
  sessions.rev = await entrar(db, 'CSG-RESREV1-222222', 'dev-rev', 'R-1', 2);
  sessions.susp = await entrar(db, 'CSG-RESSUS1-333333', 'dev-susp', 'R-2', 3);
  sessions.ended = await entrar(db, 'CSG-RESEND1-444444', 'dev-end', 'R-3', 4);

  const acc = (contract, status) => ({ tenant_id: tenantId, contract, status, created_at: new Date(), updated_at: new Date() });
  const ids = {};
  for (const [c, s] of [['R-1', 'active'], ['R-2', 'suspended'], ['R-3', 'ended'], ['R-OTHER', 'active']]) {
    const r = await db('reseller_accounts').insert(acc(c, s)).returning('id');
    ids[c] = typeof r[0] === 'object' ? r[0].id : r[0];
  }
  const contato = (contract, name, extra = {}) => ({ tenant_id: tenantId, contract, client_name: name, state: 'active', ...extra });
  await db('sgp_contacts').insert([
    contato('C-LATE', 'ANA LIMA SOUZA', { phone_e164: '+5511999887766', document: '12345678909', status_label: 'Rua Secreta 77 ana-secreta@exemplo.test' }),
    contato('C-OK', 'Bruno'),
    contato('C-NONE', 'carla dias'),
    contato('C-ENDED', 'Dani Rocha'),
    contato('C-OTHER', 'Eduardo Outro')
  ]);
  const link = (reseller, client, started, ends) => ({
    tenant_id: tenantId, reseller_id: ids[reseller], client_contract: client,
    started_at: new Date(started), ends_at: ends ? new Date(ends) : null, commission_bp: 500, bonus_cents: 5000, window_months: 12
  });
  const linkIds = {};
  for (const row of [
    link('R-1', 'C-LATE', Date.now() - 40 * DAY, Date.now() + 200 * DAY),
    link('R-1', 'C-OK', Date.now() - 30 * DAY, Date.now() + 100 * DAY),
    link('R-1', 'C-NONE', Date.now() - 20 * DAY, Date.now() + 40 * DAY),
    link('R-1', 'C-ENDED', Date.now() - 400 * DAY, Date.now() - 2 * DAY),
    link('R-OTHER', 'C-OTHER', Date.now() - 10 * DAY, Date.now() + 100 * DAY)
  ]) {
    const r = await db('reseller_links').insert(row).returning('id');
    linkIds[row.client_contract] = typeof r[0] === 'object' ? r[0].id : r[0];
  }
  await db('reseller_links').insert({ ...link('R-2', 'C-SUSP', Date.now() - DAY, Date.now() + DAY * 90) });
  await db('reseller_links').insert({ ...link('R-3', 'C-END2', Date.now() - DAY, Date.now() + DAY * 90) });
  const led = (reseller, kind, key, cents, status) => ({
    tenant_id: tenantId, reseller_id: ids[reseller], link_id: linkIds['C-LATE'], kind, invoice_key: key,
    amount_cents: cents, status, created_at: new Date()
  });
  await db('reseller_ledger').insert([
    led('R-1', 'bonus', 'bonus', 5000, 'accrued'),
    led('R-1', 'commission', 'a', 700, 'accrued'),
    led('R-1', 'clawback', 'b', -200, 'accrued'),
    led('R-1', 'commission', 'c', 900, 'paid'),
    led('R-1', 'commission', 'd', 300, 'held'),
    led('R-OTHER', 'commission', 'x', 99999, 'accrued')
  ]);
  await db('sgp_billing_status').insert([
    { tenant_id: tenantId, contract: 'C-LATE', oldest_due_date: ymd(-5), checked_at: new Date() },
    { tenant_id: tenantId, contract: 'C-OK', oldest_due_date: ymd(10), checked_at: new Date() },
    { tenant_id: tenantId, contract: 'C-OTHER', oldest_due_date: ymd(-9), checked_at: new Date() }
  ]);
  SgpService.listInvoices = (args) => stub(args);
  stub = async (args) => {
    invoiceCalls.push(args);
    if (args.contract === 'C-OK') throw new Error('SGP fora do ar');
    return { invoices: [{ amount: 89.9, dueDate: ymd(-5), paid: false }] };
  };
});

after(async () => {
  SgpService.listInvoices = listReal;
  await stopTestServers();
});

describe('GET /api/customer/reseller', () => {
  it('sem sessão, 401', async () => {
    assert.equal((await reseller()).status, 401);
  });

  it('cliente comum, revenda suspensa e encerrada: só isReseller false', async () => {
    for (const k of ['plain', 'susp', 'ended']) {
      const res = await reseller(sessions[k]);
      assert.equal(res.status, 200, k);
      assert.deepEqual(res.body.data, { isReseller: false }, k);
    }
  });

  it('revenda ativa: só os vínculos dela, situação, resumo e nada do cliente', async () => {
    invoiceCalls = [];
    const res = await reseller(sessions.rev);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const d = res.body.data;
    assert.equal(d.isReseller, true);
    assert.deepEqual(Object.keys(d.rates).sort(), ['bonusCents', 'commissionBp', 'windowMonths']);
    assert.equal(d.link, null, 'sem endereço do portal configurado, sem link');
    // O extrato: só os lançamentos DELA, com o cliente pelo nome curto e sem contrato.
    assert.ok(Array.isArray(d.statement) && d.statement.length > 0);
    assert.deepEqual(Object.keys(d.statement[0]).sort(), ['amountCents', 'client', 'createdAt', 'id', 'kind', 'paidAt', 'status']);
    assert.equal(d.statement.reduce((t, e) => t + e.amountCents, 0) >= 0, true);
    assert.deepEqual(d.summary, { linkCount: 4, lateCount: 1, dueCents: 5500, paidCents: 900, pendingCount: 0 });
    // started_at descendente
    assert.deepEqual(d.links.map((l) => l.displayName), ['Carla D.', 'Bruno', 'Ana S.', 'Dani R.']);
    const [none, ok, late, ended] = d.links;
    assert.equal(none.state, 'none');
    assert.equal(none.daysLate, 0);
    assert.equal(none.openAmount, null);
    assert.equal(ok.state, 'ok');
    assert.equal(ok.openAmount, null, 'SGP falhou: openAmount null, resposta segue');
    assert.equal(late.state, 'late');
    assert.equal(late.daysLate, 5);
    assert.equal(late.openAmount, 89.9);
    assert.equal(late.dueDate, ymd(-5));
    assert.equal(ended.state, 'ended');
    assert.equal(ended.monthsLeft, 0);
    assert.ok(late.monthsLeft >= 6 && late.monthsLeft <= 7, String(late.monthsLeft));
    // O SGP só é lido para quem tem fatura em aberto, e pelo contrato do vínculo.
    assert.deepEqual(invoiceCalls.map((c) => c.contract).sort(), ['C-LATE', 'C-OK']);
    assert.ok(invoiceCalls.every((c) => c.onlyOpen === true && c.limit === 6));

    const raw = JSON.stringify(res.body);
    for (const secret of ['5511999887766', '12345678909', 'ana-secreta', 'Rua Secreta', 'C-LATE', 'C-OK', 'C-OTHER', 'R-1', 'R-OTHER',
      'ANA LIMA SOUZA', 'Eduardo', 'client_contract', 'reseller_id', '99999']) {
      assert.ok(!raw.includes(secret), `vazou ${secret}`);
    }
    assert.deepEqual(Object.keys(late).sort(),
      ['canRemind', 'daysLate', 'displayName', 'dueDate', 'id', 'monthsLeft', 'nextRemindAt', 'openAmount', 'state']);
    assert.equal(late.canRemind, false, 'sem modelo de lembrete escolhido, o botão não aparece');
    assert.equal(late.nextRemindAt, null);
    assert.ok(Number.isInteger(late.id));
  });
});

async function novaRevenda(label, n, links) {
  const db = getDb();
  const cookie = await entrar(db, `CSG-RS${label}AAA1-${String(n).repeat(6)}`, `dev-${label}`, `RV-${label}`, 10 + n);
  const r = await db('reseller_accounts').insert({
    tenant_id: tenantId, contract: `RV-${label}`, status: 'active', created_at: new Date(), updated_at: new Date()
  }).returning('id');
  const rid = typeof r[0] === 'object' ? r[0].id : r[0];
  for (const l of links) {
    await db('sgp_contacts').insert({ tenant_id: tenantId, contract: l.c, client_name: `Cli ${l.c}`, state: 'active' });
    await db('reseller_links').insert({
      tenant_id: tenantId, reseller_id: rid, client_contract: l.c, started_at: new Date(Date.now() - l.age * DAY),
      ends_at: new Date(Date.now() + 200 * DAY), commission_bp: 0, bonus_cents: 0, window_months: 12
    });
    await db('sgp_billing_status').insert({ tenant_id: tenantId, contract: l.c, oldest_due_date: ymd(l.due), checked_at: new Date() });
  }
  return cookie;
}

describe('leitura do valor no SGP', () => {
  it('só vale a fatura em aberto do vencimento mostrado; sem par, null', async () => {
    const cookie = await novaRevenda('M', 5, [{ c: 'M-1', age: 5, due: -3 }, { c: 'M-2', age: 4, due: -4 }]);
    stub = async ({ contract }) => (contract === 'M-1'
      ? { invoices: [
        { amount: 1, dueDate: ymd(-30), paid: true },
        { amount: 10, dueDate: ymd(-3), paid: false },
        { amount: 99, dueDate: ymd(20), paid: false }] }
      : { invoices: [{ amount: 7, dueDate: ymd(20), paid: false }] });
    const d = (await reseller(cookie)).body.data;
    // started_at desc: M-2 (mais novo) vem antes de M-1.
    assert.equal(d.links[1].openAmount, 10);
    assert.equal(d.links[0].openAmount, null);
  });

  it('o teto de 20 leituras vai primeiro aos atrasados', async () => {
    const links = [];
    for (let i = 0; i < 5; i += 1) links.push({ c: `L-${i}`, age: 100 + i, due: -2 - i });
    for (let i = 0; i < 17; i += 1) links.push({ c: `K-${i}`, age: 10 + i, due: 10 + i });
    const cookie = await novaRevenda('N', 6, links);
    const calls = [];
    stub = async ({ contract }) => {
      calls.push(contract);
      const due = links.find((l) => l.c === contract).due;
      return { invoices: [{ amount: 50, dueDate: ymd(due), paid: false }] };
    };
    const d = (await reseller(cookie)).body.data;
    assert.ok(calls.length <= 20, String(calls.length));
    const late = d.links.filter((l) => l.state === 'late');
    assert.equal(late.length, 5);
    assert.ok(late.every((l) => l.openAmount === 50));
    assert.equal(d.links.length, 22);
  });

  it('SGP que não responde: a resposta sai no prazo com openAmount null', async () => {
    process.env.RESELLER_SGP_BUDGET_MS = '300';
    try {
      const cookie = await novaRevenda('P', 7, [{ c: 'P-1', age: 3, due: -3 }, { c: 'P-2', age: 2, due: -2 }]);
      stub = () => new Promise(() => {});
      const t0 = Date.now();
      const res = await reseller(cookie);
      assert.ok(Date.now() - t0 < 3000);
      assert.equal(res.status, 200);
      assert.ok(res.body.data.links.every((l) => l.openAmount === null && l.state === 'late'));
    } finally {
      delete process.env.RESELLER_SGP_BUDGET_MS;
    }
  });
});
