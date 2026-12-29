import CustomerReferralService, { readReferralToken } from '../services/customerReferralService.js';
import ReferralAttachmentService, {
  ATTACHMENT_KINDS,
  ATTACHMENT_MAX_BYTES,
  UPLOAD_RETRY_AFTER_SECONDS,
  acquireUploadSlot
} from '../services/referralAttachmentService.js';
import ReferralPlanCatalogService from '../services/referralPlanCatalogService.js';
import SgpService from '../services/sgpService.js';
import AuditLog from '../models/AuditLog.js';
import { runInTenant } from '../config/tenantContext.js';
import { hostMatchesTenant } from '../middleware/tenantResolver.js';
import { WaError } from '../services/whatsappConfigService.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { translateError } from '../i18n/index.js';

function handleError(req, res, error, fallbackKey) {
  if (error instanceof WaError) {
    return res.status(error.status).json({
      ...createErrorResponse(translateError(req.t, error), error.details || error.code),
      code: error.code
    });
  }
  // O detalhe (que pode trazer caminho de disco) fica só no log; a resposta é a frase genérica.
  console.error(`${fallbackKey}:`, error);
  return res.status(500).json(createErrorResponse(req.t(fallbackKey)));
}

/**
 * Abre o provedor que o token nomeia — e só se o endereço por onde a pessoa
 * chegou pode agir por ele. Token inválido e provedor de outro host dão a
 * mesma resposta: o link não é deste lugar.
 */
async function withLink(req, token, fn) {
  const link = readReferralToken(token);
  if (!link || !hostMatchesTenant(req, link.tenantId)) {
    throw new WaError('whatsapp.referral.invalidLink', { code: 'invalid_link', status: 404 });
  }
  return runInTenant(link.tenantId, () => fn(link));
}

/** Sem token nenhum (ausente ou vazio): o formulário geral. */
const isGeneral = (token) => token === undefined || token === null || token === '';

class ReferralController {
  // ── Pública: a página que o link abre ────────────────────────────────────

  static async publicInfo(req, res) {
    try {
      // Sem `t` é o formulário geral (quem indica não é cliente); com `t` que
      // não é texto, o link é inválido — nunca cai no formulário geral.
      const info = isGeneral(req.query?.t)
        ? await CustomerReferralService.publicInfoGeneral()
        : await withLink(req, req.query?.t, (link) => CustomerReferralService.publicInfo(link.contract));
      return res.json(createResponse(req.t('whatsapp.referral.linkReady'), info));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.linkFailed');
    }
  }

