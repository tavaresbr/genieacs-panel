import ResellerService from '../services/resellerService.js';
import AuditLog from '../models/AuditLog.js';
import { WaError } from '../services/whatsappConfigService.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { translateError } from '../i18n/index.js';

function handleError(req, res, error, fallbackKey) {
  if (error instanceof WaError) {
    return res.status(error.status).json({
      ...createErrorResponse(translateError(req.t, error), error.details || error.code),
      code: error.code,
      ...(error.code === 'amount_changed' ? { dueCents: error.details?.dueCents ?? null } : {})
    });
  }
  console.error(`${fallbackKey}:`, error);
  return res.status(500).json(createErrorResponse(req.t(fallbackKey), error.message));
}

const audit = (req, action, reseller, detail = {}) => AuditLog.fromRequest(req, {
  action,
  subjectType: 'reseller',
  subjectId: String(reseller.id),
  detail: { contract: reseller.contract, ...detail }
});

class ResellerController {
  static async list(req, res) {
    try {
      return res.json(createResponse(req.t('whatsapp.reseller.listReady'), await ResellerService.list()));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.listFailed');
    }
  }

  static async saveDefaults(req, res) {
    try {
      const defaults = await ResellerService.saveDefaults(req.body ?? {});
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_RESELLER_DEFAULTS_SAVED,
        subjectType: 'reseller_defaults',
        subjectId: 'defaults',
        detail: defaults
      });
      return res.json(createResponse(req.t('whatsapp.reseller.defaultsSaved'), { defaults }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.defaultsFailed');
    }
  }

  static async create(req, res) {
    try {
      const reseller = await ResellerService.create(req.body?.contract);
      await audit(req, AuditLog.ACTIONS.WHATSAPP_RESELLER_CREATED, reseller, {
        bonusCents: reseller.bonusCents, commissionBp: reseller.commissionBp, windowMonths: reseller.windowMonths
      });
      return res.status(201).json(createResponse(req.t('whatsapp.reseller.created'), reseller));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.createFailed');
    }
  }

  /** `GET /resellers/:id/portal-preview` — o painel da revenda como ela vê, só leitura. */
  static async portalPreview(req, res) {
    try {
      const { reseller, panel, rawReseller } = await ResellerService.portalPreview(req.params.id);
      // Só o fato de ter visto: nada do que apareceu na tela vai para a trilha.
      await audit(req, AuditLog.ACTIONS.WHATSAPP_RESELLER_PREVIEWED, rawReseller);
      return res.json(createResponse(req.t('whatsapp.reseller.previewReady'), { reseller, panel }));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.previewFailed');
    }
  }

  static async resetPassword(req, res) {
    try {
      const reseller = await ResellerService.resetPassword(req.params.id);
      // A senha não vai para a trilha: só o fato de ter sido gerada.
      await audit(req, AuditLog.ACTIONS.WHATSAPP_RESELLER_CREDENTIAL_RESET, reseller);
      return res.json(createResponse(req.t('whatsapp.reseller.passwordReset'), reseller));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.passwordFailed');
    }
  }

  static async update(req, res) {
    try {
      const reseller = await ResellerService.update(req.params.id, req.body ?? {});
      await audit(req, AuditLog.ACTIONS.WHATSAPP_RESELLER_UPDATED, reseller, {
        status: reseller.status,
        bonusCents: reseller.bonusCents,
        commissionBp: reseller.commissionBp,
        windowMonths: reseller.windowMonths,
        released: reseller.released ?? null
      });
      return res.json(createResponse(req.t('whatsapp.reseller.updated'), reseller));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.updateFailed');
    }
  }

  static async end(req, res) {
    try {
      const reseller = await ResellerService.end(req.params.id);
      await audit(req, AuditLog.ACTIONS.WHATSAPP_RESELLER_ENDED, reseller);
      return res.json(createResponse(req.t('whatsapp.reseller.ended'), reseller));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.endFailed');
    }
  }

  static async pay(req, res) {
    try {
      const result = await ResellerService.pay(req.params.id, req.user?.username ?? null, req.body?.expectedCents);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_RESELLER_PAID,
        subjectType: 'reseller',
        subjectId: String(req.params.id),
        detail: result
      });
      return res.json(createResponse(req.t('whatsapp.reseller.paid'), result));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.reseller.payFailed');
    }
  }
}

export default ResellerController;
