import { logSafe } from '../utils/logger.js';
import crypto from 'node:crypto';
import CustomerReferral, { REFERRAL_STATUSES } from '../models/CustomerReferral.js';
import SgpContact from '../models/SgpContact.js';
import { contactOfKey } from './resellerLoginService.js';
import SgpLink from '../models/SgpLink.js';
import Setting from '../models/Setting.js';
import ReferralPlanCatalogService from './referralPlanCatalogService.js';
import Tenant from '../models/Tenant.js';
import WaConversation from '../models/WaConversation.js';
import WaOptOut from '../models/WaOptOut.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import WaSendService from './waSendService.js';
import Reseller from '../models/Reseller.js';
import { brasiliaClock, windowEnd } from './resellerRules.js';
import { WaError } from './whatsappConfigService.js';
import { whatsappPhoneOf } from './contactProfileService.js';
import { normalizeTaxId } from '../utils/taxId.js';
import SgpService from './sgpService.js';
import { buildSignup, documentSpellings, hasSignup, maskDocument, revealDocument } from './referralSignup.js';
import ReferralAttachmentService, { linkKeyOf } from './referralAttachmentService.js';
import { lookupCep } from './addressLookupService.js';
import { tdb } from '../config/database.js';
import { currentTenantId } from '../config/tenantContext.js';
import { getDb, isUniqueViolation } from '../config/database.js';
import { portalBaseDomain } from '../middleware/tenantResolver.js';
import { DEFAULT_LOCALE, translatorFor } from '../i18n/index.js';
import { normalizarTelefoneBr, variantesTelefoneBr } from '../utils/wa/waDestino.js';

const BASE_URL_KEY = 'referralBaseUrl';
const GENERAL_LINK_KEY = 'referralGeneralLink';
const TOKEN_VERSION = 'v1';

const invalid = (key, code, status = 400) => new WaError(key, { code, status });

/**
 * O segredo que assina os links. Estável entre reinícios, porque o link vai
 * dentro de mensagens que o cliente guarda por semanas; sem segredo nenhum
 * configurado não há link (`null`), e a variável da campanha pula quem ficaria
 * sem ele.
 */
function secret() {
  return process.env.REFERRAL_LINK_SECRET || process.env.PORTAL_JWT_SECRET || process.env.JWT_SECRET || null;
}

function sign(payload) {
  const key = secret();
  if (!key) return null;
  return crypto.createHmac('sha256', key).update(`referral.${TOKEN_VERSION}.${payload}`).digest('base64url').slice(0, 22);
}

/** Contrato que cabe no token curto (v2): letras, números, `_` e `-`. */
const SHORT_CONTRACT = /^[A-Za-z0-9_-]{1,40}$/;

function signShort(tenantId, contract) {
  const key = secret();
  if (!key) return null;
  return crypto.createHmac('sha256', key).update(`referral.2.${tenantId}.${contract}`).digest('base64url').slice(0, 12);
}

/**
 * O token de um contrato: provedor e contrato, assinados. Nulo sem segredo.
 * Curto (`2.<provedor>.<contrato>.<assinatura>`) quando o contrato é simples;
 * os links antigos (v1) continuam valendo.
 */
export function signReferralToken(tenantId, contract) {
  const id = Number(tenantId);
  const wanted = String(contract);
  if (Number.isInteger(id) && id > 0 && SHORT_CONTRACT.test(wanted)) {
    const short = signShort(id, wanted);
    return short ? `2.${id}.${wanted}.${short}` : null;
  }
  const payload = Buffer.from(JSON.stringify([id, wanted])).toString('base64url');
  const signature = sign(payload);
  return signature ? `${TOKEN_VERSION}.${payload}.${signature}` : null;
}

const sameText = (a, b) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/** `{ tenantId, contract }` de um token válido, ou null. */
export function readReferralToken(token) {
  const parts = String(token ?? '').split('.');
  if (parts[0] === '2') {
    if (parts.length !== 4) return null;
    const [, tenant, contract, signature] = parts;
    if (!/^[1-9]\d{0,9}$/.test(tenant) || !SHORT_CONTRACT.test(contract)) return null;
    const expected = signShort(Number(tenant), contract);
    if (!expected || !sameText(signature, expected)) return null;
    return { tenantId: Number(tenant), contract };
  }
  const [version, payload, signature, ...rest] = parts;
  if (version !== TOKEN_VERSION || !payload || !signature || rest.length > 0) return null;
  const expected = sign(payload);
  if (!expected || !sameText(signature, expected)) return null;
  try {
    const [tenantId, contract] = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!Number.isInteger(tenantId) || tenantId <= 0 || !contract) return null;
    return { tenantId, contract: String(contract) };
  } catch {
    return null;
  }
}

/** O primeiro nome, com a inicial maiúscula (o cadastro do SGP vem em caixa alta). */
const firstName = (name) => {
  const first = String(name ?? '').trim().split(/\s+/)[0];
  return first ? first.charAt(0).toLocaleUpperCase('pt-BR') + first.slice(1).toLocaleLowerCase('pt-BR') : null;
};

/**
 * O nome do indicado como entra na mensagem de aviso: só o primeiro nome, com
 * letras (de qualquer alfabeto), apóstrofo e hífen, em até 20 caracteres. Texto
 * que não é nome (endereço, número, símbolo) vira `null`: a mensagem sai sem
 * nome, nunca com texto de quem tem o link.
 */
