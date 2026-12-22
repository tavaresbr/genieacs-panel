import { logSafe } from '../utils/logger.js';
import MessengerLinkTokenService from '../services/messengerLinkTokenService.js';
import { MessengerError } from '../services/messengerPageService.js';
import CustomerAccount from '../models/CustomerAccount.js';
import CustomerService from '../services/customerService.js';
import CustomerPortalPasswordService from '../services/customerPortalPasswordService.js';
import CustomerWifiCredentialService from '../services/customerWifiCredentialService.js';
import DeviceService from '../services/deviceService.js';
import SgpLink from '../models/SgpLink.js';
import CustomerReferralService from '../services/customerReferralService.js';
import SgpService, { SgpError } from '../services/sgpService.js';
import { portalPickSecret,
  passwordFingerprint,
  PORTAL_COOKIE_NAME,
  portalClearCookieOptions,
  portalCookieOptions,
  signPortalSession,
  signResellerSession
} from '../middleware/portalAuth.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { translateError } from '../i18n/index.js';
import Setting from '../models/Setting.js';
import Tenant from '../models/Tenant.js';
import { currentTenantId } from '../config/tenantContext.js';
import { readDateFormat } from '../utils/dateFormat.js';
import AccountLockout from '../models/AccountLockout.js';
import { ipKey } from '../middleware/rateLimit.js';
import AuditLog from '../models/AuditLog.js';
import { notifyWifiChanged } from '../services/portalWifiNoticeService.js';
import PortalTwoFactorService from '../services/portalTwoFactorService.js';
import { newPasswordProblem } from '../utils/passwordPolicy.js';
import PortalIdentityLoginService from '../services/portalIdentityLoginService.js';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import ResellerPortalService from '../services/resellerPortalService.js';
import ResellerReminderService from '../services/resellerReminderService.js';
import Reseller from '../models/Reseller.js';
import ResellerLoginService, { normalizeDocument } from '../services/resellerLoginService.js';
import { WaError } from '../services/whatsappConfigService.js';
import OutageIncidentService from '../services/outageIncidentService.js';
import PortalTicketService from '../services/portalTicketService.js';

/**
 * O contrato da revenda desta sessão. Sessão de revenda sem ONT: o da própria
 * revenda. Sessão de assinante: o da ONT, como sempre. Nunca vem do navegador.
 */
async function sessionResellerContract(req) {
  if (req.reseller) return req.reseller.contract;
  const link = req.customer?.device_id ? await SgpLink.getByDeviceId(req.customer.device_id) : null;
  return link?.contract ?? null;
}

/**
 * Uma linha na trilha do provedor sobre o que o ASSINANTE fez no portal. O
 * autor é o ID do cliente, com `actor_kind: 'system'` (não é operador). Nunca
 * grava senha nem SSID: só índice da rede e se a senha mudou. Não lança.
 */
function auditPortal(req, action, detail, customer = req.customer) {
  return AuditLog.record({
    action,
    actorKind: 'system',
    actorUsername: customer?.customer_id ?? null,
    subjectType: 'customer_account',
    subjectId: customer?.id ?? null,
    detail,
    ip: req.ip ?? null
  });
}

// Entries are only worth keeping for their 30 second lifetime, so the map is
// swept whenever it grows past this many customers instead of retaining one
// entry for every account that has ever signed in.
const OVERVIEW_CACHE_SWEEP_AT = 500;

/**
 * As redes Wi-Fi que o assinante pode ver e editar no portal. A configuração
 * `portalWifiIndexes` ("1,5") é do provedor; vazia, vale tudo o que o ONT
 * reportar (o comportamento de sempre). Existe para o provedor esconder redes
 * que não são do cliente: convidado, IPTV, gerência.
 */
async function allowedWifiIndexes() {
  const raw = String(await Setting.getByKey('portalWifiIndexes') ?? '').trim();
  if (!raw) return null;
  const indexes = raw.split(',').map((item) => Number(item.trim())).filter((n) => Number.isInteger(n) && n >= 1 && n <= 8);
  return indexes.length > 0 ? new Set(indexes) : null;
}

/**
 * A porta do 2FA das ações sensíveis. Devolve `true` se a ação pode seguir; se
 * não, já respondeu (403) e quem chamou deve parar.
 *
 * Desligado: segue. Ligado e sem como entregar o código (sem número, sem
 * WhatsApp, "não perturbe"): segue e deixa a dispensa na trilha. Ligado e
 * entregável: exige `twoFactorCode` no corpo.
 *
 * `force` (a sessão da senha inicial criando a própria senha): vale mesmo com o
 * 2FA do provedor desligado, e sem canal NÃO segue — recusa com
 * `initial_no_channel`. Quem sabe só o CPF não pode se passar pelo titular.
 */
async function passTwoFactor(req, res, { force = false } = {}) {
  if (!force && !(await PortalTwoFactorService.isEnabled())) return true;
  if (!(await PortalTwoFactorService.channelFor(req.customer))) {
    if (force) {
      await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_2FA_FAILED, { result: 'no_channel' });
      res.status(403).json(createErrorResponse(req.t('portal.initialNoChannel'), null, 'initial_no_channel'));
      return false;
    }
    await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_2FA_SKIPPED, { reason: 'no_channel' });
    return true;
  }
  const given = req.body?.twoFactorCode;
  if (given === undefined || given === null || String(given).trim() === '') {
    res.status(403).json(createErrorResponse(req.t('portal.twoFactorRequired'), null, 'two_factor_required'));
    return false;
  }
  const result = await PortalTwoFactorService.verify(req.customer, given);
  if (result === 'ok') return true;
  await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_2FA_FAILED, { result });
  res.status(403).json(createErrorResponse(
    req.t(result === 'expired' ? 'portal.twoFactorExpired' : 'portal.twoFactorInvalid'),
    null,
    result === 'expired' ? 'two_factor_expired' : 'two_factor_invalid'
  ));
  return false;
}

/**
 * Esta SESSÃO foi aberta com a senha inicial? A restrição é do cookie
 * (`ini`, ver `signPortalSession`), nunca da conta: o CPF não é segredo, e se a
 * conta carregasse a marca, quem entrasse com o CPF rebaixaria as sessões do
 * titular que entrou com a senha de verdade.
 */
function sessionRestricted(req) {
  return req.portalInitial === true;
}

