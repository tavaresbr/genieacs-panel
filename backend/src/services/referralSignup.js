import { createSecretBox } from '../utils/secretBox.js';
import { isValidTaxId, normalizeTaxId } from '../utils/taxId.js';
import { WaError } from './whatsappConfigService.js';

/**
 * O cadastro completo do indicado (CPF/CNPJ, endereço, plano, vencimento e o
 * aceite). Funções puras sobre o corpo da requisição: nada aqui toca o banco.
 */

let box;
const secretBox = () => {
  if (!box) box = createSecretBox('skygenpanel-referral-document-v1');
  return box;
};

const invalid = (key, code) => new WaError(key, { code, status: 400 });
const text = (value, max) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/** O corpo traz algum campo do cadastro completo? Só o documento decide: o resto vem junto. */
export const hasSignup = (input) => typeof input?.document === 'string' && input.document.trim() !== '';

/** O documento mascarado: só os quatro últimos dígitos aparecem (`***.***.*12-34`). */
export function maskDocument(last4, length = 11) {
  if (!last4) return null;
  return length === 14 ? `**.***.***/**${last4.slice(0, 2)}-${last4.slice(2)}` : `***.***.*${last4.slice(0, 2)}-${last4.slice(2)}`;
}

/** Abre o documento cifrado de uma linha (só para quem confere o pedido). */
export function revealDocument(row) {
  return secretBox().decrypt({
    password_ciphertext: row.document_ciphertext,
    password_iv: row.document_iv,
    password_tag: row.document_tag,
    password_key_version: row.document_key_version
  });
}

/**
 * Valida o cadastro completo e devolve as colunas da linha. `plans` e
 * `dueDays` são as listas configuradas em Configurações › SGP: o que não está
 * nelas é recusado (o formulário só oferece essas).
 */
export function buildSignup(input, { plans = [], dueDays = [] } = {}) {
  const document = normalizeTaxId(typeof input.document === 'string' ? input.document : '');
  if (!isValidTaxId(document)) throw invalid('whatsapp.referral.invalidDocument', 'invalid_document');
  if (input.consent !== true) throw invalid('whatsapp.referral.consentRequired', 'consent_required');

  const zip = text(input.zip, 9).replace(/\D/g, '');
  if (zip.length !== 8) throw invalid('whatsapp.referral.invalidZip', 'invalid_zip');
  const street = text(input.street, 160);
  const city = text(input.city, 120);
  const state = text(input.state, 2).toUpperCase();
  if (street.length < 2 || city.length < 2 || !/^[A-Z]{2}$/.test(state)) {
    throw invalid('whatsapp.referral.invalidAddress', 'invalid_address');
  }

  const planId = text(input.planId, 64);
  const plan = planId ? plans.find((entry) => String(entry.id) === planId) : null;
  if (plans.length > 0 && !plan) throw invalid('whatsapp.referral.invalidPlan', 'invalid_plan');
  const dueId = text(input.dueDayId, 64);
  const due = dueId ? dueDays.find((entry) => String(entry.id) === dueId) : null;
  if (dueDays.length > 0 && !due) throw invalid('whatsapp.referral.invalidDueDay', 'invalid_due_day');

  const sealed = secretBox().encrypt(document);
  return {
    signup_at: new Date(),
    document_ciphertext: sealed.password_ciphertext,
    document_iv: sealed.password_iv,
    document_tag: sealed.password_tag,
    document_key_version: sealed.password_key_version,
    document_last4: document.slice(-4),
    zip: `${zip.slice(0, 5)}-${zip.slice(5)}`,
    street,
    address_number: text(input.number, 20) || null,
    complement: text(input.complement, 120) || null,
    city,
    state,
    plan_id: plan ? String(plan.id) : null,
    plan_name: plan ? String(plan.name).slice(0, 120) : null,
    due_day_id: due ? String(due.id) : null,
    due_day_label: due ? String(due.label).slice(0, 32) : null,
    consent_at: new Date(),
    marketing_consent: input.marketingConsent === true
  };
}

/** As grafias do documento como o SGP costuma guardar: só dígitos e com pontuação. */
export function documentSpellings(digits) {
  if (digits.length === 11) return [digits, `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`];
  if (digits.length === 14) {
    return [digits, `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`];
  }
  return [digits];
}
