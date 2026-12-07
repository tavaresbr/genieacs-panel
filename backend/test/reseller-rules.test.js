import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_INVOICE_PATTERN, commissionCents, countsForLink, invoiceKey, windowEnd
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
