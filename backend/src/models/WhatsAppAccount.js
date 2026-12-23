import { getDb, tdb, tinsertReturningId } from '../config/database.js';
import { runUnscoped } from '../config/tenantContext.js';

/**
 * WhatsApp numbers connected through the Evolution API.
 *
 * Rows carry two encrypted secrets and neither ever leaves the server. Callers
 * that need to hand an account to the browser must go through
 * `whatsappConfigService.publicAccount()`, which builds the safe shape field by
 * field — the same reason `evolutionApi.readInstances()` does not spread the
 * server's response.
 */
/**
 * O que prova um número para a ponte da Meta: veio do cadastro guiado e a ponte
 * está ligada nele. Um id digitado à mão não prova nada (não é segredo).
 */
const BRIDGED = { meta_onboarding: 'embedded', meta_bridge: true };

class WhatsAppAccount {
  static async getAll() {
    return tdb('whatsapp_accounts').orderBy([{ column: 'is_default', order: 'desc' }, { column: 'id' }]);
  }

  static async getById(id) {
    return (await tdb('whatsapp_accounts').where({ id }).first()) || null;
  }

  /**
   * The webhook resolves the account from the instance name in the payload.
   *
   * Deliberately not scoped, and it must stay that way: an Evolution webhook
   * arrives with no session, so this lookup is what tells us which provider the
   * event belongs to. Scoping it would mean already knowing the answer. The
   * name is minted locally (`skygp_<hex>_<ts>`) and keeps a global unique for
   * exactly this reason, which is why one row can be found without a provider.
   *
   * tenant-scope-exempt: this lookup is how the provider is discovered.
   *
   * `runUnscoped` says the same thing to the SQL sentinel, which reads the SQL
   * and not the comment above it. Declaring it here rather than teaching the
   * sentinel to tolerate a query shape is what keeps the exemption exactly one
   * lookup wide: the next unfiltered read of this table still fails.
   */
  static async getByName(name) {
    return runUnscoped(
      'the Evolution webhook arrives with no session; this is what names the provider',
      async () => (await getDb()('whatsapp_accounts').where({ name }).first()) || null
    );
  }

  /**
   * Quem já tem este número oficial, em QUALQUER provedor.
   *
   * Um Phone Number ID da Meta só atende por um provedor; o cadastro guiado
   * precisa saber se o número que acabou de chegar já é de outro antes de criar
   * a conta, e por isso a consulta tem de enxergar todos. Devolve só o que a
   * decisão usa (`id` e `tenant_id`), nunca a linha com os segredos.
   *
   * tenant-scope-exempt: a pergunta é justamente se OUTRO provedor tem o número.
   */
  static async getMetaPhoneOwner(phoneNumberId) {
    return runUnscoped(
      'a Meta number can only serve one provider; the lookup must see every provider',
      async () => (await getDb()('whatsapp_accounts')
        .where({ meta_phone_number_id: String(phoneNumberId) })
        .first('id', 'tenant_id')) || null
    );
  }

  /**
   * TODAS as contas com este Phone Number ID, em qualquer provedor, só com o que
   * a decisão do cadastro guiado usa (`id`, `tenant_id`, `meta_onboarding`).
   *
   * tenant-scope-exempt: a pergunta é quem, em qualquer provedor, tem o número.
   */
  static async listMetaPhoneOwners(phoneNumberId) {
    return runUnscoped(
      'a Meta number can only serve one provider; the lookup must see every provider',
      async () => getDb()('whatsapp_accounts')
        .where({ meta_phone_number_id: String(phoneNumberId) })
        .orderBy('id')
        .limit(20)
        .select('id', 'tenant_id', 'meta_onboarding')
    );
  }

  /**
   * A conta oficial deste Phone Number ID da Meta, em QUALQUER provedor.
   *
   * A ponte de eventos recebe a entrega da Meta sem sessão nenhuma: o
   * `phone_number_id` do corpo é o que diz de quem ela é. Devolve a linha inteira
   * (a ponte precisa do `tenant_id` e do `base_url`), e por isso só quem já
   * verificou a assinatura da Meta deve chamar.
   *
   * tenant-scope-exempt: é assim que se descobre o provedor.
   */
  static async getByMetaPhoneNumberId(phoneNumberId) {
    return runUnscoped(
      'the Meta delivery arrives with no session; the phone number id names the provider',
      async () => {
        // Só número PROVADO: do cadastro guiado (a Meta devolveu o número da WABA
        // àquele provedor) e com a ponte ligada. O id digitado à mão por um
        // provedor não prova nada, e não pode desviar a entrega de outro.
        const rows = await getDb()('whatsapp_accounts')
          .where({ meta_phone_number_id: String(phoneNumberId), integration: 'cloud', ...BRIDGED })
          .orderBy('id')
          .limit(2);
        // Mais de uma conta com o mesmo número: não há como saber de quem é a
        // entrega, e adivinhar mandaria mensagens de clientes ao provedor errado.
        // Falha fechada: ninguém recebe, e o log diz por quê.
        if (rows.length > 1) {
          console.warn('[wa] ponte da Meta: mais de uma conta com o mesmo phone_number_id; entrega recusada');
          return null;
        }
        return rows[0] || null;
      }
    );
  }

