import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asTenant, getDb, startTestServers, stopTestServers } from './helpers/harness.js';

const { default: Reseller } = await import('../src/models/Reseller.js');
const { default: Setting } = await import('../src/models/Setting.js');
const { default: SgpService } = await import('../src/services/sgpService.js');
const { default: SgpEventService } = await import('../src/services/sgpEventService.js');
const { default: WaDunningService } = await import('../src/services/waDunningService.js');
const {
  default: ResellerCommissionService, RECONCILE_BATCH, RECONCILE_INVOICE_LIMIT, isSafeInvoicePattern
} = await import('../src/services/resellerCommissionService.js');

/**
 * O motor de comissão da revenda: o evento de pagamento e a conferência diária
 * gravam a comissão por fatura paga (e o bônus na primeira), uma vez só.
 */

const NOW = new Date('2026-12-07T12:00:00Z');
const STARTED = new Date('2026-11-01T00:00:00Z');
const ENDS = new Date('2028-11-01T00:00:00Z');

/** As faturas que o SGP "tem", por contrato; o stub conta as chamadas. */
const faturas = new Map();
const falhar = new Set();
const chamadas = [];
const listInvoicesReal = SgpService.listInvoices;

function mensalidade(sgpId, extra = {}) {
  return {
    id: `D${sgpId}`, sgpId: String(sgpId), description: 'Mensalidade dezembro', amount: 99.9,
    dueDate: '2026-12-10', paidAt: '2026-12-05', paid: true, ...extra
  };
}

let revenda;
let revendaSuspensa;

async function vincular(reseller, contract, extra = {}) {
  return asTenant(() => Reseller.createLink({
    reseller_id: reseller.id, client_contract: contract, started_at: STARTED, ends_at: ENDS,
    commission_bp: 500, bonus_cents: 5000, window_months: 24, ...extra
  }));
}

const livro = (contract, kind = null) => asTenant(async () => {
  const link = await Reseller.linkByClient(contract);
  const q = getDb()('reseller_ledger').where({ link_id: link.id }).orderBy('id', 'asc');
  if (kind) q.where({ kind });
  return q;
});

const run = (fn) => asTenant(fn);

before(async () => {
  await startTestServers();
  SgpService.listInvoices = async ({ contract, onlyOpen, includeClosed }) => {
    chamadas.push({ contract, onlyOpen, includeClosed });
    if (falhar.has(contract)) throw new Error('sgp fora do ar');
    return { invoices: faturas.get(contract) ?? [], message: null };
  };
  revenda = await run(() => Reseller.create({ contract: '900', bonus_cents: 9999, commission_bp: 1000, window_months: 24 }));
  revendaSuspensa = await run(() => Reseller.create({
    contract: '901', bonus_cents: 5000, commission_bp: 500, window_months: 24, status: 'suspended'
  }));
});

after(async () => {
  SgpService.listInvoices = listInvoicesReal;
  await stopTestServers();
});

beforeEach(() => {
  chamadas.length = 0;
});

