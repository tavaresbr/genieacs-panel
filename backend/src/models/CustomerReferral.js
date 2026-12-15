import { getDb, tdb, tinsertReturningId } from '../config/database.js';

export const REFERRAL_STATUSES = Object.freeze(['new', 'contacted', 'won', 'rewarded', 'lost']);

/**
 * As indicações dos clientes: quem um cliente indicou pelo link dele.
 *
 * Uma linha por indicado. Tudo passa por `tdb`, então cada provedor só vê as
 * suas.
 */
class CustomerReferral {
  static async getById(id) {
    return (await tdb('customer_referrals').where({ id }).first()) || null;
  }

  static async create(row) {
    const now = new Date();
    const id = await tinsertReturningId('customer_referrals', { ...row, created_at: now, updated_at: now });
    return this.getById(id);
  }

  /** O mesmo indicado (telefone) pelo mesmo cliente: o cadastro repetido não duplica. */
  /** `phone`: um número, ou as grafias dele (com e sem o nono dígito). */
  static async findDuplicate(referrerContract, phone) {
    const phones = Array.isArray(phone) ? phone : [phone];
    return (await tdb('customer_referrals')
      .where({ referrer_contract: String(referrerContract) })
      .whereIn('phone_e164', phones)
      .first()) || null;
  }

  static async list({ status = null, limit = 200, offset = 0 } = {}) {
    const query = tdb('customer_referrals').orderBy('id', 'desc').limit(limit).offset(offset);
    if (status) query.where({ status });
    return query;
  }

  /** As indicações de UM cliente, as mais novas primeiro. O contrato vem da sessão, nunca do navegador. */
  static async listByReferrer(referrerContract, limit = 50) {
    return tdb('customer_referrals')
      .where({ referrer_contract: String(referrerContract) })
      .orderBy('id', 'desc')
      .limit(limit)
      .select('id', 'name', 'status', 'created_at');
  }

  /**
   * Desfaz uma indicação recém-criada (o lançamento manual que não confirmou).
   * Só apaga a que continua sem confirmação: uma indicação confirmada já tem
   * vínculo e recompensa, e apagá-la os deixaria órfãos.
   */
  static async deleteById(id) {
    return tdb('customer_referrals').where({ id }).whereNull('confirmed_at').delete();
  }

  /** Quantas indicações um indicador recebeu desde `since` (o teto contra spam). */
  static async countSince(referrerContract, since) {
    const row = await tdb('customer_referrals')
      .where({ referrer_contract: String(referrerContract) })
      .where('created_at', '>=', since)
      .count({ total: '*' })
      .first();
    return Number(row?.total ?? 0);
  }

  /**
   * Quantas indicações do formulário geral nasceram desde `since` com algum
   * destes telefones na `column` (`referrer_phone_e164` ou `phone_e164`).
   * `anyReferrer` conta de qualquer indicador (o mesmo indicado vindo por vários).
   */
  static async countByPhoneSince(column, phones, since, { anyReferrer = false } = {}) {
    const query = tdb('customer_referrals').whereIn(column, phones).where('created_at', '>=', since);
    if (!anyReferrer) query.where({ referrer_contract: '' });
    const row = await query.count({ total: '*' }).first();
    return Number(row?.total ?? 0);
  }

  /**
   * Reserva o aviso a quem indicou: uma única chamada ganha. A marca entra na
   * mesma instrução que confere que ninguém deste indicador foi avisado desde
   * `since`, então envios simultâneos não avisam duas vezes. Devolve `true` a
   * quem reservou. (A conferência vai numa tabela derivada: o MySQL não deixa o
   * UPDATE ler a própria tabela direto.)
   */
  static async claimNotice(id, referrerContract, since) {
    const recent = tdb('customer_referrals')
      .select('id')
      .where({ referrer_contract: String(referrerContract) })
      .where('referrer_notified_at', '>=', since)
      .as('recent');
    const changed = await tdb('customer_referrals')
      .where({ id })
      .whereNull('referrer_notified_at')
      .whereNotExists(getDb().select(getDb().raw('1')).from(recent))
      .update({ referrer_notified_at: new Date() });
    return changed > 0;
  }

  /** Devolve a reserva quando o aviso não chegou a entrar na fila. */
  static async releaseNotice(id) {
    await tdb('customer_referrals').where({ id }).update({ referrer_notified_at: null });
  }

  static async counts() {
    const rows = await tdb('customer_referrals').select('status').count({ total: '*' }).groupBy('status');
    const counts = Object.fromEntries(REFERRAL_STATUSES.map((s) => [s, 0]));
    for (const row of rows) counts[row.status] = Number(row.total ?? 0);
    return counts;
  }

  /** Os pedidos de cadastro completo que ainda esperam a conferência. */
  static async awaitingCount() {
    const row = await tdb('customer_referrals').whereNotNull('signup_at').where({ status: 'new' }).count({ total: '*' }).first();
    return Number(row?.total ?? 0);
  }

  static async update(id, patch) {
    await tdb('customer_referrals').where({ id }).update({ ...patch, updated_at: new Date() });
    return this.getById(id);
  }

  /** Outra indicação deste provedor que já confirmou o mesmo contrato. */
  static async findByContract(contract, trx = null) {
    return (await tdb('customer_referrals', trx).where({ contract: String(contract) }).first()) || null;
  }

  /**
   * Muda a indicação só se ela ainda está no estado esperado (`where`): é o que
   * deixa dois cliques simultâneos darem uma confirmação só. Devolve as linhas
   * mudadas (0 ou 1).
   */
  static async updateWhere(id, where, patch, trx = null) {
    return tdb('customer_referrals', trx).where({ id }).where(where)
      .update({ ...patch, updated_at: new Date() });
  }
}

export default CustomerReferral;
