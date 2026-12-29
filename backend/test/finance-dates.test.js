import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, isRealDate, monthRange, statusOf, summarize } from '../src/services/finance/financeDates.js';

describe('addMonths', () => {
  it('recua para o fim do mês curto e volta ao dia desejado depois', () => {
    assert.equal(addMonths('2027-01-31', 1, 31), '2027-02-28');
    assert.equal(addMonths('2027-02-28', 1, 31), '2027-03-31');
    assert.equal(addMonths('2028-01-31', 1, 31), '2028-02-29');
  });

  it('vira o ano', () => {
    assert.equal(addMonths('2026-11-10', 3, 10), '2027-02-10');
    assert.equal(addMonths('2026-12-05', 0, 5), '2026-12-05');
  });
});

describe('isRealDate', () => {
  it('só aceita um dia que existe, em AAAA-MM-DD', () => {
    assert.equal(isRealDate('2028-02-29'), true);
    for (const ruim of ['2027-02-29', '2027-13-01', '2027-1-1', '31/01/2027', '', null, 20270101]) {
      assert.equal(isRealDate(ruim), false, String(ruim));
    }
  });
});

describe('statusOf', () => {
  const today = '2027-03-15';
  it('em aberto, vence hoje, vencida e quitada', () => {
    assert.equal(statusOf({ dueDate: '2027-03-16', settledAt: null }, today), 'open');
    assert.equal(statusOf({ dueDate: '2027-03-15', settledAt: null }, today), 'due_today');
    assert.equal(statusOf({ dueDate: '2027-03-14', settledAt: null }, today), 'overdue');
    assert.equal(statusOf({ dueDate: '2027-01-01', settledAt: '2027-03-01' }, today), 'settled');
  });
});

describe('monthRange', () => {
  it('do primeiro ao último dia do mês de hoje', () => {
    assert.deepEqual(monthRange('2027-02-10'), { from: '2027-02-01', to: '2027-02-28' });
    assert.deepEqual(monthRange('2026-12-29'), { from: '2026-12-01', to: '2026-12-31' });
  });
});

describe('summarize', () => {
  it('soma em aberto (com hoje e vencidas), hoje, vencidas e o pago no mês', () => {
    const rows = [
      { dueDate: '2026-12-10', amountCents: 100, settledAt: null },
      { dueDate: '2027-03-15', amountCents: 200, settledAt: null },
      { dueDate: '2027-04-10', amountCents: 400, settledAt: null },
      { dueDate: '2027-03-01', amountCents: 800, settledAt: '2027-03-02', settledAmountCents: 750 },
      // Paga no mês passado: fora de todas as somas.
      { dueDate: '2027-02-01', amountCents: 1600, settledAt: '2027-02-02', settledAmountCents: 1600 }
    ];
    assert.deepEqual(summarize(rows, '2027-03-15'), {
      open: { cents: 700, count: 3 },
      dueToday: { cents: 200, count: 1 },
      overdue: { cents: 100, count: 1 },
      settledMonth: { cents: 750, count: 1 }
    });
  });
});