describe('ResellerCommissionService.onPayment', () => {
  it('(a) duas vezes a mesma fatura: uma comissão e um bônus', async () => {
    await vincular(revenda, 'A1');
    faturas.set('A1', [mensalidade(101)]);
    await run(() => ResellerCommissionService.onPayment('A1'));
    await run(() => ResellerCommissionService.onPayment('A1'));
    const comissoes = await livro('A1', 'commission');
    const bonus = await livro('A1', 'bonus');
    assert.equal(comissoes.length, 1);
    assert.equal(comissoes[0].invoice_key, '101');
    assert.equal(comissoes[0].status, 'accrued');
    assert.equal(bonus.length, 1);
    assert.equal(bonus[0].invoice_key, 'bonus');
    // O valor do vínculo, não o atual da revenda (9999).
    assert.equal(Number(bonus[0].amount_cents), 5000);
    assert.equal(bonus[0].status, 'accrued');
    assert.deepEqual(chamadas[0], { contract: 'A1', onlyOpen: false, includeClosed: true });
  });

  it('(b) evento e depois a conferência: continua um só', async () => {
    await vincular(revenda, 'B1');
    faturas.set('B1', [mensalidade(201)]);
    await run(() => ResellerCommissionService.onPayment('B1'));
    await run(() => ResellerCommissionService.schedulerPass({ now: NOW, force: true }));
    assert.ok(chamadas.some((c) => c.contract === 'B1' && chamadas.indexOf(c) > 0), 'a conferência leu B1');
    assert.equal((await livro('B1', 'commission')).length, 1);
    assert.equal((await livro('B1', 'bonus')).length, 1);
  });

  it('(c) "Taxa de instalação" paga: nenhum lançamento', async () => {
    await vincular(revenda, 'C1');
    faturas.set('C1', [mensalidade(301, { description: 'Taxa de instalação' })]);
    await run(() => ResellerCommissionService.onPayment('C1'));
    assert.equal((await livro('C1')).length, 0);
  });

  it('(d) paga antes de started_at: nenhum', async () => {
    await vincular(revenda, 'D1');
    faturas.set('D1', [mensalidade(401, { paidAt: '2026-10-20' })]);
    await run(() => ResellerCommissionService.onPayment('D1'));
    assert.equal((await livro('D1')).length, 0);
  });

  it('(e) R$ 99,90 a 5%: amount_cents 499', async () => {
    await vincular(revenda, 'E1');
    faturas.set('E1', [mensalidade(501)]);
    const r = await run(() => ResellerCommissionService.reconcileContract('E1'));
    const [c] = await livro('E1', 'commission');
    assert.equal(Number(c.amount_cents), 499);
    assert.equal(r.reversed, 0);
    assert.ok(r.accrued >= 1);
  });

  it('(f) a fatura que volta a não paga: accrued → reversed; paid → clawback −499', async () => {
    await vincular(revenda, 'F1');
    faturas.set('F1', [mensalidade(601), mensalidade(602, { dueDate: '2027-01-10', paidAt: '2026-12-06' })]);
    await run(() => ResellerCommissionService.onPayment('F1'));
    const [primeira, segunda] = await livro('F1', 'commission');
    await run(() => Reseller.updateLedger(segunda.id, { status: 'paid', paid_at: NOW, paid_by: 'op' }));

    faturas.set('F1', [
      mensalidade(601, { paid: false, paidAt: null }),
      mensalidade(602, { dueDate: '2027-01-10', paid: false, paidAt: null })
    ]);
    const r = await run(() => ResellerCommissionService.reconcileContract('F1'));
    // As duas comissões e o bônus, que sem nenhuma fatura paga não se sustenta.
    assert.equal(r.reversed, 3);
    const todas = await livro('F1');
    assert.equal(todas.find((l) => l.id === primeira.id).status, 'reversed');
    assert.equal(todas.find((l) => l.id === segunda.id).status, 'paid');
    const clawbacks = todas.filter((l) => l.kind === 'clawback');
    assert.equal(clawbacks.length, 1);
    assert.equal(Number(clawbacks[0].amount_cents), -499);
    assert.equal(clawbacks[0].invoice_key, '602:rev');

    // De novo: nada muda.
    const outra = await run(() => ResellerCommissionService.reconcileContract('F1'));
    assert.deepEqual(outra, { accrued: 0, reversed: 0 });
    assert.equal((await livro('F1', 'clawback')).length, 1);

  });

  it('paga de novo depois do estorno: reversed volta a accrued, sem duplicar', async () => {
    await vincular(revenda, 'R1');
    faturas.set('R1', [mensalidade(1101)]);
    await run(() => ResellerCommissionService.onPayment('R1'));
    faturas.set('R1', [mensalidade(1101, { paid: false, paidAt: null })]);
    await run(() => ResellerCommissionService.reconcileContract('R1'));
    assert.equal((await livro('R1', 'commission'))[0].status, 'reversed');

    faturas.set('R1', [mensalidade(1101)]);
    for (let i = 0; i < 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(() => ResellerCommissionService.onPayment('R1'));
      // eslint-disable-next-line no-await-in-loop
      await run(() => ResellerCommissionService.schedulerPass({ now: NOW, force: true }));
    }
    const comissoes = await livro('R1', 'commission');
    assert.equal(comissoes.length, 1);
    assert.equal(comissoes[0].invoice_key, '1101');
    assert.equal(comissoes[0].status, 'accrued');
    assert.equal(Number(comissoes[0].amount_cents), 499);
    assert.equal((await livro('R1', 'clawback')).length, 0);
    assert.equal((await livro('R1', 'bonus')).length, 1);
  });

  it('paga de novo depois do clawback: comissão nova :re, as velhas intactas', async () => {
    await vincular(revenda, 'R2');
    faturas.set('R2', [mensalidade(1201)]);
    await run(() => ResellerCommissionService.onPayment('R2'));
    const [velha] = await livro('R2', 'commission');
    await run(() => Reseller.updateLedger(velha.id, { status: 'paid', paid_at: NOW, paid_by: 'op' }));
    faturas.set('R2', [mensalidade(1201, { paid: false, paidAt: null })]);
    await run(() => ResellerCommissionService.reconcileContract('R2'));

    faturas.set('R2', [mensalidade(1201)]);
    for (let i = 0; i < 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(() => ResellerCommissionService.onPayment('R2'));
      // eslint-disable-next-line no-await-in-loop
      await run(() => ResellerCommissionService.schedulerPass({ now: NOW, force: true }));
    }
    const todas = await livro('R2');
    const comissoes = todas.filter((l) => l.kind === 'commission');
    assert.equal(comissoes.length, 2);
    const antiga = comissoes.find((l) => l.id === velha.id);
    assert.equal(antiga.status, 'paid');
    assert.equal(antiga.invoice_key, '1201');
    const nova = comissoes.find((l) => l.invoice_key === '1201:re');
    assert.equal(nova.status, 'accrued');
    assert.equal(Number(nova.amount_cents), 499);
    const clawbacks = todas.filter((l) => l.kind === 'clawback');
    assert.equal(clawbacks.length, 1);
    assert.equal(clawbacks[0].invoice_key, '1201:rev');
    assert.equal(Number(clawbacks[0].amount_cents), -499);

    // A :re estornada também: accrued → reversed, a velha continua paga.
    faturas.set('R2', [mensalidade(1201, { paid: false, paidAt: null })]);
    const r = await run(() => ResellerCommissionService.reconcileContract('R2'));
    // A comissão :re e o bônus (que tinha voltado com a fatura paga).
    assert.equal(r.reversed, 2);
    const depois = await livro('R2', 'commission');
    assert.equal(depois.find((l) => l.invoice_key === '1201:re').status, 'reversed');
    assert.equal(depois.find((l) => l.id === velha.id).status, 'paid');
    assert.equal((await livro('R2', 'clawback')).length, 1);
  });

  it('o bônus acompanha a fatura: estorno antes do acerto o desfaz, e a fatura paga de novo o devolve', async () => {
    await vincular(revenda, 'BN1');
    faturas.set('BN1', [mensalidade(1401)]);
    await run(() => ResellerCommissionService.onPayment('BN1'));
    assert.equal((await livro('BN1', 'bonus'))[0].status, 'accrued');

    faturas.set('BN1', [mensalidade(1401, { paid: false, paidAt: null })]);
    await run(() => ResellerCommissionService.reconcileContract('BN1'));
    const [estornado] = await livro('BN1', 'bonus');
    assert.equal(estornado.status, 'reversed');
    assert.equal((await livro('BN1', 'clawback')).length, 0);

    // Estorno repetido: nada muda.
    await run(() => ResellerCommissionService.reconcileContract('BN1'));
    assert.equal((await livro('BN1', 'bonus'))[0].status, 'reversed');

    // Paga de novo: o mesmo bônus volta, sem duplicar.
    faturas.set('BN1', [mensalidade(1401)]);
    for (let i = 0; i < 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(() => ResellerCommissionService.onPayment('BN1'));
    }
    const bonus = await livro('BN1', 'bonus');
    assert.equal(bonus.length, 1);
    assert.equal(bonus[0].status, 'accrued');
    assert.equal(Number(bonus[0].amount_cents), 5000);
  });

  it('o bônus já pago é abatido (clawback) no estorno, e paga de novo vira bônus novo :re', async () => {
    await vincular(revenda, 'BN2');
    faturas.set('BN2', [mensalidade(1501)]);
    await run(() => ResellerCommissionService.onPayment('BN2'));
    const [bonus] = await livro('BN2', 'bonus');
    await run(() => Reseller.updateLedger(bonus.id, { status: 'paid', paid_at: NOW, paid_by: 'op' }));

    faturas.set('BN2', [mensalidade(1501, { paid: false, paidAt: null })]);
    await run(() => ResellerCommissionService.reconcileContract('BN2'));
    await run(() => ResellerCommissionService.reconcileContract('BN2'));
    const claws = await livro('BN2', 'clawback');
    const doBonus = claws.filter((l) => l.invoice_key === 'bonus:rev');
    assert.equal(doBonus.length, 1);
    assert.equal(Number(doBonus[0].amount_cents), -5000);
    assert.equal(doBonus[0].status, 'accrued');
    assert.equal((await livro('BN2', 'bonus'))[0].status, 'paid');

    faturas.set('BN2', [mensalidade(1501)]);
    for (let i = 0; i < 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await run(() => ResellerCommissionService.reconcileContract('BN2'));
    }
    const bonuses = await livro('BN2', 'bonus');
    assert.equal(bonuses.length, 2);
    assert.equal(bonuses.find((l) => l.invoice_key === 'bonus:re').status, 'accrued');
    assert.equal(bonuses.find((l) => l.invoice_key === 'bonus').status, 'paid');
    assert.equal((await livro('BN2', 'clawback')).filter((l) => l.invoice_key === 'bonus:rev').length, 1);
  });

  it('o bônus fica enquanto OUTRA fatura paga o sustenta, e uma fatura que sumiu da lista não o desfaz', async () => {
    await vincular(revenda, 'BN3');
    faturas.set('BN3', [mensalidade(1601), mensalidade(1602, { dueDate: '2027-01-10', paidAt: '2026-12-06' })]);
    await run(() => ResellerCommissionService.onPayment('BN3'));
    faturas.set('BN3', [
      mensalidade(1601, { paid: false, paidAt: null }),
      mensalidade(1602, { dueDate: '2027-01-10', paidAt: '2026-12-06' })
    ]);
    await run(() => ResellerCommissionService.reconcileContract('BN3'));
    assert.equal((await livro('BN3', 'bonus'))[0].status, 'accrued');

    // As duas somem da resposta (paginação): sem "não paga" explícito, nada é estornado.
    faturas.set('BN3', []);
    await run(() => ResellerCommissionService.reconcileContract('BN3'));
    assert.equal((await livro('BN3', 'bonus'))[0].status, 'accrued');
  });

  it('clawback de revenda suspensa nasce held e volta com releaseHeld', async () => {
    const r4 = await run(() => Reseller.create({ contract: '904', commission_bp: 500 }));
    await vincular(r4, 'K1');
    faturas.set('K1', [mensalidade(1301)]);
    await run(() => ResellerCommissionService.onPayment('K1'));
    const [c] = await livro('K1', 'commission');
    await run(() => Reseller.updateLedger(c.id, { status: 'paid', paid_at: NOW, paid_by: 'op' }));
    await run(() => Reseller.update(r4.id, { status: 'suspended' }));
    faturas.set('K1', [mensalidade(1301, { paid: false, paidAt: null })]);
    await run(() => ResellerCommissionService.reconcileContract('K1'));
    const [claw] = await livro('K1', 'clawback');
    assert.equal(claw.status, 'held');
    assert.equal(Number(claw.amount_cents), -499);

    await run(() => Reseller.update(r4.id, { status: 'active' }));
    const r = await run(() => ResellerCommissionService.releaseHeld(r4.id, { now: NOW }));
    assert.equal(r.released, 1);
    assert.equal((await livro('K1', 'clawback'))[0].status, 'accrued');
  });

  it('resposta do tamanho do limite: avisa, e a paga mais nova ainda conta', async (t) => {
    assert.equal(RECONCILE_INVOICE_LIMIT, 24);
    await vincular(revenda, 'L1');
    const lista = [];
    for (let i = 0; i < RECONCILE_INVOICE_LIMIT - 1; i += 1) {
      lista.push(mensalidade(1400 + i, { paid: false, paidAt: null, dueDate: `2026-0${(i % 9) + 1}-10` }));
    }
    lista.push(mensalidade(1499, { dueDate: '2026-12-10', paidAt: '2026-12-06' }));
    faturas.set('L1', lista);
    const avisos = [];
    t.mock.method(console, 'warn', (msg) => { avisos.push(String(msg)); });
    let pedido;
    const stub = SgpService.listInvoices;
    t.mock.method(SgpService, 'listInvoices', async (args) => { pedido = args; return stub(args); });
    await run(() => ResellerCommissionService.onPayment('L1'));
    assert.equal(pedido.limit, RECONCILE_INVOICE_LIMIT);
    assert.ok(avisos.some((a) => a.includes('L1') && a.includes('cortada')), avisos.join('\n'));
    const comissoes = await livro('L1', 'commission');
    assert.equal(comissoes.length, 1);
    assert.equal(comissoes[0].invoice_key, '1499');
    assert.equal(Number(comissoes[0].amount_cents), 499);
  });

  it('a fatura que sumiu da lista do SGP não é estornada', async () => {
    await vincular(revenda, 'F2');
    faturas.set('F2', [mensalidade(651)]);
    await run(() => ResellerCommissionService.onPayment('F2'));
    faturas.set('F2', []);
    const r = await run(() => ResellerCommissionService.reconcileContract('F2'));
    assert.equal(r.reversed, 0);
    assert.equal((await livro('F2', 'commission'))[0].status, 'accrued');
  });

  it('(g) revenda suspensa: held; releaseHeld → accrued', async () => {
    await vincular(revendaSuspensa, 'G1');
    faturas.set('G1', [mensalidade(701)]);
    await run(() => ResellerCommissionService.onPayment('G1'));
    const antes = await livro('G1');
    assert.equal(antes.length, 2);
    assert.ok(antes.every((l) => l.status === 'held'));

    await run(() => Reseller.update(revendaSuspensa.id, { status: 'active' }));
    const r = await run(() => ResellerCommissionService.releaseHeld(revendaSuspensa.id, { now: NOW }));
    assert.equal(r.released, 2);
    assert.ok((await livro('G1')).every((l) => l.status === 'accrued'));
  });

  it('releaseHeld: vínculo de janela já vencida não volta a accrued', async () => {
    const r3 = await run(() => Reseller.create({ contract: '903', status: 'suspended', commission_bp: 500 }));
    await vincular(r3, 'G2', { ends_at: new Date('2026-12-20T00:00:00Z') });
    faturas.set('G2', [mensalidade(751)]);
    await run(() => ResellerCommissionService.onPayment('G2'));
    const depois = new Date('2027-01-05T00:00:00Z');
    const r = await run(() => ResellerCommissionService.releaseHeld(r3.id, { now: depois }));
    assert.equal(r.released, 0);
    assert.ok((await livro('G2')).every((l) => l.status !== 'accrued'));
  });

  it('releaseHeld: clawback retido volta SEMPRE, mesmo com a janela vencida; comissão retida não', async () => {
    const r5 = await run(() => Reseller.create({ contract: '905', commission_bp: 500 }));
    await vincular(r5, 'G3', { ends_at: new Date('2026-12-20T00:00:00Z') });
    const link = await run(() => Reseller.linkByClient('G3'));
    await getDb()('reseller_ledger').insert([
      { tenant_id: 1, reseller_id: r5.id, link_id: link.id, kind: 'commission', invoice_key: 'a', amount_cents: 500, status: 'held', created_at: new Date() },
      { tenant_id: 1, reseller_id: r5.id, link_id: link.id, kind: 'clawback', invoice_key: 'a:rev', amount_cents: -500, status: 'held', created_at: new Date() }
    ]);
    const depois = new Date('2027-01-05T00:00:00Z');
    const r = await run(() => ResellerCommissionService.releaseHeld(r5.id, { now: depois }));
    assert.equal(r.released, 1);
    assert.equal(r.kept, 1);
    const rows = await livro('G3');
    assert.equal(rows.find((l) => l.kind === 'clawback').status, 'accrued');
    assert.equal(rows.find((l) => l.kind === 'commission').status, 'held');
  });

  it('(h) contrato sem vínculo: listInvoices nem é chamado', async () => {
    faturas.set('H1', [mensalidade(801)]);
    await run(() => ResellerCommissionService.onPayment('H1'));
    assert.equal(chamadas.length, 0);
  });

  it('(i) listInvoices lança: onPayment não lança', async () => {
    await vincular(revenda, 'I1');
    falhar.add('I1');
    await assert.doesNotReject(() => run(() => ResellerCommissionService.onPayment('I1')));
    assert.equal(chamadas.length, 1);
    falhar.delete('I1');
  });

  it('o padrão da fatura vem de resellerInvoicePattern', async () => {
    await vincular(revenda, 'P1');
    faturas.set('P1', [mensalidade(901, { description: 'Plano Fibra 500' })]);
    await run(() => ResellerCommissionService.onPayment('P1'));
    assert.equal((await livro('P1')).length, 0);
    await run(() => Setting.upsert('resellerInvoicePattern', 'plano fibra'));
    await run(() => ResellerCommissionService.onPayment('P1'));
    assert.equal((await livro('P1', 'commission')).length, 1);
    await run(() => Setting.delete('resellerInvoicePattern'));
  });
});

