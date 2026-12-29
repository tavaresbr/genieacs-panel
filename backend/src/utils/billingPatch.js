import { isValidEmail } from './helpers.js';
import { normalizeTaxId, isValidTaxId } from './taxId.js';

/**
 * O cadastro fiscal vindo do corpo, normalizado — ou o motivo de recusa.
 *
 * Recebe camelCase da tela e devolve as colunas do banco. Campo ausente não é
 * tocado; campo presente e vazio vira nulo, que é como se apaga o que foi
 * preenchido por engano. Essa diferença é o contrato inteiro desta função, e é
 * por isso que ela não monta um objeto completo com defaults.
 *
 * O CNPJ (ou CPF, do MEI) é o único campo conferido além do tamanho, e é por
 * onde a nota fiscal falha: um dígito trocado só aparece no dia da emissão,
 * quando quem conserta já é o financeiro e não quem digitou.
 *
 * Fora do controlador porque são duas portas para o mesmo cadastro: a do
 * provedor (`PUT /api/tenant/billing`) e a do console, que cria o provedor já
 * com ele (`POST /api/platform/tenants`).
 */
export const CAMPOS_FATURAMENTO = [
  ['legalName', 'billing_legal_name', 160],
  ['taxId', 'billing_tax_id', 20],
  ['stateRegistration', 'billing_state_registration', 32],
  ['postalCode', 'billing_postal_code', 8],
  ['addressLine', 'billing_address_line', 160],
  ['addressNumber', 'billing_address_number', 16],
  ['addressExtra', 'billing_address_extra', 80],
  ['district', 'billing_district', 80],
  ['city', 'billing_city', 80],
  ['state', 'billing_state', 2],
  ['email', 'billing_email', 160],
  ['phone', 'billing_phone', 32]
];

export function billingPatch(entrada) {
  if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) {
    return { error: 'tenant.billingInvalid' };
  }
  const patch = {};
  for (const [chave, coluna, limite] of CAMPOS_FATURAMENTO) {
    if (!(chave in entrada)) continue;
    const bruto = entrada[chave];
    if (bruto === null || bruto === undefined || String(bruto).trim() === '') {
      patch[coluna] = null;
      continue;
    }
    let valor = String(bruto).trim();

    // Os três que o banco guarda sem enfeite, porque é assim que se comparam.
    if (coluna === 'billing_tax_id' || coluna === 'billing_postal_code') {
      valor = normalizeTaxId(valor);
    }
    if (coluna === 'billing_state') valor = valor.toUpperCase();

    if (valor.length > limite) return { error: 'tenant.billingInvalid' };
    if (coluna === 'billing_tax_id' && !isValidTaxId(valor)) {
      return { error: 'tenant.billingTaxIdInvalid' };
    }
    if (coluna === 'billing_postal_code' && valor.length !== 8) {
      return { error: 'tenant.billingPostalCodeInvalid' };
    }
    if (coluna === 'billing_state' && !/^[A-Z]{2}$/.test(valor)) {
      return { error: 'tenant.billingInvalid' };
    }
    if (coluna === 'billing_email' && !isValidEmail(valor)) {
      return { error: 'tenant.billingEmailInvalid' };
    }
    patch[coluna] = valor;
  }
  return { patch };
}
