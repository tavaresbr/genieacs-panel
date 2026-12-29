import { tdb, tinsert, withDeadlockRetry } from '../config/database.js';
import WaConversation from './WaConversation.js';

/**
 * An SGP client the panel knows — see `sgpContactsTable` in
 * `config/migrations.js`. One row per contract; a client with no contract has
 * one row of its own, keyed by its SGP client id (or, lacking one, its
 * document).
 */
class SgpContact {
  static async getById(id) {
    const numeric = Number.parseInt(String(id ?? ''), 10);
    if (!Number.isInteger(numeric) || numeric <= 0) return null;
    return (await tdb('sgp_contacts').where({ id: numeric }).first()) || null;
  }

  static async getByContract(contract) {
    if (!contract) return null;
    return (await tdb('sgp_contacts').where({ contract: String(contract) }).first()) || null;
  }

  /** Contratos pelo número ou pelo nome, para o seletor da confirmação. */
  static async searchContracts(term, limit = 20) {
    const text = String(term ?? '').trim().toLowerCase();
    const query = tdb('sgp_contacts').whereNotNull('contract').select('contract', 'client_name')
      .orderBy('client_name').limit(limit);
    if (text) {
      const like = `%${WaConversation.likeTerm(text)}%`;
      query.where((match) => {
        match.whereRaw(`lower(contract) like ? ${WaConversation.LIKE_ESCAPE}`, [like])
          .orWhereRaw(`lower(client_name) like ? ${WaConversation.LIKE_ESCAPE}`, [like]);
      });
    }
    return query;
  }

  static async getByContracts(contracts) {
    if (!Array.isArray(contracts) || contracts.length === 0) return [];
    return tdb('sgp_contacts').whereIn('contract', contracts.map(String));
  }

  /**
   * Every synced row that has a contract — the billing cadence's address book
   * for subscribers with no ONT on this panel. Only the columns it reads.
   */
  static async listWithContract() {
    return tdb('sgp_contacts')
      .whereNotNull('contract')
      .select('contract', 'client_name', 'document', 'phone_e164', 'phone_manual', 'login', 'state')
      .orderBy('id');
  }

  /**
   * O que o módulo de campanhas precisa de cada contrato para filtrar o
   * público: situação, plano e endereço (bairro e cidade vêm do JSON de
   * `address_parts`, que se filtra em JS — JSON não se consulta igual nos três
   * bancos). Situação e plano já saem filtrados daqui.
   */
  static async listForAudience({ states = [], plans = [] } = {}) {
    const query = tdb('sgp_contacts')
      .whereNotNull('contract')
      .select(
        'contract', 'client_name', 'document', 'phone_e164', 'phone_manual',
        'plan', 'state', 'address_parts'
      )
      .orderBy('id');
    if (states.length > 0) query.whereIn('state', states);
    if (plans.length > 0) query.whereIn('plan', plans);
    return query;
  }

  /** Clients with no contract (the "Sem contrato" situação), with what the campaign filters need. */
  static async listWithoutContract() {
    return tdb('sgp_contacts')
      .whereNull('contract')
      .select('id', 'client_name', 'document', 'phone_e164', 'phone_manual', 'address_parts')
      .orderBy('id');
  }

  /**
   * Contracts the operator may be looking for, by what they remember of one:
   * the number, part of the name, the CPF/CNPJ or the PPPoE login.
   *
   * LIKE's own wildcards are escaped (`WaConversation.likeTerm`), so what is
   * typed is matched as text — `joao_silva` finds the login `joao_silva`; an
   * empty term matches nothing rather than the whole table. The document is
   * stored as digits, so it is searched as digits.
   */
  static async search(q, { limit = 15 } = {}) {
    const term = String(q ?? '').toLowerCase().trim().slice(0, 64);
    if (!term) return [];
    const like = `%${WaConversation.likeTerm(term)}%`;
    const digits = term.replace(/\D/g, '');
    const max = Math.min(Math.max(Number.parseInt(limit, 10) || 15, 1), 50);
    return tdb('sgp_contacts')
      .whereNotNull('contract')
      .where((match) => {
        match
          .where('contract', term)
          .orWhereRaw(`lower(client_name) like ? ${WaConversation.LIKE_ESCAPE}`, [like])
          .orWhereRaw(`lower(login) like ? ${WaConversation.LIKE_ESCAPE}`, [like]);
        if (digits.length >= 3) match.orWhere('document', 'like', `%${digits}%`);
      })
      .select('contract', 'client_name', 'document', 'plan', 'state', 'status_label', 'login')
      .orderByRaw('case when contract = ? then 0 else 1 end', [term])
      .orderBy('client_name')
      .limit(max);
  }

