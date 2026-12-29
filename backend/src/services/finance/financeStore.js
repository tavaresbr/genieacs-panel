/**
 * O que os serviços do financeiro dividem: o erro e a busca da linha. À parte
 * para o anexo e o cadastro não se importarem em círculo.
 */
import { tdb } from '../../config/database.js';

export class FinanceError extends Error {
  constructor(translationKey, status = 400, code = translationKey.split('.').pop()) {
    super(translationKey);
    this.translationKey = translationKey;
    this.status = status;
    this.code = code;
  }
}

export const fail = (name, status) => { throw new FinanceError(`finance.error.${name}`, status); };

/** A linha do provedor em escopo; a de outro (ou um id torto) é 404. */
export async function findRow(table, id) {
  const number = /^\d{1,9}$/.test(String(id)) ? Number(id) : 0;
  const row = number ? await tdb(table).where({ id: number }).first() : null;
  if (!row) fail('notFound', 404);
  return row;
}

export const findPayableRow = (id) => findRow('finance_payables', id);
