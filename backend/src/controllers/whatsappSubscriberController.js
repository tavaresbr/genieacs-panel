import WaSubscriberPanelService from '../services/waSubscriberPanelService.js';
import ContactNoticeService from '../services/contactNoticeService.js';
import WaConversationService from '../services/waConversationService.js';
import AuditLog from '../models/AuditLog.js';
import { SgpError } from '../services/sgpService.js';
import { WaError } from '../services/whatsappConfigService.js';
import { createResponse, createErrorResponse } from '../utils/helpers.js';
import { translateError } from '../i18n/index.js';
import { roleHas } from '../config/permissions.js';

function handleError(req, res, error, fallbackKey) {
  if (error instanceof SgpError || error instanceof WaError) {
    return res.status(error.status).json({
      ...createErrorResponse(translateError(req.t, error), error.details || error.code),
      code: error.code
    });
  }
  console.error(`${fallbackKey}:`, error);
  return res.status(500).json(createErrorResponse(req.t(fallbackKey), error.message));
}

/** A part that failed on its own carries a key; the browser gets the sentence. */
function translatePart(req, part) {
  if (!part?.error) return part;
  const { key, ...rest } = part.error;
  return { ...part, error: { ...rest, message: key ? req.t(key) : rest.message } };
}

function present(req, panel) {
  if (!panel.ready) return panel;
  return {
    ...panel,
    contracts: translatePart(req, panel.contracts),
    router: translatePart(req, panel.router),
    invoices: translatePart(req, panel.invoices)
  };
}

/**
 * The TeiaH risk badge of the thread's client: admins only (`teiah.config`),
 * and only what the panel already holds. A failure leaves the badge out.
 */
async function withTeiah(req, panel) {
  if (!panel?.ready || !panel.attendance?.document || !roleHas(req.user?.role, 'teiah.config')) return panel;
  const teiah = await WaSubscriberPanelService.teiahBadge(panel.attendance.document).catch(() => null);
  return teiah ? { ...panel, teiah } : panel;
}

/**
 * O aviso fixo do cliente da conversa (só se ele pediu para aparecer no chat),
 * do contrato escolhido no painel ou, na falta, do a que a conversa está
 * ligada. Vale também sem SGP configurado (`ready: false`). Uma falha aqui não
 * derruba o painel: a conversa abre sem o aviso.
 */
async function noticeOf(panel) {
  try {
    return await ContactNoticeService.forChat({
      contract: panel?.contract?.contract ?? panel?.attendance?.contract ?? null,
      registration: panel?.attendance?.registration ?? null
    });
  } catch (error) {
    console.error('contact notice (chat):', error);
    return null;
  }
}

/**
 * The SGP side panel of a WhatsApp thread. Reading needs both the inbox and
 * the ERP; every act on the ERP needs `sgp.act`, exactly as on the device page.
 */
class WhatsAppSubscriberController {
  static async get(req, res) {
    try {
      const panel = await WaSubscriberPanelService.build(req.params?.id, {
        contract: req.query?.contract || null,
        document: req.query?.document || null
      });
      const notice = await noticeOf(panel);
      return res.json(createResponse(req.t('sgp.dataLoaded'), { ...present(req, await withTeiah(req, panel)), notice }));
    } catch (error) {
      return handleError(req, res, error, 'sgp.dataLoadFailed');
    }
  }

