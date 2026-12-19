import Reseller, { RESELLER_STATUSES } from '../models/Reseller.js';
import Setting from '../models/Setting.js';
import ResellerCommissionService from './resellerCommissionService.js';
import ResellerNoticeService from './resellerNoticeService.js';
import WaTemplate from '../models/WaTemplate.js';
import { WaError } from './whatsappConfigService.js';
import ResellerLoginService, { contactOfKey, contactsOfKeys } from './resellerLoginService.js';
import CustomerReferralService from './customerReferralService.js';
import ResellerPortalService from './resellerPortalService.js';
import { getDb, isUniqueViolation } from '../config/database.js';

const invalid = (key, code, status = 400) => new WaError(key, { code, status });

const DEFAULT_KEYS = Object.freeze({
  bonusCents: 'resellerDefaultBonusCents',
  commissionBp: 'resellerDefaultCommissionBp',
  windowMonths: 'resellerDefaultWindowMonths'
});
const REMINDER_KEY = 'resellerReminderTemplateId';
const FACTORY = Object.freeze({ bonusCents: 5000, commissionBp: 500, windowMonths: 24 });
const RANGES = Object.freeze({
  // A coluna é inteira de 32 bits; R$ 1 milhão de bônus já é muito além de qualquer programa.
  bonusCents: [0, 100_000_000],
  commissionBp: [0, 10000],
  windowMonths: [1, 60]
});