describe('o padrão de fatura do provedor', () => {
  it('recusa repetição aninhada e texto longo; aceita os padrões comuns', () => {
    for (const ruim of ['(a+)+$', '(a*)*', '(a|b+)*', '(\\w+\\s?)+', '((a)+)+', '(a{2,})+', 'x'.repeat(201)]) {
      assert.equal(isSafeInvoicePattern(ruim), false, ruim);
    }
    for (const boa of ['mensalidade', 'plano fibra|mensalidade', '^(?!.*multa).*mensalidade', '(plano|mensalidade) \\d+', '[a+]+', '\\(a+\\)+']) {
      assert.equal(isSafeInvoicePattern(boa), true, boa);
    }
  });

  it('um padrão perigoso ou longo guardado cai no padrão, sem lançar e sem travar', async () => {
    await vincular(revenda, 'P2');
    faturas.set('P2', [mensalidade(1701, { description: `Mensalidade ${'a'.repeat(40)}!` })]);
    for (const ruim of ['(a+)+$', `${'a?'.repeat(100)}mensalidade`, '(']) {
      // eslint-disable-next-line no-await-in-loop
      await run(() => Setting.upsert('resellerInvoicePattern', ruim));
      const inicio = Date.now();
      // eslint-disable-next-line no-await-in-loop
      await assert.doesNotReject(() => run(() => ResellerCommissionService.reconcileContract('P2')));
      assert.ok(Date.now() - inicio < 1500, ruim);
    }
    // Caiu no padrão: a mensalidade comum rende comissão.
    assert.equal((await livro('P2', 'commission')).length, 1);
    await run(() => Setting.delete('resellerInvoicePattern'));
  });
});

