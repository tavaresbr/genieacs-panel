import bcrypt from 'bcryptjs';
import { tdb } from '../config/database.js';
import SgpClient from '../models/SgpClient.js';
import Reseller from '../models/Reseller.js';
import SgpContact from '../models/SgpContact.js';
import CustomerPortalPasswordService from './customerPortalPasswordService.js';
import { documentSpellings } from './referralSignup.js';

const BCRYPT_ROUNDS = 10;

/** CPF (11) ou CNPJ (14), só dígitos; qualquer outra coisa vira `null`. */
export function normalizeDocument(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length === 11 || digits.length === 14 ? digits : null;
}

/** A chave de uma ficha sem contrato (`c:<id>`), a que a revenda usa quando não há contrato. */
export const CONTACT_KEY = /^c:(\d{1,12})$/;

/** A ficha do painel vale mais que a linha da lista: documento e nome editados ficam nos `overrides`. */
async function withOverrides(rows) {
  const refs = rows.map((r) => r.client_ref).filter(Boolean);
  if (!refs.length) return rows;
  const clients = new Map((await tdb('sgp_clients').whereIn('sgp_client_id', refs)).map((c) => {
    const parsed = SgpClient.parse(c);
    return [c.sgp_client_id, parsed.overrides ?? {}];
  }));
  return rows.map((r) => {
    const o = clients.get(r.client_ref) ?? {};
    return { ...r, document: o.document?.value ?? r.document, client_name: o.name?.value ?? r.client_name };
  });
}

/** O cadastro (linha de `sgp_contacts`) de uma revenda: pelo contrato ou pela chave `c:<id>`. */
export async function contactOfKey(key) {
  const match = CONTACT_KEY.exec(String(key ?? ''));
  if (match) {
    const row = await tdb('sgp_contacts').where({ id: Number(match[1]) }).whereNull('contract').first();
    return row ? (await withOverrides([row]))[0] : null;
  }
  return SgpContact.getByContract(key);
}

/** Vários de uma vez: `Map<chave, linha>`. */
export async function contactsOfKeys(keys) {
  const out = new Map();
  const ids = [];
  const contracts = [];
  for (const key of keys.map(String)) {
    const match = CONTACT_KEY.exec(key);
    if (match) ids.push(Number(match[1])); else contracts.push(key);
  }
  for (const c of await SgpContact.getByContracts(contracts)) out.set(String(c.contract), c);
  if (ids.length) for (const c of await withOverrides(await tdb('sgp_contacts').whereIn('id', ids).whereNull('contract'))) out.set(`c:${c.id}`, c);
  return out;
}

/**
 * O login da revenda no portal. O usuário é o CPF/CNPJ do cadastro dela no SGP
 * (não é guardado de novo: sai de `sgp_contacts`), e a senha é gerada pela
 * máquina, como a do assinante. Só o hash fica no banco; o operador vê a senha
 * uma vez, ao criar ou redefinir. A senha nunca é o próprio documento.
 */
class ResellerLoginService {
  /** O CPF/CNPJ (só dígitos) do contrato da revenda, ou `null` se o SGP não o tem. */
  static async documentOf(reseller) {
    const contact = await contactOfKey(reseller.contract);
    return normalizeDocument(contact?.document);
  }

  /** Gera, grava (só o hash) e devolve a senha em claro — a única vez que ela existe. */
  static async issuePassword(resellerId) {
    const password = CustomerPortalPasswordService.generatePassword();
    await Reseller.setPassword(resellerId, await bcrypt.hash(password, BCRYPT_ROUNDS));
    return password;
  }

  /** Grava a senha que a própria revenda escolheu (só o hash) e encerra as outras sessões. */
  static async setChosen(resellerId, password) {
    await Reseller.setPassword(resellerId, await bcrypt.hash(password, BCRYPT_ROUNDS));
  }

  /**
   * A revenda ATIVA cujo documento é `digits` e que já tem senha. Documento
   * repetido em duas revendas não entra: ficaria ambíguo quem está entrando.
   *
   * O documento mora no cadastro do SGP (e na ficha editada pelo operador), não
   * na revenda: a busca parte dele — as fichas com aquele documento, na grafia
   * do SGP ou no que o operador digitou — e só então olha as revendas dessas
   * fichas. Uma tentativa não carrega todas as revendas do provedor.
   */
  static async findByDocument(digits) {
    if (!digits) return null;
    const spellings = documentSpellings(digits);
    const keys = new Set();
    const base = await tdb('sgp_contacts').whereIn('document', spellings).select('id', 'contract');
    for (const row of base) keys.add(row.contract ? String(row.contract) : `c:${row.id}`);

    // O documento editado no painel fica em `overrides` (JSON em texto).
    const edited = await tdb('sgp_clients')
      .where((q) => spellings.forEach((spelling) => q.orWhere('overrides', 'like', `%"${spelling}"%`)))
      .select('sgp_client_id');
    if (edited.length) {
      const rows = await tdb('sgp_contacts').whereIn('client_ref', edited.map((c) => c.sgp_client_id)).select('id', 'contract');
      for (const row of rows) keys.add(row.contract ? String(row.contract) : `c:${row.id}`);
    }
    if (!keys.size) return null;

    const rows = await Reseller.activePortalLoginsByContracts([...keys]);
    if (!rows.length) return null;
    // A ficha vale mais que a linha da lista: confere o documento já com as edições.
    const contacts = await contactsOfKeys(rows.map((r) => r.contract));
    const matches = rows.filter((r) => normalizeDocument(contacts.get(String(r.contract))?.document) === digits);
    return matches.length === 1 ? matches[0] : null;
  }

  static async verify(reseller, password) {
    const hash = reseller?.password_hash;
    if (!hash) {
      await CustomerPortalPasswordService.rejectUnknownAccount(password);
      return false;
    }
    return bcrypt.compare(String(password), hash);
  }

  static rejectUnknown(password) {
    return CustomerPortalPasswordService.rejectUnknownAccount(password);
  }
}

export default ResellerLoginService;