/** Inteiro de verdade (número JSON) dentro da faixa; nada de texto nem fração. */
function validInt(field, value) {
  const [min, max] = RANGES[field];
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function checkField(field, value) {
  if (!validInt(field, value)) throw invalid('whatsapp.reseller.invalidValue', 'invalid_value');
  return value;
}

/** Onde a revenda entra: o endereço do portal já no modo revenda, ou null se nenhum está configurado. */
async function resellerPortalUrl() {
  const base = await CustomerReferralService.baseUrl();
  return base ? `${base}/?revenda=1` : null;
}

const publicRow = (row, name = null, extra = {}) => ({
  id: Number(row.id),
  contract: row.contract,
  name,
  status: row.status,
  bonusCents: Number(row.bonus_cents),
  commissionBp: Number(row.commission_bp),
  windowMonths: Number(row.window_months),
  // Se já tem senha do portal; a senha em si nunca sai daqui depois de criada.
  hasLogin: Boolean(row.password_hash),
  ...extra
});

/** Revendas: padrões do provedor, tornar revenda, ajustes e acerto. */
class ResellerService {
  static async defaults() {
    const out = {};
    for (const [field, key] of Object.entries(DEFAULT_KEYS)) {
      // eslint-disable-next-line no-await-in-loop
      const raw = await Setting.getByKey(key);
      const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
      out[field] = validInt(field, n) ? n : FACTORY[field];
    }
    out.reminderTemplateId = await this.reminderTemplateId();
    return out;
  }

  /** O modelo de lembrete ao cliente atrasado (id de `wa_templates`) ou `null`. */
  static async reminderTemplateId() {
    const raw = await Setting.getByKey(REMINDER_KEY);
    const n = raw === null || raw === undefined || raw === '' ? 0 : Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  static async saveDefaults(body = {}) {
    const values = {};
    for (const field of Object.keys(DEFAULT_KEYS)) values[field] = checkField(field, body[field]);
    // Opcional: ausente mantém o modelo atual; null ou '' tira; o resto precisa ser um modelo ativo.
    let reminder;
    if (body.reminderTemplateId === undefined) reminder = await this.reminderTemplateId();
    else if (body.reminderTemplateId === null || body.reminderTemplateId === '') reminder = null;
    else {
      const id = body.reminderTemplateId;
      const template = typeof id === 'number' && Number.isInteger(id) && id > 0 ? await WaTemplate.getById(id) : null;
      if (!template || !template.active) throw invalid('whatsapp.reseller.invalidReminderTemplate', 'invalid_reminder_template');
      reminder = template.id;
    }
    for (const [field, key] of Object.entries(DEFAULT_KEYS)) {
      // eslint-disable-next-line no-await-in-loop
      await Setting.upsert(key, String(values[field]));
    }
    await Setting.upsert(REMINDER_KEY, reminder === null ? '' : String(reminder));
    return { ...values, reminderTemplateId: reminder };
  }

  static async #load(id) {
    const numeric = /^\d+$/.test(String(id ?? '')) ? Number(id) : 0;
    const row = numeric ? await Reseller.getById(numeric) : null;
    if (!row) throw invalid('whatsapp.reseller.notFound', 'reseller_not_found', 404);
    return row;
  }

  static async #nameOf(contract) {
    return (await contactOfKey(contract))?.client_name ?? null;
  }

  static async list() {
    const [rows, defaults, counts, sums] = await Promise.all([
      Reseller.list(), this.defaults(), Reseller.linkCounts(), Reseller.ledgerSums()
    ]);
    const contacts = await contactsOfKeys(rows.map((r) => r.contract));
    const names = new Map([...contacts].map(([k, c]) => [k, c.client_name]));
    const resellers = rows.map((r) => publicRow(r, names.get(String(r.contract)) ?? null, {
      linkCount: counts.get(Number(r.id)) ?? 0,
      dueCents: sums.get(`${r.id}:accrued`) ?? 0,
      paidCents: sums.get(`${r.id}:paid`) ?? 0
    }));
    const totals = resellers.reduce((acc, r) => ({
      resellers: acc.resellers + 1,
      linkCount: acc.linkCount + r.linkCount,
      dueCents: acc.dueCents + r.dueCents,
      paidCents: acc.paidCents + r.paidCents
    }), { resellers: 0, linkCount: 0, dueCents: 0, paidCents: 0 });
    return { resellers, defaults, totals };
  }

  static async create(contractInput) {
    const contract = String(contractInput ?? '').trim();
    if (!contract) throw invalid('whatsapp.reseller.contractRequired', 'contract_required');
    const contact = await contactOfKey(contract);
    if (!contact) throw invalid('whatsapp.reseller.contractNotFound', 'contract_not_found', 404);
    // O login é o CPF/CNPJ do cadastro: sem ele a revenda não teria como entrar.
    const document = await ResellerLoginService.documentOf({ contract });
    if (!document) throw invalid('whatsapp.reseller.documentRequired', 'document_required');
    if (await Reseller.getByContract(contract)) {
      throw invalid('whatsapp.reseller.alreadyReseller', 'already_reseller', 409);
    }
    const defaults = await this.defaults();
    try {
      const row = await Reseller.create({
        contract,
        status: 'active',
        bonus_cents: defaults.bonusCents,
        commission_bp: defaults.commissionBp,
        window_months: defaults.windowMonths
      });
      const password = await ResellerLoginService.issuePassword(row.id);
      return {
        ...publicRow(await Reseller.getById(row.id), contact.client_name ?? null),
        // A senha só existe nesta resposta: o banco guarda apenas o hash.
        login: { document, password, portalUrl: await resellerPortalUrl() }
      };
    } catch (error) {
      if (isUniqueViolation(error)) throw invalid('whatsapp.reseller.alreadyReseller', 'already_reseller', 409);
      throw error;
    }
  }

  /**
   * Gera uma senha nova (ou a primeira, para revenda anterior ao login). A
   * antiga deixa de valer e as sessões abertas caem. A senha volta uma vez só.
   */
  /**
   * "Ver como revenda": o mesmo painel que ela vê no portal, para o administrador,
   * somente leitura. Nada de sessão nem de senha: é só a leitura dos mesmos dados.
   */
  static async portalPreview(id) {
    const reseller = await this.#load(id);
    const panel = await ResellerPortalService.panelFor(reseller.contract, new Date(), { includeInactive: true });
    return { reseller: publicRow(reseller, await this.#nameOf(reseller.contract)), panel, rawReseller: reseller };
  }

  static async resetPassword(id) {
    const reseller = await this.#load(id);
    if (reseller.status === 'ended') throw invalid('whatsapp.reseller.alreadyEnded', 'reseller_ended', 409);
    const document = await ResellerLoginService.documentOf(reseller);
    if (!document) throw invalid('whatsapp.reseller.documentRequired', 'document_required');
    const password = await ResellerLoginService.issuePassword(reseller.id);
    return {
      ...publicRow(await Reseller.getById(reseller.id), await this.#nameOf(reseller.contract)),
      login: { document, password, portalUrl: await resellerPortalUrl() }
    };
  }

  /** Taxas novas valem só para vínculos futuros: os vínculos guardam as suas. */
  static async update(id, body = {}) {
    const reseller = await this.#load(id);
    const patch = {};
    if (body.status !== undefined) {
      if (!RESELLER_STATUSES.includes(body.status)) throw invalid('whatsapp.reseller.invalidStatus', 'invalid_status');
      patch.status = body.status;
    }
    if (body.bonusCents !== undefined) patch.bonus_cents = checkField('bonusCents', body.bonusCents);
    if (body.commissionBp !== undefined) patch.commission_bp = checkField('commissionBp', body.commissionBp);
    if (body.windowMonths !== undefined) patch.window_months = checkField('windowMonths', body.windowMonths);
    if (Object.keys(patch).length === 0) return publicRow(reseller, await this.#nameOf(reseller.contract));
    const updated = await Reseller.update(reseller.id, patch);
    let released = null;
    if (patch.status === 'active' && reseller.status !== 'active') {
      released = await ResellerCommissionService.releaseHeld(reseller.id);
    }
    return { ...publicRow(updated, await this.#nameOf(updated.contract)), released };
  }

  static async end(id) {
    const reseller = await this.#load(id);
    const updated = await Reseller.update(reseller.id, { status: 'ended' });
    return publicRow(updated, await this.#nameOf(updated.contract));
  }

  /**
   * O acerto: paga só o que está `accrued` (comissões, bônus e clawbacks que
   * já abatem). Retido nunca entra. O operador confirma o valor que viu
   * (`expectedCents`); tudo corre numa transação e, se a soma devida mudou
   * desde então (estorno, comissão nova), nada é pago e volta 409
   * `amount_changed` com o valor atual. Líquido negativo não paga nada: os
   * clawbacks ficam para o próximo período.
   */
  static async pay(id, actor, expectedCents) {
    const reseller = await this.#load(id);
    if (typeof expectedCents !== 'number' || !Number.isInteger(expectedCents)) {
      throw invalid('whatsapp.reseller.expectedRequired', 'expected_required');
    }
    const result = await getDb().transaction(async (trx) => {
      const rows = await Reseller.ledgerOf(reseller.id, { status: 'accrued' }, trx);
      const net = rows.reduce((sum, r) => sum + Number(r.amount_cents), 0);
      if (net !== expectedCents) {
        throw new WaError('whatsapp.reseller.amountChanged', {
          code: 'amount_changed', status: 409, details: { dueCents: net }
        });
      }
      if (net < 0) throw invalid('whatsapp.reseller.negativeBalance', 'negative_balance', 409);
      const paidAt = new Date();
      let count = 0;
      for (const row of rows) {
        // eslint-disable-next-line no-await-in-loop
        const changed = await Reseller.transitionLedger(row.id, 'accrued', {
          status: 'paid', paid_at: paidAt, paid_by: actor ? String(actor).slice(0, 120) : null
        }, trx);
        if (changed) count += 1;
      }
      if (count !== rows.length) {
        // Uma linha mudou no meio do caminho: desfaz tudo (rollback) e avisa.
        throw new WaError('whatsapp.reseller.amountChanged', {
          code: 'amount_changed', status: 409, details: { dueCents: null }
        });
      }
      return { paidCents: net, count };
    });
    // Avisa a revenda depois de fechar o acerto; o aviso nunca desfaz nem atrasa o pagamento.
    void ResellerNoticeService.commissionPaid(reseller, result);
    return result;
  }
}

export default ResellerService;
