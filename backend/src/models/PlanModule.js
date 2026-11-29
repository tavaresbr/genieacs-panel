import { getDb } from '../config/database.js';
import { MODULES } from '../config/modules.js';

/**
 * Os módulos que cada plano INCLUI (0157).
 *
 * Lida fora de `tdb`, pelo motivo de `plans` e `addons`: não tem `tenant_id`
 * porque é do deploy inteiro. Quem escreve é só o console, atrás de
 * `requirePlatformAdmin`; o provedor lê as do PRÓPRIO plano, por
 * `subscriptions.plan_id`.
 */
const CODES = new Set(MODULES.map((m) => m.code));

class PlanModule {
  /** Os códigos de módulo que o plano inclui. */
  static async listForPlan(planId) {
    const id = Number(planId);
    if (!Number.isInteger(id) || id <= 0) return [];
    const rows = await getDb()('plan_modules').where({ plan_id: id }).select('module_code');
    return rows.map((row) => row.module_code).filter((code) => CODES.has(code));
  }

  /** `{ [planId]: string[] }` — a matriz inteira, para a tela do console. */
  static async matrix() {
    const rows = await getDb()('plan_modules').select('plan_id', 'module_code');
    const saida = {};
    for (const row of rows) {
      if (!CODES.has(row.module_code)) continue;
      (saida[row.plan_id] ??= []).push(row.module_code);
    }
    return saida;
  }

  /** Troca, de uma vez, o que o plano inclui. Códigos desconhecidos são ignorados. */
  static async replaceForPlan(planId, codes) {
    const id = Number(planId);
    const limpos = [...new Set((codes ?? []).map(String).filter((code) => CODES.has(code)))];
    await getDb().transaction(async (trx) => {
      await trx('plan_modules').where({ plan_id: id }).del();
      if (limpos.length) {
        await trx('plan_modules').insert(limpos.map((code) => ({ plan_id: id, module_code: code })));
      }
    });
    return limpos;
  }
}

export default PlanModule;
