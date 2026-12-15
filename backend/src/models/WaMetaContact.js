import { tdb, tinsert, isUniqueViolation } from '../config/database.js';
import { variantesTelefoneBr } from '../utils/wa/waDestino.js';

/**
 * A agenda do app do WhatsApp Business de cada número (campo `smb_app_state_sync`).
 *
 * Só existe para dar NOME a uma conversa que ainda não tem — ver
 * `WaConversation.fillNameFromContact` e `WaConversation.ensure`. É dado de
 * assinante: sai em cascata com o número, quando a Meta avisa que o contato saiu
 * da agenda e pela exclusão do art. 18 (dossiê e exclusão leem esta tabela por
 * telefone).
 */
class WaMetaContact {
  /**
   * Grava o contato, ou troca o nome se ele já está lá.
   * @returns {Promise<'created'|'updated'>}
   */
  static async upsert(accountId, phone, name) {
    const now = new Date();
    const touch = async () => Number(await tdb('wa_meta_contacts')
      .where({ account_id: accountId, phone_e164: phone })
      .update({ name, updated_at: now })) > 0;
    if (await touch()) return 'updated';
    try {
      await tinsert('wa_meta_contacts', {
        account_id: accountId, phone_e164: phone, name, created_at: now, updated_at: now
      });
      return 'created';
    } catch (error) {
      // Duas entregas ao mesmo tempo: a outra gravou primeiro; vale esta.
      if (!isUniqueViolation(error)) throw error;
      await touch();
      return 'updated';
    }
  }

  /** @returns {Promise<boolean>} se havia o contato */
  static async remove(accountId, phone) {
    return Number(await tdb('wa_meta_contacts').where({ account_id: accountId, phone_e164: phone }).del()) > 0;
  }

  /** O nome do contato nesse número, em qualquer grafia brasileira do telefone; `null` se não há. */
  static async nameFor(accountId, phone) {
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (!digits) return null;
    const spellings = variantesTelefoneBr(digits);
    const row = await tdb('wa_meta_contacts')
      .where({ account_id: accountId })
      .whereIn('phone_e164', spellings.length ? spellings : [digits])
      .first('name');
    return row?.name || null;
  }
}

export default WaMetaContact;