/** O sujeito da trava do login por CPF/e-mail (e da reconfirmação da sessão restrita) numa conta. */
function identityAccountSubject(customerId) {
  return AccountLockout.forIdentifier(`portal-identity:${currentTenantId()}:${customerId}`);
}

/**
 * A sessão da senha inicial (CPF + 5 dígitos) só vê o básico: o que entrega
 * dinheiro, desbloqueio ou o canal do cliente fica para depois da senha
 * própria. Responde 403 e devolve `true` quando a ação deve parar.
 */
function refuseWhileInitial(req, res) {
  if (!sessionRestricted(req)) return false;
  res.status(403).json(createErrorResponse(req.t('portal.initialPasswordLocked'), null, 'own_password_required'));
  return true;
}

function minimalContract(contract) {
  if (!contract) return contract;
  return {
    contract: contract.contract,
    plan: contract.plan,
    status: contract.status,
    statusLabel: contract.statusLabel
  };
}

class CustomerPortalController {
  static overviewCache = new Map();

  static rememberOverview(cacheKey, data, ttlMs = 30_000) {
    const cache = CustomerPortalController.overviewCache;
    if (cache.size >= OVERVIEW_CACHE_SWEEP_AT) {
      const now = Date.now();
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= now) cache.delete(key);
      }
      // Still full of live entries: drop the oldest, which Map iterates first.
      while (cache.size >= OVERVIEW_CACHE_SWEEP_AT) {
        const oldest = cache.keys().next();
        if (oldest.done) break;
        cache.delete(oldest.value);
      }
    }
    cache.set(cacheKey, { data, expiresAt: Date.now() + ttlMs });
  }

  static async login(req, res) {
    try {
      const customerId = CustomerService.normalizeCustomerId(req.body?.customerId);
      const password = String(req.body?.password ?? '').trim().toUpperCase();
      if (!customerId || !/^[A-Z0-9]{6,32}$/.test(password)) {
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }

      // A trava por CONTA, a mesma do painel e do portal do afiliado. O limitador
      // por endereço não segura quem distribui os palpites; este conta pelo alvo.
      // O sujeito é o mesmo para ID que existe e que não existe (anti-enumeração)
      // e leva o provedor, porque o mesmo ID pode existir em dois.
      // Com o endereço do cliente: um endereço só trava a si mesmo, e a conta
      // do cliente só trava com o triplo de palpites somando todos eles.
      const tentativa = await AccountLockout.attempt(
        AccountLockout.forIdentifier(`portal:${currentTenantId()}:${customerId}`),
        Date.now(),
        { address: ipKey(req) }
      );
      if (!tentativa.allowed) {
        if (tentativa.justLocked) {
          await AuditLog.record({
            action: AuditLog.ACTIONS.PORTAL_CUSTOMER_LOCKED,
            actorKind: 'system',
            actorUsername: customerId,
            subjectType: 'customer_account',
            detail: { via: 'portal_login', lockedUntil: new Date(tentativa.lockedUntil).toISOString() },
            ip: req.ip ?? null
          });
        }
        // O mesmo custo de uma conferência, para a resposta não revelar a trava.
        await CustomerPortalPasswordService.rejectUnknownAccount(password);
        return AccountLockout.lockedResponse(req, res, tentativa);
      }

      const account = await CustomerAccount.getByCustomerId(customerId);
      if (!account) {
        await CustomerPortalPasswordService.rejectUnknownAccount(password);
        await AccountLockout.failure(tentativa);
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }
      if (!(await CustomerPortalPasswordService.verify(account, password))) {
        const falha = await AccountLockout.failure(tentativa);
        if (falha.justLocked) {
          await AuditLog.record({
            action: AuditLog.ACTIONS.PORTAL_CUSTOMER_LOCKED,
            actorKind: 'system',
            actorUsername: customerId,
            subjectType: 'customer_account',
            subjectId: account.id,
            detail: { via: 'portal_login', lockedUntil: new Date(falha.lockedUntil).toISOString() },
            ip: req.ip ?? null
          });
        }
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }

      await AccountLockout.clear(tentativa.subject);
      res.cookie(PORTAL_COOKIE_NAME, signPortalSession(account), portalCookieOptions(req));
      return res.json(createResponse(req.t('portal.loginSuccess'), {
        customerId: account.customer_id
      }, 'login_ok'));
    } catch (error) {
      console.error('Customer portal login error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.loginFailed'), null, 'login_failed'));
    }
  }

  /**
   * `POST /api/customer/login` com `{ identifier, password }`: CPF/CNPJ ou
   * e-mail do cadastro. Mesma trava por conta do login por ID, e a mesma
   * resposta para identificador que existe e que não existe. Se a senha abre
   * mais de uma conta (vários contratos), responde `choose` com um passe
   * curto assinado; `POST /login/choose` entrega a sessão da conta escolhida.
   */
  static async loginByIdentity(req, res) {
    const invalid = () => res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
    try {
      const identity = PortalIdentityLoginService.parseIdentifier(req.body?.identifier);
      const password = String(req.body?.password ?? '').trim().toUpperCase();
      if (!identity || !(/^\d{5}$/.test(password) || /^[A-Z0-9]{6,32}$/.test(password))) return invalid();

      const tentativa = await AccountLockout.attempt(
        AccountLockout.forIdentifier(`portal:${currentTenantId()}:id:${identity.key}`),
        Date.now(),
        { address: ipKey(req) }
      );
      if (!tentativa.allowed) {
        if (tentativa.justLocked) {
          await AuditLog.record({
            action: AuditLog.ACTIONS.PORTAL_CUSTOMER_LOCKED,
            actorKind: 'system',
            actorUsername: identity.kind === 'email' ? 'email' : 'document',
            subjectType: 'customer_account',
            detail: { via: 'portal_identity_login', lockedUntil: new Date(tentativa.lockedUntil).toISOString() },
            ip: req.ip ?? null
          });
        }
        await CustomerPortalPasswordService.rejectUnknownAccount(password);
        return AccountLockout.lockedResponse(req, res, tentativa);
      }

      const candidates = await PortalIdentityLoginService.candidates(identity);
      if (candidates.length === 0) {
        await CustomerPortalPasswordService.rejectUnknownAccount(password);
        await AccountLockout.failure(tentativa);
        return invalid();
      }
      // Além do sujeito digitado (CPF e cada e-mail teriam um orçamento cada),
      // conta contra a CONTA resolvida, num sujeito PRÓPRIO do login por
      // CPF/e-mail (`portal-identity:`): o teto por conta vale entre
      // identificadores, mas não trava o login por ID nem a reconfirmação de
      // senha dentro da sessão, que quem só sabe o CPF não pode esgotar.
      // Identificador que não existe não chega aqui e segue só com o orçamento
      // do próprio sujeito.
      const porConta = [];
      for (const candidate of candidates) {
        // eslint-disable-next-line no-await-in-loop -- poucas contas, contadas uma a uma
        const conta = await AccountLockout.attempt(
          identityAccountSubject(candidate.account.customer_id),
          Date.now(),
          { address: ipKey(req) }
        );
        if (!conta.allowed) {
          if (conta.justLocked) {
            await AuditLog.record({
              action: AuditLog.ACTIONS.PORTAL_CUSTOMER_LOCKED,
              actorUsername: candidate.account.customer_id,
              actorKind: 'system',
              subjectType: 'customer_account',
              subjectId: candidate.account.id,
              detail: { via: 'portal_identity_login', lockedUntil: new Date(conta.lockedUntil).toISOString() },
              ip: req.ip ?? null
            });
          }
          // A trava é da CONTA resolvida, e quem digitou outro identificador
          // (um e-mail, por exemplo) não pode descobrir por ela que o
          // identificador é dessa conta: responde como identificador
          // desconhecido/senha errada responderia agora (mesmo corpo, mesmo
          // custo de bcrypt) e soma a falha no sujeito DIGITADO. O 429 só vem
          // quando o próprio sujeito digitado está travado (acima).
          await CustomerPortalPasswordService.rejectUnknownAccount(password);
          await AccountLockout.failure(tentativa);
          return invalid();
        }
        porConta.push({ candidate, conta });
      }
      const matches = await PortalIdentityLoginService.matching(candidates, password);
      if (matches.length === 0) {
        await AccountLockout.failure(tentativa);
        for (const { conta } of porConta) {
          // eslint-disable-next-line no-await-in-loop -- poucas contas
          await AccountLockout.failure(conta);
        }
        return invalid();
      }
      await AccountLockout.clear(tentativa.subject);
      for (const { candidate, conta } of porConta) {
        // Conta do mesmo documento com OUTRA senha não leva falha: a senha
        // digitada abriu uma conta legítima, e somar erro nas demais travaria
        // o titular de dois contratos pelo próprio uso normal.
        if (matches.some((m) => m.account.id === candidate.account.id)) {
          // eslint-disable-next-line no-await-in-loop -- poucas contas
          await AccountLockout.clear(conta.subject);
        }
      }

      if (matches.length > 1) {
        const pick = jwt.sign(
          {
            ids: matches.map((m) => m.account.id),
            initial: matches.filter((m) => m.viaInitial).map((m) => m.account.id),
            // Uso único (`jti` consumido em `loginChoose`) e preso ao estado da
            // senha e da sessão de cada conta no momento em que a senha abriu.
            jti: crypto.randomUUID(),
            fp: Object.fromEntries(matches.map((m) => [m.account.id, passwordFingerprint(m.account)])),
            sv: Object.fromEntries(matches.map((m) => [m.account.id, Number(m.account.session_version ?? 0)])),
            tid: currentTenantId(),
            typ: 'portal-pick'
          },
          portalPickSecret(),
          { expiresIn: 300, issuer: 'skygenpanel', audience: 'skygenpanel-portal-pick' }
        );
        return res.json(createResponse(req.t('portal.chooseContract'), {
          kind: 'choose',
          pick,
          options: matches.map((m) => ({ id: m.account.id, label: m.label }))
        }, 'choose_contract'));
      }
      return CustomerPortalController.openIdentitySession(req, res, matches[0].account, matches[0].viaInitial);
    } catch (error) {
      console.error('Customer portal identity login error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.loginFailed'), null, 'login_failed'));
    }
  }

  static async openIdentitySession(req, res, account, viaInitial) {
    if (viaInitial) {
      await CustomerAccount.markInitialUsed(account.id);
      await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_INITIAL_LOGIN, {}, account).catch(() => {});
    }
    // Só a sessão aberta com a senha inicial leva a restrição.
    res.cookie(PORTAL_COOKIE_NAME, signPortalSession(account, { initial: viaInitial === true }), portalCookieOptions(req));
    return res.json(createResponse(req.t('portal.loginSuccess'), {
      kind: 'customer',
      customerId: account.customer_id,
      initialPassword: viaInitial
    }, 'login_ok'));
  }

  /** `POST /api/customer/login/choose` com `{ pick, accountId }`: a conta escolhida entre as que a senha abriu. */
  static async loginChoose(req, res) {
    try {
      let claims;
      try {
        claims = jwt.verify(String(req.body?.pick ?? ''), portalPickSecret(), { issuer: 'skygenpanel', audience: 'skygenpanel-portal-pick' });
      } catch {
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }
      const accountId = Number.parseInt(String(req.body?.accountId ?? ''), 10);
      if (claims.typ !== 'portal-pick' || Number(claims.tid) !== Number(currentTenantId()) || !Array.isArray(claims.ids) || !claims.ids.includes(accountId)) {
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }
      const account = await CustomerAccount.getById(accountId);
      if (!account || !account.active) {
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }
      // A senha ou a sessão da conta mudaram depois que o passe saiu (o
      // operador redefiniu, o titular trocou ou saiu): o passe não vale mais.
      // Passe sem essas marcas (de antes desta versão) também é recusado.
      const viaInitial = claims.initial?.includes(accountId) === true;
      const fp = claims.fp?.[accountId];
      const sv = claims.sv?.[accountId];
      if (
        typeof claims.jti !== 'string'
        || fp === undefined
        || sv === undefined
        || fp !== passwordFingerprint(account)
        || Number(sv) !== Number(account.session_version ?? 0)
        || (viaInitial && !PortalIdentityLoginService.initialAllowed(account, await PortalIdentityLoginService.initialPasswordEnabled()))
      ) {
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }
      if (!(await PortalIdentityLoginService.consumePick(claims.jti))) {
        return res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
      }
      return CustomerPortalController.openIdentitySession(req, res, account, viaInitial);
    } catch (error) {
      console.error('Customer portal choose error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.loginFailed'), null, 'login_failed'));
    }
  }

  /**
   * O login da revenda: CPF/CNPJ do cadastro no SGP + a senha gerada, sem ONT.
   * Mesma trava por conta do login do assinante, mesma resposta para documento
   * que existe e que não existe, e o mesmo custo de conferência nos dois casos.
   * A sessão que sai daqui só alcança as rotas da revenda.
   */
  static async resellerLogin(req, res) {
    const refuse = () => res.status(401).json(createErrorResponse(req.t('portal.invalidCredentials'), null, 'invalid_credentials'));
    try {
      const document = normalizeDocument(req.body?.document);
      const password = String(req.body?.password ?? '').trim().toUpperCase();
      if (!document || !/^[A-Z0-9]{6,32}$/.test(password)) return refuse();

      const tentativa = await AccountLockout.attempt(
        AccountLockout.forIdentifier(`portal-reseller:${currentTenantId()}:${document}`),
        Date.now(),
        { address: ipKey(req) }
      );
      if (!tentativa.allowed) {
        if (tentativa.justLocked) {
          await AuditLog.record({
            action: AuditLog.ACTIONS.PORTAL_CUSTOMER_LOCKED,
            actorKind: 'system',
            actorUsername: `reseller:${document.slice(-4)}`,
            subjectType: 'reseller',
            detail: { via: 'portal_reseller_login', lockedUntil: new Date(tentativa.lockedUntil).toISOString() },
            ip: req.ip ?? null
          });
        }
        await ResellerLoginService.rejectUnknown(password);
        return AccountLockout.lockedResponse(req, res, tentativa);
      }

      const reseller = await ResellerLoginService.findByDocument(document);
      if (!reseller || !(await ResellerLoginService.verify(reseller, password))) {
        if (!reseller) await ResellerLoginService.rejectUnknown(password);
        await AccountLockout.failure(tentativa);
        return refuse();
      }

      await AccountLockout.clear(tentativa.subject);
      res.cookie(PORTAL_COOKIE_NAME, signResellerSession(reseller), portalCookieOptions(req));
      return res.json(createResponse(req.t('portal.loginSuccess'), { kind: 'reseller' }, 'login_ok'));
    } catch (error) {
      console.error(`Customer portal reseller login error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(500).json(createErrorResponse(req.t('portal.loginFailed'), null, 'login_failed'));
    }
  }

  /**
   * "Fale com seu provedor": o contato que o provedor escolheu mostrar.
   *
   * Desligado (o padrão), só `{ enabled: false }` — nem o nome sai. Ligado,
   * cada campo é montado aqui, um a um, a partir de `PORTAL_CONTACT_COLUMNS`:
   * o que não está nessa lista (CNPJ, inscrição, gateway) não tem caminho
   * para esta resposta. Os campos das configurações valem sobre o cadastro.
   */
  static async provider(req, res) {
    try {
      const enabled = String(await Setting.getByKey('portalShowProviderContact') ?? '') === 'true';
      if (!enabled) {
        return res.json(createResponse(req.t('portal.providerReady'), { enabled: false }, 'provider_ok'));
      }
      const [row, phone, whatsapp, email] = await Promise.all([
        Tenant.findPortalContactById(currentTenantId()),
        Setting.getByKey('portalContactPhone'),
        Setting.getByKey('portalContactWhatsapp'),
        Setting.getByKey('portalContactEmail')
      ]);
      const text = (value) => String(value ?? '').trim() || null;
      const street = [text(row?.billing_address_line), text(row?.billing_address_number)].filter(Boolean).join(', ');
      const cityState = [text(row?.billing_city), text(row?.billing_state)].filter(Boolean).join(' - ');
      const address = [street, text(row?.billing_address_extra), text(row?.billing_district), cityState, text(row?.billing_postal_code)]
        .filter(Boolean)
        .join(' · ') || null;
      return res.json(createResponse(req.t('portal.providerReady'), {
        enabled: true,
        // Há uma Página do Messenger conectada: o portal oferece o botão.
        messenger: Boolean(await MessengerLinkTokenService.activePage()),
        name: text(row?.name),
        phone: text(phone) ?? text(row?.billing_phone),
        whatsapp: text(whatsapp),
        email: text(email) ?? text(row?.billing_email),
        address
      }, 'provider_ok'));
    } catch (error) {
      console.error('Customer portal provider contact error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.providerUnavailable'), null, 'provider_unavailable'));
    }
  }

  /**
   * O link do Messenger do próprio assinante logado: o `?ref=` carrega o
   * contrato da ONT DELE, então ao abrir a conversa ela já nasce vinculada.
   * É o vínculo de maior confiança, porque quem pede está autenticado no portal.
   */
  static async messengerLink(req, res) {
    if (refuseWhileInitial(req, res)) return undefined;
    try {
      const { url } = await MessengerLinkTokenService.createForPortalCustomer(req.customer);
      return res.json(createResponse(req.t('portal.providerReady'), { url }, 'messenger_link_ok'));
    } catch (error) {
      if (error instanceof MessengerError) {
        // Sem Página conectada ou sem contrato: a tela só some com o botão.
        return res.status(error.status).json(createErrorResponse(error.message, null, error.code));
      }
      console.error('Customer portal Messenger link error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.providerUnavailable'), null, 'messenger_link_unavailable'));
    }
  }

  static async session(req, res) {
    return res.json(createResponse(req.t('portal.sessionActive'), {
      // `reseller`: revenda sem ONT, que só vê a aba "Minha revenda".
      kind: req.reseller ? 'reseller' : 'customer',
      customerId: req.customer?.customer_id ?? null,
      // Entrou com a senha inicial (5 primeiros dígitos do CPF): o portal convida a criar a própria.
      initialPassword: sessionRestricted(req),
      // O portal escreve as datas como o painel do provedor.
      dateFormat: await readDateFormat().catch(() => 'auto')
    }, 'session_active'));
  }

  static async overview(req, res) {
    try {
      const cacheKey = String(req.customer.id);
      const cached = CustomerPortalController.overviewCache.get(cacheKey);
      const deviceData = cached && cached.expiresAt > Date.now()
        ? cached.data
        : await DeviceService.getCustomerPortalOverview(req.customer.device_id);
      if (!cached || cached.expiresAt <= Date.now()) {
        // Cache only non-secret GenieACS data. Decrypted passwords are loaded
        // per authenticated request and never retained in process memory.
        CustomerPortalController.rememberOverview(cacheKey, deviceData);
      }
      const savedCredentials = await CustomerWifiCredentialService.getSavedPasswordStatus(
        req.customer.id
      );
      const allowed = await allowedWifiIndexes();
      let data = {
        ...deviceData,
        wifi: deviceData.wifi.filter((network) => !allowed || allowed.has(Number(network.index))).map((network) => ({
          ...network,
          hasSavedPassword: Boolean(
            savedCredentials.get(Number(network.index))?.hasPassword
          )
        }))
      };
      if (sessionRestricted(req)) {
        // Sessão da senha inicial: sem a lista de aparelhos da casa e sem o
        // número de série da ONT, que identificam o cliente e o equipamento.
        const { clients: _clients, ...rest } = data;
        data = { ...rest, ont: { ...rest.ont, serialNumber: null } };
      }
      return res.json(createResponse(req.t('portal.overviewReady'), {
        customerId: req.customer.customer_id,
        ...data
      }, 'overview_ok'));
    } catch (error) {
      console.error('Customer portal overview error:', error);
      if (error.translationKey === 'device.notFound') {
        return res.status(404).json(createErrorResponse(
          req.t('portal.ontNotRegistered'), null, 'device_not_found'
        ));
      }
      return res.status(502).json(createErrorResponse(
        req.t('portal.overviewUnavailable'), null, 'overview_unavailable'
      ));
    }
  }

  static async updateWifi(req, res) {
    if (sessionRestricted(req)) {
      return res.status(403).json(createErrorResponse(req.t('portal.ownPasswordRequired'), null, 'own_password_required'));
    }
    try {
      const wifiIndex = Number(req.body?.index);
      const ssid = String(req.body?.ssid ?? '').normalize('NFC').trim();
      const password = req.body?.password === undefined
        ? ''
        : String(req.body.password);

      if (!Number.isInteger(wifiIndex) || wifiIndex < 1 || wifiIndex > 8) {
        return res.status(400).json(createErrorResponse(req.t('portal.wifiNetworkInvalid'), null, 'invalid_wifi_index'));
      }
      if (!ssid || ssid.length > 32 || /[\u0000-\u001f\u007f]/.test(ssid)) {
        return res.status(400).json(createErrorResponse(
          req.t('portal.wifiSsidInvalid'), null, 'invalid_ssid'
        ));
      }
      if (password && !/^[\x20-\x7e]{8,63}$/.test(password)) {
        return res.status(400).json(createErrorResponse(
          req.t('portal.wifiPasswordInvalid'), null, 'invalid_wifi_password'
        ));
      }

      const allowed = await allowedWifiIndexes();
      if (allowed && !allowed.has(wifiIndex)) {
        return res.status(404).json(createErrorResponse(
          req.t('portal.wifiNotReported'), null, 'wifi_network_not_found'
        ));
      }

      if (!(await passTwoFactor(req, res))) return undefined;

      // The device target is resolved only from the authenticated account.
      // Never accept a device ID supplied by the browser.
      const current = await DeviceService.getCustomerPortalOverview(
        req.customer.device_id
      );
      const network = current.wifi.find((entry) => Number(entry.index) === wifiIndex);
      if (!network) {
        return res.status(404).json(createErrorResponse(
          req.t('portal.wifiNotReported'), null, 'wifi_network_not_found'
        ));
      }

      await DeviceService.updateWifiConfig(req.customer.device_id, wifiIndex, {
        ssid,
        password
      });
      await CustomerWifiCredentialService.save(
        req.customer.id,
        wifiIndex,
        ssid,
        password
      );
      CustomerPortalController.overviewCache.delete(String(req.customer.id));
      DeviceService.invalidateDashboard();
      await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_WIFI_UPDATED, {
        index: wifiIndex,
        passwordChanged: Boolean(password)
      });
      // Sem `await`: o WhatsApp não atrasa a resposta, e a função nunca lança.
      void notifyWifiChanged({ accountId: req.customer.id, deviceId: req.customer.device_id });

      return res.json(createResponse(
        req.t('portal.wifiUpdateQueued'),
        { index: wifiIndex, ssid },
        'wifi_updated'
      ));
    } catch (error) {
      console.error('Customer portal WiFi update error:', error);
      if (error.translationKey === 'device.notFound') {
        return res.status(404).json(createErrorResponse(req.t('portal.ontNotFound'), null, 'device_not_found'));
      }
      if (error.translationKey) {
        return res.status(400).json(createErrorResponse(translateError(req.t, error), null, 'wifi_rejected'));
      }
      return res.status(502).json(createErrorResponse(
        req.t('portal.wifiUpdateFailed'), null, 'wifi_update_failed'
      ));
    }
  }

  /**
   * `POST /api/customer/wifi/:index/password` com `{ password }`: a senha do
   * portal, de novo. Ver a senha da rede em claro é o ato mais sensível do
   * portal, e a sessão de 30 minutos sozinha não basta (cookie roubado, PC
   * compartilhado). A conferência passa pela mesma trava por conta do login.
   */
  static async revealWifiPassword(req, res) {
    if (sessionRestricted(req)) {
      return res.status(403).json(createErrorResponse(req.t('portal.ownPasswordRequired'), null, 'own_password_required'));
    }
    try {
      const wifiIndex = Number(req.params?.index);
      if (!Number.isInteger(wifiIndex) || wifiIndex < 1 || wifiIndex > 8) {
        return res.status(400).json(createErrorResponse(req.t('portal.wifiNetworkInvalid'), null, 'invalid_wifi_index'));
      }
      const typed = String(req.body?.password ?? '').trim().toUpperCase();
      const tentativa = await AccountLockout.attempt(
        AccountLockout.forIdentifier(`portal:${currentTenantId()}:${req.customer.customer_id}`),
        Date.now(),
        { address: ipKey(req) }
      );
      if (!tentativa.allowed) {
        await CustomerPortalPasswordService.rejectUnknownAccount(typed);
        return AccountLockout.lockedResponse(req, res, tentativa);
      }
      if (!/^[A-Z0-9]{6,32}$/.test(typed) || !(await CustomerPortalPasswordService.verify(req.customer, typed))) {
        await AccountLockout.failure(tentativa);
        return res.status(401).json(createErrorResponse(req.t('portal.reauthRequired'), null, 'reauth_required'));
      }
      await AccountLockout.clear(tentativa.subject);
      if (!(await passTwoFactor(req, res))) return undefined;

      const password = await CustomerWifiCredentialService.reveal(
        req.customer.id,
        wifiIndex
      );
      if (!password) {
        return res.status(404).json(createErrorResponse(
          req.t('portal.wifiPasswordNotSaved'), null, 'wifi_password_not_saved'
        ));
      }
      await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_WIFI_REVEALED, { index: wifiIndex });
      return res.json(createResponse(req.t('portal.wifiPasswordReady'), { password }, 'wifi_password_ok'));
    } catch (error) {
      console.error('Customer portal WiFi password reveal error:', error);
      return res.status(500).json(createErrorResponse(
        req.t('portal.wifiPasswordRevealFailed'), null, 'wifi_password_unavailable'
      ));
    }
  }

  static async billing(req, res) {
    try {
      const config = await SgpService.getConfig();
      if (!SgpService.isReady(config) || !config.portalBilling) {
        return res.status(404).json({
          ...createErrorResponse(req.t('portal.billingUnavailable')),
          code: 'billing_disabled'
        });
      }

      // The contract is resolved from the authenticated account only; the
      // browser never chooses which SGP contract is read.
      const { link } = await SgpService.resolveDeviceContract(req.customer.device_id, {
        refresh: req.query?.refresh === '1'
      });
      const { invoices } = await SgpService.listInvoices({
        contract: link.contract,
        onlyOpen: true
      });

      // Sessão da senha inicial: só a lista (vencimento, valor, situação). PIX,
      // linha digitável, código de barras, link do boleto e o id do SGP ficam
      // para depois da senha própria.
      const locked = sessionRestricted(req);
      return res.json(createResponse(req.t('portal.invoicesReady'), {
        // Restrita: só o que a tela precisa (contrato, plano, situação); sem
        // nome, documento nem login PPPoE.
        contract: locked ? minimalContract(SgpService.portalLink(link)) : SgpService.portalLink(link),
        invoices: locked
          ? invoices.map((invoice) => ({
            id: invoice.id,
            description: invoice.description,
            amount: invoice.amount,
            dueDate: invoice.dueDate,
            paidAt: invoice.paidAt,
            status: invoice.status,
            paid: invoice.paid
          }))
          : invoices,
        paymentLocked: locked,
        trustUnlockAvailable: !locked && config.portalUnlock === true,
        generatedAt: new Date().toISOString()
      }));
    } catch (error) {
      if (error instanceof SgpError) {
        return res.status(error.status === 409 ? 404 : error.status).json({
          ...createErrorResponse(translateError(req.t, error), null, 'wifi_rejected'),
          code: error.code
        });
      }
      console.error('Customer portal billing error:', error);
      return res.status(502).json(createErrorResponse(
        req.t('portal.billingFailed')
      ));
    }
  }

  /**
   * `GET /api/customer/billing/paid` — o histórico do que o assinante já pagou,
   * para o comprovante. O contrato sai da ONT da sessão; a resposta leva só o
   * que o comprovante mostra (nada de linha digitável, código de barras, pix
   * ou link do boleto).
   */
  static async billingPaid(req, res) {
    try {
      const config = await SgpService.getConfig();
      if (!SgpService.isReady(config) || !config.portalBilling) {
        return res.status(404).json({
          ...createErrorResponse(req.t('portal.billingUnavailable')),
          code: 'billing_disabled'
        });
      }
      const { link } = await SgpService.resolveDeviceContract(req.customer.device_id);
      const { invoices } = await SgpService.listInvoices({ contract: link.contract, onlyOpen: false, limit: 24 });
      const paid = invoices
        .filter((invoice) => invoice.paid)
        .sort((left, right) => String(right.paidAt || '').localeCompare(String(left.paidAt || '')))
        .slice(0, 12)
        .map((invoice) => ({
          id: invoice.id,
          description: invoice.description,
          amount: invoice.amount,
          dueDate: invoice.dueDate,
          paidAt: invoice.paidAt
        }));
      return res.json(createResponse(req.t('portal.invoicesReady'), {
        contract: SgpService.portalLink(link),
        invoices: paid,
        generatedAt: new Date().toISOString()
      }));
    } catch (error) {
      if (error instanceof SgpError) {
        return res.status(error.status === 409 ? 404 : error.status).json({
          ...createErrorResponse(translateError(req.t, error), null, 'wifi_rejected'),
          code: error.code
        });
      }
      console.error(`Customer portal paid invoices error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(502).json(createErrorResponse(req.t('portal.billingFailed')));
    }
  }

  /**
   * `GET /api/customer/outage` — há queda em massa ligada à ONT desta sessão?
   * Só a área, o começo e a previsão: nada mais do incidente (nem a lista de
   * clientes atingidos).
   */
  static async outage(req, res) {
    // Sessão da senha inicial: sem dado, como a lista de chamados.
    if (sessionRestricted(req)) return res.json(createResponse('ok', { active: false, incident: null }));
    try {
      const incident = await OutageIncidentService.openForDevice(req.customer.device_id);
      return res.json(createResponse('ok', {
        active: Boolean(incident),
        incident: incident
          ? {
            area: incident.node_name || incident.node_id,
            startedAt: new Date(incident.started_at).toISOString(),
            eta: incident.eta_text || null
          }
          : null
      }));
    } catch (error) {
      console.error(`Customer portal outage error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(500).json(createErrorResponse(req.t('portal.outage.failed'), null, 'outage_unavailable'));
    }
  }

  /** `GET /api/customer/tickets` — os chamados do contrato da ONT da sessão. */
  static async tickets(req, res) {
    try {
      const enabled = await PortalTicketService.enabled();
      // Sessão da senha inicial: sem a lista (traz assunto e datas do titular).
      const link = enabled && !sessionRestricted(req)
        ? await PortalTicketService.cachedLink(req.customer.device_id, req.customer.id)
        : null;
      return res.json(createResponse('ok', {
        enabled,
        tickets: link?.contract ? await PortalTicketService.listForContract(link.contract) : []
      }));
    } catch (error) {
      console.error(`Customer portal tickets error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(500).json(createErrorResponse(req.t('portal.tickets.failed'), null, 'tickets_unavailable'));
    }
  }

  /**
   * `POST /api/customer/tickets` — abre um chamado. O contrato sai da ONT da
   * sessão, nunca do corpo; o estado da ONT é medido no servidor.
   */
  static async createTicket(req, res) {
    if (refuseWhileInitial(req, res)) return undefined;
    try {
      const created = await PortalTicketService.create({
        deviceId: req.customer.device_id,
        accountId: req.customer.id,
        body: req.body
      });
      return res.status(201).json(createResponse(req.t('portal.tickets.created'), created, 'ticket_created'));
    } catch (error) {
      if (error instanceof WaError) {
        return res.status(error.status).json({
          ...createErrorResponse(translateError(req.t, error), null, error.code),
          code: error.code
        });
      }
      if (error instanceof SgpError) {
        return res.status(error.status === 409 ? 404 : error.status).json({
          ...createErrorResponse(translateError(req.t, error), null, error.code),
          code: error.code
        });
      }
      console.error(`Customer portal ticket error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(500).json(createErrorResponse(req.t('portal.tickets.failed'), null, 'ticket_failed'));
    }
  }

  /** `GET /api/customer/referral/mine` — o link de indicação do assinante da sessão e quem ele indicou. */
  static async myReferrals(req, res) {
    if (refuseWhileInitial(req, res)) return undefined;
    try {
      const contract = await sessionResellerContract(req);
      return res.json(createResponse('ok', await CustomerReferralService.mine(contract)));
    } catch (error) {
      console.error(`Customer portal referral error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(500).json(createErrorResponse(req.t('portal.billingFailed')));
    }
  }

  /**
   * O painel da revenda. O contrato sai da ONT da sessão (nunca do navegador) e
   * a resposta só leva dados já reduzidos pelo serviço.
   */
  static async reseller(req, res) {
    if (refuseWhileInitial(req, res)) return undefined;
    try {
      const data = await ResellerPortalService.panelFor(await sessionResellerContract(req));
      return res.json(createResponse('ok', data));
    } catch (error) {
      console.error(`Customer portal reseller error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(500).json(createErrorResponse(req.t('portal.billingFailed')));
    }
  }

  /**
   * "Lembrar cliente": a revenda da sessão pede o lembrete de um vínculo DELA.
   * O contrato da revenda vem da ONT da sessão; o corpo só leva o `linkId`, que o
   * serviço confere contra os vínculos dessa revenda. A resposta nunca leva
   * telefone nem contrato; recusa de regra é 409 com `code` (e `nextRemindAt`).
   */
  static async remindReseller(req, res) {
    if (refuseWhileInitial(req, res)) return undefined;
    try {
      const contract = await sessionResellerContract(req);
      const account = contract ? await Reseller.getByContract(contract) : null;
      if (!account || account.status !== 'active') {
        return res.status(403).json({ ...createErrorResponse(req.t('portal.reseller.notReseller')), code: 'not_reseller' });
      }
      const result = await ResellerReminderService.remind({ resellerId: account.id, linkId: req.body?.linkId });
      return res.json(createResponse(req.t('portal.reseller.reminderSent'), result));
    } catch (error) {
      if (error instanceof WaError) {
        return res.status(error.status).json({
          ...createErrorResponse(translateError(req.t, error)),
          code: error.code,
          ...(error.code === 'too_soon' ? { nextRemindAt: error.details?.nextRemindAt ?? null } : {})
        });
      }
      console.error(`Customer portal reseller remind error: ${JSON.stringify(logSafe(error?.message, 300))}`);
      return res.status(500).json(createErrorResponse(req.t('portal.billingFailed')));
    }
  }

  static async trustUnlock(req, res) {
    if (refuseWhileInitial(req, res)) return undefined;
    try {
      const config = await SgpService.getConfig();
      if (!SgpService.isReady(config) || !config.portalUnlock) {
        return res.status(404).json({
          ...createErrorResponse(req.t('portal.unlockUnavailable')),
          code: 'unlock_disabled'
        });
      }

      const { link } = await SgpService.resolveDeviceContract(req.customer.device_id);
      const result = await SgpService.requestTrustUnlock({ contract: link.contract });
      await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_TRUST_UNLOCK, {});
      return res.json(createResponse(result.message));
    } catch (error) {
      if (error instanceof SgpError) {
        return res.status(error.status === 409 ? 404 : error.status).json({
          ...createErrorResponse(translateError(req.t, error), null, 'wifi_rejected'),
          code: error.code
        });
      }
      console.error('Customer portal trust unlock error:', error);
      return res.status(502).json(createErrorResponse(
        req.t('portal.unlockFailed')
      ));
    }
  }

  /**
   * `POST /api/customer/password` com `{ currentPassword, newPassword }`.
   *
   * A senha nova segue o formato que o login aceita (letras e números, sem
   * diferença de caixa), com o mínimo de 10 e a lista de senhas comuns do
   * painel. A atual é conferida na mesma trava por conta do login. Trocar a
   * senha encerra as outras sessões (a impressão do hash muda); a deste
   * aparelho recebe um cookie novo.
   */
  static async changePassword(req, res) {
    try {
      const current = String(req.body?.currentPassword ?? '').trim().toUpperCase();
      const next = String(req.body?.newPassword ?? '').trim().toUpperCase();
      // A sessão restrita reconfirma no sujeito do login por CPF: errar aqui
      // não pode travar a reconfirmação do titular nas sessões dele.
      const restricted = sessionRestricted(req);
      const tentativa = await AccountLockout.attempt(
        restricted
          ? identityAccountSubject(req.customer.customer_id)
          : AccountLockout.forIdentifier(`portal:${currentTenantId()}:${req.customer.customer_id}`),
        Date.now(),
        { address: ipKey(req) }
      );
      if (!tentativa.allowed) {
        await CustomerPortalPasswordService.rejectUnknownAccount(current);
        return AccountLockout.lockedResponse(req, res, tentativa);
      }
      const currentIsInitial = restricted
        && (await PortalIdentityLoginService.matchesInitialOf(req.customer, current));
      if (!currentIsInitial && (!/^[A-Z0-9]{6,32}$/.test(current) || !(await CustomerPortalPasswordService.verify(req.customer, current)))) {
        await AccountLockout.failure(tentativa);
        return res.status(401).json(createErrorResponse(req.t('portal.reauthRequired'), null, 'reauth_required'));
      }
      await AccountLockout.clear(tentativa.subject);
      // Criar a senha própria a partir da inicial exige o código no WhatsApp do
      // cadastro, mesmo com o 2FA do provedor desligado; sem canal, não troca.
      if (!(await passTwoFactor(req, res, { force: restricted }))) return undefined;

      if (!/^[A-Z0-9]{10,32}$/.test(next)) {
        return res.status(400).json(createErrorResponse(req.t('portal.newPasswordFormat'), null, 'invalid_new_password'));
      }
      if (newPasswordProblem(next, { username: req.customer.customer_id })) {
        return res.status(400).json(createErrorResponse(req.t('portal.newPasswordWeak'), null, 'weak_new_password'));
      }
      if (next === current) {
        return res.status(400).json(createErrorResponse(req.t('portal.newPasswordSame'), null, 'same_password'));
      }

      await CustomerPortalPasswordService.setChosen(req.customer.id, next);
      const fresh = await CustomerAccount.getById(req.customer.id);
      // Cookie novo SEM a restrição: quem criou a própria senha segue dentro,
      // já com o portal inteiro, sem entrar de novo.
      res.cookie(PORTAL_COOKIE_NAME, signPortalSession(fresh, { initial: false }), portalCookieOptions(req));
      await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_PASSWORD_CHANGED, {});
      return res.json(createResponse(req.t('portal.passwordChanged'), null, 'password_changed'));
    } catch (error) {
      console.error('Customer portal password change error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.passwordChangeFailed'), null, 'password_change_failed'));
    }
  }

  /**
   * `POST /api/customer/reseller/password`: a revenda troca a própria senha do
   * portal (a do login por CPF/CNPJ). Só a sessão de revenda: o assinante tem a
   * dele em `/password`. A atual é conferida na mesma trava por conta do login;
   * trocar encerra as outras sessões e este aparelho recebe um cookie novo.
   */
  static async changeResellerPassword(req, res) {
    try {
      if (!req.reseller) {
        return res.status(403).json(createErrorResponse(req.t('portal.resellerOnly'), null, 'reseller_only'));
      }
      const document = normalizeDocument(await ResellerLoginService.documentOf(req.reseller));
      const current = String(req.body?.currentPassword ?? '').trim().toUpperCase();
      const next = String(req.body?.newPassword ?? '').trim().toUpperCase();
      const tentativa = await AccountLockout.attempt(
        AccountLockout.forIdentifier(`portal-reseller:${currentTenantId()}:${document || req.reseller.id}`),
        Date.now(),
        { address: ipKey(req) }
      );
      if (!tentativa.allowed) {
        await ResellerLoginService.rejectUnknown(current);
        return AccountLockout.lockedResponse(req, res, tentativa);
      }
      if (!/^[A-Z0-9]{6,32}$/.test(current) || !(await ResellerLoginService.verify(req.reseller, current))) {
        await AccountLockout.failure(tentativa);
        return res.status(401).json(createErrorResponse(req.t('portal.reauthRequired'), null, 'reauth_required'));
      }
      await AccountLockout.clear(tentativa.subject);

      if (!/^[A-Z0-9]{10,32}$/.test(next)) {
        return res.status(400).json(createErrorResponse(req.t('portal.newPasswordFormat'), null, 'invalid_new_password'));
      }
      if (newPasswordProblem(next, { username: document || `reseller${req.reseller.id}` })) {
        return res.status(400).json(createErrorResponse(req.t('portal.newPasswordWeak'), null, 'weak_new_password'));
      }
      if (next === current) {
        return res.status(400).json(createErrorResponse(req.t('portal.newPasswordSame'), null, 'same_password'));
      }

      await ResellerLoginService.setChosen(req.reseller.id, next);
      const fresh = await Reseller.getById(req.reseller.id);
      res.cookie(PORTAL_COOKIE_NAME, signResellerSession(fresh), portalCookieOptions(req));
      await AuditLog.record({
        action: AuditLog.ACTIONS.PORTAL_RESELLER_CREDENTIAL_CHANGED,
        actorKind: 'system',
        // Sem CPF/CNPJ no cadastro (apagado depois do login), o id da revenda identifica.
        actorUsername: document ? `reseller:${document.slice(-4)}` : `reseller:#${req.reseller.id}`,
        subjectType: 'reseller',
        subjectId: req.reseller.id,
        detail: {},
        ip: req.ip ?? null
      });
      return res.json(createResponse(req.t('portal.passwordChanged'), null, 'password_changed'));
    } catch (error) {
      console.error('Customer portal reseller password change error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.passwordChangeFailed'), null, 'password_change_failed'));
    }
  }

  /**
   * `POST /api/customer/2fa/send`: pede o código. `required:false` quando o
   * provedor não liga o 2FA ou quando não há como entregar (a ação sensível
   * segue sem código); `required:true` quando o código saiu (ou já saiu há
   * pouco e ainda vale).
   */
  static async sendTwoFactor(req, res) {
    try {
      const forced = sessionRestricted(req);
      if (!forced && !(await PortalTwoFactorService.isEnabled())) {
        return res.json(createResponse(req.t('portal.twoFactorNotRequired'), { required: false }, 'two_factor_off'));
      }
      const result = await PortalTwoFactorService.send(req.customer, Date.now(), { restricted: forced });
      if ((result.status === 'unavailable' || result.status === 'capped') && forced) {
        await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_2FA_FAILED, { result: 'no_channel' });
        return res.status(403).json(createErrorResponse(req.t('portal.initialNoChannel'), null, 'initial_no_channel'));
      }
      if (result.status === 'unavailable') {
        await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_2FA_SKIPPED, { reason: 'send_unavailable' });
        return res.json(createResponse(req.t('portal.twoFactorNotRequired'), { required: false }, 'two_factor_skipped'));
      }
      if (result.status === 'sent') {
        await auditPortal(req, AuditLog.ACTIONS.PORTAL_CUSTOMER_2FA_SENT, {});
      }
      return res.json(createResponse(req.t('portal.twoFactorSent'), { required: true, resent: result.status === 'throttled' }, 'two_factor_sent'));
    } catch (error) {
      console.error('Customer portal 2FA send error:', error);
      return res.status(500).json(createErrorResponse(req.t('portal.twoFactorFailed'), null, 'two_factor_failed'));
    }
  }

  static async logout(req, res) {
    // Encerra também o cookie que alguém tenha copiado: sobe a versão da sessão.
    const bump = req.reseller ? Reseller.bumpSession(req.reseller.id) : CustomerAccount.bumpSession(req.customer.id);
    await bump.catch((error) => {
      console.error('Customer portal logout bump failed:', error.message);
    });
    res.clearCookie(PORTAL_COOKIE_NAME, portalClearCookieOptions(req));
    return res.json(createResponse(req.t('portal.sessionEnded'), null, 'logout_ok'));
  }
}

export default CustomerPortalController;
