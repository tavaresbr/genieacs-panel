/**
 * As contas de data do financeiro, sobre `AAAA-MM-DD`. Puro: "hoje" chega de
 * fora (`hojeNoFuso`), e a comparação de datas é a de texto.
 */

const pad = (n) => String(n).padStart(2, '0');

/** Quantos dias tem o mês (`month` de 1 a 12). */
const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** É um dia que existe, escrito como `AAAA-MM-DD`? */
export function isRealDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);
}

/** `quitada` vale mais que o vencimento: paga com atraso não está vencida. */
export function statusOf({ dueDate, settledAt }, today) {
  if (settledAt) return 'settled';
  if (dueDate < today) return 'overdue';
  return dueDate === today ? 'due_today' : 'open';
}

/**
 * `n` meses depois, no dia `day`; num mês que não o tem, o último dia. O dia
 * desejado vem de fora para a conta de 31 voltar ao 31 depois de fevereiro.
 */
export function addMonths(isoDate, n, day) {
  const [year, month] = isoDate.split('-').map(Number);
  const total = year * 12 + (month - 1) + n;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return `${y}-${pad(m)}-${pad(Math.min(day, daysIn(y, m)))}`;
}

/** O mês de `today`, do primeiro ao último dia. */
export function monthRange(today) {
  const [year, month] = today.split('-').map(Number);
  const prefix = today.slice(0, 7);
  return { from: `${prefix}-01`, to: `${prefix}-${pad(daysIn(year, month))}` };
}

/**
 * Os quatro cartões. `open` inclui o que vence hoje e o vencido; `settledMonth`
 * soma o valor efetivamente quitado no mês de `today`.
 *
 * @param {Array<{ dueDate: string, amountCents: number, settledAt?: string|null, settledAmountCents?: number|null }>} rows
 */
export function summarize(rows, today) {
  const zero = () => ({ cents: 0, count: 0 });
  const summary = { open: zero(), dueToday: zero(), overdue: zero(), settledMonth: zero() };
  const add = (bucket, cents) => {
    bucket.cents += Number(cents) || 0;
    bucket.count += 1;
  };
  const month = today.slice(0, 7);
  for (const row of rows) {
    const status = statusOf(row, today);
    if (status === 'settled') {
      if (row.settledAt.slice(0, 7) === month) add(summary.settledMonth, row.settledAmountCents);
      continue;
    }
    add(summary.open, row.amountCents);
    if (status === 'due_today') add(summary.dueToday, row.amountCents);
    if (status === 'overdue') add(summary.overdue, row.amountCents);
  }
  return summary;
}