  /**
   * Os tokens de webhook e de instância de TODAS as contas (cifrados; quem chama
   * decifra só na memória), para conferir um `?t=` — ou, sem ele, o cabeçalho
   * `apikey` — ANTES de ler um corpo grande — a leitura do
   * corpo vem antes da rota, que é quem sabe de que conta é o pedido.
   *
   * tenant-scope-exempt: o pedido ainda não tem sessão nem provedor.
   */
  static async listWebhookCredentials() {
    return runUnscoped(
      'the webhook body gate checks the URL token before the route knows the provider',
      async () => getDb()('whatsapp_accounts').select(
        'webhook_token_ciphertext', 'webhook_token_iv', 'webhook_token_tag', 'webhook_token_key_version',
        'token_ciphertext', 'token_iv', 'token_tag', 'token_key_version'
      )
    );
  }

  /**
   * A conta oficial desta WABA da Meta, em qualquer provedor — para as mudanças
   * que não trazem `metadata.phone_number_id` (`account_update`). Mais de um
   * número da mesma WABA: o de menor id, que é determinístico.
   *
   * tenant-scope-exempt: é assim que se descobre o provedor.
   */
  static async listByMetaWabaId(wabaId) {
    return runUnscoped(
      'the Meta delivery arrives with no session; the WABA id names the provider(s)',
      async () => getDb()('whatsapp_accounts')
        .where({ meta_waba_id: String(wabaId), integration: 'cloud' })
        .orderBy('id')
        .limit(50)
    );
  }

  /**
   * A conta oficial da WABA, para quem só precisa do provedor. Só número provado
   * (cadastro guiado, ponte ligada) e SEM ambiguidade: se linhas de mais de um
   * provedor reivindicam a mesma WABA, ninguém recebe — o id da WABA não é
   * segredo, e escolher "o de menor id" entregaria a um deles o que é do outro.
   * Vários números do MESMO provedor não são ambiguidade: vale o de menor id.
   *
   * tenant-scope-exempt: é assim que se descobre o provedor.
   */
  static async getByMetaWabaId(wabaId) {
    return runUnscoped(
      'the Meta delivery arrives with no session; the WABA id names the provider',
      async () => {
        const rows = await getDb()('whatsapp_accounts')
          .where({ meta_waba_id: String(wabaId), integration: 'cloud', ...BRIDGED })
          .orderBy('id')
          .limit(50);
        if (!rows.length) return null;
        if (new Set(rows.map((row) => row.tenant_id)).size > 1) {
          console.warn('[wa] ponte da Meta: a WABA é reivindicada por mais de um provedor; entrega recusada');
          return null;
        }
        return rows[0];
      }
    );
  }

  /**
   * The number that should carry a given kind of traffic.
   *
   * Falls back to the default account, then to any connected one: a billing run
   * must not stop because nobody labelled a number "billing", but it also must
   * not silently use a disconnected one.
   */
  static async getForPurpose(purpose, { integration = null } = {}) {
    const connected = integration ? { status: 'connected', integration } : { status: 'connected' };
    return (
      (await tdb('whatsapp_accounts').where({ ...connected, purpose }).orderBy('id').first())
      || (await tdb('whatsapp_accounts').where({ ...connected, is_default: true }).orderBy('id').first())
      || (await tdb('whatsapp_accounts').where(connected).orderBy('id').first())
      || null
    );
  }

  /** Número oficial da Meta (integração WHATSAPP-BUSINESS do Evolution). */
  static isCloud(row) {
    return row?.integration === 'cloud';
  }

  static async create(account) {
    const id = await tinsertReturningId('whatsapp_accounts', account);
    return this.getById(id);
  }

  static async update(id, patch) {
    await tdb('whatsapp_accounts')
      .where({ id })
      .update({ ...patch, updated_at: new Date() });
    return this.getById(id);
  }

  static async remove(id) {
    return tdb('whatsapp_accounts').where({ id }).del();
  }

  /**
   * Exactly one row may be the default; clearing the others is part of setting
   * it. "The others" means this provider's — unqualified, choosing a default
   * here cleared the default number of every provider on the deployment.
   */
  static async setDefault(id) {
    await tdb('whatsapp_accounts').update({ is_default: false, updated_at: new Date() });
    await tdb('whatsapp_accounts').where({ id }).update({ is_default: true, updated_at: new Date() });
    return this.getById(id);
  }
}

export default WhatsAppAccount;