const MAX_NOTICE_NAME = 20;
export const noticeName = (name) => {
  const word = String(name ?? '').trim().split(/\s+/)[0];
  if (!word || !/^[\p{L}][\p{L}\p{M}'’-]*$/u.test(word)) return null;
  const cut = Array.from(word).slice(0, MAX_NOTICE_NAME).join('');
  // Tudo em caixa alta ou baixa (o cadastro vem assim) ganha só a inicial maiúscula;
  // o que já tem caixa mista ("d'Ávila") fica como foi escrito.
  const mixed = cut !== cut.toLocaleUpperCase('pt-BR') && cut !== cut.toLocaleLowerCase('pt-BR');
  const shown = mixed ? cut : cut.charAt(0).toLocaleUpperCase('pt-BR') + cut.slice(1).toLocaleLowerCase('pt-BR');
  return Array.from(shown).length >= 2 ? shown : null;
};

/** Nome que parece endereço, e-mail ou domínio: não é nome, e vai parar em mensagem do provedor. */
const looksLikeLink = (name) => /:\/\/|www\.|@/i.test(name) || /[\p{L}\p{N}-]\.[\p{L}]{2,}/u.test(name);

/** `referrer_contract` das indicações de quem não é cliente (formulário geral). */
export const EXTERNAL_REFERRER = ''

/** Início da nota das indicações lançadas à mão (o resto é quem lançou). */
const MANUAL_NOTE = 'Lançada manualmente por'
/** O teto de indicações por link de cliente em 24 h, e do formulário geral por dia (contra spam). */
const MAX_PER_LINK_DAY = 5;
const MAX_GENERAL_DAY = 200;
/** No formulário geral: por telefone de quem indica, e por telefone indicado (de qualquer indicador), em 24 h. */
const MAX_PER_PHONE_DAY = 5;
const MAX_PER_REFERRED_DAY = 3;
const NOTICE_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;;

const publicRow = (row) => ({
  id: Number(row.id),
  referrerContract: row.referrer_contract,
  referrerName: row.referrer_name || null,
  referrerPhone: row.referrer_phone_e164 || null,
  externalReferrer: row.referrer_contract === EXTERNAL_REFERRER,
  name: row.name,
  phone: row.phone_e164,
  neighborhood: row.neighborhood || null,
  note: row.note || null,
  status: row.status,
  createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  contract: row.contract ?? null,
  confirmedAt: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
  rewardStatus: row.reward_status || 'none',
  grantedAt: row.granted_at ? new Date(row.granted_at).toISOString() : null,
  resellerId: row.reseller_id ? Number(row.reseller_id) : null,
  // O cadastro completo (só quando o indicado preencheu): o documento sai mascarado.
  signup: Boolean(row.signup_at),
  documentMasked: row.signup_at ? maskDocument(row.document_last4) : null,
  address: row.signup_at
    ? { zip: row.zip || null, street: row.street || null, number: row.address_number || null, complement: row.complement || null, city: row.city || null, state: row.state || null }
    : null,
  planId: row.plan_id || null,
  dueDayId: row.due_day_id || null,
  planName: row.plan_name || null,
  dueDayLabel: row.due_day_label || null,
  // O que o indicado viu ao escolher (só com catálogo por cidade), em centavos.
  planPriceCents: row.plan_price_cents ?? null,
  planDiscountCents: row.plan_discount_cents ?? null,
  marketingConsent: Boolean(row.marketing_consent),
  existingContract: row.existing_contract || null
});

const isoDay = (value, { brasilia = false } = {}) => {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (brasilia ? brasiliaClock(date) : date).toISOString().slice(0, 10);
};

/**
 * Indique e ganhe: o link de cada cliente e a lista de quem ele indicou.
 *
 * O link é `<endereço>/indique?t=<token>`, e o token (provedor + contrato,
 * assinado) é o que liga o cadastro de quem entra ao cliente que indicou, sem
 * tabela de códigos: ninguém forja o link de outro contrato.
 */
class CustomerReferralService {
  /** O endereço público de onde o link abre, sem barra final, ou null. */
  static async baseUrl() {
    const saved = String((await Setting.getByKey(BASE_URL_KEY)) ?? '').trim().replace(/\/+$/, '');
    if (saved) return saved;
    const domain = portalBaseDomain();
    if (!domain) return null;
    const row = await getDb()('tenants').where({ id: currentTenantId() }).first('slug');
    return row?.slug ? `https://${row.slug}.${domain}` : null;
  }

  static async setBaseUrl(value) {
    const text = String(value ?? '').trim().replace(/\/+$/, '');
    if (text && (text.length > 200 || !/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(text))) {
      throw invalid('whatsapp.referral.invalidBaseUrl', 'invalid_base_url');
    }
    await Setting.upsert(BASE_URL_KEY, text);
    return text || null;
  }

  /**
   * O link geral da empresa (para quem ainda não é cliente), ou null: o que o
   * operador salvou, e na falta disso o formulário do próprio portal.
   */
  static async generalLink() {
    return (await this.savedGeneralLink()) || (await this.defaultGeneralLink());
  }

  /** Só o que foi digitado em Configurações, sem o padrão. */
  static async savedGeneralLink() {
    return String((await Setting.getByKey(GENERAL_LINK_KEY)) ?? '').trim() || null;
  }

  /** O formulário geral do portal (`<portal>/indique`, sem token), ou null sem endereço. */
  static async defaultGeneralLink() {
    const base = await this.baseUrl();
    return base ? `${base}/indique` : null;
  }

  static async setGeneralLink(value) {
    const text = String(value ?? '').trim();
    if (text && !/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(text)) {
      throw invalid('whatsapp.referral.invalidGeneralLink', 'invalid_general_link');
    }
    // Endereço longo demais (um formulário do SGP com tokens, por exemplo) não cabe numa mensagem.
    if (text.length > 120) throw invalid('whatsapp.referral.generalLinkTooLong', 'general_link_too_long');
    await Setting.upsert(GENERAL_LINK_KEY, text);
    return text || null;
  }

  /** O link de um contrato sobre um endereço já lido, ou null quando falta endereço ou segredo. */
  static buildLink(base, contract) {
    if (!base || !contract) return null;
    const token = signReferralToken(currentTenantId(), contract);
    return token ? `${base}/indique?t=${token}` : null;
  }

  /**
   * A aba "Indique e ganhe" do assinante logado: o link dele e quem ele indicou.
   * O indicado aparece só pelo primeiro nome e pela situação; telefone, contrato
   * e a nota do operador não saem daqui. `enabled` é falso quando não há como
   * montar o link (sem endereço do portal ou sem segredo): a aba não aparece.
   */
  static async mine(contract) {
    const link = contract ? CustomerReferralService.buildLink(await CustomerReferralService.baseUrl(), contract) : null;
    if (!link) return { enabled: false, link: null, counts: { total: 0, won: 0, rewarded: 0 }, referrals: [] };
    const rows = await CustomerReferral.listByReferrer(contract);
    const count = (...statuses) => rows.filter((r) => statuses.includes(r.status)).length;
    return {
      enabled: true,
      link,
      counts: { total: rows.length, won: count('won', 'rewarded'), rewarded: count('rewarded') },
      referrals: rows.map((r) => ({
        id: Number(r.id),
        firstName: firstName(r.name),
        status: r.status,
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at
      }))
    };
  }

  // ── A página pública ─────────────────────────────────────────────────────

  /** O que a página mostra: o provedor e o primeiro nome de quem indicou. */
  /** As listas que o formulário de cadastro oferece (Configurações › SGP); vazias, o plano e o vencimento ficam livres. */
  static async signupOptions() {
    try {
      const config = await SgpService.getConfig();
      return {
        plans: (config.preRegPlans || []).map((plan) => ({ id: String(plan.id), name: String(plan.name) })),
        dueDays: (config.preRegDueDays || []).map((day) => ({ id: String(day.id), label: String(day.label) }))
      };
    } catch {
      return { plans: [], dueDays: [] };
    }
  }

  /**
   * O que a página pública recebe: com catálogo de planos por cidade, `catalog`
   * traz só o que ele oferece e `plans` fica vazio (o formulário não oferece
   * tudo); sem catálogo, `plans` é a lista do SGP e `catalog` vem sem cidades.
   */
  static async publicSignup() {
    const options = await this.signupOptions();
    const saved = await ReferralPlanCatalogService.get();
    if (saved.cities.length === 0) return { ...options, catalog: { cities: [] } };
    return { ...options, plans: [], catalog: ReferralPlanCatalogService.publicCatalog(saved, options.plans) };
  }

  /**
   * As colunas do cadastro completo, ou nada quando o corpo não traz documento
   * (o formulário simples). Se o documento ou o telefone já é de um cliente, o
   * contrato fica marcado para a conferência — e o indicado não é avisado: a
   * resposta é a mesma, para o formulário não virar consulta de quem é cliente.
   */
  static async signupColumns(input, phoneVariants) {
    if (!hasSignup(input)) return {};
    const options = await this.signupOptions();
    const columns = buildSignup(input, options);
    const offer = await this.assertPlanInCity(columns.city, columns.plan_id, options.plans);
    const spellings = documentSpellings(normalizeTaxId(input.document));
    let existing = await tdb('sgp_contacts').whereIn('document', spellings).whereNotNull('contract').first();
    if (!existing && phoneVariants.length) {
      existing = await tdb('sgp_contacts').whereIn('phone_e164', phoneVariants).whereNotNull('contract').first();
    }
    return {
      ...columns,
      plan_price_cents: offer?.priceCents ?? null,
      plan_discount_cents: offer?.discountCents ?? null,
      existing_contract: existing ? String(existing.contract) : null
    };
  }

  /**
   * Com catálogo configurado, o plano enviado precisa estar no catálogo da
   * cidade enviada; senão `city_not_served` / `plan_not_available`. Sem
   * catálogo, vale a regra de sempre (a lista do SGP, em `buildSignup`).
   * Devolve a oferta do plano (preço e desconto), ou `null` sem catálogo.
   */
  static async assertPlanInCity(city, planId, sgpPlans) {
    // Sem lista de planos do SGP (fora do ar ou sem planos) não há o que oferecer: vale a regra de sempre.
    if (sgpPlans.length === 0) return null;
    const saved = await ReferralPlanCatalogService.get();
    if (saved.cities.length === 0) return null;
    const offer = ReferralPlanCatalogService.offerFor(ReferralPlanCatalogService.publicCatalog(saved, sgpPlans), city, planId);
    if (offer.ok) return offer.plan;
    throw invalid(offer.code === 'city_not_served' ? 'whatsapp.referral.cityNotServed' : 'whatsapp.referral.planNotAvailable', offer.code);
  }

  static async publicInfo(contract) {
    const row = await contactOfKey(contract);
    if (!row) throw invalid('whatsapp.referral.invalidLink', 'invalid_link', 404);
    const provider = await Tenant.findPortalContactById(currentTenantId());
    return { provider: provider?.name || null, referrerFirstName: firstName(row.client_name), signup: await this.publicSignup() };
  }

  /**
   * A chave de anexos de um link de cliente. Contrato que não existe mais dá o
   * mesmo `invalid_link` da página (não vira consulta de quem é cliente).
   */
  static async attachmentLinkKey(contract) {
    if (!(await contactOfKey(contract))) throw invalid('whatsapp.referral.invalidLink', 'invalid_link', 404);
    return linkKeyOf(contract);
  }

  /** A chave de anexos do formulário geral (sem token). */
  static generalAttachmentLinkKey() {
    return linkKeyOf(null);
  }

  /**
   * Os anexos do cadastro completo, conferidos ANTES de criar a indicação. O
   * formulário simples (sem documento) não tem anexos e não muda.
   */
  static async claimAttachments(linkKey, input) {
    if (!hasSignup(input)) return [];
    return ReferralAttachmentService.claim(linkKey, input.attachments);
  }

  /** Vincula os anexos à indicação criada; se outro envio os levou, desfaz a indicação. */
  static async bindAttachments(referral, attachments) {
    if (attachments.length === 0) return;
    if (await ReferralAttachmentService.bind(referral.id, attachments)) return;
    await CustomerReferral.deleteById(referral.id).catch(() => 0);
    throw invalid('whatsapp.referral.invalidAttachment', 'invalid_attachment');
  }

  /**
   * "Cadastrar cliente" (`cadastro`): o formulário diz que tudo é obrigatório,
   * e o servidor cobra — sem isto um envio incompleto viraria uma indicação
   * simples, sem documento nem comprovante. O link público simples não manda
   * `cadastro` e segue como sempre.
   */
  static assertRegistration(input) {
    if (input.cadastro !== true) return;
    const filled = (value) => typeof value === 'string' && value.trim() !== '';
    if (!hasSignup(input) || !filled(input.number) || !filled(input.neighborhood)) {
      throw invalid('whatsapp.referral.signupRequired', 'signup_required');
    }
  }

  /**
   * O indicado que já está na lista deste indicador. O formulário simples não
   * muda nada. Com o cadastro completo: a indicação ainda aberta e sem cadastro
   * é COMPLETADA (nome e telefone ficam os de antes); a que já tem cadastro, ou
   * já saiu de nova/em contato, fica como está e a resposta diz `stored: false`
   * (os anexos enviados não foram guardados).
   */
  static async resubmitted(existing, input, { linkKey, variants, neighborhood }) {
    const kept = { referral: publicRow(existing), created: false };
    if (!hasSignup(input)) return kept;
    const open = !existing.signup_at && !existing.confirmed_at && ['new', 'contacted'].includes(existing.status);
    if (!open) return { ...kept, stored: false };
    const signup = await this.signupColumns(input, variants);
    const attachments = await this.claimAttachments(linkKey, input);
    const lost = new Error('referral changed meanwhile');
    try {
      // Cadastro e anexos juntos: ou entram os dois, ou nenhum.
      await getDb().transaction(async (trx) => {
        const changed = await CustomerReferral.updateWhere(
          existing.id,
          { signup_at: null, confirmed_at: null, status: existing.status },
          { ...signup, ...(neighborhood ? { neighborhood } : {}) },
          trx
        );
        if (changed === 0) throw lost;
        if (attachments.length && !(await ReferralAttachmentService.bind(existing.id, attachments, trx))) {
          throw invalid('whatsapp.referral.invalidAttachment', 'invalid_attachment');
        }
      });
    } catch (error) {
      if (error !== lost) throw error;
      // Outro envio (ou o operador) mexeu nela no meio do caminho.
      return { ...kept, stored: false };
    }
    return { referral: publicRow(await CustomerReferral.getById(existing.id)), created: false, stored: true };
  }

  /**
   * O endereço de um CEP (BrasilAPI/ViaCEP, por `lookupCep`), só com os campos
   * que o formulário preenche — nunca coordenadas.
   */
  static async lookupCep(raw) {
    const cep = String(raw ?? '').replace(/\D/g, '');
    if (String(raw ?? '').length > 12 || cep.length !== 8) throw invalid('whatsapp.referral.invalidCep', 'invalid_cep');
    let found;
    try {
      found = await lookupCep(cep);
    } catch {
      // O motivo de cada fonte já foi ao log em `lookupCep`.
      throw invalid('whatsapp.referral.cepUnavailable', 'cep_unavailable', 502);
    }
    if (!found?.found) throw invalid('whatsapp.referral.cepNotFound', 'cep_not_found', 404);
    const data = found.data ?? {};
    const state = String(data.state ?? '').toUpperCase();
    return {
      postalCode: cep,
      addressLine: String(data.addressLine ?? ''),
      district: String(data.district ?? ''),
      city: String(data.city ?? ''),
      state: /^[A-Z]{2}$/.test(state) ? state : ''
    };
  }

  static async submit(contract, input = {}) {
    const row = await contactOfKey(contract);
    if (!row) throw invalid('whatsapp.referral.invalidLink', 'invalid_link', 404);
    this.assertRegistration(input);

    const clean = (value, max) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');
    const name = clean(input.name, 120);
    if (name.length < 2 || looksLikeLink(name)) throw invalid('whatsapp.referral.invalidName', 'invalid_name');
    const phone = normalizarTelefoneBr(typeof input.phone === 'string' ? input.phone : '');
    if (!phone) throw invalid('whatsapp.referral.invalidPhone', 'invalid_phone');
    const neighborhood = clean(input.neighborhood, 120) || null;

    // Quem indica a si mesmo não ganha nada, e o cadastro seria só ruído.
    // Comparado pelas grafias com e sem o nono dígito: o cadastro guarda uma,
    // o cliente digita a outra, e o número é o mesmo.
    const variants = variantesTelefoneBr(phone);
    const links = await SgpLink.getByContracts([contract]);
    const own = whatsappPhoneOf(links[0] ?? null, row).phone;
    if (own && variantesTelefoneBr(own).some((spelling) => variants.includes(spelling))) {
      // Formulário simples: responde como um cadastro aceito (sem criar nada nem
      // avisar ninguém), e quem tem o link não descobre o telefone do dono dele.
      if (!hasSignup(input)) return { referral: null, created: true };
      // Cadastro completo não pode fingir que guardou. A recusa só vem depois de
      // documento, endereço e os três anexos válidos: sondar o telefone custa caro.
      await this.signupColumns(input, variants);
      await this.claimAttachments(linkKeyOf(contract), input);
      throw invalid('whatsapp.referral.ownPhone', 'own_phone');
    }

    // O mesmo indicado de novo (a pessoa tocou duas vezes, ou digitou sem o 9
    // na segunda) não duplica.
    const again = await CustomerReferral.findDuplicate(contract, variants);
    if (again) return this.resubmitted(again, input, { linkKey: linkKeyOf(contract), variants, neighborhood });
    // O link é feito para ser compartilhado: sem teto, qualquer um com ele geraria
    // aviso de WhatsApp ao dono do link e encheria a lista.
    if (await CustomerReferral.countSince(contract, new Date(Date.now() - DAY_MS)) >= MAX_PER_LINK_DAY) {
      throw invalid('whatsapp.referral.rateLimited', 'referral_rate_limited', 429);
    }

    const signup = await this.signupColumns(input, variants);
    const attachments = await this.claimAttachments(linkKeyOf(contract), input);
    const referral = await CustomerReferral.create({
      referrer_contract: String(contract),
      referrer_name: row.client_name || null,
      name,
      phone_e164: phone,
      neighborhood,
      status: 'new',
      ...signup
    });
    await this.bindAttachments(referral, attachments);
    // O aviso a quem indicou nunca derruba o cadastro do indicado.
    this.notifyReferrer(referral, row).catch((error) => {
      console.warn(`Referral notice not sent: ${JSON.stringify(logSafe(error?.message, 300))}`);
    });
    return { referral: publicRow(referral), created: true };
  }

  // ── O formulário geral (sem token): quem indica não é cliente ────────────

  /** O que a página geral mostra: só o nome do provedor. */
  static async publicInfoGeneral() {
    const provider = await Tenant.findPortalContactById(currentTenantId());
    return { provider: provider?.name || null, referrerFirstName: null, general: true, signup: await this.publicSignup() };
  }

  /**
   * Alguém que não é cliente indica um amigo. Quem indicou deixa nome e
   * telefone (para a recompensa em dinheiro) e a indicação nasce sem contrato:
   * o operador confirma quando o indicado virar cliente.
   */
  static async submitGeneral(input = {}) {
    this.assertRegistration(input);
    const clean = (value, max) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');
    const referrerName = clean(input.referrerName, 120);
    if (referrerName.length < 2) throw invalid('whatsapp.referral.invalidReferrerName', 'invalid_referrer_name');
    const referrerPhone = normalizarTelefoneBr(typeof input.referrerPhone === 'string' ? input.referrerPhone : '');
    if (!referrerPhone) throw invalid('whatsapp.referral.invalidReferrerPhone', 'invalid_referrer_phone');
    const name = clean(input.name, 120);
    if (name.length < 2 || looksLikeLink(name)) throw invalid('whatsapp.referral.invalidName', 'invalid_name');
    const phone = normalizarTelefoneBr(typeof input.phone === 'string' ? input.phone : '');
    if (!phone) throw invalid('whatsapp.referral.invalidPhone', 'invalid_phone');
    const neighborhood = clean(input.neighborhood, 120) || null;

    const variants = variantesTelefoneBr(phone);
    if (variantesTelefoneBr(referrerPhone).some((spelling) => variants.includes(spelling))) {
      throw invalid('whatsapp.referral.selfReferral', 'self_referral');
    }
    const referrerVariants = variantesTelefoneBr(referrerPhone);
    const same = await tdb('customer_referrals')
      .where({ referrer_contract: EXTERNAL_REFERRER }).whereIn('phone_e164', variants).orderBy('id');
    const mine = same.find((r) => referrerVariants.includes(r.referrer_phone_e164));
    // Só completa a indicação quem a fez (mesmo telefone de quem indica). O
    // cadastro completo de OUTRO indicador vira uma indicação própria, com a
    // resposta de sempre: nada do outro é alterado nem revelado, e os
    // documentos não se perdem. O operador decide qual confirmar.
    if (mine && hasSignup(input)) {
      return this.resubmitted(mine, input, { linkKey: this.generalAttachmentLinkKey(), variants, neighborhood });
    }
    if (same.length && !hasSignup(input)) return { referral: publicRow(mine ?? same[0]), created: false };
    // Teto por telefone, bem abaixo do global: um número só não se cadastra (nem é
    // cadastrado) repetidamente por quem troca de IP. O global fica de reserva.
    const since = new Date(Date.now() - DAY_MS);
    if (await CustomerReferral.countByPhoneSince('referrer_phone_e164', referrerVariants, since) >= MAX_PER_PHONE_DAY
      || await CustomerReferral.countByPhoneSince('phone_e164', variants, since, { anyReferrer: true }) >= MAX_PER_REFERRED_DAY) {
      throw invalid('whatsapp.referral.rateLimited', 'referral_rate_limited', 429);
    }
    if (await CustomerReferral.countSince(EXTERNAL_REFERRER, since) >= MAX_GENERAL_DAY) {
      throw invalid('whatsapp.referral.rateLimited', 'referral_rate_limited', 429);
    }

    const signup = await this.signupColumns(input, variants);
    const attachments = await this.claimAttachments(this.generalAttachmentLinkKey(), input);
    const referral = await CustomerReferral.create({
      referrer_contract: EXTERNAL_REFERRER,
      referrer_name: referrerName,
      referrer_phone_e164: referrerPhone,
      name,
      phone_e164: phone,
      neighborhood,
      status: 'new',
      ...signup
    });
    await this.bindAttachments(referral, attachments);
    return { referral: publicRow(referral), created: true };
  }

  /** "Fulano se cadastrou pelo seu link": mensagem a quem indicou, uma vez por hora. */
  static async notifyReferrer(referral, contactRow) {
    const links = await SgpLink.getByContracts([referral.referrer_contract]);
    const to = normalizarTelefoneBr(whatsappPhoneOf(links[0] ?? null, contactRow).phone);
    if (!to) return false;
    if (await WaOptOut.isActive({ waPhone: to, category: 'marketing' })) return false;
    const account = await WhatsAppAccount.getForPurpose('billing');
    if (!account) return false;

    // Um aviso por hora por indicador: dez indicados seguidos não viram dez mensagens.
    // A vaga é reservada antes de enviar, numa instrução só, para que envios
    // simultâneos não passem todos pela conferência.
    if (!await CustomerReferral.claimNotice(referral.id, referral.referrer_contract, new Date(Date.now() - NOTICE_INTERVAL_MS))) return false;
    try {
      const provider = await Tenant.findPortalContactById(currentTenantId());
      const t = translatorFor(DEFAULT_LOCALE);
      // O nome do indicado é texto de quem tem o link: só entra se for um nome.
      const guest = noticeName(referral.name);
      const params = { nome: firstName(contactRow.client_name) || '', provedor: provider?.name || '' };
      const body = guest
        ? t('whatsapp.referral.notify', { ...params, indicado: guest })
        : t('whatsapp.referral.notifyNoName', params);
      const conversation = await WaConversation.ensure({
        accountId: account.id,
        externalThreadId: `${to}@s.whatsapp.net`,
        waPhone: to,
        pushName: contactRow.client_name || null
      });
      await WaSendService.enqueue({ conversationId: conversation.id, body, source: 'campaign' });
    } catch (error) {
      // Não saiu: devolve a vaga para a próxima indicação tentar.
      await CustomerReferral.releaseNotice(referral.id).catch(() => {});
      throw error;
    }
    return true;
  }

  // ── A tela de Indicações ─────────────────────────────────────────────────

  static async list({ status, limit, offset } = {}) {
    const wanted = REFERRAL_STATUSES.includes(status) ? status : null;
    const rows = await CustomerReferral.list({
      status: wanted,
      limit: Math.min(Math.max(Number(limit) || 200, 1), 500),
      offset: Math.max(Number(offset) || 0, 0)
    });
    const attached = await ReferralAttachmentService.listByReferral(rows.map((row) => row.id));
    return {
      referrals: rows.map((row) => ({ ...publicRow(row), attachments: attached.get(Number(row.id)) ?? [] })),
      counts: { ...(await CustomerReferral.counts()), awaiting: await CustomerReferral.awaitingCount() },
      baseUrl: await this.baseUrl(),
      generalLink: await this.savedGeneralLink(),
      generalLinkDefault: await this.defaultGeneralLink(),
      linksReady: Boolean(secret())
    };
  }

  static async update(id, { status, note } = {}) {
    const numeric = Number(id);
    const row = Number.isInteger(numeric) ? await CustomerReferral.getById(numeric) : null;
    if (!row) throw invalid('whatsapp.referral.notFound', 'referral_not_found', 404);
    const patch = {};
    if (status !== undefined) {
      if (!REFERRAL_STATUSES.includes(status)) throw invalid('whatsapp.referral.invalidStatus', 'invalid_status');
      // Confirmada tem contrato, vínculo e recompensa: mexer no estado por aqui
      // deixaria a lista mentindo e a comissão da revenda correndo.
      if (row.confirmed_at && status !== row.status) throw invalid('whatsapp.referral.locked', 'referral_locked', 409);
      // Ganha/recompensada nascem de Confirmar e Concedida: por aqui a indicação
      // viraria "ganha" sem contrato, sem vínculo e sem recompensa devida.
      if ((status === 'won' || status === 'rewarded') && status !== row.status) {
        throw invalid('whatsapp.referral.useConfirm', 'use_confirm_flow', 409);
      }
      patch.status = status;
    }
    if (note !== undefined) {
      const text = String(note ?? '').trim().slice(0, 500) || null;
      // O selo "manual" vem do começo da nota: só o lançamento manual pode escrevê-lo.
      if (text && text.startsWith(MANUAL_NOTE) && !String(row.note || '').startsWith(MANUAL_NOTE)) {
        throw invalid('whatsapp.referral.invalidNote', 'invalid_note');
      }
      patch.note = text;
    }
    const updated = await CustomerReferral.update(numeric, patch);
    // Perdida começa a contar os 30 dias dos anexos; voltar para nova/em contato zera.
    if (patch.status !== undefined && patch.status !== row.status) {
      await ReferralAttachmentService.setReleased(numeric, patch.status === 'lost');
    }
    return publicRow(updated);
  }

  static async #load(id) {
    const numeric = Number(id);
    const row = Number.isInteger(numeric) ? await CustomerReferral.getById(numeric) : null;
    if (!row) throw invalid('whatsapp.referral.notFound', 'referral_not_found', 404);
    return row;
  }

  /** Contratos do SGP pelo número ou nome, para escolher a quem o indicado virou. */
  static async searchContracts(q) {
    const rows = await SgpContact.searchContracts(q, 20);
    return rows.map((row) => ({ contract: String(row.contract), name: row.client_name || '' }));
  }

  /**
   * O indicado virou cliente (`contract`). Se quem indicou é uma revenda (ativa ou suspensa),
   * nasce o vínculo (taxas copiadas da revenda agora) e não há mensalidade
   * grátis; senão a recompensa fica devida. Indicação e vínculo mudam juntos.
   */
  static async confirm(id, { contract, actor = null, manual = false } = {}) {
    const referral = await this.#load(id);
    if (referral.confirmed_at || referral.status === 'won' || referral.status === 'rewarded') {
      throw invalid('whatsapp.referral.alreadyConfirmed', 'already_confirmed', 409);
    }
    const wanted = String(contract ?? '').trim();
    if (!wanted) throw invalid('whatsapp.referral.contractNotFound', 'contract_not_found', 404);
    if (wanted === String(referral.referrer_contract)) {
      throw invalid('whatsapp.referral.contractIsReferrer', 'contract_is_referrer');
    }
    const client = await SgpContact.getByContract(wanted);
    if (!client) throw invalid('whatsapp.referral.contractNotFound', 'contract_not_found', 404);

    // Outro contrato da mesma pessoa (mesmo CPF/CNPJ) não é cliente novo: sem
    // documento de um dos lados, não há o que comparar.
    const clientDocument = normalizeTaxId(client.document);
    if (clientDocument) {
      const referrerContact = await contactOfKey(referral.referrer_contract);
      if (clientDocument === normalizeTaxId(referrerContact?.document)) {
        throw invalid('whatsapp.referral.contractSamePerson', 'contract_same_person', 409);
      }
    }

    // Sem data de criação no SGP o sistema não decide: quem confirma decide.
    // Comparado por dia: o SGP dá só a data, e contrato do mesmo dia vale.
    // O lançamento manual pula só esta checagem: o operador registra uma
    // indicação antiga, de um cliente que já existe.
    if (!manual) {
      const createdDay = isoDay(client.contract_created_at);
      // A indicação tem hora; o contrato do SGP só a data (de Brasília).
      const referredDay = isoDay(referral.created_at, { brasilia: true });
      if (createdDay && referredDay && createdDay < referredDay) {
        throw invalid('whatsapp.referral.contractAlreadyClient', 'contract_already_client', 409);
      }
    }

    const linked = () => invalid('whatsapp.referral.contractAlreadyLinked', 'contract_already_linked', 409);
    const reseller = await Reseller.getByContract(referral.referrer_contract);
    // Revenda suspensa também vincula: os lançamentos nascem retidos
    // (`held`) e voltam com a reativação. Só a encerrada cai na mensalidade grátis.
    const byReseller = reseller && reseller.status !== 'ended' ? reseller : null;
    const now = new Date();

    try {
      await getDb().transaction(async (trx) => {
        // As buscas que decidem o resultado ficam dentro da transação; quem
        // fecha a corrida de verdade são os únicos (contrato por indicação e
        // por vínculo), cuja violação desfaz tudo.
        if (await Reseller.linkByClient(wanted, trx) || await CustomerReferral.findByContract(wanted, trx)) throw linked();
        const changed = await CustomerReferral.updateWhere(referral.id, { confirmed_at: null }, {
          status: 'won',
          contract: wanted,
          confirmed_at: now,
          confirmed_by: actor ? String(actor).slice(0, 120) : null,
          reward_status: byReseller ? 'none' : 'due',
          reseller_id: byReseller ? byReseller.id : null
        }, trx);
        if (changed === 0) throw invalid('whatsapp.referral.alreadyConfirmed', 'already_confirmed', 409);
        if (byReseller) {
          await Reseller.createLink({
            reseller_id: byReseller.id,
            client_contract: wanted,
            referral_id: referral.id,
            started_at: now,
            ends_at: windowEnd(now, byReseller.window_months),
            commission_bp: byReseller.commission_bp,
            bonus_cents: byReseller.bonus_cents,
            window_months: byReseller.window_months
          }, trx);
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw linked();
      throw error;
    }
    // O indicado virou cliente: começam os 30 dias dos anexos (o relógio é a confirmação).
    await ReferralAttachmentService.setReleased(referral.id, true, now);
    return publicRow(await CustomerReferral.getById(referral.id));
  }

  // ── O lançamento manual: o operador diz quem indicou um cliente ──────────

  /** Revendas e clientes que podem ser o indicador, as revendas primeiro. */
  static async searchReferrers(q) {
    const rows = await this.searchContracts(q);
    const resellers = new Set(
      (await Reseller.list()).filter((r) => r.status !== 'ended').map((r) => String(r.contract))
    );
    return rows
      .map((row) => ({ ...row, reseller: resellers.has(row.contract) }))
      .sort((a, b) => Number(b.reseller) - Number(a.reseller));
  }

  /**
   * Quem indicou cada um destes contratos (a ficha do cliente pode ter mais de
   * um). Só os que têm indicação confirmada aparecem.
   */
  static async referredBy(contracts) {
    const wanted = [...new Set((Array.isArray(contracts) ? contracts : [])
      .filter((c) => typeof c === 'string' && c.trim())
      .map((c) => c.trim()))].slice(0, 20);
    const found = [];
    for (const contract of wanted) {
      const referral = await CustomerReferral.findByContract(contract);
      if (!referral) continue;
      const link = await Reseller.linkByClient(contract);
      found.push({
        contract,
        referrerContract: referral.referrer_contract,
        referrerName: referral.referrer_name || null,
        referrerType: link ? 'reseller' : 'client',
        rewardStatus: referral.reward_status,
        confirmedAt: referral.confirmed_at,
        confirmedBy: referral.confirmed_by || null,
        manual: String(referral.note || '').startsWith(MANUAL_NOTE)
      });
    }
    return found;
  }

  /**
   * `contract` é cliente de `referrerContract` (revenda ou cliente), sem ter
   * passado pelo link. Cria a indicação com os dados do próprio cliente e
   * confirma de uma vez; se a confirmação falhar, a linha criada é desfeita.
   */
  static async createManual({ contract, referrerContract, actor = null } = {}) {
    const wanted = typeof contract === 'string' ? contract.trim() : '';
    const referrerWanted = typeof referrerContract === 'string' ? referrerContract.trim() : '';
    if (!wanted) throw invalid('whatsapp.referral.contractNotFound', 'contract_not_found', 404);
    if (!referrerWanted) throw invalid('whatsapp.referral.referrerNotFound', 'referrer_not_found', 404);
    if (wanted === referrerWanted) throw invalid('whatsapp.referral.contractIsReferrer', 'contract_is_referrer');
    const client = await SgpContact.getByContract(wanted);
    if (!client) throw invalid('whatsapp.referral.contractNotFound', 'contract_not_found', 404);
    const referrer = await contactOfKey(referrerWanted);
    if (!referrer) throw invalid('whatsapp.referral.referrerNotFound', 'referrer_not_found', 404);
    if (await Reseller.linkByClient(wanted) || await CustomerReferral.findByContract(wanted)) {
      throw invalid('whatsapp.referral.contractAlreadyLinked', 'contract_already_linked', 409);
    }

    const who = actor ? String(actor).slice(0, 80) : '';
    const referral = await CustomerReferral.create({
      referrer_contract: referrerWanted,
      referrer_name: referrer.client_name || null,
      name: String(client.client_name || wanted).slice(0, 120),
      phone_e164: String(client.phone_manual || client.phone_e164 || '').slice(0, 24),
      status: 'new',
      note: `${MANUAL_NOTE}${who ? ` ${who}` : ''}`.slice(0, 500)
    });
    try {
      return await this.confirm(referral.id, { contract: wanted, actor, manual: true });
    } catch (error) {
      // Só desfaz o que não chegou a confirmar. Se a confirmação já valeu (e só a
      // leitura final falhou), a indicação fica, com vínculo e recompensa, e é
      // devolvida: apagá-la deixaria o vínculo órfão e o novo lançamento
      // responderia "contrato já vinculado".
      const apagadas = await CustomerReferral.deleteById(referral.id).catch(() => 0);
      if (!apagadas) {
        const atual = await CustomerReferral.getById(referral.id).catch(() => null);
        if (atual?.confirmed_at) return publicRow(atual);
      }
      throw error;
    }
  }

  /** O CPF/CNPJ completo de um pedido, para quem confere o cadastro (a trilha registra quem abriu). */
  static async revealDocument(id) {
    const row = await this.#load(id);
    const document = row.signup_at ? revealDocument(row) : null;
    if (!document) throw invalid('whatsapp.referral.noDocument', 'no_document', 409);
    return { document, referral: publicRow(row) };
  }

  /** A mensalidade grátis foi dada. Só vale quando ela estava devida. */
  static async grant(id) {
    const referral = await this.#load(id);
    const changed = await CustomerReferral.updateWhere(referral.id, { reward_status: 'due' }, {
      status: 'rewarded',
      reward_status: 'granted',
      granted_at: new Date()
    });
    if (changed === 0) throw invalid('whatsapp.referral.notDue', 'reward_not_due', 409);
    return publicRow(await CustomerReferral.getById(referral.id));
  }
}

export default CustomerReferralService;
