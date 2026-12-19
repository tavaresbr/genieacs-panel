import { tdb, tinsertReturningId } from '../config/database.js';


/** Parâmetros por consulta `whereIn`, abaixo do teto dos três bancos. */
const LOTE = 500;
function* emLotes(lista) {
  for (let i = 0; i < lista.length; i += LOTE) yield lista.slice(i, i + LOTE);
}

class CustomerAccount {
  static async getAll() {
    return tdb('customer_accounts').orderBy('created_at', 'desc');
  }

  static async getById(id) {
    return (await tdb('customer_accounts').where({ id }).first()) || null;
  }

  static async getByCustomerId(customerId) {
    return (
      (await tdb('customer_accounts')
        .where({ customer_id: customerId, active: true })
        .first()) || null
    );
  }

  static async getByDeviceId(deviceId) {
    return (await tdb('customer_accounts').where({ device_id: deviceId }).first()) || null;
  }

  static async getByPppoeUsername(pppoeUsername) {
    if (!pppoeUsername) return null;
    return (
      (await tdb('customer_accounts')
        .where({ pppoe_username: pppoeUsername })
        .orderBy('id', 'desc')
        .first()) || null
    );
  }

  static async getByIdentityHash(identityHash) {
    return (
      (await tdb('customer_accounts').where({ identity_hash: identityHash }).first()) || null
    );
  }

  static async create(account) {
    const id = await tinsertReturningId('customer_accounts', account);
    return this.getById(id);
  }

  static async touch(id, deviceId, identity = {}) {
    await tdb('customer_accounts').where({ id }).update({
      device_id: deviceId,
      ...identity,
      last_seen_at: new Date(),
      updated_at: new Date()
    });
    return this.getById(id);
  }

  /**
   * The subscriber behind a PPPoE login. Retired accounts are excluded so a
   * closed account is never resurrected by a new installation.
   */
  static async getActiveByPppoe(pppoeUsername) {
    const normalized = String(pppoeUsername ?? '').trim();
    if (!normalized) return null;
    return (
      (await tdb('customer_accounts')
        .whereRaw('LOWER(pppoe_username) = ?', [normalized.toLowerCase()])
        .andWhere({ active: true })
        .orderBy('id', 'desc')
        .first()) || null
    );
  }

  /**
   * Closes an account whose ONT now serves a different subscriber. The unique
   * device_id and identity_hash are released so the incoming subscriber can
   * claim them, and the row is deactivated so its Customer ID, portal password
   * and saved WiFi credentials can never authenticate again.
   */
  static async retire(id) {
    await tdb('customer_accounts').where({ id }).update({
      active: false,
      device_id: `retired:${id}`,
      identity_hash: `retired:${id}`,
      updated_at: new Date()
    });
    return this.getById(id);
  }

  /**
   * Trocar a senha (o cliente escolheu uma, ou o operador gerou outra) encerra a
   * senha inicial do CPF: ela não volta a valer e o Wi-Fi destrava.
   */
  static async updatePassword(id, record) {
    await tdb('customer_accounts').where({ id }).update({
      ...record,
      initial_password_off: true,
      initial_password_used: false,
      updated_at: new Date()
    });
    return this.getById(id);
  }

  /** Guarda um código novo (só o hash); zera as tentativas do anterior. */
  static async setOtp(id, { hash, expiresAt, sentAt = new Date() }) {
    await tdb('customer_accounts').where({ id }).update({
      otp_hash: hash, otp_expires_at: expiresAt, otp_attempts: 0, otp_sent_at: sentAt
    });
  }

  static async bumpOtpAttempt(id) {
    await tdb('customer_accounts').where({ id }).increment('otp_attempts', 1);
  }

  /**
   * Gasta UMA tentativa do código só se ainda houver — num único UPDATE
   * condicional, que é atômico nos três bancos. Ler e depois gravar deixava
   * requisições paralelas passarem todas pelo teto. `true` se gastou.
   */
  static async spendOtpAttempt(id, max) {
    const changed = await tdb('customer_accounts')
      .where({ id })
      .whereNotNull('otp_hash')
      .where('otp_attempts', '<', max)
      .increment('otp_attempts', 1);
    return Number(changed) > 0;
  }

  /** Consome o código: `true` só para quem apagou o hash que conferiu. */
  static async consumeOtp(id, hash) {
    const changed = await tdb('customer_accounts')
      .where({ id, otp_hash: hash })
      .update({ otp_hash: null, otp_expires_at: null, otp_attempts: 0 });
    return Number(changed) > 0;
  }

  static async clearOtp(id) {
    await tdb('customer_accounts').where({ id }).update({ otp_hash: null, otp_expires_at: null, otp_attempts: 0 });
  }

  /** Encerra toda sessão aberta do portal desta conta (o "sair"). */
  /** O cliente entrou com a senha inicial: enquanto ela valer, o portal pede a própria. */
  static async markInitialUsed(id) {
    await tdb('customer_accounts').where({ id }).update({ initial_password_used: true });
  }

  static async bumpSession(id) {
    await tdb('customer_accounts').where({ id }).increment('session_version', 1);
  }

  static async getWithoutPassword(limit = 25) {
    return tdb('customer_accounts')
      .select('id')
      .whereNull('password_hash')
      .orderBy('id', 'asc')
      .limit(limit);
  }

  static async countWithoutPassword() {
    const row = await tdb('customer_accounts')
      .whereNull('password_hash')
      .count({ n: '*' })
      .first();
    return Number(row?.n || 0);
  }

  static async getIdsByDeviceIds(deviceIds) {
    if (!Array.isArray(deviceIds) || deviceIds.length === 0) return [];
    const rows = [];
    for (const lote of emLotes(deviceIds)) {
      rows.push(...await tdb('customer_accounts')
        .select('device_id', 'customer_id', 'pppoe_username')
        .whereIn('device_id', lote));
    }
    return rows;
  }

  static async getSyncTargets() {
    return tdb('customer_accounts')
      .select('id', 'device_id', 'customer_id', 'pppoe_username')
      .whereNotNull('device_id')
      .orderBy('id', 'asc');
  }

  static async getExistingForIdentities(deviceIds, identityHashes) {
    const normalizedDeviceIds = Array.isArray(deviceIds) ? deviceIds.filter(Boolean) : [];
    const normalizedIdentityHashes = Array.isArray(identityHashes) ? identityHashes.filter(Boolean) : [];
    if (normalizedDeviceIds.length === 0 && normalizedIdentityHashes.length === 0) return [];

    // Em lotes: a frota inteira num `whereIn` passa do teto de parâmetros do
    // banco (SQLite, Postgres) e derrubava a sincronização de IDs inteira.
    const porId = new Map();
    const guardar = (lista) => { for (const row of lista) porId.set(row.id, row); };
    for (const lote of emLotes(normalizedDeviceIds)) {
      guardar(await tdb('customer_accounts')
        .select('id', 'device_id', 'identity_hash', 'customer_id')
        .whereIn('device_id', lote));
    }
    for (const lote of emLotes(normalizedIdentityHashes)) {
      guardar(await tdb('customer_accounts')
        .select('id', 'device_id', 'identity_hash', 'customer_id')
        .whereIn('identity_hash', lote));
    }
    return [...porId.values()];
  }
}

export default CustomerAccount;