  /** Contracts whose cadastre login is this one, compared without case. */
  static async getByLogin(login) {
    const normalized = String(login ?? '').trim().toLowerCase();
    if (!normalized) return [];
    return tdb('sgp_contacts')
      .whereNotNull('contract')
      .whereRaw('lower(login) = ?', [normalized])
      .orderBy('contract');
  }

  /** The contract-less row of one SGP client, if there is one. */
  static async getClientRow(clientId) {
    if (!clientId) return null;
    return (await tdb('sgp_contacts')
      .whereNull('contract')
      .where({ sgp_client_id: String(clientId) })
      .first()) || null;
  }

  /**
   * Writes what the SGP just answered for one contract, or for one client with
   * no contract.
   *
   * `phone_manual` is deliberately absent, as it is from the `sgp_links` sync:
   * neither a lookup nor a sync may take back the correction an operator typed.
   *
   * @param {object} row a `SgpService.contractToContactRow` result
   * @param {{ seenAt?: Date }} [options] set by the full sync, which is what
   *   `last_seen_at` records; a one-off lookup leaves it alone.
   */
  static async upsertFromSgp(row, { seenAt = null } = {}) {
    const now = new Date();
    const values = {
      contract: row.contract ? String(row.contract) : null,
      sgp_client_id: row.contract ? null : (row.sgp_client_id ? String(row.sgp_client_id) : null),
      document: row.document ?? null,
      client_name: row.client_name ?? null,
      status: row.status ?? null,
      status_label: row.status_label ?? null,
      state: row.state ?? 'unknown',
      phone_e164: row.phone_e164 ?? null,
      client_ref: row.client_ref ?? null,
      plan: row.plan ?? null,
      due_day: row.due_day ?? null,
      status_reason: row.status_reason ?? null,
      login: row.login ?? null,
      address: row.address ?? null,
      contract_created_at: row.contract_created_at ?? null,
      address_parts: row.address_parts ?? null,
      contract_cancelled_at: row.contract_cancelled_at ?? null,
      equipment_rented: row.equipment_rented ?? null,
      last_synced_at: now,
      updated_at: now,
      ...(seenAt ? { last_seen_at: seenAt } : {})
    };

    if (values.contract) {
      await withDeadlockRetry(() => tinsert('sgp_contacts', values).onConflict(['tenant_id', 'contract']).merge(values));
      return this.getByContract(values.contract);
    }
    if (values.sgp_client_id) {
      await withDeadlockRetry(() => tinsert('sgp_contacts', values).onConflict(['tenant_id', 'sgp_client_id']).merge(values));
      return this.getClientRow(values.sgp_client_id);
    }
    // No contract and no client id: the document is the only handle left, and
    // there is no unique on it, so this one is a read-then-write.
    if (!values.document) return null;
    const existing = await tdb('sgp_contacts')
      .whereNull('contract')
      .whereNull('sgp_client_id')
      .where({ document: values.document })
      .first();
    if (existing) {
      await tdb('sgp_contacts').where({ id: existing.id }).update(values);
      return this.getById(existing.id);
    }
    await tinsert('sgp_contacts', values);
    return tdb('sgp_contacts')
      .whereNull('contract')
      .whereNull('sgp_client_id')
      .where({ document: values.document })
      .first();
  }

  /**
   * Every row of one client: its contracts (by `client_ref`) and its row
   * without a contract (by `sgp_client_id`).
   */
  static async getByClient(clientId) {
    if (!clientId) return [];
    const id = String(clientId);
    return tdb('sgp_contacts')
      .where((query) => query.where({ client_ref: id }).orWhere((inner) => inner.whereNull('contract').where({ sgp_client_id: id })))
      .orderBy('id');
  }

  /** `null` clears the override, like `SgpLink.setManualPhone`. */
  static async setManualPhone(contract, phone) {
    return tdb('sgp_contacts')
      .where({ contract: String(contract) })
      .update({ phone_manual: phone, updated_at: new Date() });
  }

  static async setManualPhoneById(id, phone) {
    return tdb('sgp_contacts')
      .where({ id })
      .update({ phone_manual: phone, updated_at: new Date() });
  }
}

export default SgpContact;
