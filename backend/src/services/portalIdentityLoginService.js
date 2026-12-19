import crypto from 'node:crypto';
import { tdb } from '../config/database.js';
import Setting from '../models/Setting.js';
import AppState from '../models/AppState.js';
import WaConversation from '../models/WaConversation.js';
import CustomerPortalPasswordService from './customerPortalPasswordService.js';
import { documentSpellings } from './referralSignup.js';

/** Os dígitos do CPF (11) ou CNPJ (14); qualquer outra coisa vira `null`. */
function documentDigits(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length === 11 || digits.length === 14 ? digits : null;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
/** Teto de contas conferidas numa tentativa: cada conferência custa um bcrypt. */
const MAX_CANDIDATES = 8;
const INITIAL_PASSWORD_LENGTH = 5;
/** Passes de escolha já usados; o passe vale 5 min, a marca fica o dobro. */
const PICK_USED_PREFIX = 'portal_pick_used:';
const PICK_USED_KEEP_MS = 10 * 60 * 1000;

/**
 * Entrar no portal com CPF/CNPJ ou e-mail, em vez do ID `CSG-…` (que segue
 * valendo). A conta continua sendo a da ONT: o CPF/e-mail só descobre quais
 * contas são do cliente.
 *
 * A senha inicial são os 5 primeiros dígitos do documento. Ela não é guardada:
 * calcula-se na hora, e só vale enquanto o cliente não criou a própria (ver
 * `initial_password_off`). O documento NÃO é segredo; a trava existe porque a
 * senha inicial protege pouco — enquanto ela vale, o portal fica no básico
 * (sem Wi-Fi, sem códigos de pagamento, sem desbloqueio) e a senha própria só
 * se cria com um código enviado ao WhatsApp do cadastro.
 */
class PortalIdentityLoginService {
  /** `{ kind: 'document'|'email', key }` ou `null` se não é nem um nem outro. */
  static parseIdentifier(value) {
    const text = String(value ?? '').trim().slice(0, 254);
    if (!text) return null;
    if (text.includes('@')) {
      const email = text.toLowerCase();
      return EMAIL.test(email) ? { kind: 'email', key: email } : null;
    }
    const digits = documentDigits(text);
    return digits ? { kind: 'document', key: digits } : null;
  }

  static get initialPasswordLength() {
    return INITIAL_PASSWORD_LENGTH;
  }

  /** Ligada por padrão; o provedor desliga em Configurações. */
  static async initialPasswordEnabled() {
    return String(await Setting.getByKey('portalInitialPassword') ?? 'true') !== 'false';
  }

  /** Os documentos de quem tem este e-mail no cadastro (comparação exata, sem caixa). */
  static async documentsForEmail(email) {
    const like = `%${WaConversation.likeTerm(email)}%`;
    const rows = await tdb('sgp_clients')
      .whereRaw(`lower(emails) like ? ${WaConversation.LIKE_ESCAPE}`, [like])
      .select('document', 'emails')
      .limit(50);
    const documents = new Set();
    for (const row of rows) {
      let list = [];
      try { list = typeof row.emails === 'string' ? JSON.parse(row.emails) : (row.emails ?? []); } catch { list = []; }
      const hit = (Array.isArray(list) ? list : []).some((item) => String(item?.email ?? item ?? '').trim().toLowerCase() === email);
      const digits = documentDigits(row.document);
      if (hit && digits) documents.add(digits);
    }
    return [...documents];
  }

  /**
   * As contas ativas ligadas a esse CPF/e-mail: `[{ account, document, contract, label }]`.
   * Só contas que já existem (uma ONT que o portal já viu); quem nunca teve conta não entra.
   */
  static async candidates(identity) {
    const documents = identity.kind === 'email' ? await this.documentsForEmail(identity.key) : [identity.key];
    if (documents.length === 0) return [];
    const spellings = documents.flatMap((digits) => documentSpellings(digits));
    const links = await tdb('sgp_links')
      .whereIn('document', spellings)
      .whereNotNull('account_id')
      .select('account_id', 'document', 'contract', 'plan', 'client_name')
      .orderBy('id')
      .limit(50);
    if (links.length === 0) return [];
    const accounts = await tdb('customer_accounts')
      .whereIn('id', [...new Set(links.map((l) => l.account_id))])
      .where({ active: true });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const seen = new Set();
    const found = [];
    for (const link of links) {
      const account = byId.get(link.account_id);
      if (!account || seen.has(account.id)) continue;
      seen.add(account.id);
      found.push({
        account,
        document: documentDigits(link.document),
        contract: link.contract,
        label: [`Contrato ${link.contract}`, link.plan].filter(Boolean).join(' · ')
      });
      if (found.length >= MAX_CANDIDATES) break;
    }
    return found;
  }

  /** A senha inicial vale para esta conta agora? */
  static initialAllowed(account, enabled) {
    return enabled && !account.initial_password_off && Boolean(account.password_ciphertext);
  }

  static matchesInitial(document, password) {
    if (!document || !/^\d{5}$/.test(password)) return false;
    const expected = Buffer.from(document.slice(0, INITIAL_PASSWORD_LENGTH));
    const given = Buffer.from(password);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  }

  /**
   * Quais candidatos esta senha abre: `[{ ...candidate, viaInitial }]`.
   * A senha própria/gerada vale sempre; a inicial só onde ainda é permitida.
   */
  static async matching(candidates, password) {
    const enabled = await this.initialPasswordEnabled();
    const matches = [];
    for (const candidate of candidates) {
      // eslint-disable-next-line no-await-in-loop -- poucas contas; cada conferência é um bcrypt
      if (await CustomerPortalPasswordService.verify(candidate.account, password)) {
        matches.push({ ...candidate, viaInitial: false });
      } else if (this.initialAllowed(candidate.account, enabled) && this.matchesInitial(candidate.document, password)) {
        matches.push({ ...candidate, viaInitial: true });
      }
    }
    return matches;
  }

  /** `password` é a inicial desta conta (o documento sai do vínculo da ONT)? */
  static async matchesInitialOf(account, password) {
    const link = await tdb('sgp_links').where({ account_id: account.id }).whereNotNull('document').first();
    return this.matchesInitial(documentDigits(link?.document), String(password));
  }

  /**
   * Consome o passe de escolha de contrato (`jti`): `true` só para a primeira
   * vez. A marca fica em `app_state` (já escopada ao provedor) até o passe
   * vencer; a corrida entre duas requisições é decidida pelo índice único, e
   * quem perde recebe o erro de colisão e conta como "já usado".
   */
  static async consumePick(jti, now = Date.now()) {
    const id = String(jti ?? '');
    if (!/^[0-9a-f-]{36}$/.test(id)) return false;
    await tdb('app_state')
      .where('key', 'like', `${PICK_USED_PREFIX}%`)
      .where('updated_at', '<', new Date(now - PICK_USED_KEEP_MS))
      .del()
      .catch(() => {});
    try {
      return await AppState.insertIfMissing(`${PICK_USED_PREFIX}${id}`, new Date(now).toISOString());
    } catch {
      return false;
    }
  }

  /** A conta está com a senha inicial em uso (e portanto com o portal limitado ao básico)? */
  static inUse(account) {
    return Boolean(account?.initial_password_used) && !account?.initial_password_off;
  }
}

export default PortalIdentityLoginService;