  static async publicSubmit(req, res) {
    try {
      const body = req.body ?? {};
      const result = isGeneral(body.t)
        ? await CustomerReferralService.submitGeneral(body)
        : await withLink(req, body.t, (link) => CustomerReferralService.submit(link.contract, body));
      return res.status(result.created ? 201 : 200).json(createResponse(req.t('whatsapp.referral.received'), {
        created: result.created,
        // Só quando um cadastro completo caiu num indicado já listado: diz se os dados e anexos ficaram.
        ...(result.stored === undefined ? {} : { stored: result.stored })
      }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.submitFailed');
    }
  }

  /**
   * O portão do upload: roda ANTES de o servidor ler o corpo (até 8 MB, anônimo).
   * Confere o `kind`, o token (assinatura e host), o `Content-Length` (obrigatório e
   * no máximo 8 MB) e reserva uma vaga de upload simultâneo; a vaga volta quando a
   * resposta termina. Nenhum byte do corpo é lido se algo disso falhar.
   */
  static attachmentGate(req, res, next) {
    const refuse = (status, key, code, extra = {}, vars = undefined) => {
      const message = req.t(key, vars);
      return res.status(status).json({ success: false, message, error: message, code, ...extra });
    };
    if (typeof req.query?.kind !== 'string' || !ATTACHMENT_KINDS.includes(req.query.kind)) {
      return refuse(400, 'whatsapp.referral.invalidKind', 'invalid_kind');
    }
    if (!isGeneral(req.query?.t)) {
      const link = readReferralToken(req.query.t);
      if (!link || !hostMatchesTenant(req, link.tenantId)) {
        return refuse(404, 'whatsapp.referral.invalidLink', 'invalid_link');
      }
    }
    const header = req.get('content-length');
    if (typeof header !== 'string' || !/^\d{1,12}$/.test(header)) {
      return refuse(411, 'whatsapp.referral.lengthRequired', 'length_required');
    }
    if (Number(header) > ATTACHMENT_MAX_BYTES) {
      return refuse(413, 'whatsapp.referral.attachmentTooLarge', 'attachment_too_large', {}, { max: '8 MB' });
    }
    const release = acquireUploadSlot();
    if (!release) {
      res.set('Retry-After', String(UPLOAD_RETRY_AFTER_SECONDS));
      return refuse(503, 'whatsapp.referral.uploadBusy', 'upload_busy');
    }
    res.on('close', release);
    return next();
  }

  /**
   * `POST /api/customer/referral/attachments?t=&kind=` — um anexo do cadastro
   * completo (frente, verso ou comprovante). O corpo é o arquivo, cru.
   */
  static async publicAttachment(req, res) {
    try {
      const token = req.query?.t;
      const send = (linkKey) => {
        let fileName = '';
        const header = req.get('x-file-name');
        if (typeof header === 'string' && header.length <= 1024) {
          try {
            fileName = decodeURIComponent(header);
          } catch {
            fileName = header;
          }
        }
        // `kind` e o corpo chegam de fora: só string e Buffer passam adiante
        // (a query pode vir como lista; o corpo, como objeto ou texto).
        const kind = typeof req.query?.kind === 'string' ? req.query.kind : '';
        const rawBody = Buffer.isBuffer(req.body) ? Buffer.from(req.body.buffer, req.body.byteOffset, req.body.byteLength) : Buffer.alloc(0);
        return ReferralAttachmentService.store({ linkKey, kind, rawBody, fileName });
      };
      const data = isGeneral(token)
        ? await send(CustomerReferralService.generalAttachmentLinkKey())
        : await withLink(req, token, async (link) => send(await CustomerReferralService.attachmentLinkKey(link.contract)));
      return res.status(201).json(createResponse(req.t('whatsapp.referral.attachmentReceived'), data));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.attachmentFailed');
    }
  }

  /** `GET /api/customer/referral/cep/:cep` — o endereço de um CEP, para preencher o formulário. */
  static async publicCep(req, res) {
    try {
      const data = await CustomerReferralService.lookupCep(req.params?.cep);
      return res.json(createResponse(req.t('whatsapp.referral.cepFound'), data));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.cepFailed');
    }
  }

  // ── A tela de Indicações ─────────────────────────────────────────────────

  /** `GET /api/whatsapp/referrals/:id/attachments/:attId` — os bytes decifrados de um anexo. */
  static async attachment(req, res) {
    try {
      const { buffer, mime, fileName, kind } = await ReferralAttachmentService.file(req.params.id, req.params.attId);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_ATTACHMENT_VIEWED,
        subjectType: 'referral',
        subjectId: String(Number(req.params.id)),
        detail: { kind }
      });
      const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      res.set({
        'Content-Type': mime,
        'Content-Length': String(buffer.length),
        'Content-Disposition': `inline; filename*=UTF-8''${encoded}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox',
        'Cache-Control': 'no-store'
      });
      return res.status(200).end(buffer);
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.attachmentFailed');
    }
  }

  static async list(req, res) {
    try {
      const data = await CustomerReferralService.list({
        status: req.query?.status,
        limit: req.query?.limit,
        offset: req.query?.offset
      });
      return res.json(createResponse(req.t('whatsapp.referral.listReady'), data));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.listFailed');
    }
  }

  static async update(req, res) {
    try {
      const referral = await CustomerReferralService.update(req.params.id, {
        status: req.body?.status,
        note: req.body?.note
      });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_UPDATED,
        subjectType: 'referral',
        subjectId: String(referral.id),
        detail: { status: referral.status }
      });
      return res.json(createResponse(req.t('whatsapp.referral.updated'), referral));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.updateFailed');
    }
  }

  static async contracts(req, res) {
    try {
      const contracts = await CustomerReferralService.searchContracts(req.query?.q);
      return res.json(createResponse(req.t('whatsapp.referral.contractsReady'), { contracts }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.contractsFailed');
    }
  }

  static async referrers(req, res) {
    try {
      const q = typeof req.query?.q === 'string' ? req.query.q : '';
      const referrers = await CustomerReferralService.searchReferrers(q);
      return res.json(createResponse(req.t('whatsapp.referral.referrersReady'), { referrers }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.referrersFailed');
    }
  }

  static async byContract(req, res) {
    try {
      const raw = typeof req.query?.contracts === 'string' ? req.query.contracts : '';
      const referredBy = await CustomerReferralService.referredBy(raw.split(','));
      return res.json(createResponse(req.t('whatsapp.referral.referredByReady'), { referredBy }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.referredByFailed');
    }
  }

  static async manual(req, res) {
    try {
      const referral = await CustomerReferralService.createManual({
        contract: req.body?.contract,
        referrerContract: req.body?.referrerContract,
        actor: req.user?.username ?? null
      });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_MANUAL,
        subjectType: 'referral',
        subjectId: String(referral.id),
        detail: {
          contract: referral.contract,
          referrerContract: referral.referrerContract,
          rewardStatus: referral.rewardStatus,
          resellerId: referral.resellerId
        }
      });
      return res.status(201).json(createResponse(req.t('whatsapp.referral.manualCreated'), referral));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.manualFailed');
    }
  }

  static async document(req, res) {
    try {
      const { document, referral } = await CustomerReferralService.revealDocument(req.params.id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_DOCUMENT_VIEWED,
        subjectType: 'referral',
        subjectId: String(referral.id),
        detail: {}
      });
      return res.json(createResponse(req.t('whatsapp.referral.documentReady'), { document }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.documentFailed');
    }
  }

  static async confirm(req, res) {
    try {
      const referral = await CustomerReferralService.confirm(req.params.id, {
        contract: req.body?.contract,
        actor: req.user?.username ?? null
      });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_CONFIRMED,
        subjectType: 'referral',
        subjectId: String(referral.id),
        detail: { contract: referral.contract, rewardStatus: referral.rewardStatus, resellerId: referral.resellerId }
      });
      return res.json(createResponse(req.t('whatsapp.referral.confirmed'), referral));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.confirmFailed');
    }
  }

  static async grant(req, res) {
    try {
      const referral = await CustomerReferralService.grant(req.params.id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_GRANTED,
        subjectType: 'referral',
        subjectId: String(referral.id),
        detail: { contract: referral.contract }
      });
      return res.json(createResponse(req.t('whatsapp.referral.granted'), referral));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.grantFailed');
    }
  }

  static async setBaseUrl(req, res) {
    try {
      const baseUrl = await CustomerReferralService.setBaseUrl(req.body?.baseUrl);
      // O endereço vai em toda mensagem de indicação: trocá-lo deixa rastro (o valor
      // é um endereço, sem token).
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_LINK_CONFIG,
        subjectType: 'referral_link',
        subjectId: 'base_url',
        detail: { which: 'base_url', value: baseUrl }
      });
      return res.json(createResponse(req.t('whatsapp.referral.baseUrlSaved'), { baseUrl }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.baseUrlFailed');
    }
  }

  /** Os planos do SGP que o catálogo pode oferecer (vazio se o SGP não estiver configurado). */
  static async sgpPlansForCatalog() {
    try {
      const config = await SgpService.getConfig();
      return { plans: (config.preRegPlans || []).map((plan) => ({ id: String(plan.id), name: String(plan.name) })), failed: false };
    } catch {
      return { plans: [], failed: true };
    }
  }

  static async getPlanCatalog(req, res) {
    try {
      const catalog = await ReferralPlanCatalogService.get();
      const { plans: sgpPlans } = await ReferralController.sgpPlansForCatalog();
      return res.json(createResponse(req.t('whatsapp.referral.planCatalogReady'), { cities: catalog.cities, sgpPlans }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.planCatalogFailed');
    }
  }

  static async savePlanCatalog(req, res) {
    try {
      const { plans: sgpPlans, failed } = await ReferralController.sgpPlansForCatalog();
      // Sem saber os planos do SGP não dá para conferir o `planId`: recusa em vez de salvar sem conferir.
      if (failed) throw new WaError('whatsapp.referral.planCatalogSgpUnavailable', { code: 'sgp_unavailable', status: 503 });
      const { catalog, dropped } = await ReferralPlanCatalogService.save(req.body?.cities, sgpPlans);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_PLAN_CATALOG_UPDATED,
        subjectType: 'referral_plan_catalog',
        subjectId: 'plan_catalog',
        detail: {
          cities: catalog.cities.length,
          plans: catalog.cities.reduce((sum, city) => sum + city.plans.length, 0)
        }
      });
      return res.json(createResponse(req.t('whatsapp.referral.planCatalogSaved'), { cities: catalog.cities, sgpPlans, dropped }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.planCatalogSaveFailed');
    }
  }

  static async setGeneralLink(req, res) {
    try {
      const generalLink = await CustomerReferralService.setGeneralLink(req.body?.generalLink);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_REFERRAL_LINK_CONFIG,
        subjectType: 'referral_link',
        subjectId: 'general_link',
        detail: { which: 'general_link', value: generalLink }
      });
      return res.json(createResponse(req.t('whatsapp.referral.generalLinkSaved'), { generalLink }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.referral.generalLinkFailed');
    }
  }
}

export default ReferralController;