  static async bind(req, res) {
    try {
      const panel = await WaSubscriberPanelService.bind(req.params?.id, {
        contract: req.body?.contract,
        document: req.body?.document || null
      });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_SUBSCRIBER_BOUND,
        subjectType: 'wa_conversation',
        subjectId: req.params?.id,
        detail: { contract: String(req.body?.contract ?? '') || null, byDocument: Boolean(req.body?.document) }
      });
      return res.json(createResponse(req.t('sgp.contractLinked'), present(req, await withTeiah(req, panel))));
    } catch (error) {
      return handleError(req, res, error, 'sgp.linkFailed');
    }
  }

  /** `POST /conversations/:id/subscriber/unbind` — tira o vínculo da conversa. */
  static async unbind(req, res) {
    try {
      const before = await WaConversationService.get(req.params?.id);
      const panel = await WaSubscriberPanelService.unbind(req.params?.id);
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_SUBSCRIBER_UNLINKED,
        subjectType: 'wa_conversation',
        subjectId: before.id,
        // O vínculo que saiu, sem telefone nem nome.
        detail: { contract: before.contract ?? null, registration: before.sgp_contact_id ? `c:${before.sgp_contact_id}` : null }
      });
      return res.json(createResponse(req.t('whatsapp.sgp.unlinked'), present(req, panel)));
    } catch (error) {
      return handleError(req, res, error, 'sgp.linkFailed');
    }
  }

  static async unlock(req, res) {
    try {
      const result = await WaSubscriberPanelService.unlock(req.params?.id, { contract: req.body?.contract });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_OPERATOR_UNLOCK,
        subjectType: 'wa_conversation',
        subjectId: req.params?.id,
        detail: { contract: result.contract }
      });
      return res.json(createResponse(result.message, { contract: result.contract }));
    } catch (error) {
      return handleError(req, res, error, 'sgp.unlockFailed');
    }
  }

  /** "Retomar régua": a próxima passada volta a cobrar o contrato. */
  static async resumeDunning(req, res) {
    try {
      const result = await WaSubscriberPanelService.resumeDunning(req.params?.id, { contract: req.body?.contract });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_DUNNING_RESUMED,
        subjectType: 'wa_conversation',
        subjectId: req.params?.id,
        detail: { contract: result.contract }
      });
      return res.json(createResponse(req.t('whatsapp.dunning.resumed'), result));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.dunning.resumeFailed');
    }
  }

  static async secondCopy(req, res) {
    try {
      const result = await WaSubscriberPanelService.secondCopy(req.params?.id, {
        contract: req.body?.contract,
        template: req.body?.template
      });
      return res.json(createResponse(req.t('sgp.dataLoaded'), result));
    } catch (error) {
      return handleError(req, res, error, 'sgp.dataLoadFailed');
    }
  }

  static async sendInvoice(req, res) {
    try {
      const result = await WaSubscriberPanelService.sendInvoice(req.params?.id, {
        contract: req.body?.contract,
        invoiceId: req.body?.invoiceId
      }, { userId: req.user?.userId ?? null, req });
      return res.status(201).json(createResponse(req.t('whatsapp.invoiceSend.sent'), result));
    } catch (error) {
      return handleError(req, res, error, 'sgp.dataLoadFailed');
    }
  }

  static async savePhone(req, res) {
    try {
      const panel = await WaSubscriberPanelService.savePhone(req.params?.id, { contract: req.body?.contract });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_CONTRACT_PHONE_SAVED,
        subjectType: 'wa_conversation',
        subjectId: req.params?.id,
        // O contrato, nunca o número.
        detail: { contract: String(req.body?.contract ?? '') || null }
      });
      return res.json(createResponse(req.t('whatsapp.phoneSaved'), present(req, panel)));
    } catch (error) {
      return handleError(req, res, error, 'whatsapp.phoneSaveFailed');
    }
  }

  static async ticket(req, res) {
    try {
      const body = req.body ?? {};
      const result = await WaSubscriberPanelService.ticket(req.params?.id, {
        contract: body.contract,
        content: body.content,
        note: body.note,
        occurrenceType: body.occurrenceType
      }, { userId: req.user?.userId ?? null });
      await AuditLog.fromRequest(req, {
        action: AuditLog.ACTIONS.WHATSAPP_TICKET_OPENED,
        subjectType: 'wa_conversation',
        subjectId: req.params?.id,
        // Só o contrato e se foi nota; o texto do chamado é do cliente.
        detail: {
          contract: String(body.contract ?? '') || null,
          note: Boolean(body.note),
          occurrenceType: Number(body.occurrenceType) || null,
          notified: result.notified === true
        }
      });
      return res.json(createResponse(result.message || req.t('sgp.ticketOpened'), result));
    } catch (error) {
      return handleError(req, res, error, 'sgp.ticketFailed');
    }
  }
}

export default WhatsAppSubscriberController;
