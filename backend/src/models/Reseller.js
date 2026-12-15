import { tdb, tinsertReturningId, isUniqueViolation } from '../config/database.js';

export const RESELLER_STATUSES = Object.freeze(['active', 'suspended', 'ended']);
export const LEDGER_KINDS = Object.freeze(['bonus', 'commission', 'clawback']);
export const LEDGER_STATUSES = Object.freeze(['accrued', 'held', 'reversed', 'paid']);

/**
 * As revendas: o contrato que indica, os clientes vinculados a ele e o livro de
 * bônus e comissões. Tudo passa por `tdb`, então cada provedor só vê as suas.
 */
class Reseller {
  static async getById(id) {
    return (await tdb('reseller_accounts').where({ id }).first()) || null;
  }

  static async getByContract(contract) {
    return (await tdb('reseller_accounts').where({ contract: String(contract) }).first()) || null;
  }

  static async create(row) {
    const now = new Date();
    const id = await tinsertReturningId('reseller_accounts', {
      ...row, contract: String(row.contract), created_at: now, updated_at: now
    });
    return this.getById(id);
  }

  static async update(id, patch) {
    await tdb('reseller_accounts').where({ id }).update({ ...patch, updated_at: new Date() });
    return this.getById(id);
  }

  /** Troca a senha do portal e encerra as sessões abertas (a versão sobe). */
  static async setPassword(id, passwordHash) {
    await tdb('reseller_accounts').where({ id }).update({
      password_hash: passwordHash,
      password_updated_at: new Date(),
      updated_at: new Date()
    });
    await this.bumpSession(id);
    return this.getById(id);
  }

  /** Encerra toda sessão aberta do portal desta revenda (o "sair"). */
  static async bumpSession(id) {
    await tdb('reseller_accounts').where({ id }).increment('session_version', 1);
  }

  static async list() {
    return tdb('reseller_accounts').orderBy('id', 'asc');
  }

  /** As revendas ATIVAS, já com senha do portal, entre estes contratos (ou chaves `c:<id>`). */
  static async activeWithPasswordByContracts(contracts) {
    if (!contracts.length) return [];
    return tdb('reseller_accounts')
      .whereIn('contract', contracts.map(String))
      .where({ status: 'active' })
      .whereNotNull('password_hash')
      .orderBy('id', 'asc');
  }

  static async linkByClient(contract, trx = null) {
    return (await tdb('reseller_links', trx).where({ client_contract: String(contract) }).first()) || null;
  }

  static async linksOf(resellerId) {
    return tdb('reseller_links').where({ reseller_id: resellerId }).orderBy('id', 'asc');
  }

  /** Lança a violação do único se o cliente já tem vínculo. */
  static async createLink(row, trx = null) {
    const id = await tinsertReturningId('reseller_links', { ...row, client_contract: String(row.client_contract) }, trx);
    return (await tdb('reseller_links', trx).where({ id }).first()) || null;
  }

  /**
   * Os vínculos com `id > afterId` cuja janela ainda corre em `since` (ou que
   * não têm fim), em ordem de id — a página da conferência diária.
   */
  static async linksForReconcile({ afterId = 0, since, limit }) {
    return tdb('reseller_links')
      .where('id', '>', Number(afterId) || 0)
      .where((q) => q.whereNull('ends_at').orWhere('ends_at', '>', since))
      .orderBy('id', 'asc')
      .limit(limit);
  }

  static async ledgerOfLink(linkId, { kind = null } = {}) {
    const query = tdb('reseller_ledger').where({ link_id: linkId }).orderBy('id', 'asc');
    if (kind) query.where({ kind });
    return query;
  }

  /** Muda o status só se ainda é `from`; devolve se mudou (a corrida decide uma vez). */
  static async transitionLedger(id, from, patch, trx = null) {
    const changed = await tdb('reseller_ledger', trx).where({ id, status: from }).update(patch);
    return Number(changed) > 0;
  }

  static async ledgerOf(resellerId, { status = null } = {}, trx = null) {
    const query = tdb('reseller_ledger', trx).where({ reseller_id: resellerId }).orderBy('id', 'asc');
    if (status) query.where({ status });
    return query;
  }

  /** `null` quando a chave `(link, kind, invoice_key)` já está no livro. */
  static async insertLedger(row) {
    try {
      const id = await tinsertReturningId('reseller_ledger', { created_at: new Date(), ...row });
      return (await tdb('reseller_ledger').where({ id }).first()) || null;
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  static async updateLedger(id, patch) {
    await tdb('reseller_ledger').where({ id }).update(patch);
    return (await tdb('reseller_ledger').where({ id }).first()) || null;
  }

  /** Quantos vínculos cada revenda tem: `Map<resellerId, n>`. */
  static async linkCounts() {
    const rows = await tdb('reseller_links').select('reseller_id').count({ n: '*' }).groupBy('reseller_id');
    return new Map(rows.map((r) => [Number(r.reseller_id), Number(r.n)]));
  }

  /** Soma do livro por revenda e situação: `Map<"id:status", cents>`. */
  static async ledgerSums() {
    const rows = await tdb('reseller_ledger').select('reseller_id', 'status')
      .sum({ total: 'amount_cents' }).groupBy('reseller_id', 'status');
    return new Map(rows.map((r) => [`${r.reseller_id}:${r.status}`, Number(r.total) || 0]));
  }
}

export default Reseller;