describe('ResellerCommissionService.schedulerPass', () => {
  it('um contrato que falha não derruba os outros; uma vez por dia', async () => {
    await vincular(revenda, 'S1');
    await vincular(revenda, 'S2');
    falhar.add('S1');
    faturas.set('S2', [mensalidade(1001)]);
    await run(() => ResellerCommissionService.schedulerPass({ now: NOW, force: true }));
    falhar.delete('S1');
    assert.equal((await livro('S2', 'commission')).length, 1);

    // Mesmo dia, sem force: não roda de novo.
    chamadas.length = 0;
    await run(() => ResellerCommissionService.schedulerPass({ now: new Date(NOW.getTime() + 3600_000) }));
    assert.equal(chamadas.length, 0);
    // No dia seguinte, roda.
    await run(() => ResellerCommissionService.schedulerPass({ now: new Date(NOW.getTime() + 25 * 3600_000) }));
    assert.ok(chamadas.length > 0);
  });

  it('pagina: no máximo um lote por passada, retomando do cursor', async () => {
    assert.equal(RECONCILE_BATCH, 50);
    const amanha = new Date(NOW.getTime() + 3 * 24 * 3600_000);
    const vistos = new Set();
    let passadas = 0;
    // Começa uma varredura nova (force) e segue até o cursor voltar a zero.
    do {
      chamadas.length = 0;
      // eslint-disable-next-line no-await-in-loop
      await run(() => ResellerCommissionService.schedulerPass({ now: amanha, force: passadas === 0, batch: 3 }));
      assert.ok(chamadas.length <= 3);
      for (const c of chamadas) {
        assert.equal(vistos.has(c.contract), false, `${c.contract} lido duas vezes na mesma varredura`);
        vistos.add(c.contract);
      }
      passadas += 1;
      // eslint-disable-next-line no-await-in-loop
    } while (chamadas.length === 3 && passadas < 20);
    const todos = await run(() => getDb()('reseller_links').pluck('client_contract'));
    assert.deepEqual([...vistos].sort(), [...todos].map(String).sort());
    assert.ok(passadas > 1);
    // Varredura completa: sem force, no mesmo dia, não lê mais nada.
    chamadas.length = 0;
    await run(() => ResellerCommissionService.schedulerPass({ now: amanha, batch: 3 }));
    assert.equal(chamadas.length, 0);
  });
});

describe('o gancho no evento do SGP', () => {
  it('payment_confirmed chama onPayment com o contrato', async (t) => {
    const recebidos = [];
    t.mock.method(WaDunningService, 'onPayment', async () => ({ paid: 0, thanked: 0 }));
    t.mock.method(ResellerCommissionService, 'onPayment', async (contract) => { recebidos.push(contract); });
    await run(async () => {
      const { event } = await SgpEventService.store({
        source: 'webhook', dedupeKey: 'reseller-hook-1', type: 'payment_confirmed', contract: 'A1', payload: {}
      });
      await SgpEventService.processEvent(event);
    });
    assert.deepEqual(recebidos, ['A1']);
  });
});
