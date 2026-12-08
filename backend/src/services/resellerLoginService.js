import bcrypt from 'bcryptjs';
import Reseller from '../models/Reseller.js';
import SgpContact from '../models/SgpContact.js';
import CustomerPortalPasswordService from './customerPortalPasswordService.js';

const BCRYPT_ROUNDS = 10;

/** CPF (11) ou CNPJ (14), só dígitos; qualquer outra coisa vira `null`. */
export function normalizeDocument(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length === 11 || digits.length === 14 ? digits : null;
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
    const contact = await SgpContact.getByContract(reseller.contract);
    return normalizeDocument(contact?.document);
  }

  /** Gera, grava (só o hash) e devolve a senha em claro — a única vez que ela existe. */
  static async issuePassword(resellerId) {
    const password = CustomerPortalPasswordService.generatePassword();
    await Reseller.setPassword(resellerId, await bcrypt.hash(password, BCRYPT_ROUNDS));
    return password;
  }

  /**
   * A revenda ATIVA cujo documento é `digits` e que já tem senha. Documento
   * repetido em duas revendas não entra: ficaria ambíguo quem está entrando.
   */
  static async findByDocument(digits) {
    if (!digits) return null;
    const rows = (await Reseller.list()).filter((r) => r.status === 'active' && r.password_hash);
    if (!rows.length) return null;
    const contacts = await SgpContact.getByContracts(rows.map((r) => r.contract));
    const documents = new Map(contacts.map((c) => [String(c.contract), normalizeDocument(c.document)]));
    const matches = rows.filter((r) => documents.get(String(r.contract)) === digits);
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
