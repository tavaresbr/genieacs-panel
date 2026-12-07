import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_INVOICE_PATTERN, commissionCents, countsForLink, invoiceKey, monthsUntil, windowEnd
} from '../src/services/resellerRules.js';

const link = {
  started_at: new Date('2026-01-10T15:00:00Z'),
  ends_at: new Date('2026-07-10T15:00:00Z')
};
const fatura = (extra = {}) => ({
  id: '1', sgpId: '99', description: 'Mensalidade 12/2026', amount: 100,
  dueDate: '2026-02-10', paidAt: '2026-02-09', paid: true, ...extra
});
const conta = (invoice, l = link) => countsForLink(invoice, l, { pattern: DEFAULT_INVOICE_PATTERN });

describe('regras puras de indicação', () => {
  it('comissão em centavos, com piso', () => {
    assert.equal(commissionCents(99.9, 500), 499);
    assert.equal(commissionCents(100, 500), 500);
  });

  it('janela não ganha dias de brinde no fim do mês', () => {
    assert.equal(windowEnd(new Date('2026-08-31T00:00:00Z'), 6).toISOString(), '2027-02-28T00:00:00.000Z');
  });

  it('invoiceKey prefere sgpId', () => {
    assert.equal(invoiceKey({ id: 'a', sgpId: '7' }), '7');
    assert.equal(invoiceKey({ id: 'a', sgpId: null }), 'a');
  });

  it('só mensalidade paga dentro da janela conta', () => {
    assert.equal(conta(fatura()), true);
    assert.equal(conta(fatura({ description: 'Taxa de instalação' })), false);
    assert.equal(conta(fatura({ description: 'MENSALIDADÉ' })), true);
    assert.equal(conta(fatura({ description: 'Mensalidade 12/2026' })), true);
    assert.equal(conta(fatura({ description: 'Multa mensalidade 11/2026' })), false);
    assert.equal(conta(fatura({ description: 'Juros mensalidade' })), false);
    assert.equal(conta(fatura({ description: 'Acréscimo mensalidade' })), false);
    assert.equal(conta(fatura({ description: 'ACRESCIMO DE MENSALIDADE' })), false);
    assert.equal(conta(fatura({ description: 'Mensalidade + MULTA' })), false);
    assert.equal(conta(fatura({ paid: false })), false);
    assert.equal(conta(fatura({ amount: 0 })), false);
    assert.equal(conta(fatura({ paidAt: '2026-01-09' })), false);
    assert.equal(conta(fatura({ paidAt: '2026-01-10' })), true);
    assert.equal(conta(fatura({ paidAt: '2026-07-10' })), false);
    assert.equal(conta(fatura({ paidAt: '2026-07-09' })), true);
    assert.equal(conta(fatura({ paidAt: new Date('2026-07-10T15:00:00Z') })), false);
    assert.equal(conta(fatura({ paidAt: new Date('2026-01-10T14:59:59Z') })), false);
  });

  it('aceita datas do vínculo como texto', () => {
    const l = { started_at: '2026-01-10T15:00:00.000Z', ends_at: '2026-07-10T15:00:00.000Z' };
    assert.equal(conta(fatura(), l), true);
    assert.equal(conta(fatura({ paidAt: '2026-07-10' }), l), false);
  });
});

describe('o dia é o de Brasília (UTC-3), não o de UTC', () => {
  // 23:30 de 10/03 em Brasília já é 11/03 em UTC.
  const tarde = {
    started_at: new Date('2026-03-11T02:30:00Z'),
    ends_at: new Date('2026-09-11T02:30:00Z')
  };

  it('confirmação às 23h30 de Brasília: o pagamento do mesmo dia local conta', () => {
    assert.equal(conta(fatura({ paidAt: '2026-03-10' }), tarde), true);
    assert.equal(conta(fatura({ paidAt: '2026-03-09' }), tarde), false);
    assert.equal(conta(fatura({ paidAt: '2026-03-11' }), tarde), true);
  });

  it('o dia do fim da janela (local) já não conta; o anterior conta', () => {
    assert.equal(conta(fatura({ paidAt: '2026-09-09' }), tarde), true);
    assert.equal(conta(fatura({ paidAt: '2026-09-10' }), tarde), false);
  });

  it('pagamento com instante continua comparado por instante', () => {
    assert.equal(conta(fatura({ paidAt: new Date('2026-03-11T02:29:59Z') }), tarde), false);
    assert.equal(conta(fatura({ paidAt: new Date('2026-03-11T02:30:00Z') }), tarde), true);
  });

  it('monthsUntil conta meses no calendário de Brasília', () => {
    // 01/12 02:00Z = 30/11 23:00 em Brasília; 31/12 23:30Z = 31/12 20:30 lá.
    assert.equal(monthsUntil(new Date('2026-12-31T23:30:00Z'), new Date('2026-12-01T02:00:00Z')), 1);
    assert.equal(monthsUntil(new Date('2026-12-01T02:00:00Z'), new Date('2026-12-31T23:30:00Z')), 0);
    assert.equal(monthsUntil(new Date('2028-12-07T15:00:00Z'), new Date('2026-12-07T15:00:00Z')), 24);
  });
});
