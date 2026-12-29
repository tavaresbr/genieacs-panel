import { tdb, tinsert } from '../config/database.js';
import { allNoticeKeysOf, noticeKeyOf } from '../utils/noticeKey.js';
import ContactProfileService, { ContactProfileError } from './contactProfileService.js';

/**
 * O "aviso fixo" de um cliente: um recado do operador que a ficha e a conversa
 * mostram num pop-up até todos lerem. O aviso é do CLIENTE, não do contrato —
 * um cliente do SGP com vários contratos tem várias linhas em `sgp_contacts`,
 * e qualquer uma mostra o mesmo recado (`noticeKeyOf`).
 *
 * Aviso vencido (`expires_at` já passou) é tratado como inexistente em toda
 * leitura; a linha pode ficar, sem rotina que a apague.
 */
export const MESSAGE_MAX = 1000;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export { noticeKeyOf };

/** Hoje no Brasil, onde o SGP guarda os dados. */
export function today(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
}

function isRealDay(value) {
  const match = DAY.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

const iso = (value) => (value ? new Date(value).toISOString() : null);

function present(row, reads) {
  return {
    id: row.id,
    message: row.message,
    showOnContact: Boolean(row.show_on_contact),
    showOnChat: Boolean(row.show_on_chat),
    expiresAt: row.expires_at ?? null,
    createdBy: row.created_by ?? null,
    createdAt: iso(row.created_at),
    updatedBy: row.updated_by ?? null,
    updatedAt: iso(row.updated_at),
    reads: reads.map((entry) => ({ by: entry.username, at: iso(entry.read_at) }))
  };
}

function bad(key, code, vars = null) {
  return new ContactProfileError(key, { code, status: 400, vars });
}

class ContactNoticeService {
  /** A linha de `sgp_contacts` (ou a ficha montada da ONT) que a chave da ficha nomeia. */
  static async rowOf(key) {
    const row = await ContactProfileService.rowFor(key);
    if (!row) throw new ContactProfileError('contacts.error.notFound', { code: 'not_found', status: 404 });
    return row;
  }

  /**
   * Os avisos guardados sob qualquer chave da linha, na precedência de
   * `allNoticeKeysOf`: o primeiro é o que vale (o da chave de hoje, se houver).
   */
  static async storedRows(row) {
    const keys = allNoticeKeysOf(row);
    if (keys.length === 0) return [];
    const rows = await tdb('contact_notices').whereIn('notice_key', keys);
    return rows.sort((a, b) => keys.indexOf(a.notice_key) - keys.indexOf(b.notice_key));
  }

  /** O aviso ativo (não vencido) de uma linha, como linha do banco; `null` se não há. */
  static async activeRow(contactRow) {
    const [row] = await this.storedRows(contactRow);
    if (!row) return null;
    if (row.expires_at && row.expires_at < today()) return null;
    return row;
  }

  static async present(row) {
    if (!row) return null;
    const reads = await tdb('contact_notice_reads').where({ notice_id: row.id }).orderBy('read_at', 'asc').orderBy('id', 'asc');
    return present(row, reads);
  }

  /** O aviso ativo do cliente de uma linha, no formato da API, ou `null`. */
  static async forRow(row, { target = null } = {}) {
    const found = await this.activeRow(row);
    if (!found) return null;
    if (target === 'contact' && !found.show_on_contact) return null;
    if (target === 'chat' && !found.show_on_chat) return null;
    return this.present(found);
  }

  /** O aviso de uma ficha pela chave de `/contacts/:key`. `target`: contact | chat | null (sempre). */
  static async forKey(key, opts = {}) {
    return this.forRow(await this.rowOf(key), opts);
  }

  /** O aviso para a ficha (só se `showOnContact`); sem ficha, sem aviso e sem erro. */
  static async forProfileKey(key) {
    const row = await ContactProfileService.rowFor(key);
    return row ? this.forRow(row, { target: 'contact' }) : null;
  }

  /** O aviso da conversa (só se `showOnChat`), a partir do contrato ou da chave `c:<id>` a que ela está ligada. */
  static async forChat({ contract = null, registration = null } = {}) {
    const ref = contract ? String(contract) : registration;
    if (!ref) return null;
    const row = await ContactProfileService.rowFor(ref).catch(() => null);
    return row ? this.forRow(row, { target: 'chat' }) : null;
  }

  /** Valida e normaliza o corpo do PUT. */
  static parse(body) {
    const input = body && typeof body === 'object' ? body : {};
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) throw bad('contactNotice.messageRequired', 'message_required');
    if ([...message].length > MESSAGE_MAX) throw bad('contactNotice.messageTooLong', 'message_too_long', { max: MESSAGE_MAX });
    const flag = (value) => (value === undefined || value === null ? true : value);
    const showOnContact = flag(input.showOnContact);
    const showOnChat = flag(input.showOnChat);
    if (typeof showOnContact !== 'boolean' || typeof showOnChat !== 'boolean') {
      throw bad('contactNotice.noTarget', 'notice_no_target');
    }
    if (!showOnContact && !showOnChat) throw bad('contactNotice.noTarget', 'notice_no_target');
    let expiresAt = null;
    if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
      if (typeof input.expiresAt !== 'string' || !isRealDay(input.expiresAt) || input.expiresAt < today()) {
        throw bad('contactNotice.invalidDate', 'invalid_expiry');
      }
      expiresAt = input.expiresAt;
    }
    return { message, showOnContact, showOnChat, expiresAt };
  }

  /**
   * Grava (cria ou troca) o aviso do cliente. Mensagem diferente apaga as
   * leituras; só flags ou validade mantêm. Devolve o aviso e o que mudou, para a trilha.
   */
  static async save(key, body, actor) {
    const row = await this.rowOf(key);
    const noticeKey = noticeKeyOf(row);
    if (!noticeKey) throw new ContactProfileError('contacts.error.notFound', { code: 'not_found', status: 404 });
    const input = this.parse(body);
    const now = new Date();
    const values = {
      message: input.message,
      show_on_contact: input.showOnContact,
      show_on_chat: input.showOnChat,
      expires_at: input.expiresAt,
      updated_by: actor,
      updated_at: now
    };
    const [existing, ...stale] = await this.storedRows(row);
    let id;
    let messageChanged = true;
    if (existing) {
      id = existing.id;
      messageChanged = existing.message !== input.message;
      // Um só aviso por cliente: os de chaves antigas saem, e o que vale passa para a chave de hoje.
      for (const old of stale) await this.drop(old.id);
      await tdb('contact_notices').where({ id }).update({ ...values, notice_key: noticeKey });
    } else {
      try {
        await tinsert('contact_notices', { notice_key: noticeKey, created_by: actor, created_at: now, ...values });
      } catch (error) {
        // Dois operadores gravando o primeiro aviso ao mesmo tempo: o segundo atualiza.
        const raced = await tdb('contact_notices').where({ notice_key: noticeKey }).first();
        if (!raced) throw error;
        await tdb('contact_notices').where({ id: raced.id }).update(values);
      }
      id = (await tdb('contact_notices').where({ notice_key: noticeKey }).first()).id;
    }
    let clearedReads = 0;
    if (messageChanged) clearedReads = await tdb('contact_notice_reads').where({ notice_id: id }).del();
    const saved = await tdb('contact_notices').where({ id }).first();
    return {
      notice: await this.present(saved),
      audit: { noticeId: id, created: !existing, messageChanged, clearedReads, length: [...input.message].length }
    };
  }

  /** Apaga uma linha de aviso e as leituras dela; devolve quantas leituras saíram. */
  static async drop(id) {
    const reads = await tdb('contact_notice_reads').where({ notice_id: id }).del();
    await tdb('contact_notices').where({ id }).del();
    return reads;
  }

  /** Apaga o aviso e as leituras. `null` quando não havia aviso. */
  static async remove(key) {
    const rows = await this.storedRows(await this.rowOf(key));
    if (rows.length === 0) return null;
    let reads = 0;
    // Também os de chaves antigas: sobrando um, ele voltaria a aparecer.
    for (const found of rows) reads += await this.drop(found.id);
    return { noticeId: rows[0].id, reads };
  }

  /** Registra que `username` leu o aviso ativo. `null` se não há aviso ativo. */
  static async markRead(key, username) {
    const row = await this.rowOf(key);
    const found = await this.activeRow(row);
    if (!found) return null;
    const now = new Date();
    const where = { notice_id: found.id, username };
    const updated = await tdb('contact_notice_reads').where(where).update({ read_at: now });
    if (!updated) {
      try {
        await tinsert('contact_notice_reads', { ...where, read_at: now });
      } catch (error) {
        // Duas abas lendo ao mesmo tempo: a outra já gravou.
        if (!(await tdb('contact_notice_reads').where(where).first())) throw error;
      }
    }
    return this.present(found);
  }
}

export default ContactNoticeService;
